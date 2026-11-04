# Tasks

Task list of the lavoratore demo. Keep it up to date: move items between sections as they progress, and add
the date when an item is done.

## Done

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

- [ ] ICC: open a PR from branch `fix/application-public-url` of icc3 (the Watt header shows the URL again, derived
      from the hostname of the version serving traffic; regression since `8a17c725`, May 2025).
- [ ] desk: open a PR from branch `fix/deploy-kube-context` (deploys pinned to the profile's kube context, early
      failure when the cluster is missing). Found on 2026-11-04 when a deploy after `k3d cluster delete` went to the
      `test-bd-eks-cluster` context and only failed because its SSO token had expired.
- [ ] Redeploy the demo with `--no-skew` and the gateway env file; `agent.js` now makes a conversation follow the
      pod's provider, and the dashboard shows a busy state while an answer is pending (both uncommitted).
- [ ] Optional: a real model behind `PLT_AGENT_PROVIDER` with the key in an env file passed to `desk deploy`.
- [ ] Commit the initial version of `lavoratore-demo` and create the GitHub repository.

## Before releasing the demo

- [ ] Run the lavoratore Publish workflow once (trusted publishers are configured on the three packages; they
      expire if unused for two days).
- [ ] Replace the demo secret in the Dockerfile (`PLT_DO_SECRET`) with a value injected at deploy time.

## Later

- [ ] desk `development` profile: the upstream notifications settings require five `PLT_NOTIFICATIONS_*` variables
      in `.env`, or ICC crash loops on an invalid recipient; placeholder values are in desk's `.env` now. Worth a
      desk fix (skip the email provider when the variables are empty) or a README note.
- [ ] Dashboard: buttons to scale the deployment and kill the owner of an object (needs an API with k8s access).
- [ ] Show the lavoratore metrics (`lavoratore_do_*`) in Grafana or ICC.
- [ ] A load generator to show `least-loaded` placement and the ICC scaler.
- [ ] Add `POD_IP` as a `fieldRef` env variable in desk's deploy, so the entrypoint does not need `hostname -i`.
- [ ] Dead members stay in the `<prefix>:members` set in Valkey (only their hash records expire); the dashboard
      must filter by the record, or coordinator could prune them.
- [ ] Fix the stale sentence in `lavoratore/docs/overview.md` ("Durable Objects are supported on a single node").
- [ ] The database lists in the helm chart's `MANUAL.md` do not mention `notifications` (separate docs PR).
