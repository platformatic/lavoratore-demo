import { namespaceKeyId } from '@platformatic/lavoratore/lib/durable/ids.js'
import { DurableObject } from 'cloudflare:workers'
import { readFileSync } from 'node:fs'
import { threadId } from 'node:worker_threads'
import { listMembers, listObjects } from './registry.js'

// The Watt instance (the pod) running this code
const member = process.env.PLT_INSTANCE_ID ?? 'local'

// The dashboard, served at /
const dashboard = readFileSync(new URL('./dashboard.html', import.meta.url), 'utf8')

// Namespace key of each class, to name the objects listed from Valkey
const namespaces = new Map(['Counter', 'Room', 'Alarmed'].map(className => [namespaceKeyId('objects', className), className]))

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
  'GET /alarm/:name/status': 'shows when the alarm ran, and on which pod'
}

function json (payload, status = 200) {
  return Response.json(payload, { status, headers: { 'x-served-by-pod': member } })
}

// Calls go to the objects application of this pod, which forwards them to the pod owning each object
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
        case 'info/':
          return json({ member, thread: threadId })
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
        default:
          return json({ error: 'Not Found' }, 404)
      }
    } catch (err) {
      return json({ code: err.code, message: err.message, receivedBy: member }, 503)
    }
  }
}
