# Tasks

Task list of the lavoratore demo. Keep it up to date: move items between sections as they progress, and add
the date when an item is done.

## Done

- 2026-11-03: lavoratore Publish workflow merged (PR #32); `@platformatic/lavoratore`, `-caposquadra` and
  `-replication` 0.1.0 published by hand as private packages. `apps/objects` installs them from npm, verified
  with a local member: API, dashboard and replication work with the published tarballs.
- 2026-11-03: desk got `cluster.k3d.volumes` and `desk deploy --mount` to run the unpublished lavoratore from the
  checkout; reverted the same day once it was decided to publish lavoratore on npm. The demo app now depends on
  the npm packages and deploys with the `development` profile.
- 2026-11-03: `apps/objects` scaffolded: Worker with `Counter`, `Room` and `Alarmed` Durable Objects,
  `lavoratore-caposquadra`, `lavoratore-replication`, Dockerfile and `entrypoint.sh`.
- 2026-11-03: verified locally with two Watt instances and the built image: cross-member calls, replication to
  Postgres, alarms and failover.
- 2026-11-03: cluster `plt-lavoratore` started with the `lavoratore` profile. ICC crashed because the
  `notifications` database was missing from desk's `docker-postgres-init.sql` (desk creates the ICC databases,
  not the chart). Fixed there, as for `workflow`. The cluster was recreated and ICC is up.
- 2026-11-03: `apps/objects` deployed with 3 replicas and the lavoratore mount: pods register in ICC, probes pass,
  cross-pod routing, least-loaded placement and alarms verified through `https://svcs.gw.plt/objects/`.
  Added an index route at `/`. The redeploy rolled all pods: the counters came back on new pods from the
  Postgres replica with their values intact (failover verified).
- 2026-11-03: static dashboard served by the Worker at `/` (members and objects from Valkey, actions, call log),
  deployed with the hostname `lavoratore-demo.plt`.

## Next

- [ ] Commit the initial version of `lavoratore-demo` and create the GitHub repository.

## Before releasing the demo

- [ ] Run the lavoratore Publish workflow once (trusted publishers are configured on the three packages; they
      expire if unused for two days).
- [ ] Recreate the cluster with the `development` profile (`k3d cluster delete plt-lavoratore`, then
      `desk cluster up --profile development`) and redeploy `apps/objects` with the README command.
- [ ] Replace the demo secret in the Dockerfile (`PLT_DO_SECRET`) with a value injected at deploy time.

## Later

- [ ] Dashboard: buttons to scale the deployment and kill the owner of an object (needs an API with k8s access).
- [ ] Show the lavoratore metrics (`lavoratore_do_*`) in Grafana or ICC.
- [ ] A load generator to show `least-loaded` placement and the ICC scaler.
- [ ] Add `POD_IP` as a `fieldRef` env variable in desk's deploy, so the entrypoint does not need `hostname -i`.
- [ ] Dead members stay in the `<prefix>:members` set in Valkey (only their hash records expire); the dashboard
      must filter by the record, or coordinator could prune them.
- [ ] Fix the stale sentence in `lavoratore/docs/overview.md` ("Durable Objects are supported on a single node").
- [ ] The database lists in the helm chart's `MANUAL.md` do not mention `notifications` (separate docs PR).
