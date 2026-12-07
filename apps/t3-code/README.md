# T3 Code — Executor App

A REST Executor app for orchestrating self-hosted [T3 Code](https://t3.codes) agent servers (Antigravity, Claude Code, Codex, OpenCode, Pi, Perch, Mistral Vibe) across one or more machines through an auth-gated **T3 Bridge**.

Any Executor client (web bots, mobile, cloud agents, or other coding agents) can inspect fleet health and token expiry (`overview`, `environments.list`), discover enabled providers, exact model slugs, and reasoning options (`capabilities.list`), list/register projects, search and read threads or full git diffs, launch new threads in isolated git worktrees with explicit provider/model/options, send follow-up turns, and stop runaway runs. All reads are auto-approved and all writes (`projects.add`, `threads.start/send/stop`) require `user-approval`. Shares its exact provider ID with [`apps/tasks`](../tasks).

### Deploy

```bash
executor apps create --name "T3 Code" --files ./apps/t3-code
```

Link your self-hosted T3 Bridge URL and Bearer token in Executor and load the bundled `t3-code` skill.
