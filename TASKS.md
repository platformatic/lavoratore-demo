# Tasks

Task list of the lavoratore demo. Keep it up to date: move items between sections as they progress, and add
the date when an item is done.

## Done

- 2026-11-12: `Coder`: the Codex harness of the Cloudflare Agents SDK inside a Durable Object, without pi, on the
  branch `feat/codex-harness`. Needs lavoratore PR #75 (Wrangler module rules with static `.wasm` imports, the
  `exports` of `cloudflare:workers`, attachments on the global `WebSocket`, and the `durable-objects:apply` command
  loading the modules), released as lavoratore 0.5.0 the same day: the demo moved to it (dependencies and schema
  URLs) and a turn with write, read, counter and answer completed again in 8 transitions on the released code. The
  harness is copied from `cloudflare/agents` at `46daba4` into `src/coder/vendor/` with two hooks (host tools and
  `afterEffect`, see `VENDOR.md`), the kernel committed, the model scripted (`write:`, `read:`, `count:`, `hang`,
  text) or an AI SDK provider (`PLT_CODER_PROVIDER`), the `increment_counter` tool on a `Counter`, the `crashAfter`
  failure injection with its single-use marker, `inspect`, the `/coder/...` routes and `/agents/coder/<name>` for the
  harness's WebSocket protocol, a dashboard panel, README tests 13 to 19, DEMO.md step 7. Verified locally on one
  member against the cluster Valkey and Postgres through port-forwards (database 5, `tablePrefix=demo_local`): a
  turn with write, read and answer in 6 kernel transitions, events, file, the WebSocket protocol with replay and
  `stream_end`, the counter tool, restart with isolation (the `Counter` kept its thread and activation, the pending
  call failed with `PLT_LAVORATORE_DO_ABORTED`, the operation recovered), the crash after a settled step (the step
  replayed, the counter stayed at 1), a SIGKILL during a hanging round recovered on the next call, and the Coder
  panel of the dashboard in a browser (script, submit, operations, events, file). The SDK arms its
  job alarm about 5.5 minutes ahead, so a killed turn nobody calls waits that long for the alarm; lavoratore's alarms
  themselves ran in 5 seconds on the same member. That alarm then found a second lavoratore gap, `ctx.id.name`
  missing on alarm activations (the SDK refuses to run without it), fixed on the lavoratore branch by keeping the
  name in the object's storage: with the fix, a turn killed during a hanging round completed 82 ms after the SDK's
  alarm with nobody calling the object (331 s after the submit). Objects created before the fix keep failing their
  alarm until a call by name stores the name. Deployed on the cluster with desk from the released 0.5.0 (the npm
  token had expired: `npm login` again), the apply command created the seven classes, and README tests 13 to 19
  passed on three pods: a turn in 6 transitions with its events and file; the same owner after the idle eviction;
  the operations, the file and the transcript restored on a new pod after deleting the owner; the hanging round
  recovered on another pod with the counter still at 1; the crash after the settled step replayed; the WebSocket
  replay of `o1` with `stream_end`; the idempotent submit before and after deleting the owner; the restart with a
  `Counter` on the same pod and thread keeping its activation.
- 2026-11-13: platformatic 3.79.0 released with platformatic#5319: `@platformatic/runtime` and `wattpm` bumped to it
  and `config` dropped from the applications of `watt.json`. Verified locally: `wattpm help` lists the three
  `durable-objects:*` commands, `status` and `apply` run with the catalog, a Coder turn and a counter call work.
  The lavoratore docs (`deployment.md`, `durable-objects.md`) updated on the branch `docs/wattpm-3.79`.
