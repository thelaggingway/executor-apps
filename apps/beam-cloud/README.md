# Beam Cloud — Executor App

A comprehensive hybrid Executor app for [Beam Cloud](https://www.beam.cloud) wiring together **Workspace MCP**, **Workspace REST**, **Persistent VMs & pure-HTTP Desktop GUI automation**, **Gateway/Pods/Sandboxes**, **Tasks v2**, and **Hosted Inference** behind a single Workspace API token.

Any Executor agent can create, fork, snapshot, and resize persistent VMs, run Docker workloads or headless Desktop GUI automation, manage deployments, managed databases, logs, metrics, events, and webhooks, and submit serverless Tasks v2 or inference calls. Workspace API token management is denied upfront at both router and policy layers, while destructive deletes, worker cordon/drain, and raw write escape hatches require explicit `user-approval`.

### Deploy

```bash
executor apps create --name "Beam Cloud" --files ./apps/beam-cloud
```

Link your Beam Cloud Workspace API token in Executor and load the bundled `beam` skill.
