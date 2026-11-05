# Tasks

Task list of the lavoratore demo. Keep it up to date: move items between sections as they progress, and add
the date when an item is done.

## Done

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

- [ ] Merge helm#71: the Publish workflow with automatic version bump, which refuses existing versions.
- [ ] desk kube context fix: stashed as `desk-kube-context-fix-2026-11-04` (`git stash apply 91db9eb` on
      `fix/deploy-kube-context`); open its PR, then change `DEMO.md` and the README back to "desk deploys to the
      profile's context" and drop the `current-context` check.
- [ ] Commit the pending demo changes.

## Later

- [ ] Dead members stay in the `<prefix>:members` set in Valkey (only their hash records expire); the dashboard
      shows them greyed out. Coordinator could prune them.
