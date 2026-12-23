import { routeAgentRequest } from 'agents/routing'
import { DurableObject } from 'cloudflare:workers'
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { threadId } from 'node:worker_threads'
import { AgentSession } from './agent.js'
import { Coder, provider as coderProvider } from './coder/index.js'
import { listMembers, listObjects } from './registry.js'

export { AgentSession, Coder }

// The Watt instance (the pod) running this code
const member = process.env.PLT_INSTANCE_ID ?? 'local'

// The dashboard, served at /, and its icon (the Platformatic logo)
const dashboard = readFileSync(new URL('./dashboard.html', import.meta.url), 'utf8')
const favicon = readFileSync(new URL('./favicon.svg', import.meta.url))

// The ID of this Watt application, part of every object ID and Valkey key
const application = 'lavoratore-demo'

// Namespace key of each class, to name the objects listed from Valkey. lavoratore does not export it, so this is
// its definition: the first 16 hex digits of the SHA-256 of "<application>/<class name>"
function namespaceKeyId (application, className) {
  return createHash('sha256').update(`${application}/${className}`).digest('hex').slice(0, 16)
}

const namespaces = new Map(['Counter', 'Room', 'Alarmed', 'AgentSession', 'Chat', 'JobLog', 'Coder'].map(className => [namespaceKeyId(application, className), className]))

// Each queue is stored by an internal Durable Object of the consuming application
namespaces.set(namespaceKeyId(application, 'lavoratore:queue'), 'Queue')

// Where the object runs: one instance per ID, on one thread of one pod
function location (ctx, activation) {
  return { member, thread: threadId, activation, id: ctx.id.toString(), name: ctx.id.name }
}

export class Counter extends DurableObject {
  constructor (ctx, env) {
    super(ctx, env)
    this.activation = crypto.randomUUID()
  }

  increment (by = 1) {
    const value = (this.ctx.storage.kv.get('value') ?? 0) + by
    this.ctx.storage.kv.put('value', value)
    return { value, ...location(this.ctx, this.activation) }
  }

  read () {
    return { value: this.ctx.storage.kv.get('value') ?? 0, ...location(this.ctx, this.activation) }
  }
}

export class Room extends DurableObject {
  constructor (ctx, env) {
    super(ctx, env)
    this.activation = crypto.randomUUID()

    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, text TEXT NOT NULL, at TEXT NOT NULL)')
    })
  }

  post (text) {
    this.ctx.storage.sql.exec('INSERT INTO messages (text, at) VALUES (?, ?)', text, new Date().toISOString())
    const { count } = this.ctx.storage.sql.exec('SELECT count(*) AS count FROM messages').one()
    return { count, ...location(this.ctx, this.activation) }
  }

  list () {
    const messages = this.ctx.storage.sql.exec('SELECT id, text, at FROM messages ORDER BY id').toArray()
    return { messages, ...location(this.ctx, this.activation) }
  }
}

export class Alarmed extends DurableObject {
  async schedule (delay) {
    await this.ctx.storage.setAlarm(Date.now() + delay)
    return { alarm: await this.ctx.storage.getAlarm(), ...location(this.ctx) }
  }

  async status () {
    return { runs: this.ctx.storage.kv.get('runs') ?? [], alarm: await this.ctx.storage.getAlarm(), ...location(this.ctx) }
  }

  alarm ({ retryCount }) {
    const runs = this.ctx.storage.kv.get('runs') ?? []
    runs.push({ member, thread: threadId, retryCount, at: new Date().toISOString() })
    this.ctx.storage.kv.put('runs', runs)
  }
}

