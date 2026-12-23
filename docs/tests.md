# Tests

Each test shows one property of Durable Objects placed with the coordinator. Every one can be run from the
dashboard at `https://lavoratore-demo.plt/` or with `curl`; the dashboard logs, for every call, the pod which
received it ("Received by") and the pod which ran the object ("Ran on").
The [walkthrough](../DEMO.md) runs the same scenarios from the dashboard, step by step.

```sh
BASE='https://lavoratore-demo.plt'
```

The `kubectl` commands use your current context: check that `kubectl config current-context` prints
`k3d-plt-lavoratore-demo` first. If the demo was deployed with [credentials](reference.md#access), add `-u <user>:<password>` to
the `curl` commands.

## 1. Single owner

One instance of each object, wherever the request lands.

- **Dashboard**: click **Burst x10** on the `alpha` counter.
- **curl**:
  ```sh
  for i in 1 2 3 4 5; do curl -sk -D - $BASE/counter/alpha/increment | grep -E 'x-served-by-pod|"member"'; done
  ```
- **Expected**: "Received by" varies with the gateway load balancing, "Ran on" is always the same pod and thread,
  and the values are consecutive, since the object serializes its calls. Calls received by the owner pod itself
  are not forwarded.

## 2. Placement

New objects go to the least loaded member, and the rebalancer spreads them.

- **Dashboard**: click **Create 6 counters**. The member cards show the owned objects and the load.
- **curl**:
  ```sh
  for n in a b c d e f; do curl -sk $BASE/counter/$n/increment | jq -r '"\(.name) -> \(.member)"'; done
  kubectl exec -n default valkey-0 -- valkey-cli -a default --scan --pattern 'lavoratore-demo:lavoratore-demo:destination:*'
  ```
- **Expected**: each counter has a `destination` key in Valkey holding its owner. Counters created in a burst
  often land on the same member, the least loaded one when they were created: the load is the number of active
  and hibernated objects of the member, which `lavoratore-caposquadra` reads from the metrics and refreshes with
  its heartbeat. The rebalancer then spreads the objects of each class over the members, in rounds every 30
  seconds.

## 3. Durable storage

Key-value and SQL storage, per object, transactional.

- **Dashboard**: **Post** a few messages to the `lobby` room, then **List**. **Read** a counter after incrementing it.
- **curl**:
  ```sh
  curl -sk "$BASE/room/lobby/post?text=hello" | jq .count
  curl -sk $BASE/room/lobby/list | jq .messages
  ```
- **Expected**: the room keeps its messages in its own SQLite database, with the same `sql.exec` API as on
  Cloudflare. The storage is replicated to Postgres: `plt_ltx_files` in the `postgres` database has one prefix per
  object.
  ```sh
  kubectl exec -n default postgres-0 -- psql -U postgres -c 'SELECT DISTINCT prefix FROM plt_ltx_files'
  ```

## 4. Alarms

Alarms run on the owner, even when scheduled from another pod, and survive eviction.

- **Dashboard**: **Schedule** the `clock` alarm, wait a few seconds, click **Status**.
- **curl**:
  ```sh
  curl -sk "$BASE/alarm/clock/schedule?delay=3000" | jq .member
  sleep 4; curl -sk $BASE/alarm/clock/status | jq .runs
  ```
- **Expected**: one more run, on the pod owning `clock`, delivered by `lavoratore-caposquadra` from the alarm
  index in Valkey. Earlier runs are still listed after the object moves, since they are stored in the object.

## 5. Failover

The objects of a dead pod move to another pod, with their data.

- **Dashboard**: note the owner of `alpha` in the Objects table, delete that pod, click **Read**.
- **curl**:
  ```sh
  OWNER=$(curl -sk $BASE/counter/alpha/read | jq -r .member)
  kubectl -n platformatic delete pod $OWNER
  sleep 5; curl -sk $BASE/counter/alpha/increment | jq '{value, member}'
  ```
- **Expected**: the counter continues from its last value on another pod, restored from the Postgres replica,
  within seconds: a stopping pod moves its objects to the other members before it exits
  (`placement.drainOnStop`), so the calls do not wait for its member record to expire (`placement.ttl`, 15
  seconds). The dead pod stays in the members list, greyed out and marked removed, until the set is cleaned.

## 6. Scaling

Members join and receive objects, the new ones and some of the existing ones.

- **Dashboard**: scale from ICC at `https://icc.plt`, or scale the workload of the newest version:
  ```sh
  DEPLOY=$(kubectl -n platformatic get deploy -l app.kubernetes.io/name=lavoratore-demo \
    --sort-by=.metadata.creationTimestamp -o jsonpath='{.items[-1:].metadata.name}')
  kubectl -n platformatic scale deploy/$DEPLOY --replicas=5
  ```
  then click **Create 6 counters** again.
- **Expected**: the new pods appear as alive members within a few seconds, and within a minute or two the
  rebalancer moves some of the existing objects to them, a few per round. New objects keep going to the least
  loaded member, by its objects in memory, which is not always a new pod. Scaling down behaves like the failover
  test for the objects of the removed pods.

## 7. New version

A new version receives every object once, without losing data.

- Edit the Worker, or not, then deploy again with the same `desk deploy` command: it creates a new version.
  ```sh
  curl -sk $BASE/counter/alpha/read | jq '{value, member}'    # before, and again a minute after the deploy
  ```
- **Expected**: ICC promotes the pods of the new version and drains the previous one: the counters and rooms
  read the same values, from the pods of the new version. The Deployments tab of the Durable Objects page of ICC
  shows the new version `ACTIVE` with the next generation and the previous one `DRAINING`, then `DRAINED` with the
  number of objects moved; the previous version is expired later. WebSockets to the objects which move are closed
  with code 1012, and the clients reconnect.

## 8. Agent conversation

A pi-durable agent whose transcript lives in the object, and moves with it.

- **Dashboard**: in the Agent panel, **Submit** a message. Without a script the faux model echoes it. Set the script
  `tool:alpha,Done incrementing` and submit again: the transcript shows the tool call, the result from the
  `alpha` counter (with the pod it ran on) and the answer.
- **curl**:
  ```sh
  curl -sk "$BASE/agent/bob/submit?text=hello&requestId=r1&wait=10000" | jq .answer
  curl -sk "$BASE/agent/bob/script?responses=tool:alpha,Done" >/dev/null
  curl -sk "$BASE/agent/bob/submit?text=increment+alpha&requestId=r2&wait=15000" | jq .answer
  curl -sk $BASE/agent/bob/transcript | jq '.entries[] | "\(.kind): \(.text)"'
  ```
- **Expected**: `pi.user`, `pi.assistant` with the tool call, `pi.tool-result` naming the pod of the counter, and the
  answer. Wait past the idle timeout, or delete the owner pod: the transcript reads the same from another pod.

## 9. Agent failover mid-turn

A model request in flight when the pod dies is retried on the pod that takes the object over.

- **Dashboard**: set the script `hang,Recovered`, submit; the state shows `running`. Delete the owner pod. After the
  member TTL the state shows the retry sleeping, the alarm fires, and the transcript ends with `Recovered`.
- **curl**:
  ```sh
  curl -sk "$BASE/agent/carol/script?responses=hang,Recovered" >/dev/null
  curl -sk "$BASE/agent/carol/submit?text=slow&requestId=c1" | jq .member
  kubectl -n platformatic delete pod <that member>
  sleep 60; curl -sk "$BASE/agent/carol/submit?text=slow&requestId=c1&wait=10000" | jq '{member, status, answer}'
  ```
- **Expected**: the resubmit with the same `requestId` returns the original submission, now `done` with
  `Recovered`, from a different pod. pi-durable counted the interrupted request as a failed attempt and retried it
  after its backoff, woken by the alarm; nothing was lost, since every commit was in Postgres.

## 10. Agent reminders

The agent schedules a reminder with its `remind_me` tool. The reminder is a pi-durable task sleeping in the object's
storage, woken by the object's alarm, so it arrives also after an eviction or the loss of the pod.

- **Dashboard**: click **Remind me** in the Agent panel, which asks the agent for a reminder in 90 seconds, or ask
  for one in your own words. The state line shows the sleep and the alarm. 90 seconds outlast the 60 seconds idle
  timeout, so the object is evicted meanwhile; delete the owner pod too, to see the reminder fire on another pod.
- **curl**:
  ```sh
  curl -sk "$BASE/agent/bob/script?responses=remind:90:check%20alpha,Scheduled,Got%20it" >/dev/null
  curl -sk "$BASE/agent/bob/submit?text=remind+me&requestId=r10&wait=15000" | jq .answer
  sleep 95; curl -sk $BASE/agent/bob/transcript | jq -r '.entries[-2:][] | "\(.kind): \(.text)"'
  curl -sk $BASE/agent/bob/state | jq .alarm   # null once nothing is pending
  ```
- **Expected**: the transcript ends with `Reminder (set ..., fired on <pod>): check alpha` and the answer to it,
  delivered once.

## 11. WebSockets and hibernation

A `Chat` room relays the messages of users connected to different pods, and hibernates while they are idle.

- **Dashboard**: open the page in two tabs and click **Connect** in the Chat panel of both. Each message shows the
  pod the user connected through and the pod running the room. Wait more than 60 seconds, then send a message: the
  activation number goes up by one. Then delete the pod owning the room: both tabs reconnect, to the room on its
  new pod.
- **Node.js** (22 or later has `WebSocket`):
  ```sh
  NODE_TLS_REJECT_UNAUTHORIZED=0 node -e "
    const ws = new WebSocket('wss://lavoratore-demo.plt/chat/lobby/connect?user=cli')
    ws.onmessage = ({ data }) => console.log(data)
    ws.onopen = () => { ws.send('hello'); setTimeout(() => ws.send('ping'), 500); setTimeout(() => ws.close(), 1500) }"
  curl -sk $BASE/chat/lobby/status | jq '{users, activations, member}'
  ```
- **Expected**: the `join` and the message come back with `via` and `room.member`, often two different pods, and
  `ping` is answered `pong` without activating the room. After 60 idle seconds the next message carries
  `activation` incremented.

## 12. Queues

The `jobs` queue lives in a Durable Object: its messages survive the loss of the pod consuming them.

- **Dashboard**: in the Jobs panel, send 40 jobs of 500 ms, then delete the pod shown in "Ran on" while they run.
  Send a few failing jobs to see them retried and moved to the dead letter queue.
- **curl**:
  ```sh
  curl -sk $BASE/jobs/clear >/dev/null
  curl -sk "$BASE/jobs/send?count=20&fail=2&work=200" | jq .
  sleep 15; curl -sk $BASE/jobs/log | jq '{summary, byMember}'
  ```
- **Expected**: 18 jobs `done`, the 2 failing jobs retried twice each and then `dead`. With a pod deleted mid-run,
  all the jobs are still done, on another pod for the rest; the batch in flight may be delivered again, counted as
  `duplicates`: delivery is at least once.

## 13. Coder turn and reactivation

The Codex harness of the Cloudflare Agents SDK, running on lavoratore: a prompt makes the model write a file in
the Workspace and read it back, through the wasm kernel.

- **Dashboard**: in the Coder panel, keep the script and click **Set answers**, then **Submit**. The turn appears
  as it runs, over the WebSocket: the reasoning of the first round, the `workspace_write` and `workspace_read`
  cards (open one for its arguments and result, read from the transcript), the answer, the model rounds and the
  kernel time; the file appears below. Wait past the 60 seconds idle timeout and submit again: the activation
  changes, the operations and the file are still there.
- **curl**:
  ```sh
  curl -sk "$BASE/coder/dev/script?responses=write:/codex/result.txt:hello%20from%20codex,read:/codex/result.txt,Done" >/dev/null
  curl -sk "$BASE/coder/dev/submit?prompt=write+hello+and+read+it+back&operationId=o1&wait=20000" | jq '{member, status, output, transitions}'
  curl -sk "$BASE/coder/dev/events?id=o1" | jq '[.events[].type]'
  curl -sk "$BASE/coder/dev/file" | jq .file
  ```
- **Expected**: `completed` with `Done` after 6 transitions, the events `turn_started`, `model_requested`,
  `tool_started`, `tool_completed` (twice), `assistant_delta`, `turn_completed`, and the file content. After the
  idle eviction, `operations` read through another pod comes from the same owner, from its local database:
  eviction releases the instance and the lease, the destination and the database stay with the owner.

## 14. Coder recovery from the replica

- **curl**: note the owner of `dev` in the Objects panel or in `member`, then:
  ```sh
  kubectl -n platformatic delete pod <owner of dev>
  sleep 30; curl -sk "$BASE/coder/dev/operations" | jq '{member, operations: [.operations[] | {operationId, status}]}'
  curl -sk "$BASE/coder/dev/file" | jq .file.content
  ```
- **Expected**: a different `member`, with the same operations and the same file: the step journal, the
  transcript, the events and the Workspace were restored from Postgres on a pod which never had them.

## 15. Coder failover mid-turn, interrupted round

- **curl**:
  ```sh
  curl -sk "$BASE/coder/dev/script?responses=count:alpha,hang,Recovered" >/dev/null
  curl -sk "$BASE/coder/dev/submit?prompt=count&operationId=o2" | jq .member
  sleep 3; curl -sk "$BASE/coder/dev/inspect?id=o2" | jq '[.steps[] | {step_name, state}]'
  curl -sk "$BASE/counter/alpha/read" | jq .value
  kubectl -n platformatic delete pod <that member>
  sleep 30; curl -sk "$BASE/coder/dev/wait?id=o2&timeout=30000" | jq '{member, status, output}'
  curl -sk "$BASE/counter/alpha/read" | jq .value
  ```
- **Expected**: before the deletion, the model step and the tool step are `completed` and the counter went up by
  one; the second model round hangs. After the deletion the operation completes with `Recovered` on another pod:
  `Tasks` replayed the settled steps without running the tool again, so the counter reads the same value as
  before the deletion, and reran the interrupted round. Nothing is lost, since every step was in Postgres.

## 16. Coder failover mid-turn, settled step

The window `Tasks` replay exists for: a step settled and journaled, and the object gone before the kernel consumed
it.

- **Dashboard**: set the script `count:beta,Counted beta`, click **Submit, crash after increment_counter**. The
  operation stays `running` for a poll, then completes; the `beta` counter is 1.
- **curl**:
  ```sh
  curl -sk "$BASE/coder/dev/script?responses=count:beta,Counted%20beta" >/dev/null
  curl -sk "$BASE/coder/dev/submit?prompt=count&operationId=o3&crashAfter=increment_counter&wait=10000" | jq .
  curl -sk "$BASE/coder/dev/inspect?id=o3" | jq '{phase: .operation.checkpoint.phase, steps: [.steps[] | {step_name, state, attempt}], crash}'
  curl -sk "$BASE/coder/dev/wait?id=o3&timeout=20000" | jq '{status, output}'
  curl -sk "$BASE/counter/beta/read" | jq .value
  ```
- **Expected**: the submit fails with `PLT_LAVORATORE_DO_ABORTED`, `crash injected after the effect tool:...`:
  the object aborted right after the tool step settled. `inspect` shows the operation still at
  `waiting_for_tool`, the tool step `completed` at attempt 1 with its result journaled, and the injection
  consumed. The `wait` activates the object again: the step replays its journaled result, the turn completes with
  `Counted beta`, the counter is 1. The guarantee is replay of settled steps and at least one run of interrupted
  effects, not exactly once.

## 17. Coder replay

- **curl**: with Node.js 22 or later, from any pod:
  ```sh
  node -e '
  const ws = new WebSocket(process.argv[1] + "/agents/coder/dev")
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); console.log(m.type, m.type === "events" ? m.events.map(e => e.type).join(" ") : ""); if (m.type === "snapshot") ws.send(JSON.stringify({ type: "subscribe", operationId: "o1", from: 0 })); if (m.type === "stream_end") ws.close() }
  ' "${BASE/https/wss}"
  ```
- **Expected**: `cf_agent_identity`, `snapshot`, then the whole event log of `o1` in order and `stream_end`: the
  harness's own WebSocket protocol, served by the SDK's `WebSockets` capability on hibernating sockets.

## 18. Coder idempotent submit

- **curl**: `submit` with `operationId=o1` again, before and after deleting the owner pod.
- **Expected**: `accepted: false` and the same operation; a different prompt with the same id is refused.

## 19. Coder restart and isolation

Cloudflare's example restarts the object from a timer with `ctx.abort()`, which throws after the reset: on lavoratore
the callback catches it, or the exception would stop the worker thread with every object on it.

- **curl**: `alpha` must be on the pod of `dev` (the `member` of `operations`) for the last check to mean
  something; if it is not, increment counters with other names until one lands there and use it instead.
  ```sh
  curl -sk "$BASE/counter/alpha/read" | jq '{member, thread, activation}'
  curl -sk "$BASE/coder/dev/restart" | jq .
  sleep 1; curl -sk "$BASE/coder/dev/operations" | jq '[.operations[].status]'
  curl -sk "$BASE/coder/dev/script?responses=hang,Recovered%20after%20restart" >/dev/null
  curl -sk "$BASE/coder/dev/submit?prompt=slow&operationId=o4&wait=20000" & sleep 2; curl -sk "$BASE/coder/dev/restart" >/dev/null; wait
  sleep 1; curl -sk "$BASE/coder/dev/wait?id=o4&timeout=30000" | jq '{status, output}'
  curl -sk "$BASE/counter/alpha/read" | jq '{member, thread, activation}'
  ```
- **Expected**: the operations are read back after the restart; the submit pending on the hanging round fails with
  `PLT_LAVORATORE_DO_ABORTED`, `restart requested from the demo`, then the operation completes with
  `Recovered after restart`; the counter on the same pod keeps its `thread` and `activation`: only the `Coder`
  was reset. `restart` answers before the object aborts, a moment later: a call sent at once can reach the
  instance being aborted and fail the same way, hence the `sleep 1`.
