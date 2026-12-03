// Read-only view of the coordinator state in Valkey, for the dashboard. The keys are written by
// @platformatic/coordinator and lavoratore under "<keyPrefix>:<application>:".
import { Redis } from 'iovalkey'

const prefix = `${process.env.PLT_DO_KEY_PREFIX ?? 'lavoratore-demo'}:lavoratore-demo`

let redis = null

function client () {
  redis ??= new Redis(process.env.PLT_DO_VALKEY_URL ?? 'redis://127.0.0.1:6379', { lazyConnect: true, maxRetriesPerRequest: 2 })
  return redis
}

// The version of a member, from its ID: a member is a pod, named "<workload>-<replica set>-<suffix>" by Kubernetes, and
// the workload is the version. null for an ID which is not a pod name, i.e. a member run locally.
export function versionOf (memberId) {
  const parts = memberId.split('-')
  return parts.length > 2 ? parts.slice(0, -2).join('-') : null
}

// The members of the application, which are never removed from the set, as { memberId, version, state, address,
// load }. A member with a record is alive. One without is dead when its version still has a live member, i.e. a pod
// which crashed or was removed by a scale down, and retired otherwise: its version was replaced, and all its pods are
// gone. The alive ones come first, then the dead, then the retired.
export async function listMembers () {
  const ids = await client().smembers(`${prefix}:members`)
  const members = []

  for (const memberId of ids.sort()) {
    const record = await client().hgetall(`${prefix}:member:${memberId}`)
    const alive = Object.keys(record).length > 0
    members.push({ memberId, version: versionOf(memberId), alive, address: record.address ?? null, load: Number(record.load ?? 0) })
  }

  const running = new Set(members.filter(member => member.alive).map(member => member.version))
  const order = { alive: 0, dead: 1, retired: 2 }

  for (const member of members) {
    member.state = member.alive ? 'alive' : member.version !== null && !running.has(member.version) ? 'retired' : 'dead'
  }

  return members.sort((a, b) => order[a.state] - order[b.state] || a.memberId.localeCompare(b.memberId))
}

// The placed objects, with their owner and their name. Object keys are "<application>/<namespace key>/<id>". The name
// is in the index of the objects Lavoratore keeps since 0.13, the hash "do:info:<object key>": null for an object
// reached by its ID only, or placed before the index.
export async function listObjects (namespaces) {
  const pattern = `${prefix}:destination:*`
  const objects = []
  let cursor = '0'

  do {
    const [next, keys] = await client().scan(cursor, 'MATCH', pattern, 'COUNT', 200)
    cursor = next

    if (keys.length === 0) {
      continue
    }

    // The owner and the name of all the objects of the page in one round trip: one call per object is seconds with
    // a few thousand objects
    const pipeline = client().pipeline()

    for (const key of keys) {
      pipeline.smembers(key)
      pipeline.hget(`${prefix}:do:info:${key.slice(`${prefix}:destination:`.length)}`, 'name')
    }

    const replies = await pipeline.exec()

    for (let i = 0; i < keys.length; i++) {
      const [ownersError, owners] = replies[i * 2]
      const [nameError, name] = replies[i * 2 + 1]

      if (ownersError || nameError) {
        throw ownersError ?? nameError
      }

      const [application, keyId, id] = keys[i].slice(`${prefix}:destination:`.length).split('/')
      objects.push({ id, application, className: namespaces.get(keyId) ?? keyId, name: name || null, owner: owners[0] ?? null })
    }
  } while (cursor !== '0')

  return objects.sort((a, b) => a.className.localeCompare(b.className) || a.id.localeCompare(b.id))
}