- 2026-11-13: the Coder panel does what Cloudflare's chat page does: a live session over the harness's WebSocket
  protocol (snapshot, subscribe with replay and tail, transcript messages on demand), rendered as turns with the
  reasoning, the tool cards with arguments and results, the answer, the model rounds and the kernel time, the
  tools of the session, and a note when a restart reloads the session; `think:<text>;` script items add reasoning
  to the scripted model. Real providers are asked for their reasoning (OpenAI summaries with
  `PLT_CODER_REASONING_EFFORT`, high by default, since OpenAI summarizes at its discretion; Anthropic thinking).
  OpenAI verified through the Vercel AI Gateway (`PLT_CODER_PROVIDER=gateway`, `PLT_CODER_MODEL=openai/gpt-6-sol`):
  a turn writing a haiku, reading it back and incrementing a counter in 6 to 7 seconds, parallel tool calls in one
  round included. Deployed on the cluster with `--envfile` (the agent's env file plus `PLT_CODER_PROVIDER=gateway`
  and `PLT_CODER_MODEL=openai/gpt-6-sol`) and checked in the browser: the session replayed on connect, a real turn
  streamed as it ran with its reasoning and tool cards, the file refreshed, and the restart dropped the WebSocket,
  reconnected and reloaded the session, with the note in the chat. Then: the panel note shortened, a `clear` route
  (`ctx.storage.deleteAll()` then abort) with a **Clear the session** button, and a **New session** button.
