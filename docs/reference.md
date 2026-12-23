# Reference

The API of the demo, its configuration, real models for the agents, the Durable Object classes and how to run the
demo without Kubernetes.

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

## Using a real model

Without any key the two agents of the demo answer from a script: the faux model of pi for `AgentSession`, a
scripted model for `Coder`. To talk to a real model, put the provider and its key in an env file
outside the repository, for example `~/lavoratore-agent.env`:

```sh
# AgentSession, through the Vercel AI Gateway
PLT_AGENT_PROVIDER=vercel-ai-gateway
PLT_AGENT_MODEL=anthropic/claude-sonnet-5.5
# Coder, through the same gateway
PLT_CODER_PROVIDER=gateway
PLT_CODER_MODEL=openai/gpt-6-sol
AI_GATEWAY_API_KEY=...
```

and pass it to the deploy:

```sh
desk deploy --profile desk/lavoratore-demo.yaml --dir . --hostname lavoratore-demo.plt \
  --min-replicas 3 --max-replicas 6 --envfile ~/lavoratore-agent.env
```

Each deploy is a new version, so the conversations and the other objects move to it and continue with the real
model. Set only the agent's variables, or only the Coder's, to leave the other one scripted. The providers
without a gateway are below. Check which model answers with:

```sh
curl -sk https://lavoratore-demo.plt/info | jq '{agentProvider, coderProvider}'
```

### `AgentSession`

Anthropic directly: `PLT_AGENT_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`; OpenAI: `openai` with `OPENAI_API_KEY`.
A conversation follows the provider of the pod running it, so one started under the faux model continues with the
real model after this redeploy. With a real model `submit` waits for the answer, so use a generous `wait`; asking "increment the counter alpha twice"
makes the model call the tool. The `script` route only affects the faux model, so the failover test is run by
deleting the owner pod while a long answer streams.

### `Coder`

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

## Durable Object classes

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
