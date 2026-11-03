# lavoratore-demo

Demo of [`@platformatic/lavoratore`](https://github.com/platformatic/lavoratore) Durable Objects placed across
several Watt instances with [`@platformatic/coordinator`](https://github.com/platformatic/coordinator), running in
a local Kubernetes cluster managed by [`desk`](https://github.com/platformatic/desk), with ICC as the control panel.

One Watt application, `objects`, is deployed with N replicas. Every pod is a *member* of the application: it can
receive any request, and forwards calls to the pod owning each object over a Cap'n Web session on WebSocket.
Ownership is stored in Valkey by `@platformatic/coordinator`, and every object database is replicated to Postgres,
so when a pod dies its objects move to another pod with their data.

```mermaid
flowchart TB
    Client([Browser or curl])
    GW["Envoy Gateway<br/>lavoratore-demo.plt"]

    subgraph PodA["objects pod A"]
        WA["objects workers<br/>fetch handler + Durable Object instances"]
        CA["lavoratore-caposquadra"]
        RA["lavoratore-replication"]
    end

    subgraph PodB["objects pod B, owner of alpha"]
        WB["objects workers"]
        CB["lavoratore-caposquadra"]
        RB["lavoratore-replication"]
    end

    PodC["objects pod C"]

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

Each `objects` pod is a Watt instance with three applications:

| Application | Package | Role |
| --- | --- | --- |
| `objects` | `@platformatic/lavoratore` | The Worker: `Counter`, `Room` and `Alarmed` Durable Objects, plus the HTTP API |
| `lavoratore-caposquadra` | `@platformatic/lavoratore-caposquadra` | Refreshes the member record and delivers alarms |
| `lavoratore-replication` | `@platformatic/lavoratore-replication` | Streams the object databases to Postgres |

## Layout

```
lavoratore-demo/
├── package.json                    # lint only; the application has its own
├── eslint.config.js
├── TASKS.md                        # what is done and what is next
└── apps/
    └── objects/                    # the Watt application deployed to every pod
        ├── Dockerfile
        ├── entrypoint.sh           # sets PLT_POD_IP, starts watt-extra
        ├── .env.sample             # variables for running locally
        ├── package.json            # @platformatic/lavoratore, -caposquadra, -replication, runtime, iovalkey
        ├── watt.json               # the Watt instance: the three applications below
        └── services/
            ├── objects/            # the Worker
            │   ├── watt.json       # Durable Objects placement, storage and replication
            │   ├── wrangler.jsonc  # bindings and migrations
            │   └── src/
            │       ├── index.js    # the classes and the HTTP API
            │       ├── dashboard.html
            │       └── registry.js # members and objects read from Valkey, for the dashboard
            ├── caposquadra/
            └── replication/
```

The lavoratore packages are private on npm: installing them, locally or in the image build, needs an npm account
which is a member of the `@platformatic` organization.

## Prerequisites

- The `desk` CLI, with `ICC_REPO` and `MACHINIST_REPO` in its `.env`.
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

cd apps/objects
desk deploy --profile development --dir . --hostname lavoratore-demo.plt --min-replicas 3 --max-replicas 6
```

The dashboard is at `https://lavoratore-demo.plt/` (self-signed certificate), and the application is listed in ICC
at `https://icc.plt`. Without `--hostname` the application is served at `https://svcs.gw.plt/objects/`.

## Dashboard

The page at `/` is static HTML served by the Worker. It polls the members and the placed objects from Valkey
every two seconds, and runs the actions below from the browser, showing for every call the pod which received it
and the pod, thread and activation which ran the object. Use it to scale the deployment from ICC or `kubectl`,
kill the owner of an object and watch it move.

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
  kubectl exec -n default valkey-0 -- valkey-cli -a default --scan --pattern 'lavoratore-demo:objects:destination:*'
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
  has not expired yet fail with `PLT_LAVORATORE_DO_UNAVAILABLE` and are retried by the dashboard on the next click.

### 6. Scaling

Members join and leave without moving the existing objects.

- **Dashboard**: scale from ICC at `https://icc.plt`, or:
  ```sh
  kubectl -n platformatic scale deploy/objects --replicas=5
  ```
  then click **Create 6 counters** again.
- **Expected**: the new pods appear as alive members within a few seconds and receive the new objects, being the
  least loaded. Existing objects stay where they are. Scaling down behaves like the failover test for the objects of
  the removed pods.

### 7. Rolling update

A new image moves every object once, without losing data.

- Edit the Worker or lavoratore, then redeploy with the same `desk deploy` command, or restart the pods:
  ```sh
  kubectl -n platformatic rollout restart deploy/objects
  ```
- **Expected**: the counters and rooms read the same values on the new pods. In-flight calls during the rollout can
  fail once with a gateway error while the endpoints change.

## Running locally

Two instances on one machine, against a local Valkey and Postgres:

```sh
docker run -d --name valkey -p 6379:6379 valkey/valkey:8
docker run -d --name postgres -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16

cd apps/objects
npm install
cp .env.sample .env   # the defaults match the two containers above

PLT_INSTANCE_ID=local-1 PORT=3042 PLT_DO_PORT=3043 PLT_METRICS_PORT=9090 PLT_DO_STORAGE_PATH=/tmp/do-1 npx wattpm start
PLT_INSTANCE_ID=local-2 PORT=3052 PLT_DO_PORT=3053 PLT_METRICS_PORT=9091 PLT_DO_STORAGE_PATH=/tmp/do-2 npx wattpm start
```

Then open `http://127.0.0.1:3042/` or `http://127.0.0.1:3052/`: both show the same members and objects.

## Configuration

Environment variables read by `watt.json` and `services/objects/watt.json`, with the defaults set in the Dockerfile:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3042` | HTTP port |
| `PLT_DO_PORT` | `3043` | Port of the WebSocket listener between pods |
| `PLT_METRICS_PORT` | `9090` | Metrics and probes |
| `PLT_OBJECTS_WORKERS` | `2` | Threads of the `objects` application |
| `PLT_INSTANCE_ID` | pod name (set by desk) | Member ID |
| `PLT_POD_IP` | `hostname -i` (set by the entrypoint) | Address other pods connect to |
| `PLT_DO_VALKEY_URL` | the cluster Valkey | Coordinator registry |
| `PLT_DO_KEY_PREFIX` | `lavoratore-demo` | Valkey key prefix read by the dashboard (must match `placement.keyPrefix`) |
| `PLT_DO_REPLICA_URL` | the cluster Postgres | Replica of the object databases |
| `PLT_DO_SECRET` | `lavoratore-demo-secret` | Signs object IDs and authenticates pods |
| `PLT_DO_STORAGE_PATH` | `/tmp/durable-objects` | Local cache of the object databases |

## Development

```sh
npm install
npm run lint
```

## License

Apache 2.0