- 2026-11-10: demo declares its classes in the Wrangler `exports` instead of `migrations` (lavoratore PR #64), with
  `config` set on the applications of `watt.json` so that wattpm runs their commands. Verified on the cluster with
  ICC: data created on 0.3.0 with migrations (counter, room messages, alarm runs) kept after the switch, applied with
  `wattpm lavoratore-demo:durable-objects:apply` from the new image before `desk deploy`; queue and chat working.
  README (Durable Object classes) and DEMO.md document the apply step. Then moved to the released lavoratore 0.4.0
  (dependencies and schema URLs): redeployed with desk, `status` shows the six classes live with nothing pending,
  data kept (alpha 4 to 5, lobby message, alarm runs), 10 jobs with 9 done and 1 dead, chat status working.
  Also: `@platformatic/runtime` and `wattpm` bumped to 3.78.0, the apply command of README and DEMO.md finds the
  newest deployment by label (desk names it `lavoratore-demo-<timestamp>` without `--no-skew`), and the Agent panel
  shows the server error instead of "Cannot read properties of undefined" when a class is not applied yet.
  Committed as e7c0d60. Then: README "Running locally" runs the apply command too (verified with local Valkey and
  Postgres: instances answer `PLT_LAVORATORE_DO_UNAVAILABLE` until it runs), and DEMO.md runs it once the pods are
  listed, since the image lookup needs the deployment. Lavoratore docs: `config` required for the commands, the
  catalog section no longer says the first instance applies the changes with `command`.
- 2026-11-05: demo uses lavoratore 0.3.0 features: a `Chat` room on hibernating WebSockets and a `jobs` queue with
  a dead letter queue and a `JobLog` object, with dashboard panels, README tests 11 and 12, and DEMO.md steps 5 and
  6. Verified on the cluster: chat across pods, hibernation (activation 1 to 2, ping answered without waking),
  reconnect after deleting the owner; 18 jobs done and 2 dead, and 40 of 40 jobs done with the queue owner deleted.
- 2026-11-05: demo on lavoratore 0.3.0. Its `exports` map hides `lib/durable/ids.js`, so `namespaceKeyId` is
  defined in `index.js`; schema URLs moved to 0.3.0. Counters across pods and an agent tool call verified.
- 2026-11-04: agent: `remind_me` tool (durable reminder delivered to the conversation, verified across a SIGKILL
  and restart) replaces the Sleep row; prompt is a text area, Enter sends; a conversation follows the pod's model.
- 2026-11-04: desk#100 merged: unset profile variables become empty values, desk uses helm 4.5.0.
- 2026-11-04: demo on lavoratore 0.2.0, whose member address defaults to the pod IP: `placement.address`,
  `PLT_POD_IP` and `entrypoint.sh` removed; the image starts `watt-extra` directly.
- 2026-11-04: lavoratore overview already fixed upstream (`51c87b4`); stale generated files discarded and the
  checkout updated to `origin/main`.
- 2026-11-04: out of scope: dashboard buttons for scaling and killing pods (the demo uses `kubectl`), the
  lavoratore metrics in Grafana or ICC, and a load generator (no ICC changes).
- 2026-11-04: decided to keep `PLT_DO_SECRET` hardwired in the Dockerfile: fine for a local demo.
- 2026-11-04: ICC shows the application URL again (icc-3#1136, merged). lavoratore Publish workflow ran and
  released 0.1.1. Demo redeployed with `--no-skew` and a real model through the Vercel AI Gateway. Repository
  committed and pushed to `platformatic/lavoratore-demo`. Helm 4.4.0 restored and 4.5.0 released; the helm
  `MANUAL.md` lists the `notifications` database.
- 2026-11-04: `DEMO.md`: cluster setup with desk, deploy, the Durable Objects and the agent walkthroughs.
- 2026-11-04: app renamed from `objects` to `lavoratore-demo`: folder, Kubernetes workload, ICC Watt, inner Watt
  application ID (so the Valkey keys and object IDs changed and the demo started with empty state). The app
  then moved from `apps/` to the repository root, with one `package.json`; deploy with `--dir .` from the root.
- 2026-11-03: cluster recreated with the `development` profile (`plt-development`) and the demo deployed with the
  agent. README tests 8 to 10 verified on the cluster: tool call across pods, a run interrupted by deleting the
  owner pod resumed on another pod, a sleeping task woken by the alarm on the pod that took the object over.
  The profile's skew protection names the workload `objects-<tag>`; docs updated to select it by label.
- 2026-11-03: pi-durable agent inside a Durable Object (`AgentSession`, [docs/pi-durable-agent.md](docs/pi-durable-agent.md)):
  faux model with scripted answers, `increment_counter` tool calling a `Counter` object, `Reminder` task on the
  alarm. Verified locally: conversation, idempotent submit, tool call, alarm wake-up, and a run interrupted by
  SIGKILL resumed after restart with the retry answered. No change needed in lavoratore.
- 2026-11-03: lavoratore Publish workflow merged (PR #32); `@platformatic/lavoratore`, `-caposquadra` and
  `-replication` 0.1.0 published by hand as private packages. the demo application installs them from npm, verified
  with a local member: API, dashboard and replication work with the published tarballs.
- 2026-11-03: desk got `cluster.k3d.volumes` and `desk deploy --mount` to run the unpublished lavoratore from the
  checkout; reverted the same day once it was decided to publish lavoratore on npm. The demo app now depends on
  the npm packages and deploys with the `development` profile.
- 2026-11-03: the demo application scaffolded: Worker with `Counter`, `Room` and `Alarmed` Durable Objects,
  `lavoratore-caposquadra`, `lavoratore-replication`, Dockerfile and `entrypoint.sh`.
- 2026-11-03: verified locally with two Watt instances and the built image: cross-member calls, replication to
  Postgres, alarms and failover.
- 2026-11-03: cluster `plt-lavoratore` started with the `lavoratore` profile. ICC crashed because the
  `notifications` database was missing from desk's `docker-postgres-init.sql` (desk creates the ICC databases,
  not the chart). Fixed there, as for `workflow`. The cluster was recreated and ICC is up.
- 2026-11-03: the demo application deployed with 3 replicas and the lavoratore mount: pods register in ICC, probes pass,
  cross-pod routing, least-loaded placement and alarms verified through `https://svcs.gw.plt/objects/`.
  Added an index route at `/`. The redeploy rolled all pods: the counters came back on new pods from the
  Postgres replica with their values intact (failover verified).
- 2026-11-03: static dashboard served by the Worker at `/` (members and objects from Valkey, actions, call log),
  deployed with the hostname `lavoratore-demo.plt`.

## Next

- [ ] Measure the replication latency of a turn with a streaming real model: `Streams` writes a row per event and the
  output gate waits for Postgres before each WebSocket message.
- [ ] Merge helm#71: the Publish workflow with automatic version bump, which refuses existing versions.
- [ ] desk kube context fix: stashed as `desk-kube-context-fix-2026-11-04` (`git stash apply 91db9eb` on
      `fix/deploy-kube-context`); open its PR, then change `DEMO.md` and the README back to "desk deploys to the
      profile's context" and drop the `current-context` check.
- [ ] Commit the pending demo changes.

## Later

- [ ] lavoratore branch `feat/do-connect-timeout`: `placement.connectTimeout` (default 2 s) bounds the connection to
      a member which died, and `namespaceKeyId` is exported from `@platformatic/lavoratore/durable`. Once released,
      import it in `index.js` instead of the copy, and bump the demo.
- [ ] Demo: KV (stateless, not coordinator related) and R2 (needs an S3 bucket in the cluster) are not shown; the
      alarm index rebuild command could be a DEMO.md step.
- [ ] Dead members stay in the `<prefix>:members` set in Valkey (only their hash records expire); the dashboard
      shows them greyed out. Coordinator could prune them.
