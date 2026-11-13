# Running the demo

How to start a local cluster, deploy the demo, and run its scenarios: Durable Objects placed across pods, an AI
agent running inside a Durable Object with pi-durable, a chat room on hibernating WebSockets, a queue, and the Codex
harness of the Cloudflare Agents SDK inside a Durable Object. For what the demo is and how it works, see the
[README](README.md).

## 1. Set up the cluster

The demo runs on a local k3d cluster created by [desk](https://github.com/platformatic/desk) with its `development`
profile, which installs ICC, Machinist and the Workflow service with hot reload, plus Valkey and Postgres.

1. Install desk and its prerequisites (Docker, k3d, kubectl, Helm): follow the
   [desk Setup](https://github.com/platformatic/desk#setup) and check with `desk doctor`.
2. Fill desk's `.env` from its `.env.sample`. The `development` profile needs:
   - `ICC_REPO`, `MACHINIST_REPO` and `WORKFLOW_REPO`: your local checkouts, mounted with hot reload.
   - `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `GITHUB_OAUTH_VALID_EMAILS`: the login to ICC.
3. Add the desk hostnames to `/etc/hosts`, as listed in the [desk Setup](https://github.com/platformatic/desk#setup),
   plus the one of the demo:
   ```
   127.0.0.1 lavoratore-demo.plt
   ```
4. Start the cluster:
   ```sh
   desk cluster up --profile development
   ```
   It takes several minutes and ends with `ICC ready`. ICC is then at `https://icc.plt` (self-signed certificate).
   See the [development profile](https://github.com/platformatic/desk#development-profile) for details.

## 2. Deploy the demo

The lavoratore packages are private on npm, and the image build installs them with your npm credentials. Log in
with an account of the `@platformatic` organization first:

```sh
npm login
```

Then, from the root of this repository:

```sh
desk deploy --profile development --dir . --hostname lavoratore-demo.plt --no-skew --min-replicas 3 --max-replicas 6
```

- `--no-skew` deploys one `lavoratore-demo` workload, replaced in place by every deploy. Without it, skew protection
  keeps older versions running, and their pods stay members that own objects with the old code.
- desk deploys to your **current** kube context. `desk cluster up` makes `k3d-plt-development` current, but check
  it before deploying, especially if your kubeconfig also has remote clusters:
  ```sh
  kubectl config current-context   # must print k3d-plt-development
  ```

Check that the three pods are up and are members:

```sh
kubectl --context k3d-plt-development -n platformatic get pods -l app.kubernetes.io/name=lavoratore-demo
curl -sk https://lavoratore-demo.plt/members | jq '.members[] | select(.alive) | .memberId'
```

The first deploy, and every deploy which changes the `exports` of `wrangler.jsonc`, must be applied once: until
then the pods are members, but serve none of the Durable Object classes. Once the pods are listed, run the command
from the image desk built (see [Durable Object classes](README.md#durable-object-classes)); the running pods pick it up
within ten seconds:

```sh
IMAGE=$(kubectl --context k3d-plt-development -n platformatic get deploy -l app.kubernetes.io/name=lavoratore-demo \
  --sort-by=.metadata.creationTimestamp -o jsonpath='{.items[-1:].spec.template.spec.containers[0].image}')
kubectl --context k3d-plt-development -n platformatic run do-apply --rm -i --restart=Never --image=$IMAGE \
  --env=PLT_INSTANCE_ID=do-apply --command -- npx wattpm lavoratore-demo:durable-objects:apply
```

Open the dashboard at `https://lavoratore-demo.plt/`. The application also shows up in ICC, with its URL in the
header when your `ICC_REPO` checkout includes [icc-3#1136](https://github.com/platformatic/icc-3/pull/1136).

To use a real model for the agent (step 4), add the provider settings now; see [step 4](#using-a-real-model).

## 3. Durable Objects demo

Open `https://lavoratore-demo.plt/` and keep it visible: the Members panel shows the pods, the Objects table shows
which pod owns each object, and the Calls log shows, for every call, the pod that received it and the pod that ran
the object.

1. **One owner per object.** Click **Burst x10** on the `alpha` counter. "Received by" changes with the gateway
   load balancing, "Ran on" stays the same pod and thread, and the values are consecutive.
2. **Placement.** Click **Create 6 counters**. The new counters spread over the members, which now own them.
3. **Storage.** **Post** a few messages to the `lobby` room, then **List**: the room keeps them in its own SQLite
   database, replicated to Postgres.
4. **Alarms.** **Schedule** the `clock` alarm, wait three seconds, click **Status**: it ran on the pod owning `clock`.
5. **Failover.** Note the owner of `alpha` in the Objects table and delete that pod:
   ```sh
   kubectl --context k3d-plt-development -n platformatic delete pod <owner of alpha>
   ```
   After about 15 seconds the old pod shows as dead. Click **Read** on `alpha`: the counter continues from its last
   value on another pod, restored from Postgres. A call made before the member record expires fails with
   `Cannot connect to the member ...`, and can take tens of seconds to fail; click again a few seconds later.
6. **Scaling.** Scale from ICC, or:
   ```sh
   kubectl --context k3d-plt-development -n platformatic scale deploy/lavoratore-demo --replicas=5
   ```
   The new pods join the Members panel. Click **Create 6 counters** again: the new counters go to the new, least
   loaded pods, and the existing ones stay where they are.

The [README tests](README.md#tests) give the same scenarios as `curl` commands, with what to expect.

## 4. Agent demo with pi-durable

The Agent panel of the dashboard talks to an `AgentSession` Durable Object, which runs a
[pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable) agent harness. Every model turn, tool
call and task checkpoint is stored in the object, so the conversation moves with the object and survives the loss of
its pod. The agent has two tools: `increment_counter`, which increments a `Counter` object, usually on another pod,
and `remind_me`, which schedules a reminder that comes back to the conversation later.

By default the model is pi's faux provider: no API key is needed, and you script its answers.

1. **Conversation.** Type a message in the text box and press Enter (Shift+Enter adds a line). Without a script
   the faux model echoes it.
2. **Tool call.** In **Script**, keep `tool:alpha,Done incrementing` and click **Set answers**, then submit again. The
   transcript shows the tool call, the result from the `alpha` counter with the pod it ran on, and the answer.
3. **Failover mid-answer.** Set the script `hang,Recovered` and submit: the state line shows the agent waiting for
   the model. Delete the pod named as the owner in the state line. After the member record expires, the request
   is retried on another pod, woken by the object's alarm, and the transcript ends with `Recovered`.
4. **Reminders.** In the **Remind me** row, keep 90 seconds and click **Remind me**: it asks the agent, in words,
   for a reminder, and the model calls `remind_me` (with the faux model the button scripts that call). The state
   line shows the reminder sleeping and the alarm. 90 seconds outlast the 60 second idle timeout, so the
   object is evicted meanwhile; delete its pod too if you like. When the alarm fires, the reminder arrives in the
   conversation as a new message, from whichever pod owns the object then, and the agent answers it. You can also
   ask in your own words, for example "remind me in two minutes to check the counter alpha".

### Using a real model

Put the provider and its key in an env file outside the repository, for example `~/lavoratore-agent.env`:

```sh
PLT_AGENT_PROVIDER=vercel-ai-gateway
PLT_AGENT_MODEL=anthropic/claude-sonnet-5.5
AI_GATEWAY_API_KEY=...
```

and add it to the deploy:

```sh
desk deploy --profile development --dir . --hostname lavoratore-demo.plt --no-skew --min-replicas 3 --max-replicas 6 \
  --envfile ~/lavoratore-agent.env
```

For Anthropic directly use `PLT_AGENT_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`, for OpenAI `openai` with
`OPENAI_API_KEY`. With a real model, ask for example "increment the counter alpha twice" to see the tool calls. The
script only drives the faux model; to show the failover, delete the owner pod while a long answer is being written.

## 5. WebSockets demo

The Chat panel joins a `Chat` room, a Durable Object which accepts WebSockets with the
[Hibernation API](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocket-hibernation-api).

1. **Across pods.** Open the dashboard in a second tab, and click **Connect** in both. Send messages: each shows the
   pod the user connected through and the pod running the room, often different ones.
2. **Hibernation.** Wait more than 60 seconds without writing. The room is evicted, as its idle timeout expired,
   while both WebSockets stay open. Send a message: it arrives, and the room's activation number goes up by one.
   The keepalive pings sent by the page every 30 seconds are answered without waking the room.
3. **Failover.** Delete the pod running the room. The WebSockets close, the tabs reconnect after a few seconds,
   and the room continues on another pod, with a new activation.

## 6. Queues demo

The Jobs panel sends jobs to the `jobs` queue. The queue is stored in a Durable Object, shown as `Queue` in the
Objects table, and its consumer runs on the pod owning it, 5 jobs per batch.

1. **Consume.** Send 30 jobs of 500 ms: the deliveries table fills, all on the pod running the queue.
2. **Retries and dead letters.** Send 10 jobs with 2 failing: the failing ones are retried twice, 2 seconds apart,
   then go to the `jobs-dlq` dead letter queue, whose consumer marks them `dead`.
3. **Failover.** Send 40 jobs of 500 ms and delete the pod shown in "Ran on" while they run. The remaining jobs run
   on another pod and all 40 end `done`. The batch in flight may run twice, counted as duplicates: delivery is at
   least once.

## 7. Coder demo with the Codex harness

The Coder panel talks to a `Coder` Durable Object, which runs the
[Codex harness](https://github.com/cloudflare/agents/tree/main/examples/next/harnesses/codex) of the Cloudflare
Agents SDK, copied from Cloudflare's example: the turn loop is a wasm kernel derived from Codex, and the SDK keeps
every model and tool effect in a step journal, the transcript, the events and the files in the object's storage.
No pi is involved. By default the model is scripted, so no API key is needed.

1. **A turn.** Keep the script, click **Set answers**, then **Submit**. The turn appears as it runs, over the
   harness's WebSocket, as in Cloudflare's chat page: the reasoning of the first round, a `workspace_write` card,
   a `workspace_read` card (open one for its arguments and result, read from the transcript), the answer, with
   the model rounds and the kernel time in the head; the file `/codex/result.txt` appears below. The owner pod,
   thread and activation are in the state line, and the **live** tag says the WebSocket is connected.
2. **A tool on another pod.** Set the script `count:alpha,Counted alpha` and submit: `increment_counter` calls the
   `alpha` counter, usually on another pod. The Counter row of the Actions panel reads it.
3. **Failover mid-turn.** Set the script `count:alpha,hang,Recovered` and submit: the counter goes to 2, then the
   second model round hangs and the operation stays `running`. Delete the owner pod. After the member record
   expires, the operation completes with `Recovered` on another pod, and the counter is still 2: the settled tool
   step was replayed from the journal, not run again, and only the interrupted round was rerun.
4. **Crash between a settled step and its checkpoint.** Set the script `count:beta,Counted beta` and click **Submit,
   crash after increment_counter**: the object aborts right after the tool step was journaled. The next poll
   recovers it: the operation completes, `beta` is 1.
5. **Restart.** Click **Restart the object**: as in Cloudflare's example, the object is aborted; the WebSocket drops
   (**reconnecting**), connects again and reloads the session from the object's storage, which the panel notes;
   the other objects of the pod are untouched.

The `/agents/coder/<name>` route serves the harness's own WebSocket protocol, which replays the events of an
operation and then tails it; test 17 of the README shows it from Node.js.

### Using a real model

`PLT_CODER_PROVIDER=openai`, `anthropic` or `gateway` with `PLT_CODER_MODEL` and the provider's key, in the same env
file as the agent's (see above); for OpenAI through the gateway, `PLT_CODER_PROVIDER=gateway` and
`PLT_CODER_MODEL=openai/gpt-6-sol`. The script row disappears; ask, for example, "write a haiku about durable
objects to /codex/result.txt, read it back, then increment the counter named haiku and tell me its value": the
model's reasoning, the three tool calls and the answer arrive as the turn runs.

## Cleaning up

```sh
desk cluster down --profile development
```
