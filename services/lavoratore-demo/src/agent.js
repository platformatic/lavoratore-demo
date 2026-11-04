// An AI agent running inside a Durable Object, with @earendil-works/pi-durable: every model turn, tool call and task
// checkpoint is committed to the object's SQLite storage before it is shown, and the object's alarm wakes the
// harness after an eviction. Modelled on the Cloudflare test worker of pi-durable.
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import { AssistantEntry, Harness, createRegistry, defineExtension, defineTask, defineTool, section } from '@earendil-works/pi-durable'
import { openDurableObjectSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/cloudflare'
import { int, obj, str } from '@earendil-works/pi-schema'
import { DurableObject } from 'cloudflare:workers'
import { threadId } from 'node:worker_threads'

const context = BACKGROUND_CONTEXT
const member = process.env.PLT_INSTANCE_ID ?? 'local'

// A recovery heartbeat while work runs: an object evicted mid-run is restarted by its alarm at the latest after this
const heartbeatMs = 60000

// The model used when PLT_AGENT_MODEL is not set
const defaultModels = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-6-sol',
  'vercel-ai-gateway': 'anthropic/claude-sonnet-5.5'
}

// Reminders are between 5 seconds and one hour away
const minReminderSeconds = 5
const maxReminderSeconds = 3600

// The text of the last user message of a model request, for the default faux answers
function lastUserText (request) {
  const messages = request?.messages ?? []

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]

    if (message.role !== 'user') {
      continue
    }

    if (typeof message.content === 'string') {
      return message.content
    }

    return (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join(' ')
  }

  return ''
}

export class AgentSession extends DurableObject {
  #harness
  #ready
  #activation

  constructor (ctx, env) {
    super(ctx, env)
    this.#activation = crypto.randomUUID()
    this.#ready = ctx.blockConcurrencyWhile(() => this.#open(env))
  }

  async #open (env) {
    const ctx = this.ctx

    // A fallback before anything can throw: an object whose open or recovery fails is started again
    const fallback = Date.now() + heartbeatMs
    const current = await ctx.storage.getAlarm()

    if (current === null || current > fallback) {
      await ctx.storage.setAlarm(fallback)
    }

    const models = createModels()
    const model = await this.#configureModel(models)

    const incrementCounter = defineTool({
      name: 'increment_counter',
      description: 'Increments the counter with the given name and returns its value. Counters are Durable Objects, usually on another pod.',
      parameters: obj({ name: str() }),
      execute: async args => {
        const result = await env.COUNTER.getByName(args.name).increment()
        return { output: [{ type: 'text', text: `Counter ${args.name} is now ${result.value}, on ${result.member}` }] }
      }
    })

