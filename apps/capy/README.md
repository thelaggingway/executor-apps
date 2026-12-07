# Capy — Executor App

A full-surface Executor app for [Capy](https://capy.ai) cloud agent swarms, dynamically compiled from Capy's official OpenAPI v1 specification (`https://docs.capy.ai/openapi.json`) via `liveOpenapiRouter` alongside a one-shot `overview` summary tool.

It exposes all 121 Capy API v1 operations across projects, threads (idempotent create, steer, queue, interrupt), Captains & crews, subagents, issues, PR reviews, automations & incoming webhooks, folders, files, usage, and models. Credentials are host-pinned strictly to `api.capy.ai` and share the exact same provider ID as [`apps/tasks`](../tasks), so one linked Capy API key works across both apps. Destructive deletes, removals, and webhook URL rotations are gated with `user-approval`.

### Deploy

```bash
executor apps create --name "Capy" --files ./apps/capy
```

Connect a personal Capy API key (Settings → API) in Executor and load the bundled `capy` skill.
