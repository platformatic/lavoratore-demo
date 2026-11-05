import { DurableObject } from 'cloudflare:workers'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { threadId } from 'node:worker_threads'
import { AgentSession } from './agent.js'
import { listMembers, listObjects } from './registry.js'

export { AgentSession }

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

const namespaces = new Map(['Counter', 'Room', 'Alarmed', 'AgentSession'].map(className => [namespaceKeyId(application, className), className]))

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

const routes = {
  'GET /': 'this dashboard (HTML), or the list of routes (JSON)',
  'GET /info': 'the pod and thread answering',
  'GET /members': 'the members of the application, from Valkey',
  'GET /objects': 'the placed objects and their owners, from Valkey',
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
  'GET /agent/:name/task?id=...': 'the state of a task'
}

function json (payload, status = 200) {
  return Response.json(payload, { status, headers: { 'x-served-by-pod': member } })
}

// Calls go to the lavoratore-demo application of this pod, which forwards them to the pod owning each object
export default {
  async fetch (request, env) {
    const url = new URL(request.url)
    const [, kind, name, action] = url.pathname.split('/')

    try {
      switch (`${kind}/${action ?? ''}`) {
        case '/':
          if (request.headers.get('accept')?.includes('text/html')) {
            return new Response(dashboard, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-served-by-pod': member } })
          }

          return json({ member, routes })
        case 'favicon.svg/':
          return new Response(favicon, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' } })
        case 'info/':
          return json({ member, thread: threadId, agentProvider: process.env.PLT_AGENT_PROVIDER ?? 'faux' })
        case 'members/':
          return json({ member, members: await listMembers() })
        case 'objects/':
          return json({ member, objects: await listObjects(namespaces) })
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
        default:
          return json({ error: 'Not Found' }, 404)
      }
    } catch (err) {
      return json({ code: err.code, message: err.message, receivedBy: member }, 503)
    }
  }
}