// A chat room on WebSockets, with the Hibernation API: when nobody writes for the idle timeout (60 s), the object is
// evicted while its users stay connected, and the next message activates it again. The activation number shows it.
export class Chat extends DurableObject {
  constructor (ctx, env) {
    super(ctx, env)

    this.activations = (ctx.storage.kv.get('activations') ?? 0) + 1
    ctx.storage.kv.put('activations', this.activations)

    // Keepalive pings are answered without activating the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  // The Worker of the pod which received the connection passes its name in "via"
  fetch (request) {
    const url = new URL(request.url)
    const user = (url.searchParams.get('user') || 'anonymous').slice(0, 40)
    const via = url.searchParams.get('via') ?? 'unknown'
    const [client, server] = Object.values(new WebSocketPair())

    this.ctx.acceptWebSocket(server, [`user:${user}`])
    server.serializeAttachment({ user, via })
    this.#broadcast({ type: 'join', user, via })

    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage (ws, message) {
    const { user, via } = ws.deserializeAttachment()
    this.#broadcast({ type: 'message', user, via, text: String(message).slice(0, 1000) })
  }

  webSocketClose (ws, code, reason) {
    const { user, via } = ws.deserializeAttachment()
    ws.close(code, reason)
    this.#broadcast({ type: 'leave', user, via }, ws)
  }

  status () {
    const users = this.ctx.getWebSockets().map(ws => ws.deserializeAttachment())
    return { users, activations: this.activations, ...location(this.ctx) }
  }

  #broadcast (event, except) {
    const payload = JSON.stringify({ ...event, at: new Date().toISOString(), room: { member, thread: threadId, activation: this.activations } })

    for (const socket of this.ctx.getWebSockets()) {
      if (socket === except) continue

      try {
        socket.send(payload)
      } catch {
        // Closing already
      }
    }
  }
}

// What the consumer of the jobs queue did with each delivery, kept in one object for the dashboard
export class JobLog extends DurableObject {
  constructor (ctx, env) {
    super(ctx, env)

    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS deliveries (
        id INTEGER PRIMARY KEY, message TEXT NOT NULL, job INTEGER NOT NULL, attempt INTEGER NOT NULL,
        outcome TEXT NOT NULL, member TEXT NOT NULL, thread INTEGER NOT NULL, at TEXT NOT NULL)`)
    })
  }

  sent (count) {
    this.ctx.storage.kv.put('sent', (this.ctx.storage.kv.get('sent') ?? 0) + count)
  }

  record ({ message, job, attempt, outcome, member, thread }) {
    this.ctx.storage.sql.exec(
      'INSERT INTO deliveries (message, job, attempt, outcome, member, thread, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      message, job, attempt, outcome, member, thread, new Date().toISOString()
    )
  }

  list () {
    const sql = this.ctx.storage.sql
    const count = query => sql.exec(query).one().count
    const done = count("SELECT count(DISTINCT message) AS count FROM deliveries WHERE outcome = 'done'")

    return {
      summary: {
        sent: this.ctx.storage.kv.get('sent') ?? 0,
        done,
        // At least once: a batch interrupted by a failover is delivered again
        duplicates: count("SELECT count(*) AS count FROM deliveries WHERE outcome = 'done'") - done,
        retries: count("SELECT count(*) AS count FROM deliveries WHERE outcome = 'retry'"),
        dead: count("SELECT count(DISTINCT message) AS count FROM deliveries WHERE outcome = 'dead'")
      },
      byMember: sql.exec("SELECT member, count(*) AS count FROM deliveries WHERE outcome = 'done' GROUP BY member ORDER BY member").toArray(),
      deliveries: sql.exec('SELECT job, attempt, outcome, member, thread, at FROM deliveries ORDER BY id DESC LIMIT 50').toArray(),
      ...location(this.ctx)
    }
  }

  clear () {
    this.ctx.storage.sql.exec('DELETE FROM deliveries')
    this.ctx.storage.kv.delete('sent')
    return this.list()
  }
}

const routes = {
  'GET /': 'this dashboard (HTML), or the list of routes (JSON)',
  'GET /info': 'the pod and thread answering',
  'GET /members': 'the members of the application, from Valkey',
  'GET /objects': 'the placed objects and their owners, from Valkey: the most recent 200 of each class, with the total',
  'GET /counter/:name/increment?by=1': 'increments a Counter object (key-value storage)',
  'GET /counter/:name/read': 'reads a Counter object',
  'GET /room/:name/post?text=hello': 'appends a message to a Room object (SQL storage)',
  'GET /room/:name/list': 'lists the messages of a Room object',
  'GET /alarm/:name/schedule?delay=5000': 'schedules the alarm of an Alarmed object',
  'GET /alarm/:name/status': 'shows when the alarm ran, and on which pod',
  'GET /agent/:name/submit?text=hello&requestId=r1&wait=10000': 'submits an input to a pi-durable agent (AgentSession object); the same requestId returns the same submission',
  'GET /agent/:name/transcript': 'the transcript of the agent conversation',
  'GET /agent/:name/state': 'what the agent harness waits for, and the stored alarm',
  'GET /agent/:name/script?responses=a,b,hang,tool:alpha,remind:30:text': 'scripts the answers of the faux model',
  'GET /agent/:name/task?id=...': 'the state of a task',
  'GET /coder/:name/submit?prompt=hello&operationId=o1&crashAfter=increment_counter&wait=10000': 'submits a prompt to the Codex harness (Coder object); the same operationId returns the same operation; crashAfter aborts the object after that tool ran, for the recovery tests',
  'GET /coder/:name/wait?id=o1&timeout=10000': 'waits for an operation to complete',
  'GET /coder/:name/operation?id=o1': 'an operation with its kernel checkpoint',
  'GET /coder/:name/operations': 'the operations of the session',
  'GET /coder/:name/events?id=o1&from=0': 'the durable events of an operation, from Streams',
  'GET /coder/:name/transcript': 'the transcript of the session, from Sessions',
  'GET /coder/:name/file?path=/codex/result.txt': 'a file of the Workspace',
  'GET /coder/:name/script?responses=write:/codex/result.txt:hello,read:/codex/result.txt,Done': 'scripts the model: write:<path>:<text>, read:<path>, count:<counter>, hang, or an answer',
  'GET /coder/:name/state': 'the model, the lifecycle status, the alarm and the tools',
  'GET /coder/:name/inspect?id=o1': 'the Tasks run, its steps and the failure injection of an operation',
  'GET /coder/:name/restart': 'aborts the object, which the next call activates again from its storage',
  'GET /coder/:name/clear': 'empties the storage of the object: the session starts over',
  'GET /agents/coder/:name': 'WebSocket: the protocol of the Codex harness (snapshot, submit, subscribe, operation, message, restart)',
  'GET /chat/:name/connect?user=alice': 'WebSocket: joins a Chat room (Hibernation API)',
  'GET /chat/:name/status': 'the users connected to a Chat room, and how many times the object was activated',
  'GET /jobs/send?count=20&fail=0&work=500': 'sends jobs to the jobs queue; the first "fail" jobs always fail and end in the dead letter queue',
  'GET /jobs/log': 'what the consumer did with each delivery',
  'GET /jobs/clear': 'clears the job log'
}

function json (payload, status = 200) {
  return Response.json(payload, { status, headers: { 'x-served-by-pod': member } })
}

// HTTP basic authentication, on when PLT_DEMO_USERNAME and PLT_DEMO_PASSWORD are both set: every request needs them,
// the dashboard, the API and the WebSockets, which the browsers open with the credentials the page was loaded with.
// Off otherwise: the image sets neither, so the demo asks for nothing locally or on a local cluster.
const credentials = process.env.PLT_DEMO_USERNAME && process.env.PLT_DEMO_PASSWORD
  ? digest(`${process.env.PLT_DEMO_USERNAME}:${process.env.PLT_DEMO_PASSWORD}`)
  : null

function digest (value) {
  return createHash('sha256').update(value).digest()
}

// Compared by their digests, which have the same length, in constant time
function authorized (request) {
  if (credentials === null) {
    return true
  }

  const [scheme, encoded] = (request.headers.get('authorization') ?? '').split(' ')

  if (scheme?.toLowerCase() !== 'basic' || !encoded) {
    return false
  }

  return timingSafeEqual(digest(Buffer.from(encoded, 'base64').toString('utf8')), credentials)
}

// Calls go to the lavoratore-demo application of this pod, which forwards them to the pod owning each object
export default {
  async fetch (request, env) {
    if (!authorized(request)) {
      return new Response('Authentication required', {
        status: 401,
        headers: { 'www-authenticate': 'Basic realm="lavoratore-demo", charset="UTF-8"', 'x-served-by-pod': member }
      })
    }

    const url = new URL(request.url)
    const [, kind, name, action] = url.pathname.split('/')

    try {
      // The WebSocket protocol of the Codex harness: /agents/coder/<name>, routed by the Agents SDK to the CODER binding
      if (kind === 'agents') {
        return (await routeAgentRequest(request, env)) ?? json({ error: 'Not Found' }, 404)
      }

      // The jobs routes have no object name: /jobs/<action>
      switch (kind === 'jobs' ? `jobs/${name ?? ''}` : `${kind}/${action ?? ''}`) {
        case '/':
          if (request.headers.get('accept')?.includes('text/html')) {
            return new Response(dashboard, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-served-by-pod': member } })
          }

          return json({ member, routes })
        case 'favicon.svg/':
          return new Response(favicon, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' } })
        case 'info/':
          return json({ member, thread: threadId, agentProvider: process.env.PLT_AGENT_PROVIDER ?? 'faux', coderProvider })
        case 'members/':
          return json({ member, members: await listMembers() })
        case 'objects/':
          return json({ member, ...await listObjects(namespaces) })
        case 'counter/increment':
          return json(await env.COUNTER.getByName(name).increment(Number(url.searchParams.get('by') ?? 1)))
        case 'counter/read':
          return json(await env.COUNTER.getByName(name).read())
        case 'room/post':
          return json(await env.ROOM.getByName(name).post(url.searchParams.get('text') ?? 'hello'))
        case 'room/list':
          return json(await env.ROOM.getByName(name).list())
        case 'alarm/schedule':
          return json(await env.ALARM.getByName(name).schedule(Number(url.searchParams.get('delay') ?? 5000)))
        case 'alarm/status':
          return json(await env.ALARM.getByName(name).status())
        case 'agent/submit':
          return json(await env.SESSIONS.getByName(name).submit(
            url.searchParams.get('text') ?? 'hello',
            url.searchParams.get('requestId') ?? crypto.randomUUID(),
            Number(url.searchParams.get('wait') ?? 0)
          ))
        case 'agent/transcript':
          return json(await env.SESSIONS.getByName(name).transcript())
        case 'agent/state':
          return json(await env.SESSIONS.getByName(name).state())
        case 'agent/script':
          return json(await env.SESSIONS.getByName(name).script((url.searchParams.get('responses') ?? '').split(',').filter(Boolean)))
        case 'agent/task':
          return json(await env.SESSIONS.getByName(name).task(url.searchParams.get('id')))
        case 'coder/submit': {
          const coder = env.CODER.getByName(name)
          const receipt = await coder.submit(
            url.searchParams.get('prompt') ?? 'hello',
            url.searchParams.get('operationId') ?? crypto.randomUUID(),
            url.searchParams.get('crashAfter')
          )
          const wait = Number(url.searchParams.get('wait') ?? 0)
          return json(wait > 0 ? { ...receipt, ...await coder.wait(receipt.operationId, wait) } : receipt)
        }
        case 'coder/wait':
          return json(await env.CODER.getByName(name).wait(url.searchParams.get('id'), Number(url.searchParams.get('timeout') ?? 10000)))
        case 'coder/operation':
          return json(await env.CODER.getByName(name).operation(url.searchParams.get('id')))
        case 'coder/operations':
          return json(await env.CODER.getByName(name).operations())
        case 'coder/events':
          return json(await env.CODER.getByName(name).events(url.searchParams.get('id'), Number(url.searchParams.get('from') ?? 0)))
        case 'coder/transcript':
          return json(await env.CODER.getByName(name).transcript())
        case 'coder/file':
          return json(await env.CODER.getByName(name).file(url.searchParams.get('path') ?? undefined))
        case 'coder/script':
          return json(await env.CODER.getByName(name).script((url.searchParams.get('responses') ?? '').split(',').filter(Boolean)))
        case 'coder/state':
          return json(await env.CODER.getByName(name).state())
        case 'coder/inspect':
          return json(await env.CODER.getByName(name).inspect(url.searchParams.get('id')))
        case 'coder/restart':
          return json(await env.CODER.getByName(name).restart())
        case 'coder/clear':
          return json(await env.CODER.getByName(name).clear())
        case 'chat/connect': {
          if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Expected a WebSocket upgrade' }, 426)

          const target = new URL(request.url)
          target.searchParams.set('via', member)
          return env.CHAT.getByName(name).fetch(new Request(target, { headers: request.headers }))
        }
        case 'chat/status':
          return json(await env.CHAT.getByName(name).status())
        case 'jobs/send': {
          const count = Math.min(Math.max(Number(url.searchParams.get('count') ?? 20), 1), 100)
          const fail = Number(url.searchParams.get('fail') ?? 0)
          const work = Math.min(Number(url.searchParams.get('work') ?? 500), 10000)
          const first = Date.now() % 100000

          await env.JOB_LOG.getByName('jobs').sent(count)
          await env.JOBS.sendBatch(Array.from({ length: count }, (_, i) => ({ body: { job: first + i, fail: i < fail, work } })))
          return json({ sent: count, failing: Math.min(fail, count), member, thread: threadId })
        }
        case 'jobs/log':
          return json(await env.JOB_LOG.getByName('jobs').list())
        case 'jobs/clear':
          return json(await env.JOB_LOG.getByName('jobs').clear())
        default:
          return json({ error: 'Not Found' }, 404)
      }
    } catch (err) {
      return json({ code: err.code, message: err.message, receivedBy: member }, 503)
    }
  },

  // The consumer of the jobs queue and of its dead letter queue. It runs on the thread owning the queue object.
  // Each delivery is logged before its decision: when logging fails the message is retried, so none is lost.
  async queue (batch, env) {
    const log = env.JOB_LOG.getByName('jobs')

    for (const message of batch.messages) {
      const { job, fail, work } = message.body
      const entry = { message: message.id, job, attempt: message.attempts, member, thread: threadId }

      if (batch.queue === 'jobs-dlq') {
        await log.record({ ...entry, outcome: 'dead' })
        message.ack()
        continue
      }

      await sleep(work)

      if (fail) {
        await log.record({ ...entry, outcome: 'retry' })
        message.retry()
      } else {
        await log.record({ ...entry, outcome: 'done' })
        message.ack()
      }
    }
  }
}
