# Orble API — Executor App

A full REST Executor app for [Orble](https://orble.tech) Linux VMs ("boxes") supporting project-scoped `/v1` APIs (`v1.*`) alongside Daytona-compatible (`daytona.*`) and E2B-compatible (`e2b.*`) routers.

Agents can create and manage Linux boxes, run shell commands (`exec`), read/write files, expose shared ports, manage snapshots, and work with Pro egress rules, networks, secrets, and SSH keys — making it ideal as the foundation for the [Zero-Key CLI Toolbox Pattern](../../docs/zero-key-cli-toolbox.md). Deleting snapshots, projects, keys, secrets, or networks is denied upfront, while deleting ephemeral boxes/sandboxes and raw `DELETE` escape hatches require `user-approval`. *(Note: Daytona and E2B routers require an unscoped API key.)*

### Deploy

```bash
executor apps create --name "Orble API" --files ./apps/orble-api
```

Link a project-scoped (or unscoped) Orble API key in Executor and load the bundled `orble-api` skill.
