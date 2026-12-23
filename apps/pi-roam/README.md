# Pi Roam

Orchestrate a self-hosted [Pi Roam](https://github.com/thelaggingway/pi-roam-plugins) instance through its standalone **`roam-api`** (`/x/roam-api/v1`) plugin.

## Capabilities

- **Catalog & Overview:** One-shot `overview`, `capabilities`, `workspaces`, `projects`, `machines`, `models` (providers, models & reasoning/thinking levels), Composer `@presets`, and guardrail presets.
- **Pi Threads:** List/filter (by status, project, group, label, parent, search), create (with model/thinking or preset, machine/folder, initial prompt, group, labels, guardrails, auto-continue), inspect, rename, live status, bounded long-poll `waitEvent`, transcript, Markdown/HTML export, send/steer/followUp prompt, stop, reconfigure model/location/compaction/auto-continue/guardrails, manual compact, checkpoints, PR pills, and per-thread stats.
- **ACP Threads (Antigravity & Mistral Vibe):** Discover secret-free ACP providers/models/modes/thought levels, list/create/inspect/export/prompt/stop/resume/fork ACP sessions, and switch `model`, `thoughtLevel`, or `mode`.
- **Ascend Groups, Labels & Triage:** Create/rename/delete groups, list all labels, and organize Pi & ACP threads (group, add/remove/set labels, settle, snooze, pin, unread, 1-level parent nesting).
- **Automations:** Full CRUD + toggle + immediate `run` + run history with dual timezone previews (e.g. `Australia/Sydney` + `Asia/Kolkata`).
- **InstaBox Fleet (non-destructive):** List managed VMs, provision fresh dedicated/shared VMs, wake, and pause (VM deletion remains UI-only).
- **Stats:** Per-thread usage/TTFT/TPS and global `24h`/`7d`/`30d`/`90d` spend/usage summaries.
- **Bundled Agent Skills:**
  - `pi-roam` (`SKILL.md` + `references/recipes.md`) — operating Pi Roam through this Executor app (`overview`, `catalog`, `threads`, `acp`, `triage`, `automations`, `fleet`, `stats`).
  - `pi-roam-api` (`SKILL.md` + `references/endpoints.md`) — operating the underlying `roam-api` v1 HTTP REST endpoints, zero-dep `piroam-api.mjs` CLI, and zero-dep `piroam-mcp.mjs` stdio MCP server directly.

## Setup

1. In Pi Roam, open **Global Settings → API (v1)** (or **Views → API (v1)**) and mint a scoped `piroam_...` key (`read-only` or `orchestrator`).
2. Deploy this app to Executor:
   ```bash
   executor apps create --name "Pi Roam" --files ./apps/pi-roam
   executor apps deploy --app <app-id> --files ./apps/pi-roam
   ```
3. Connect an account in Executor with your Pi Roam HTTPS URL and the `piroam_...` API key.
