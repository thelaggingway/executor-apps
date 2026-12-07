# Hoplite — Executor App

A complete REST Executor app for the [Hoplite](https://hoplite.sh) cloud software factory (`api.hoplite.sh`), authenticating with a Personal or least-privilege Service Account API key (`hop_...`) host-pinned strictly to `api.hoplite.sh`.

It exposes workspace `overview`, GitHub repos, projects and encrypted env vars, managed agent threads/runs/questions/diffs/checkpoints/previews, pull requests and review loops, swarms, scheduled/webhook automations, and org billing/usage. Service-account credential management and rotation are denied upfront, while destructive deletes, env-var writes, PR merges, checkpoint restores, and workspace resets require explicit `user-approval`. Shares its exact provider ID with [`apps/tasks`](../tasks) for one-click reuse.

### Deploy

```bash
executor apps create --name "Hoplite" --files ./apps/hoplite
```

Link your Hoplite API key in Executor and load the bundled `hoplite` skill.
