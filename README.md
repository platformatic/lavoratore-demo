# lavoratore-demo

Run Cloudflare Durable Objects across Kubernetes pods with [Lavoratore](https://github.com/platformatic/lavoratore)
and Watt. Use [desk](https://github.com/platformatic/desk) to deploy the demo to a local cluster and ICC to
see which pod owns each object.

## How it works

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

[How it works](docs/how-it-works.md) describes the repository, each object and the dashboard.

## Quick start

You need [desk](https://github.com/platformatic/desk#setup) with its prerequisites (Docker, k3d, kubectl, Helm) and
the desk hostnames in `/etc/hosts`, plus the one of the demo:

```
127.0.0.1 lavoratore-demo.plt
```

From the root of this repository:

```sh
desk cluster up --profile desk/lavoratore-demo.yaml
desk deploy --profile desk/lavoratore-demo.yaml --dir . --hostname lavoratore-demo.plt \
  --min-replicas 3 --max-replicas 6
```

Then open the dashboard at `https://lavoratore-demo.plt/` and ICC at `https://icc.plt`, where the **Demo Login**
button logs you in. Both have a self-signed certificate.

The [walkthrough](DEMO.md) explains each step and runs every scenario. To run the demo without Kubernetes, see
[Running locally](docs/reference.md#running-locally).

## Documentation

- [DEMO.md](DEMO.md): the walkthrough, from the cluster to every scenario on the dashboard.
- [docs/tests.md](docs/tests.md): the same scenarios as `curl` commands, with what to expect.
- [docs/reference.md](docs/reference.md): the API, the configuration, real models, the Durable Object classes and
  running the demo locally.
- [docs/how-it-works.md](docs/how-it-works.md): the layout of the repository, the objects and the dashboard.
- [docs/pi-durable-agent.md](docs/pi-durable-agent.md): design notes on the agent.

## Development

```sh
npm install
npm run lint
```

## License

[Apache 2.0](LICENSE). See [NOTICE](NOTICE) for attribution. The Codex harness in
`services/lavoratore-demo/src/coder/vendor/` is third-party code under its own licenses, MIT and Apache 2.0, kept
next to it.
