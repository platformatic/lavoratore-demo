# How it works

The [README](../README.md) has the overview and the diagram. This page describes the repository, each object of
the demo, the dashboard and the versions.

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
└── docs/                       # the tests, the reference and design notes
```

## The objects

### `AgentSession`

`AgentSession` runs an AI agent inside a Durable Object with
[`@earendil-works/pi-durable`](https://github.com/earendil-works/pi/tree/main/packages/durable): every model turn, tool
call and task checkpoint is committed to the object's storage before it is shown, and the object's alarm wakes the
harness after an eviction, exactly as on Cloudflare. By default the model is pi's `faux` provider, with answers you
script, so the demo needs no API key; set `PLT_AGENT_PROVIDER` to a pi-ai provider (`anthropic`, `openai`,
`vercel-ai-gateway`, ...) and the provider's key for a real model (see [Using a real model](reference.md#using-a-real-model)). The
agent has two tools: `increment_counter`, which calls a `Counter` object, usually on another pod, and `remind_me`,
which schedules a durable reminder that comes back to the conversation as a new message. See
[pi-durable-agent.md](pi-durable-agent.md).

### `Coder`

`Coder` runs the [Codex harness](https://github.com/cloudflare/agents/tree/main/examples/next/harnesses/codex) of the
Cloudflare Agents SDK inside a Durable Object, without pi: the turn loop is a wasm kernel derived from Codex, and
everything with state lives in the object through the SDK's capabilities, the step journal in `Tasks`, the
transcript in `Sessions`, the events in `Streams`, the files in a `Workspace`, all in the object's SQLite database.
The harness is copied from Cloudflare's example (`src/coder/vendor/`, see its `VENDOR.md` for the commit and the
changes) and runs on lavoratore unchanged but for two hooks. By default the model is scripted, so the demo needs no
API key; set `PLT_CODER_PROVIDER` to `openai`, `anthropic` or `gateway` for a real model (see
[Using a real model](reference.md#using-a-real-model)). Besides the kernel's `workspace_write` and `workspace_read`, the harness
has the `increment_counter` tool, which calls a `Counter` object: its value counts how many times the tool really
ran, across restarts. The Coder panel of the dashboard is a live session over the harness's own WebSocket protocol
at `/agents/coder/<name>`, as the chat page of Cloudflare's example: the snapshot on connect, the events of every
operation replayed and tailed, the model's reasoning, the tool calls with their arguments and results from the
transcript, the kernel timing, and the recovery after a restart.

### `Chat`

`Chat` is a chat room on WebSockets with the
[Hibernation API](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocket-hibernation-api):
users connect through any pod, and their messages travel to the pod owning the room. After the 60 seconds idle
timeout the room is evicted while the WebSockets stay open, and the next message activates it again.

### The `jobs` queue

The `jobs` [queue](https://developers.cloudflare.com/queues/) is stored by an internal Durable Object of
lavoratore, so it is placed, replicated and moved like the other objects; no broker is involved. Its consumer, the
`queue` handler of the Worker, runs on the pod owning the queue, and logs every delivery in the `JobLog` object.
Failing jobs are retried twice, then move to the `jobs-dlq` dead letter queue.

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

## Versions

The profile enables the skew protection of ICC, under which every deploy creates a new version with
its own workload, named after the image tag (`lavoratore-demo-<tag>`, or `lavoratore-demo-<version>` with
`--version`), and keeps the previous one running for a while. ICC orders the versions for the Durable Objects: it
promotes the pods of the version it activates, from then on the only ones receiving objects, and drains the
previous version, whose objects move to the new pods; the previous version is expired once it holds none. See
[A new version with ICC](../DEMO.md#8-a-new-version-with-icc).
