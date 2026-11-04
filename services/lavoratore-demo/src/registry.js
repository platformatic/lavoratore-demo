// Read-only view of the coordinator state in Valkey, for the dashboard. The keys are written by
// @platformatic/coordinator and lavoratore under "<keyPrefix>:<application>:".
import { Redis } from 'iovalkey'

const prefix = `${process.env.PLT_DO_KEY_PREFIX ?? 'lavoratore-demo'}:lavoratore-demo`

let redis = null

function client () {
  redis ??= new Redis(process.env.PLT_DO_VALKEY_URL ?? 'redis://127.0.0.1:6379', { lazyConnect: true, maxRetriesPerRequest: 2 })
  return redis
}

// The members of the application: the ones with a record are alive, the others are dead and only left in the set
export async function listMembers () {
  const ids = await client().smembers(`${prefix}:members`)
  const members = []

  for (const memberId of ids.sort()) {
    const record = await client().hgetall(`${prefix}:member:${memberId}`)
    members.push({ memberId, alive: Object.keys(record).length > 0, address: record.address ?? null, load: Number(record.load ?? 0) })
  }

  return members
}

// The placed objects, with their owner. Object keys are "<application>/<namespace key>/<id>".
export async function listObjects (namespaces) {
  const pattern = `${prefix}:destination:*`
  const objects = []
  let cursor = '0'

  do {
    const [next, keys] = await client().scan(cursor, 'MATCH', pattern, 'COUNT', 200)
    cursor = next

    for (const key of keys) {
      const objectKey = key.slice(`${prefix}:destination:`.length)
      const [application, keyId, id] = objectKey.split('/')
      const owners = await client().smembers(key)
      objects.push({ id, application, className: namespaces.get(keyId) ?? keyId, owner: owners[0] ?? null })
    }
  } while (cursor !== '0')

  return objects.sort((a, b) => a.className.localeCompare(b.className) || a.id.localeCompare(b.id))
}
