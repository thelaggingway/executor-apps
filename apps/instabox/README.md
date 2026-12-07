# InstaBox — Executor App

A hybrid Executor app for InstaBox cloud Linux sandboxes combining an `overview` dashboard tool, core MCP tools (`mcp.*`), 43 extended REST v1 tools (`rest.*`), and a custom React UI behind a Workspace API key.

Agents get full sandbox lifecycle control — create, patch, resize, start, stop, wake, fork, restore, inspect logs and metrics, manage ports, files, SSH, desktop access, snapshots, secrets, and GPU queues. By default, deleting snapshots, projects, keys, secrets, or networks is denied upfront, while deleting ephemeral boxes/machines requires interactive `user-approval`.

### Deploy

```bash
executor apps create --name "InstaBox" --files ./apps/instabox
```

Link your InstaBox Workspace API key in Executor and load the bundled `instabox` skill.