    // A durable reminder: it sleeps in the object's storage, woken by the object's alarm, so it fires even if the object
    // was evicted or moved to another pod meanwhile. When it fires, the reminder is submitted to the conversation as a
    // new message, which the agent answers.
    const Reminder = defineTask({
      name: 'demo.remind-me',
      version: 1,
      initial: () => ({ phase: 'wait' }),
      phases: {
        wait: (task, runtime, ctx) => runtime.sleepUntil(task.input.at, { phase: 'deliver' }, ctx),
        deliver: async (task, runtime, ctx) => {
          const root = await this.#harness.root(ctx)
          // The request ID makes the delivery happen once, also when this phase reruns after a crash
          await root.submit({ type: 'input', content: `Reminder (set ${task.input.setAt}, fired on ${member}): ${task.input.text}`, requestId: `reminder-${task.input.key}` }, ctx)
          await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { member, thread: threadId } } }), ctx)
        }
      },
      abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx)
    })

    const remindMe = defineTool({
      name: 'remind_me',
      description: `Schedules a reminder: after the given number of seconds (${minReminderSeconds} to ${maxReminderSeconds}), the text comes back to you as a new message. Use it when the user asks to be reminded of something later.`,
      parameters: obj({ seconds: int(), text: str() }),
      execute: async args => {
        const seconds = Math.min(Math.max(Math.round(args.seconds), minReminderSeconds), maxReminderSeconds)
        const at = Date.now() + seconds * 1000
        const root = await this.#harness.root(context)
        const input = { at, text: args.text, setAt: new Date().toLocaleTimeString('en-GB'), key: crypto.randomUUID() }
        const task = await root.commit(tx => tx.createTask(Reminder, input, { ownership: { kind: 'conversation' } }), context)
        return { output: [{ type: 'text', text: `Reminder ${task} scheduled in ${seconds} seconds, at ${new Date(at).toLocaleTimeString('en-GB')}` }] }
      }
    })

    const registry = createRegistry()
    registry.install(defineExtension({
      name: 'demo',
      tools: [incrementCounter, remindMe],
      tasks: [Reminder],
      sections: [section('preamble', () => 'You are a demo agent running inside a Durable Object. Answer briefly. When a message starts with "Reminder", it is a reminder you scheduled: tell the user about it.', { tag: false })]
    }))

    this.#harness = await Harness.open(await openDurableObjectSqliteStorage(ctx.storage), {
      models,
      registry,
      // A model request the pod died during is a failed attempt: retried quickly, so the failover test is short
      settings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1000 } },
      onWake: wake => {
        // A failed alarm write resets the object; it arms again when it next starts
        this.#arm(wake).catch(() => ctx.abort('Alarm write failed'))
      }
    }, context)
    this.model = model

    // Armed before resume() runs anything, as for any call that can start work
    await this.#arm(this.#harness.wake())
    this.#harness.resume()
  }

  // The faux provider by default, with answers scripted in the object's storage; otherwise any pi-ai provider named
  // in PLT_AGENT_PROVIDER (anthropic, openai, vercel-ai-gateway, openrouter, google, ...), which reads its key from
  // the environment (ANTHROPIC_API_KEY, OPENAI_API_KEY, AI_GATEWAY_API_KEY, ...)
  async #configureModel (models) {
    const provider = process.env.PLT_AGENT_PROVIDER ?? 'faux'

    if (provider !== 'faux') {
      const module = await import(`@earendil-works/pi-ai/providers/${provider}`)
      const factory = Object.values(module).find(value => typeof value === 'function')
      models.setProvider(factory())
      const modelId = process.env.PLT_AGENT_MODEL ?? defaultModels[provider]

      if (!modelId) {
        throw new Error(`Set PLT_AGENT_MODEL for the "${provider}" provider.`)
      }

      return { provider, modelId }
    }

    const faux = fauxProvider()
    faux.setResponses(Array.from({ length: 64 }, () => this.#step()))
    models.setProvider(faux.provider)
    return { provider: 'faux', modelId: 'faux-1' }
  }

  // The next scripted answer, read from storage so a new instance continues the script. "hang" waits for an abort,
  // "tool:<counter>" calls the counter tool, "remind:<seconds>:<text>" calls remind_me, anything else is the answer; without a script the model echoes the input.
  #step () {
    return (request, options) => {
      const script = this.ctx.storage.kv.get('script') ?? { responses: [], next: 0 }
      const text = script.responses[script.next]
      this.ctx.storage.kv.put('script', { ...script, next: script.next + 1 })

      if (text === undefined) {
        return fauxAssistantMessage(`You said: ${lastUserText(request)}`)
      }

      if (text === 'hang') {
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new DOMException('Request interrupted', 'AbortError'))

          if (options?.signal?.aborted) {
            abort()
          } else {
            options?.signal?.addEventListener('abort', abort, { once: true })
          }
        })
      }

      if (text.startsWith('remind:')) {
        const [, seconds, ...rest] = text.split(':')
        return fauxAssistantMessage([fauxToolCall('remind_me', { seconds: Number(seconds), text: rest.join(':') || 'reminder' })], { stopReason: 'toolUse' })
      }

      if (text.startsWith('tool:')) {
        return fauxAssistantMessage([fauxToolCall('increment_counter', { name: text.slice(5) })], { stopReason: 'toolUse' })
      }

      return fauxAssistantMessage([fauxText(text)])
    }
  }

  // The alarm a host arms: the earliest sleep, or a recovery heartbeat while work can run
  async #arm (wake) {
    const heartbeat = wake.active ? Date.now() + heartbeatMs : undefined
    const at = heartbeat === undefined || wake.at === undefined ? (heartbeat ?? wake.at) : Math.min(heartbeat, wake.at)

    if (at === undefined) {
      await this.ctx.storage.deleteAlarm()
    } else {
      await this.ctx.storage.setAlarm(at)
    }
  }

  // The root conversation. Its stored model follows the provider of this pod, so a conversation created under the
  // faux model keeps working on a pod configured with a real one, and the other way round.
  async #root () {
    await this.#ready
    const root = await this.#harness.root(context, { agent: { model: this.model } })
    const agent = await root.agent(context)

    if (agent.model?.provider !== this.model.provider || agent.model?.modelId !== this.model.modelId) {
      await root.configure({ model: this.model }, context)
    }

    return root
  }

  #location () {
    return { member, thread: threadId, activation: this.#activation, id: this.ctx.id.toString(), name: this.ctx.id.name }
  }

  async alarm () {
    await this.#ready
    await this.#arm({ ...this.#harness.wake(), active: true })
    this.#harness.resume()
  }

  // Submits an input. The same requestId returns the same submission, also after a restart. With wait, waits up to
  // the timeout for the answer.
  async submit (text, requestId, wait = 0) {
    const root = await this.#root()
    // Arm before admitting work: a process that dies after the commit is still woken
    await this.#arm({ ...this.#harness.wake(), active: true })
    const submission = await root.submit({ type: 'input', content: text, requestId }, context)
    const result = { submission: submission.id, ...this.#location() }

    if (wait > 0) {
      const settled = await Promise.race([submission.wait(context), new Promise(resolve => setTimeout(resolve, wait, null))])

      if (settled === null) {
        result.status = 'running'
      } else if (settled.status === 'done' && settled.type === 'input') {
        const entry = await root.commit(tx => tx.entry(AssistantEntry, settled.answer), context)
        result.status = 'done'
        result.answer = entryText(entry)
      } else {
        result.status = settled.status
        result.reason = settled.reason
      }
    }

    return result
  }

  async script (responses) {
    await this.#ready
    this.ctx.storage.kv.put('script', { responses, next: 0 })
    return { responses, ...this.#location() }
  }

  async transcript (limit = 50) {
    const root = await this.#root()
    const page = await root.entries({}, limit, undefined, context)
    const entries = [...page.items].reverse().map(entry => ({ kind: entry.kind, text: entryText(entry) }))
    return { entries, ...this.#location() }
  }

  async state () {
    await this.#ready
    return { wake: this.#harness.wake(), alarm: await this.ctx.storage.getAlarm(), model: this.model, ...this.#location() }
  }

  async task (id) {
    await this.#ready
    const record = await this.#harness.getTask(id, context)
    return { task: id, state: record?.state ?? null, ...this.#location() }
  }
}

// The text of an entry, whatever its kind
function entryText (entry) {
  if (!entry) {
    return ''
  }

  const message = entry.model?.[0] ?? entry.message ?? entry
  const content = message?.content ?? entry.content ?? entry.text

  if (typeof content === 'string') {
    return content
  }

  if (Array.isArray(content)) {
    return content.map(block => block.type === 'text' ? block.text : block.type === 'toolCall' ? `[tool ${block.name}(${JSON.stringify(block.arguments)})]` : `[${block.type}]`).join(' ')
  }

  return ''
}
