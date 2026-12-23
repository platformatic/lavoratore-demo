# Proposal: a pi-durable agent on lavoratore Durable Objects

Status: implemented on 2026-11-03 as described below, verified locally (see the Tests section of the README, tests
8 to 10). The spike found no incompatibility: pi-durable 1.5.0 runs on lavoratore's Durable Objects unchanged.

## Goal

Add a test to the demo where an AI agent runs inside a Durable Object, using
[`@earendil-works/pi-durable`](https://github.com/earendil-works/pi/tree/main/packages/durable), the durable agent
harness of Pi. pi-durable commits every model turn, tool call and task checkpoint to storage before showing it, and
has first-class support for Cloudflare Durable Objects: its storage adapter runs on `ctx.storage.sql`, and its
scheduler lets the host wake it with the object's alarm. Running it unchanged on lavoratore is a strong
compatibility test of the Durable Objects implementation, and a demo of what placement, replication and failover
mean for a long-running agent: a conversation that survives the death of its pod mid-turn.

## What pi-durable needs from the Durable Object

From the Cloudflare adapter in `@earendil-works/chord/sqlite/cloudflare` and the test worker in
`packages/durable/test-workers/worker.ts`:

| pi-durable uses | lavoratore | Notes |
| --- | --- | --- |
| `ctx.storage.sql.exec(sql, ...params)` with a cursor: `next()`, `toArray()`, `rowsWritten` | yes | `lib/durable/sql.js` implements the iterator protocol |
| `ctx.storage.transaction(async fn)` | yes | commits on resolve, rolls back on reject |
| `ctx.storage.kv.get()` and `put()` | yes | used by the test worker for its script and clock offset |
| `getAlarm()`, `setAlarm()`, `deleteAlarm()` and the `alarm()` handler | yes | delivered by caposquadra, survive failover |
| `blockConcurrencyWhile()` in the constructor | yes | |
| `ctx.abort()` on a failed alarm write | yes | resets the instance |
| `SELECT changes()` after a write | yes | plain SQLite |
| Node.js 22.19 or newer | yes | the image runs Node 26 |

The storage limits lavoratore enforces are Cloudflare's, and pi-durable's own test suite runs under them. Nothing in
the list needs a change in lavoratore. Two things to verify early, since they are platform detection rather than
API: pi-durable's default `setTimer` "declines the timers that only free memory in Workers", and the
`@silvia-odwyer/photon` WASM dependency must load on Node; with `onWake` the harness arms no timers anyway.

## Design

A new Durable Object class in the demo application, next to `Counter`, `Room` and `Alarmed`:

```js
// services/lavoratore-demo/src/agent.js
export class AgentSession extends DurableObject {
  constructor (ctx, env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      // fallback alarm, then Harness.open(openDurableObjectSqliteStorage(ctx.storage), { models, registry, onWake })
      // arm the alarm from harness.wake(), then harness.resume()
    })
  }

  alarm () { /* re-arm, harness.resume() */ }
  submit (text, requestId) { /* arm, root.submit({ type: 'input', content: text, requestId }) */ }
  transcript () { /* the entries of the root conversation */ }
  state () { /* harness.wake(), the stored alarm, pi.live */ }
  remind (delay) { /* the Reminder task of the test worker: sleepUntil + alarm wake */ }
}
```

Bound as `SESSIONS`, and declared in the `exports` of `wrangler.jsonc` as `"AgentSession": { "type": "durable-object", "storage": "sqlite" }`.

- **Model**: the `faux` provider of pi-ai by default, with scripted responses kept in the object's key-value
  storage as the test worker does. No API key, deterministic, free, and it can `hang` on purpose to simulate a model
  request in flight when the pod dies. A real provider (Anthropic through `ANTHROPIC_API_KEY`, or any other pi-ai
  provider) is selected with `PLT_AGENT_PROVIDER` and `PLT_AGENT_MODEL` for a live demo.
- **One tool**, `increment_counter`, which calls `env.COUNTER.getByName(name).increment()`. A tool call then becomes
  a Durable Object call to another object, usually on another pod: the agent's tool result and the counter's value
  are both durable, on two objects, on two pods.
- **A task**, the `Reminder` from the test worker, to show `sleepUntil` backed by the object's alarm: the task sleeps
  in storage, the object is evicted, the alarm wakes it on whichever pod owns it then.
- **HTTP API** in the Worker, same style as the existing routes:

  | Route | What it does |
  | --- | --- |
  | `GET /agent/:name/submit?text=...&requestId=...` | Submits an input; the same `requestId` returns the same submission |
  | `GET /agent/:name/transcript` | The entries of the conversation, with the pod and activation |
  | `GET /agent/:name/state` | Busy or idle, the earliest sleep, the stored alarm |
  | `GET /agent/:name/script?responses=a,b,hang` | Sets the scripted answers of the faux model |
  | `GET /agent/:name/remind?delay=5000` | Starts a Reminder task |

- **Dashboard**: an "Agent" panel with a text box, the transcript, the state line and the owner pod, polled like the
  rest.
- **Dependencies** added to `package.json`: `@earendil-works/pi-durable`, `@earendil-works/pi-ai`,
  `@earendil-works/chord`, pinned to the same version (1.5.0 today; the API is declared experimental).

## New tests for the README

8. **Agent conversation**: submit two inputs, read the transcript; evict the object (idle timeout) and read it again
   from another pod: same transcript, restored from Postgres.
9. **Agent failover mid-turn**: script the model to `hang`, submit, confirm the run is busy, delete the owner pod.
   After the member TTL the next `transcript` call activates the object elsewhere: pi-durable counts the interrupted
   request as a failed attempt, retries with the next scripted answer, and the run completes with the retry recorded
   in the transcript. This is the test that shows what replication buys for an agent.
10. **Agent wake-up**: `remind` with a delay longer than the idle timeout, so the object is evicted while the task
    sleeps; the alarm fires on the owner, the task completes, `getAlarm()` is null afterwards. Kill the owner during
    the sleep to show the alarm moving with the object.
11. **Idempotent submit**: the same `requestId` twice, across a pod loss, returns one submission.

## Plan

1. Spike in the demo application on a local member with the faux provider: `Harness.open` on `ctx.storage`, one submit,
   one transcript. Confirms the adapter and the WASM dependency load on Node 24. Half a day, this is where any
   incompatibility shows.
2. Add the tool, the Reminder task, the routes and the scripted model. Run tests 8 to 11 locally with two members.
3. Dashboard panel and README section.
4. Deploy with the usual command, run the four tests on the cluster.
5. Optional: the real provider behind an env variable, for a live demo.

## Open points

- Where the API key lives for a real provider: a Kubernetes secret mapped to the pod env is enough for the demo, and
  desk's `--envfile` passes it.
- pi-durable is experimental and its API changes between releases: pin exact versions.
- Lavoratore's output gate makes every pi-durable commit wait for the Postgres acknowledgement. Expected cost is a
  few milliseconds per commit; worth measuring in step 1 with the transcript of a tool-using run.
- The `AgentSession` keeps a Harness open per active object. With `idleTimeout` at 60 seconds and the faux model,
  memory is not a concern; with many real conversations the eviction policy becomes part of the design.
