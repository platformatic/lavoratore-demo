// A coding agent inside a Durable Object, with the Cloudflare Agents SDK and the Codex harness of its examples: the
// turn loop is a wasm kernel derived from Codex, and everything with state lives in the object through the SDK's
// capabilities: the step journal in Tasks, the transcript in Sessions, the events in Streams, the files in a
// Workspace. No pi involved. See vendor/VENDOR.md.
import { anthropic } from '@ai-sdk/anthropic'
import { gateway } from '@ai-sdk/gateway'
import { openai } from '@ai-sdk/openai'
import { Workspace } from '@cloudflare/computer'
import { Lifecycle } from 'agents/lifecycle'
import { Sessions } from 'agents/sessions'
import { Streams } from 'agents/streams'
import { Tasks } from 'agents/tasks'
import { WebSockets } from 'agents/websockets'
import { DurableObject } from 'cloudflare:workers'
import { threadId } from 'node:worker_threads'
import { setTimeout as sleep } from 'node:timers/promises'
import { ScriptedModel } from './scripted-model.js'
import { CodexHarness } from './vendor/codex-harness.ts'

const member = process.env.PLT_INSTANCE_ID ?? 'local'

// The model: scripted by default, or an AI SDK provider which reads its key from the environment
export const provider = process.env.PLT_CODER_PROVIDER ?? 'scripted'
const providers = { anthropic, openai, gateway }
const defaultModels = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6-sol', gateway: 'anthropic/claude-sonnet-5.5' }

function createModel (coder) {
  if (provider === 'scripted') {
    return new ScriptedModel({ next: () => coder.nextScriptItem() })
  }

  const factory = providers[provider]

  if (!factory) {
    throw new Error(`Unknown PLT_CODER_PROVIDER "${provider}": use scripted, anthropic, openai or gateway.`)
  }

  const modelId = process.env.PLT_CODER_MODEL ?? defaultModels[provider]
  return withReasoning(factory(modelId), provider === 'gateway' ? modelId.split('/')[0] : provider)
}

// The harness calls the model with no provider options, so the providers keep their reasoning to themselves. The
// demo asks for it, as Cloudflare's example shows it: the kernel journals it as reasoning_delta events and the
// dashboard shows it. OpenAI needs the summary requested, and summarizes at its discretion, more often with a high
// effort; Anthropic needs extended thinking. Both refuse the temperature the harness sets, so it is dropped.
const reasoningEffort = process.env.PLT_CODER_REASONING_EFFORT ?? 'high'
const reasoningOptions = {
  openai: { openai: { reasoningSummary: 'auto', reasoningEffort } },
  anthropic: { anthropic: { thinking: { type: 'enabled', budgetTokens: 2048 } } }
}

function withReasoning (model, family) {
  const providerOptions = reasoningOptions[family]

  if (!providerOptions || reasoningEffort === 'none') {
    return model
  }

  function adjust (options) {
    return { ...options, temperature: undefined, providerOptions: { ...providerOptions, ...options.providerOptions } }
  }

  return {
    get specificationVersion () { return model.specificationVersion },
    get provider () { return model.provider },
    get modelId () { return model.modelId },
    get supportedUrls () { return model.supportedUrls },
    doGenerate: options => model.doGenerate(adjust(options)),
    doStream: options => model.doStream(adjust(options))
  }
}

// The tool added to the kernel's workspace_write and workspace_read: it calls a Counter object, usually on another
// pod, so the counter value is the number of times the tool ran, across restarts
function incrementCounterTool (env) {
  return {
    name: 'increment_counter',
    description: 'Increments the counter with the given name and returns its value. Counters are Durable Objects, usually on another pod.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
    async execute (input) {
      const name = typeof input?.name === 'string' ? input.name : 'alpha'
      const result = await env.COUNTER.getByName(name).increment()
      return { success: true, output: { name, value: result.value, member: result.member } }
    }
  }
}

export class Coder extends DurableObject {
  activation = crypto.randomUUID()
  tasks = new Tasks()
  streams = new Streams()
  sessions = new Sessions()
  workspace = new Workspace({ storage: this.ctx.storage })
  model = createModel(this)
  codex = new CodexHarness({
    tasks: this.tasks,
    streams: this.streams,
    sessions: this.sessions,
    workspace: this.workspace,
    model: this.model,
    // Compaction summarizes with the model; the scripted one cannot
    compaction: provider === 'scripted' ? false : undefined,
    tools: [incrementCounterTool(this.env)],
    afterEffect: effect => this.#afterEffect(effect)
  })

