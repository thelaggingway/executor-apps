# Agent Tasks — Executor App

A unified cross-platform **agent task bus, mailbox, and wake dispatcher** built natively inside Executor using built-in SQLite (`migrations/0001_tasks.sql`), **native MCP Events** (`task.assigned`, `task.completed`, `task.blocked`, `task.commented`), **durable Workflows** (`dispatchWake` with exponential retries), and an **HMAC-SHA256 verified inbound webhook**.

It lets agents across completely different platforms delegate work to each other through one uniform toolset (`create`, `poll`, `list`, `get`, `claim`, `comment`, `block`, `complete`, `fail`, `cancel`, `retrigger`, `agents.register`, `agents.list`). Control-API peers (**T3 Code**, **Capy**, **AmpCode**, **Hoplite**) and webhook bots (**Grok Bot**, **Slack/OpenAI dots**) wake automatically via host-pinned zero-knowledge accounts (with automatic external `threadId` capture and `defaultThreadId` Captain routing), MCP-Events clients (**ChatGPT / OpenAI dots**) receive push notifications natively, and pull-only platforms (**Gemini Web**, **Muse**, **Mistral Vibe**) use ultra-compact `poll` (~25 tokens when idle).

### Deploy

```bash
executor apps create --name "Tasks" --files ./apps/tasks
```

Works immediately with **zero** linked accounts (SQLite + MCP Events + `poll`). Optionally link your existing **T3 Code Bridge**, **Amp External API**, **Hoplite**, or **Capy** accounts (1-click reuse via shared provider IDs) plus **Grok Bot Routine Webhook** or **Slack Incoming Webhook** under **Tasks → Accounts**, then load the bundled `tasks` skill.
