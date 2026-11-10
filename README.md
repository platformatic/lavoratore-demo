# lavoratore-demo

Demo of [`@platformatic/lavoratore`](https://github.com/platformatic/lavoratore) Durable Objects placed across
several Watt instances with [`@platformatic/coordinator`](https://github.com/platformatic/coordinator), running in
a local Kubernetes cluster managed by [`desk`](https://github.com/platformatic/desk), with ICC as the control panel.

One Watt application, `lavoratore-demo`, is deployed with N replicas. Every pod is a *member* of the application: it can
receive any request, and forwards calls to the pod owning each object over a Cap'n Web session on WebSocket.
Ownership is stored in Valkey by `@platformatic/coordinator`, and every object database is replicated to Postgres,
so when a pod dies its objects move to another pod with their data.

To run the demo step by step, from an empty machine to the agent, see [DEMO.md](DEMO.md).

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
| `lavoratore-demo` | `@platformatic/lavoratore` | The Worker: `Counter`, `Room`, `Alarmed`, `AgentSession`, `Chat` and `JobLog` Durable Objects, the `jobs` queue and its consumer, plus the HTTP API |
| `lavoratore-caposquadra` | `@platformatic/lavoratore-caposquadra` | Refreshes the member record and delivers alarms |
| `lavoratore-replication` | `@platformatic/lavoratore-replication` | Streams the object databases to Postgres |

## Layout

The repository is the Watt application deployed to every pod; desk takes its name from the folder.

```
lavoratore-demo/
├── Dockerfile
├── .env.sample                 # variables for running locally
├── package.json                # lavoratore, caposquadra, replication, pi-durable, runtime; lint
├── watt.json                   # the Watt instance: the three applications below
├── services/
│   ├── lavoratore-demo/        # the Worker
│   │   ├── watt.json           # Durable Objects placement, storage and replication
│   │   ├── wrangler.jsonc      # bindings, queues and exports
│   │   └── src/
│   │       ├── index.js        # the classes, the queue consumer and the HTTP API
│   │       ├── agent.js        # AgentSession: a pi-durable agent harness in a Durable Object
│   │       ├── registry.js     # members and objects read from Valkey, for the dashboard
│   │       ├── dashboard.html
│   │       └── favicon.svg
│   ├── caposquadra/
│   └── replication/
├── docs/                       # design notes
└── TASKS.md                    # what is done and what is next
```

The lavoratore packages are private on npm: installing them, locally or in the image build, needs an npm account
which is a member of the `@platformatic` organization.

`AgentSession` runs an AI agent inside a Durable Object with
[`@earendil-works/pi-durable`](https://github.com/earendil-works/pi/tree/main/packages/durable): every model turn, tool
call and task checkpoint is committed to the object's storage before it is shown, and the object's alarm wakes the
harness after an eviction, exactly as on Cloudflare. By default the model is pi's `faux` provider, with answers you
script, so the demo needs no API key; set `PLT_AGENT_PROVIDER` to a pi-ai provider (`anthropic`, `openai`,
`vercel-ai-gateway`, ...) and the provider's key for a real model (see [Using a real model](#using-a-real-model)). The
agent has two tools: `increment_counter`, which calls a `Counter` object, usually on another pod, and `remind_me`,
which schedules a durable reminder that comes back to the conversation as a new message. See
[docs/pi-durable-agent.md](docs/pi-durable-agent.md).

`Chat` is a chat room on WebSockets with the
[Hibernation API](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocket-hibernation-api):
users connect through any pod, and their messages travel to the pod owning the room. After the 60 seconds idle
timeout the room is evicted while the WebSockets stay open, and the next message activates it again.

The `jobs` [queue](https://developers.cloudflare.com/queues/) is stored by an internal Durable Object of
lavoratore, so it is placed, replicated and moved like the other objects; no broker is involved. Its consumer, the
`queue` handler of the Worker, runs on the pod owning the queue, and logs every delivery in the `JobLog` object.
Failing jobs are retried twice, then move to the `jobs-dlq` dead letter queue.

## Prerequisites

- The `desk` CLI, with the `.env` variables of its `development` profile (`ICC_REPO`, `MACHINIST_REPO`,
  `WORKFLOW_REPO`, the GitHub OAuth login); see [DEMO.md](DEMO.md#1-set-up-the-cluster).
- Docker, k3d, kubectl and Helm (`desk doctor`).
- `/etc/hosts` entries for `icc.plt` and `svcs.gw.plt` (see the desk README).
- `npm login` with an account of the `@platformatic` organization. `desk deploy` passes `~/.npmrc` to the image
  build as a secret, so `npm install` in the Dockerfile can fetch the private packages; use `--npmrc <file>` for
  another credentials file.

## Deploy

Add the demo hostname to `/etc/hosts`, next to the desk ones:

```
127.0.0.1 lavoratore-demo.plt
```

Then:

```sh
desk cluster up --profile development

desk deploy --profile development --dir . --hostname lavoratore-demo.plt --no-skew --min-replicas 3 --max-replicas 6
```

Run `desk deploy` from the repository root. It deploys to your current kube context: check that
`kubectl config current-context` prints `k3d-plt-development` first.

The dashboard is at `https://lavoratore-demo.plt/` (self-signed certificate), and the application is listed in ICC
at `https://icc.plt`. Without `--hostname` the application is served at `https://svcs.gw.plt/lavoratore-demo/`.

`--no-skew` matters. The `development` profile enables skew protection, under which every deploy creates a new
versioned workload and keeps the previous one running for a while. Those older pods stay members of the application
and keep owning objects, with their own code and configuration, so calls to those objects run the old version. With
`--no-skew` there is one `lavoratore-demo` workload, replaced in place by each deploy.

### Durable Object classes

The classes are declared in the `exports` map of `services/lavoratore-demo/wrangler.jsonc`, as on Cloudflare. A
deployment which changes it (a class added, renamed with `"state": "renamed"` or deleted with `"state": "deleted"`)
takes effect when `wattpm lavoratore-demo:durable-objects:apply` runs for it, once: until then its pods serve none
of the classes, and older deployments can never undo its changes. Deployments which leave the exports as they are
need no command. In production the command runs before the rollout, i.e. as a Kubernetes Job; here it is simpler
to run it right after `desk deploy`, from the image desk built, and the running pods pick it up within ten seconds:

```sh
IMAGE=$(kubectl --context k3d-plt-development -n platformatic get deploy -l app.kubernetes.io/name=lavoratore-demo \
  --sort-by=.metadata.creationTimestamp -o jsonpath='{.items[-1:].spec.template.spec.containers[0].image}')
kubectl --context k3d-plt-development -n platformatic run do-apply --rm -i --restart=Never --image=$IMAGE \
  --env=PLT_INSTANCE_ID=do-apply --command -- npx wattpm lavoratore-demo:durable-objects:apply
```

The first deploy on a new cluster needs it too. `durable-objects:status` instead of `apply` shows the classes and
what a configuration would change. The applications in `watt.json` set `config` explicitly: wattpm needs it to
run the commands of an application.

## Dashboard

The page at `/` is static HTML served by the Worker. It polls the members and the placed objects from Valkey
every two seconds, and runs the actions below from the browser, showing for every call the pod which received it
and the pod and worker thread which ran the object. The Agent panel sends prompts to an `AgentSession` and shows
its transcript; while an answer is pending, the panel shows that it is waiting for the model. The Chat panel joins
a `Chat` room over a WebSocket, and the Jobs panel sends jobs to the queue and shows what its consumer did. Use the page while
you scale the deployment from ICC or `kubectl`, or kill the owner of an object, to watch the objects move.

## API

Every response carries the pod which received the request in the `x-served-by-pod` header, and the pod, thread
and activation running the object in the body.

| Route | What it does |
| --- | --- |
| `GET /` | The dashboard (HTML), or the list of routes (JSON) |
| `GET /info` | The pod and thread answering |
| `GET /members` | The members of the application, from Valkey, dead ones included |
| `GET /objects` | The placed objects with their class and owner, from Valkey |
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

New objects go to the least loaded member.

- **Dashboard**: click **Create 6 counters**. The member cards show the owned objects and the load.
- **curl**:
  ```sh
  for n in a b c d e f; do curl -sk $BASE/counter/$n/increment | jq -r '"\(.name) -> \(.member)"'; done
  kubectl exec -n default valkey-0 -- valkey-cli -a default --scan --pattern 'lavoratore-demo:lavoratore-demo:destination:*'
  ```
- **Expected**: the counters spread over the live members, and each one has a `destination` key in Valkey holding
  its owner. The load is the number of active objects of the member, read by `lavoratore-caposquadra` from the
  `lavoratore_do_active_instances` metric.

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

- **Dashboard**: note the owner of `alpha` in the Objects table, delete that pod, wait about 15 seconds
  (`placement.ttl`), click **Read**.
- **curl**:
  ```sh
  OWNER=$(curl -sk $BASE/counter/alpha/read | jq -r .member)
  kubectl -n platformatic delete pod $OWNER
  sleep 20; curl -sk $BASE/counter/alpha/increment | jq '{value, member}'
  ```
- **Expected**: the counter continues from its last value on another pod, restored from the Postgres replica.
  The dead pod stays in the members list, greyed out, until the set is cleaned. Calls made while the member record
  has not expired yet fail with `PLT_LAVORATORE_DO_UNAVAILABLE`; click again after a few seconds.

### 6. Scaling

Members join and leave without moving the existing objects.

- **Dashboard**: scale from ICC at `https://icc.plt`, or:
  ```sh
  kubectl -n platformatic scale deploy/lavoratore-demo --replicas=5
  ```
  then click **Create 6 counters** again.
- **Expected**: the new pods appear as alive members within a few seconds and receive the new objects, being the
  least loaded. Existing objects stay where they are. Scaling down behaves like the failover test for the objects of
  the removed pods.

### 7. Rolling update

A new image moves every object once, without losing data.

- Edit the Worker, then redeploy with the same `desk deploy` command, or restart the pods:
  ```sh
  kubectl -n platformatic rollout restart deploy/lavoratore-demo
  ```
- **Expected**: the counters and rooms read the same values on the new pods. In-flight calls during the rollout can
  fail once with a gateway error while the endpoints change.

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

## Using a real model

Put the provider and its key in an env file outside the repository and pass it to the deploy:

```sh
# ~/lavoratore-agent.env, for the Vercel AI Gateway
PLT_AGENT_PROVIDER=vercel-ai-gateway
PLT_AGENT_MODEL=anthropic/claude-sonnet-5.5
AI_GATEWAY_API_KEY=...
```

```sh
desk deploy --profile development --dir . --hostname lavoratore-demo.plt --no-skew --min-replicas 3 --max-replicas 6 \
  --envfile ~/lavoratore-agent.env
```

Anthropic directly: `PLT_AGENT_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`; OpenAI: `openai` with `OPENAI_API_KEY`.
A conversation follows the provider of the pod running it, so one started under the faux model continues with the
real model after this redeploy. With a real model `submit` waits for the answer, so use a generous `wait`; asking "increment the counter alpha twice"
makes the model call the tool. The `script` route only affects the faux model, so the failover test is run by
deleting the owner pod while a long answer streams.

## Running locally

Two instances on one machine, against a local Valkey and Postgres:

```sh
docker run -d --name valkey -p 6379:6379 valkey/valkey:8
docker run -d --name postgres -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16

npm install
cp .env.sample .env   # the defaults match the two containers above
npx wattpm lavoratore-demo:durable-objects:apply   # once, and again when the exports change

PLT_INSTANCE_ID=local-1 PORT=3042 PLT_DO_PORT=3043 PLT_METRICS_PORT=9090 PLT_DO_STORAGE_PATH=/tmp/do-1 npx wattpm start
PLT_INSTANCE_ID=local-2 PORT=3052 PLT_DO_PORT=3053 PLT_METRICS_PORT=9091 PLT_DO_STORAGE_PATH=/tmp/do-2 npx wattpm start
```

Then open `http://127.0.0.1:3042/` or `http://127.0.0.1:3052/`: both show the same members and objects. The apply
command is needed locally too, since the `coordinator` placement only allows `apply: command` (see
[Durable Object classes](#durable-object-classes)); instances started before it answer
`PLT_LAVORATORE_DO_UNAVAILABLE` until it runs.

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
| `PLT_AGENT_PROVIDER` | `faux` | Model provider of `AgentSession`: `faux`, or a pi-ai provider such as `anthropic`, `openai`, `vercel-ai-gateway`, `openrouter`, `google` |
| `PLT_AGENT_MODEL` | `claude-sonnet-5-5`, `gpt-6-sol`, `anthropic/claude-sonnet-5.5` | Model ID; required for providers without a default |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_GATEWAY_API_KEY`, ... | unset | The key the provider reads, passed at deploy time with `--envfile` |

## Development

```sh
npm install
npm run lint
```

## License

Apache 2.0