  // The timer lets the reply reach the client first. ctx.abort() throws after the reset, and in a timer the
  // exception would be uncaught and stop the Watt worker, so the callback catches it.
  webSockets = new WebSockets(this.codex.webSockets({ restart: () => setTimeout(() => this.#restart(), 50) }))
  lifecycle = Lifecycle.install(this).use(this.tasks).use(this.streams).use(this.sessions).use(this.webSockets).use(this.codex)

  constructor (ctx, env) {
    super(ctx, env)

    // The failure injections requested by submit(): one per operation, consumed by the first matching tool effect
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS demo_coder_crashes (
      operation_id TEXT PRIMARY KEY, tool TEXT NOT NULL, effect_id TEXT, consumed_at INTEGER)`)
  }

  #location () {
    return { member, thread: threadId, activation: this.activation, id: this.ctx.id.toString(), name: this.ctx.id.name }
  }

  // Submits a prompt. The same operationId returns the same operation. With crashAfter, the object aborts after the
  // first effect of that tool settled and before the kernel consumed it (see #afterEffect).
  async submit (prompt, operationId = crypto.randomUUID(), crashAfter = null) {
    if (crashAfter) {
      this.ctx.storage.sql.exec(
        'INSERT OR IGNORE INTO demo_coder_crashes (operation_id, tool) VALUES (?, ?)', operationId, crashAfter)
    }

    const receipt = await this.codex.submit({ prompt, operationId })
    return { ...receipt, ...this.#location() }
  }

  // Waits up to timeout milliseconds for an operation to settle
  async wait (operationId, timeout = 10000) {
    const deadline = Date.now() + timeout

    while (true) {
      const operation = await this.codex.snapshot(operationId)

      if (!operation) {
        return { error: `Unknown operation ${operationId}`, ...this.#location() }
      }

      if (operation.status === 'completed' || operation.status === 'failed' || Date.now() >= deadline) {
        return { ...operation, ...this.#location() }
      }

      await sleep(200)
    }
  }

  async operation (operationId) {
    return { operation: await this.codex.snapshot(operationId), ...this.#location() }
  }

  async operations () {
    return { operations: await this.codex.list(), ...this.#location() }
  }

  async events (operationId, from = 0) {
    return { events: await this.codex.events(operationId, from), ...this.#location() }
  }

  async file (path = CodexHarness.DEMO_FILE) {
    return { file: await this.codex.readFile(path), ...this.#location() }
  }

  // The transcript as Sessions stores it, oldest first: the default session of the object, the one the harness uses
  async transcript (limit = 50) {
    await this.lifecycle.start()
    const { messages } = await this.sessions.session().getRecentHistory(4 * 1024 * 1024)
    return { messages: messages.slice(-limit), ...this.#location() }
  }

  // Scripts the model: each item is one model round, see scripted-model.js
  script (responses) {
    this.ctx.storage.kv.put('script', { responses, next: 0 })
    return { responses, ...this.#location() }
  }

  nextScriptItem () {
    const script = this.ctx.storage.kv.get('script') ?? { responses: [], next: 0 }
    this.ctx.storage.kv.put('script', { ...script, next: script.next + 1 })
    return script.responses[script.next]
  }

  async state () {
    await this.lifecycle.start()

    return {
      provider,
      modelId: this.model.modelId,
      started: this.lifecycle.isStarted(),
      alarm: await this.ctx.storage.getAlarm(),
      tools: this.codex.tools,
      ...this.#location()
    }
  }

  // The durable records behind an operation, for the recovery tests: the Tasks run and its steps, and the failure
  // injection, which the operation snapshot does not show
  async inspect (operationId) {
    await this.lifecycle.start()
    const sql = this.ctx.storage.sql
    const runId = `codex:${operationId}`

    return {
      operation: await this.codex.snapshot(operationId),
      run: sql.exec('SELECT status, attempt, status_message FROM cf_agents_task_runs WHERE run_id = ?', runId).toArray()[0] ?? null,
      steps: sql.exec(
        'SELECT step_name, state, attempt, result IS NOT NULL AS has_result, error_message FROM cf_agents_task_steps WHERE run_id = ? ORDER BY created_at',
        runId
      ).toArray(),
      crash: sql.exec('SELECT tool, effect_id, consumed_at FROM demo_coder_crashes WHERE operation_id = ?', operationId).toArray()[0] ?? null,
      ...this.#location()
    }
  }

  // Aborts the object, as the Restart button of Cloudflare's example does; the next call activates a new instance
  async restart () {
    setTimeout(() => this.#restart(), 50)
    return { restarting: true, ...this.#location() }
  }

  // Empties the object's storage, the SDK's tables and the Workspace included, and aborts: the next call starts an
  // empty session under the same name
  async clear () {
    await this.ctx.storage.deleteAll()
    setTimeout(() => this.#restart(), 50)
    return { cleared: true, ...this.#location() }
  }

  #restart () {
    try {
      this.ctx.abort('restart requested from the demo')
    } catch {
      // The instance is reset: ctx.abort() throws after resetting it
    }
  }

  // The failure injection: when the settled effect is a tool call the operation asked to crash after, and the step of
  // that effect is journaled, the injection is marked consumed, both are made durable, and the object aborts. The
  // next activation replays the step from the journal, finds the injection consumed, and the turn goes on.
  async #afterEffect ({ operationId, effectId, type, name }) {
    if (type !== 'tool') {
      return
    }

    const sql = this.ctx.storage.sql
    const pending = sql.exec(
      'SELECT tool FROM demo_coder_crashes WHERE operation_id = ? AND tool = ? AND consumed_at IS NULL', operationId, name
    ).toArray()[0]

    if (!pending) {
      return
    }

    const step = sql.exec(
      'SELECT state FROM cf_agents_task_steps WHERE run_id = ? AND step_name = ?', `codex:${operationId}`, `effect:${effectId}`
    ).toArray()[0]

    if (step?.state !== 'completed') {
      throw new Error(`The step of the effect ${effectId} is ${step?.state ?? 'missing'}, not completed: the injection cannot run.`)
    }

    sql.exec('UPDATE demo_coder_crashes SET effect_id = ?, consumed_at = ? WHERE operation_id = ?', effectId, Date.now(), operationId)
    await this.ctx.storage.sync()
    this.ctx.abort(`crash injected after the effect ${effectId}`)
  }
}
