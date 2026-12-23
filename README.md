# lavoratore-demo

Run Cloudflare Durable Objects across Kubernetes pods with [Lavoratore](https://github.com/platformatic/lavoratore)
and Watt. Use [desk](https://github.com/platformatic/desk) to deploy the demo to a local cluster and ICC to
see which pod owns each object.

## Running on Kubernetes with desk

Follow the [step-by-step walkthrough](DEMO.md) to set up the cluster and try the demo. If you already have
a cluster, check the [prerequisites](#kubernetes-prerequisites) and [deploy the demo](#deploy).

You can also [run the demo locally](#running-locally) without Kubernetes or ICC.

One Watt application, `lavoratore-demo`, is deployed with N replicas. Every pod is a *member* of the application: it can
receive any request, and forwards calls to the pod owning each object over a Cap'n Web session on WebSocket.
Ownership is stored in Valkey by `@platformatic/coordinator`, and every object database is replicated to Postgres,
so when a pod dies its objects move to another pod with their data. ICC orders the versions of the application: a
new deploy is promoted, the previous one is drained, and its objects move to the new pods. The Durable Objects page
of ICC shows the classes, the versions with their pods, and the objects each pod holds.

```mermaid
flowchart TB
    Client([Browser or curl])
    GW["Envoy Gateway<br/>lavoratore-demo.plt"]

    subgraph PodA["pod A"]
        WA["lavoratore-demo workers<br/>fetch handler + Durable Object instances"]
        CA["lavoratore-caposquadra"]
        RA["lavoratore-replication"]
    end

    subgraph PodB["pod B, owner of alpha"]
        WB["lavoratore-demo workers"]
        CB["lavoratore-caposquadra"]
        RB["lavoratore-replication"]
    end

    PodC["pod C"]

    Valkey[("Valkey<br/>members, destinations,<br/>leases, fences, alarms")]
    PG[("Postgres<br/>SQLite replica per object")]

    Client --> GW
    GW -->|any pod| WA
    GW -.-> WB
    GW -.-> PodC
    WA -->|resolve owner| Valkey
    WA -->|"forward the call<br/>Cap'n Web over WebSocket :3043"| WB
    WB -->|lease and fence| Valkey
    CA -->|heartbeat, alarms| Valkey
    CB --> Valkey
    WB -->|commits| RB
    RB -->|stream transactions| PG
    RA --> PG
```

Each pod is a Watt instance with three applications:

| Application | Package | Role |
| --- | --- | --- |
| `lavoratore-demo` | `@platformatic/lavoratore` | The Worker: `Counter`, `Room`, `Alarmed`, `AgentSession`, `Chat`, `JobLog` and `Coder` Durable Objects, the `jobs` queue and its consumer, plus the HTTP API |
| `lavoratore-caposquadra` | `@platformatic/lavoratore-caposquadra` | Refreshes the member record, delivers alarms and rebalances the objects |
| `lavoratore-replication` | `@platformatic/lavoratore-replication` | Streams the object databases to Postgres |

## Layout

The repository is the Watt application deployed to every pod; desk takes its name from the folder.

```
lavoratore-demo/
├── Dockerfile
├── DEMO.md                     # the step-by-step walkthrough
├── .env.sample                 # variables for running locally
├── package.json                # lavoratore, caposquadra, replication, pi-durable, the Agents SDK, runtime; lint
├── watt.json                   # the Watt instance: the three applications below
├── desk/lavoratore-demo.yaml   # the desk profile of the local cluster
├── services/
│   ├── lavoratore-demo/        # the Worker
│   │   ├── watt.json           # Durable Objects placement, storage and replication
│   │   ├── wrangler.jsonc      # bindings, queues and exports
│   │   └── src/
│   │       ├── index.js        # the classes, the queue consumer and the HTTP API
│   │       ├── agent.js        # AgentSession: a pi-durable agent harness in a Durable Object
│   │       ├── coder/          # Coder: the Codex harness of the Cloudflare Agents SDK in a Durable Object
│   │       │   ├── index.js    # the object, its tools, the scripted model and the failure injection
│   │       │   └── vendor/     # the harness copied from cloudflare/agents, with its wasm kernel and licenses
│   │       ├── registry.js     # members and objects read from Valkey, for the dashboard
│   │       ├── dashboard.html
│   │       └── favicon.svg
│   ├── caposquadra/
│   └── replication/
└── docs/                       # design notes
```

`AgentSession` runs an AI agent inside a Durable Object with
[`@earendil-works/pi-durable`](https://github.com/earendil-works/pi/tree/main/packages/durable): every model turn, tool
call and task checkpoint is committed to the object's storage before it is shown, and the object's alarm wakes the
harness after an eviction, exactly as on Cloudflare. By default the model is pi's `faux` provider, with answers you
script, so the demo needs no API key; set `PLT_AGENT_PROVIDER` to a pi-ai provider (`anthropic`, `openai`,
`vercel-ai-gateway`, ...) and the provider's key for a real model (see [Using a real model](#using-a-real-model)). The
agent has two tools: `increment_counter`, which calls a `Counter` object, usually on another pod, and `remind_me`,
which schedules a durable reminder that comes back to the conversation as a new message. See
[docs/pi-durable-agent.md](docs/pi-durable-agent.md).

`Coder` runs the [Codex harness](https://github.com/cloudflare/agents/tree/main/examples/next/harnesses/codex) of the
Cloudflare Agents SDK inside a Durable Object, without pi: the turn loop is a wasm kernel derived from Codex, and
everything with state lives in the object through the SDK's capabilities, the step journal in `Tasks`, the
transcript in `Sessions`, the events in `Streams`, the files in a `Workspace`, all in the object's SQLite database.
The harness is copied from Cloudflare's example (`src/coder/vendor/`, see its `VENDOR.md` for the commit and the
changes) and runs on lavoratore unchanged but for two hooks. By default the model is scripted, so the demo needs no
API key; set `PLT_CODER_PROVIDER` to `openai`, `anthropic` or `gateway` for a real model (see
[Using a real model](#using-a-real-model)). Besides the kernel's `workspace_write` and `workspace_read`, the harness
has the `increment_counter` tool, which calls a `Counter` object: its value counts how many times the tool really
ran, across restarts. The Coder panel of the dashboard is a live session over the harness's own WebSocket protocol
at `/agents/coder/<name>`, as the chat page of Cloudflare's example: the snapshot on connect, the events of every
operation replayed and tailed, the model's reasoning, the tool calls with their arguments and results from the
transcript, the kernel timing, and the recovery after a restart.

`Chat` is a chat room on WebSockets with the
[Hibernation API](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocket-hibernation-api):
users connect through any pod, and their messages travel to the pod owning the room. After the 60 seconds idle
timeout the room is evicted while the WebSockets stay open, and the next message activates it again.

The `jobs` [queue](https://developers.cloudflare.com/queues/) is stored by an internal Durable Object of
lavoratore, so it is placed, replicated and moved like the other objects; no broker is involved. Its consumer, the
`queue` handler of the Worker, runs on the pod owning the queue, and logs every delivery in the `JobLog` object.
Failing jobs are retried twice, then move to the `jobs-dlq` dead letter queue.

## Kubernetes prerequisites

- The [desk](https://github.com/platformatic/desk#setup) CLI. The cluster is created from the profile of this
  repository, `desk/lavoratore-demo.yaml`: the released images of ICC, Machinist and the Workflow service, with
  the demo login of ICC, so nothing has to be checked out or set in desk's `.env`.
- Docker, k3d, kubectl and Helm (`desk doctor`).
- `/etc/hosts` entries for `icc.plt` and `svcs.gw.plt` (see the desk README).

## Deploy

Add the demo hostname to `/etc/hosts`, next to the desk ones:

```
127.0.0.1 lavoratore-demo.plt
```

Then:

```sh
desk cluster up --profile desk/lavoratore-demo.yaml

desk deploy --profile desk/lavoratore-demo.yaml --dir . --hostname lavoratore-demo.plt \
  --min-replicas 3 --max-replicas 6
```

Run both from the repository root. `desk deploy` deploys to your current kube context: check that
`kubectl config current-context` prints `k3d-plt-lavoratore-demo` first.

The dashboard is at `https://lavoratore-demo.plt/` (self-signed certificate), and the application is listed in ICC
at `https://icc.plt`, where the **Demo Login** button logs you in. Without `--hostname` the application is served
at `https://svcs.gw.plt/lavoratore-demo/`.

The profile enables the skew protection of ICC, under which every deploy creates a new version with
its own workload, named after the image tag (`lavoratore-demo-<tag>`, or `lavoratore-demo-<version>` with
`--version`), and keeps the previous one running for a while. ICC orders the versions for the Durable Objects: it
promotes the pods of the version it activates, from then on the only ones receiving objects, and drains the
previous version, whose objects move to the new pods; the previous version is expired once it holds none. See
[A new version with ICC](DEMO.md#8-a-new-version-with-icc).

### Durable Object classes

The classes are declared in the `exports` map of `services/lavoratore-demo/wrangler.jsonc`, as on Cloudflare. A
deployment which changes it (a class added, renamed with `"state": "renamed"` or deleted with `"state": "deleted"`)
must be applied once to take effect: until then its pods serve none of the classes, and older deployments can never
undo its changes.

ICC applies the classes automatically when it promotes a version. When [running locally](#running-locally),
`npm run start:local` applies them before starting Watt.

For a Kubernetes cluster without ICC, run `wattpm lavoratore-demo:durable-objects:apply` once per deployment
before the rollout. This example runs a temporary pod using the image built by desk.

```sh
IMAGE=$(kubectl --context k3d-plt-lavoratore-demo -n platformatic get deploy -l app.kubernetes.io/name=lavoratore-demo \
  --sort-by=.metadata.creationTimestamp -o jsonpath='{.items[-1:].spec.template.spec.containers[0].image}')
kubectl --context k3d-plt-lavoratore-demo -n platformatic run do-apply --rm -i --restart=Never --image=$IMAGE \
  --env=PLT_INSTANCE_ID=do-apply --command -- npx wattpm lavoratore-demo:durable-objects:apply
```

Once ICC has ordered the deployments of an application, the command needs the generation of an approval
(`--approval`), so it is not a way around ICC. `durable-objects:status` instead of `apply` shows the classes and
what a configuration would change.

## Running locally

You'll need Node.js 24.15.0 or later and Docker.

### Terminal 1 - Start the demo

From the repository root, start Valkey and Postgres, install the dependencies and copy the local settings.

```sh
docker run -d --name valkey -p 127.0.0.1:6379:6379 valkey/valkey:8
docker run -d --name postgres -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5432:5432 postgres:16
npm install
cp .env.sample .env
```

Once Valkey and Postgres are ready, start the demo.

```sh
npm run start:local
```

This registers the [Durable Object classes](#durable-object-classes) before starting Watt. Use the same
command to restart the demo. If registration fails, Watt won't start.

Open the [dashboard](http://127.0.0.1:3042/) and try incrementing a counter. Leave this terminal running.

### Terminal 2 - Add a second instance (optional)

To see how two Watt instances share the same objects, open a second terminal in the same repository
and run the following command. The first instance already registered the classes, so the second
can use `npm start` with its own ports and local storage.

```sh
PLT_INSTANCE_ID=local-2 PORT=3052 PLT_DO_PORT=3053 PLT_METRICS_PORT=9091 PLT_DO_STORAGE_PATH=/tmp/do-2 npm start
```

Open the [second dashboard](http://127.0.0.1:3052/). Both dashboards show the same members and objects.
Either instance can receive a request and forward it to the owner.

## Dashboard

The page at `/` is static HTML served by the Worker. It polls the members and the placed objects from Valkey
every two seconds, and runs the actions below from the browser, showing for every call the pod which received it
and the pod and worker thread which ran the object. The Agent panel sends prompts to an `AgentSession` and shows
its transcript; while an answer is pending, the panel shows that it is waiting for the model. The Coder panel sends
prompts to a `Coder`, shows its operations, the kernel events of the latest one and the Workspace file, and has the
buttons of the recovery tests: a submit which crashes the object after its first `increment_counter` call, and a
restart. The Chat panel joins
a `Chat` room over a WebSocket, and the Jobs panel sends jobs to the queue and shows what its consumer did. Use the page while
you scale the deployment from ICC or `kubectl`, or kill the owner of an object, to watch the objects move.

## API

Every response carries the pod which received the request in the `x-served-by-pod` header, and the pod, thread
and activation running the object in the body.

| Route | What it does |
| --- | --- |
| `GET /` | The dashboard (HTML), or the list of routes (JSON) |
| `GET /info` | The pod and thread answering |
| `GET /members` | The members of the application, from Valkey, with their state: alive, removed (the pod is gone, its version still runs) or retired |
| `GET /objects` | The placed objects with their class and owner, from Valkey: the 200 most recently activated of each class, with the total and the count per member |
| `GET /counter/:name/increment?by=1` | Increments a `Counter` object (key-value storage) |
| `GET /counter/:name/read` | Reads it |
| `GET /room/:name/post?text=hello` | Appends a message to a `Room` object (SQL storage) |
| `GET /room/:name/list` | Lists its messages |
| `GET /alarm/:name/schedule?delay=5000` | Schedules the alarm of an `Alarmed` object |
| `GET /alarm/:name/status` | Shows when the alarm ran, and on which pod |
| `GET /agent/:name/submit?text=hello&requestId=r1&wait=10000` | Submits an input to an `AgentSession`; the same `requestId` returns the same submission; `wait` waits up to that many ms for the answer |
| `GET /agent/:name/transcript` | The transcript of the conversation |
| `GET /agent/:name/state` | Running or idle, the earliest sleep, the stored alarm, the model |
| `GET /agent/:name/script?responses=a,b,hang,tool:alpha,remind:30:text` | Scripts the faux model: a text answers, `tool:<counter>` increments a counter, `remind:<seconds>:<text>` schedules a reminder, `hang` waits until the pod dies |
| `GET /agent/:name/task?id=20` | The state of a task |
| `GET /coder/:name/submit?prompt=hello&operationId=o1&crashAfter=increment_counter&wait=10000` | Submits a prompt to a `Coder`; the same `operationId` returns the same operation; `wait` waits up to that many ms for the result; `crashAfter` aborts the object after the first call of that tool settled, for the recovery tests |
| `GET /coder/:name/wait?id=o1&timeout=10000` | Waits for an operation to complete |
| `GET /coder/:name/operation?id=o1` | An operation with its kernel checkpoint and its last action |
| `GET /coder/:name/operations` | The operations of the session |
| `GET /coder/:name/events?id=o1&from=0` | The events of an operation, as journaled in `Streams` |
| `GET /coder/:name/transcript` | The transcript of the session, as stored in `Sessions` |
| `GET /coder/:name/file?path=/codex/result.txt` | A file of the `Workspace` |
| `GET /coder/:name/script?responses=write:/codex/result.txt:hello,read:/codex/result.txt,Done` | Scripts the model, one item per model round: `write:<path>:<text>`, `read:<path>` and `count:<counter>` call a tool, `hang` waits until the pod dies, anything else is the answer; `think:<text>;` before an item adds reasoning to the round |
| `GET /coder/:name/state` | The model, whether the lifecycle started, the stored alarm and the tools |
| `GET /coder/:name/inspect?id=o1` | The `Tasks` run and steps of an operation and its failure injection |
| `GET /coder/:name/restart` | Aborts the object; the next call activates it again from its storage |
| `GET /coder/:name/clear` | Empties the storage of the object, operations, transcript, events and file: the session starts over |
| `GET /agents/coder/:name` | WebSocket: the protocol of the Codex harness (`snapshot`, `submit`, `subscribe`, `operation`, `message`, `restart`), served by the SDK's `WebSockets` capability |
| `GET /chat/:name/connect?user=alice` | WebSocket: joins a `Chat` room. Every event is JSON with the user, the pod the user connected through (`via`) and the room's pod, thread and activation number; `ping` is answered `pong` |
| `GET /chat/:name/status` | The users connected and the activation number of a room |
| `GET /jobs/send?count=20&fail=0&work=500` | Sends `count` jobs (at most 100) to the `jobs` queue, each taking `work` ms; the first `fail` always fail |
| `GET /jobs/log` | Jobs sent, done, retried, dead and delivered twice, per pod, and the last 50 deliveries |
| `GET /jobs/clear` | Clears the job log |

## Tests

Each test shows one property of Durable Objects placed with the coordinator. Every one can be run from the
dashboard at `https://lavoratore-demo.plt/` or with `curl`; the dashboard logs, for every call, the pod which
received it ("Received by") and the pod which ran the object ("Ran on").

```sh
BASE='https://lavoratore-demo.plt'
```

The `kubectl` commands use your current context: check that `kubectl config current-context` prints
`k3d-plt-lavoratore-demo` first. If the demo was deployed with [credentials](#access), add `-u <user>:<password>` to
the `curl` commands.

### 1. Single owner

One instance of each object, wherever the request lands.

- **Dashboard**: click **Burst x10** on the `alpha` counter.
- **curl**:
  ```sh
  for i in 1 2 3 4 5; do curl -sk -D - $BASE/counter/alpha/increment | grep -E 'x-served-by-pod|"member"'; done
  ```
- **Expected**: "Received by" varies with the gateway load balancing, "Ran on" is always the same pod and thread,
  and the values are consecutive, since the object serializes its calls. Calls received by the owner pod itself
  are not forwarded.

### 2. Placement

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

### 3. Durable storage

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

### 4. Alarms

Alarms run on the owner, even when scheduled from another pod, and survive eviction.

- **Dashboard**: **Schedule** the `clock` alarm, wait a few seconds, click **Status**.
- **curl**:
  ```sh
  curl -sk "$BASE/alarm/clock/schedule?delay=3000" | jq .member
  sleep 4; curl -sk $BASE/alarm/clock/status | jq .runs
  ```
- **Expected**: one more run, on the pod owning `clock`, delivered by `lavoratore-caposquadra` from the alarm
  index in Valkey. Earlier runs are still listed after the object moves, since they are stored in the object.

### 5. Failover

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

### 6. Scaling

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

### 7. New version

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

### 8. Agent conversation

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

### 9. Agent failover mid-turn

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

### 10. Agent reminders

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

### 11. WebSockets and hibernation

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

### 12. Queues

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

### 13. Coder turn and reactivation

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

### 14. Coder recovery from the replica

- **curl**: note the owner of `dev` in the Objects panel or in `member`, then:
  ```sh
  kubectl -n platformatic delete pod <owner of dev>
  sleep 30; curl -sk "$BASE/coder/dev/operations" | jq '{member, operations: [.operations[] | {operationId, status}]}'
  curl -sk "$BASE/coder/dev/file" | jq .file.content
  ```
- **Expected**: a different `member`, with the same operations and the same file: the step journal, the
  transcript, the events and the Workspace were restored from Postgres on a pod which never had them.

### 15. Coder failover mid-turn, interrupted round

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

### 16. Coder failover mid-turn, settled step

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

### 17. Coder replay

- **curl**: with Node.js 22 or later, from any pod:
  ```sh
  node -e '
  const ws = new WebSocket(process.argv[1] + "/agents/coder/dev")
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); console.log(m.type, m.type === "events" ? m.events.map(e => e.type).join(" ") : ""); if (m.type === "snapshot") ws.send(JSON.stringify({ type: "subscribe", operationId: "o1", from: 0 })); if (m.type === "stream_end") ws.close() }
  ' "${BASE/https/wss}"
  ```
- **Expected**: `cf_agent_identity`, `snapshot`, then the whole event log of `o1` in order and `stream_end`: the
  harness's own WebSocket protocol, served by the SDK's `WebSockets` capability on hibernating sockets.

### 18. Coder idempotent submit

- **curl**: `submit` with `operationId=o1` again, before and after deleting the owner pod.
- **Expected**: `accepted: false` and the same operation; a different prompt with the same id is refused.

### 19. Coder restart and isolation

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

## Using a real model

Put the provider and its key in an env file outside the repository and pass it to the deploy:

```sh
# ~/lavoratore-agent.env, for the Vercel AI Gateway
PLT_AGENT_PROVIDER=vercel-ai-gateway
PLT_AGENT_MODEL=anthropic/claude-sonnet-5.5
AI_GATEWAY_API_KEY=...
```

```sh
desk deploy --profile desk/lavoratore-demo.yaml --dir . --hostname lavoratore-demo.plt \
  --min-replicas 3 --max-replicas 6 --envfile ~/lavoratore-agent.env
```

Anthropic directly: `PLT_AGENT_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`; OpenAI: `openai` with `OPENAI_API_KEY`.
A conversation follows the provider of the pod running it, so one started under the faux model continues with the
real model after this redeploy. With a real model `submit` waits for the answer, so use a generous `wait`; asking "increment the counter alpha twice"
makes the model call the tool. The `script` route only affects the faux model, so the failover test is run by
deleting the owner pod while a long answer streams.

The `Coder` has its own variables, `PLT_CODER_PROVIDER` (`openai`, `anthropic` or `gateway`) and `PLT_CODER_MODEL`,
with the same keys: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `AI_GATEWAY_API_KEY`. OpenAI directly:

```sh
PLT_CODER_PROVIDER=openai
PLT_CODER_MODEL=gpt-6-sol      # the default
OPENAI_API_KEY=...
```

or through the Vercel AI Gateway with the key above, `PLT_CODER_PROVIDER=gateway` and `PLT_CODER_MODEL=openai/gpt-6-sol`
(any OpenAI model of the gateway, `openai/gpt-5.3-codex` included). The demo asks the provider for its reasoning
(the summary for OpenAI, extended thinking for Anthropic), which the kernel journals as `reasoning_delta` events and
the panel shows under **Reasoning**. OpenAI summarizes at its discretion, more often with a high effort, which is
the default here: `PLT_CODER_REASONING_EFFORT` sets another one (`low`, `medium`, `high`, `xhigh`) or `none` to
leave the model's defaults. The `script` route only affects the scripted model.

## Configuration

Environment variables read by `watt.json` and `services/lavoratore-demo/watt.json`, with the defaults set in the
Dockerfile:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3042` | HTTP port |
| `PLT_DO_PORT` | `3043` | Port of the WebSocket listener between pods |
| `PLT_METRICS_PORT` | `9090` | Metrics and probes |
| `PLT_WORKERS` | `2` | Threads of the `lavoratore-demo` application |
| `PLT_INSTANCE_ID` | pod name (set by desk) | Member ID |
| `PLT_DO_VALKEY_URL` | the cluster Valkey | Coordinator registry |
| `PLT_DO_KEY_PREFIX` | `lavoratore-demo` | Valkey key prefix read by the dashboard (must match `placement.keyPrefix`) |
| `PLT_DO_REPLICA_URL` | the cluster Postgres | Replica of the object databases |
| `PLT_DO_SECRET` | `lavoratore-demo-secret` | Signs object IDs and authenticates pods. Public, which is fine for a local demo; set your own in a real deployment |
| `PLT_DO_STORAGE_PATH` | `/tmp/durable-objects` | Local cache of the object databases |
| `PLT_DEMO_USERNAME`, `PLT_DEMO_PASSWORD` | unset | The credentials every request must carry, when both are set; see [Access](#access) |
| `PLT_AGENT_PROVIDER` | `faux` | Model provider of `AgentSession`: `faux`, or a pi-ai provider such as `anthropic`, `openai`, `vercel-ai-gateway`, `openrouter`, `google` |
| `PLT_AGENT_MODEL` | `claude-sonnet-5-5`, `gpt-6-sol`, `anthropic/claude-sonnet-5.5` | Model ID; required for providers without a default |
| `PLT_CODER_PROVIDER` | `scripted` | Model provider of `Coder`: `scripted`, or an AI SDK provider among `openai`, `anthropic` and `gateway` (the Vercel AI Gateway) |
| `PLT_CODER_MODEL` | `gpt-6-sol`, `claude-sonnet-5-5`, `anthropic/claude-sonnet-5.5` | Model ID of `Coder`; through the gateway, `openai/gpt-6-sol` for OpenAI |
| `PLT_CODER_REASONING_EFFORT` | `high` | Reasoning effort asked of OpenAI models, with their reasoning summary; `none` asks for neither |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_GATEWAY_API_KEY`, ... | unset | The key the provider reads, passed at deploy time with `--envfile` |

### Access

The image sets no credentials, so the demo asks for none on a local cluster or when run locally. When
`PLT_DEMO_USERNAME` and `PLT_DEMO_PASSWORD` are both set, every request needs them with HTTP basic authentication:
the dashboard, the API and the WebSockets, which a browser opens with the credentials the page was loaded with.

For a demo others can reach, set both, and your own `PLT_DO_SECRET`, in the env file passed to the deploy with
`--envfile`, next to the keys of the models. Keep the same `PLT_DO_SECRET` from one version to the next: it signs
the IDs of the objects, and the pods of the two versions authenticate each other with it while the objects move.

## Development

```sh
npm install
npm run lint
```

## License

[Apache 2.0](LICENSE). See [NOTICE](NOTICE) for attribution. The Codex harness in
`services/lavoratore-demo/src/coder/vendor/` is third-party code under its own licenses, MIT and Apache 2.0, kept
next to it.
