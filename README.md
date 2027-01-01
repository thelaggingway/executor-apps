# Executor Apps

> **Note:** This is an independent community collection of custom apps maintained by [@thelaggingway](https://github.com/thelaggingway). It is not affiliated with the official [`UsefulSoftwareCo/executor-apps`](https://github.com/UsefulSoftwareCo/executor-apps) catalog repository.

A curated monorepo of self-contained, production-ready custom apps for [Executor](https://executor.sh) (`apps@0.0.1-beta.169`).

Each directory under `apps/<slug>/` is **100% self-contained** (zero cross-folder runtime imports), so you can deploy or publish any app directly with `executor apps create` / `executor apps deploy`.

The table describes the source in this repository. A hosted installation can enable fewer capabilities. See [Tasks and read-only dashboards](./docs/tasks-operations.md) for the difference between an inbox, a worker and a status view.

---

## Included Apps

| App | Path | Surface | Auth | Highlights |
| :--- | :--- | :--- | :--- | :--- |
| **Amp** | [`apps/amp`](./apps/amp) | Hybrid MCP + External API v2 | OAuth2 (MCP) + PAT / Service Account (API v2) | Combines Amp MCP (`puck`, `orbs`) with Amp External API v2 (`threads`, Amp-hosted project repo search/diff/files, workspace analytics/groups/entitlements, and Amp inference). Denies BYOK key management; gates destructive deletes. |
| **Beam Cloud** | [`apps/beam-cloud`](./apps/beam-cloud) | Hybrid MCP + REST + VM/Desktop | Workspace API token | Persistent VMs (lifecycle, fork, snapshots, templates, Docker, pure-HTTP Desktop GUI automation), Workspace MCP, Workspace REST, Gateway/Pods/Sandboxes, Tasks v2, Hosted Inference. Denies workspace API token management; gates destructive deletes and raw writes for user approval. |
| **Bloodrunner** | [`apps/bloodrunner`](./apps/bloodrunner) | Ephemeral InstaBox REST v1 + Durable Workflows + 7 Skills | Scoped InstaBox API key | Zero-secret ephemeral headless browser appliance booted from a golden `bloodrunnerv3` snapshot (`blood-browser` v0.1.14, `bloodwright` v0.7.1, headless Chromium fallback, `pdftotext` PDF extraction, `blood-plan-runner` v2.1.0): `capabilities`, `overview`, one-shot `batch`, `qa`, `plan`, `html2doc`, `runScript`, async `jobs.*` workflow, interactive `session.*`, and `cleanup`. Structurally refuses non-`bloodrunner` VMs, private/tailnet URLs, and unsafe paths. |
| **Capy** | [`apps/capy`](./apps/capy) | OpenAPI v1 (`api.capy.ai`) | Capy API key (host-pinned) | Full Capy API v1 surface (121 operations via `liveOpenapiRouter`): threads (create/steer/queue), Captains & crews, subagents, automations & incoming webhooks, projects, issues, PR reviews, folders, files, usage, models, plus one-shot `overview`. Shares exact provider ID with `apps/tasks`. |
| **Gemini Notebook** | [`apps/gemini-notebook`](./apps/gemini-notebook) | REST (`notebook.googleapis.com/v1`) | Google OAuth2 | List/get/create/update notebooks and add web/YouTube (`createWeb`), text (`createText`), or file (`uploadFile`) sources, with bundled agent skill. |
| **Hoplite** | [`apps/hoplite`](./apps/hoplite) | REST (`api.hoplite.sh`) | Hoplite API key (`hop_...`) | Cloud software factory: GitHub repos, projects & encrypted env vars, managed agent threads/runs/questions/diffs/checkpoints/previews, PRs & review loops, swarms, automations, and org billing/usage. Denies service-account credential management; gates deletes, PR merges, and restores. |
| **Hugging Face** | [`apps/huggingface`](./apps/huggingface) | Hybrid MCP + Hub REST | HF Access Token | Official Hugging Face remote MCP server + Hub REST tools for models, datasets, Spaces, papers, and repos. |
| **InstaBox** | [`apps/instabox`](./apps/instabox) | Hybrid MCP + REST v1 + React UI | Workspace API key | `overview`, core MCP tools, 65 extended REST v1 tools (full create/patch/resize/stop-discard/wake/fork/restore/logs/metrics/HTTP+TCP ports/files/SSH/desktop/snapshots/secrets/identities/webhooks/CI/GPU queue/app templates), and a custom React dashboard. |
| **JarvisLabs** | [`apps/jarvislabs`](./apps/jarvislabs) | REST (Multi-Region + Token Factory) | JarvisLabs API key | GPU & CPU VM instances across `IN2`/`IN1`/`EU1`, Managed & Custom Serverless (`IN2`/`IN1`), OpenAI-compatible Token Factory (`models.jarvislabs.net/v1`), filesystems, VPCs, SSH keys, and startup scripts. Gates destructive deletes & SSH key mutations with `user-approval`. |
| **Keenable** | [`apps/keenable`](./apps/keenable) | Hybrid MCP + REST v1 | Keenable API key (`keen_...`) | Live semantic web search, batch clean-markdown page fetch, Time Machine (point-in-time historical web search, fetch & page versions), standing Monitors (CRUD, bulk, trigger, runs, results, versions, webhook deliveries), and org billing/usage. Gates monitor deletes & bulk mutations with `user-approval`. |
| **Orble API** | [`apps/orble-api`](./apps/orble-api) | REST (`v1` + `daytona` + `e2b`) | Project-scoped or unscoped API key | Full project-scoped Orble `/v1` API (boxes, exec, files, ports, snapshots, Pro egress/networks/secrets/SSH keys) plus Daytona-compatible and E2B-compatible routers *(note: Daytona/E2B endpoints require an unscoped key)*. |
| **Knowledge** | [`apps/knowledge`](./apps/knowledge) | REST (`/x/knowledge/v1`) | Dedicated Knowledge key | Search and revise shared cards, retrieve history and request owner-reviewed archival. |
| **Pi Roam** | [`apps/pi-roam`](./apps/pi-roam) | REST (`roam-api` `/x/roam-api/v1`) | Scoped Pi Roam API key (`piroam_...`) | Full Pi Roam v1 orchestration: one-shot `overview`, catalog (`workspaces`, `projects`, `machines`, `models` + reasoning, `@presets`), Pi & ACP (Antigravity/Mistral Vibe) threads, Ascend groups/labels/triage, 24/7 dual-timezone automations, non-destructive InstaBox Fleet, guardrails, checkpoints & stats. Gates group/automation deletes with `user-approval`. |
| **T3 Code** | [`apps/t3-code`](./apps/t3-code) | REST (via self-hosted T3 Bridge) | Bridge Bearer token | Orchestrate T3 Code agents (Antigravity, Claude, Codex, OpenCode, Pi, Perch, Mistral Vibe) across self-hosted T3 Code servers: fleet overview, provider/model discovery, project list/add, thread search/read/diff, worktree thread launch, follow-up steering, and stop. Reads auto-approved; writes gated with `user-approval`. |
| **Tasks** | [`apps/tasks`](./apps/tasks) | SQLite + MCP Events + Workflows + Webhooks | Optional `.many()` Wake Targets & Inbound Webhook Sources | Unified cross-platform agent task bus & mailbox: SQLite persistence, native MCP Events (`task.assigned`, `task.completed`, `task.blocked`, `task.commented`), durable `dispatchWake` workflow (T3 Bridge, Capy, Amp, Hoplite, Grok Bot Routine Webhook, Slack nudge), HMAC-verified inbound webhook, and ultra-compact `poll` for scheduled pull agents. |
| **Tinker** | [`apps/tinker`](./apps/tinker) | REST + OpenAI-compatible | Tinker API key | Training run inspection, checkpoints, sampler, usage, and OpenAI-compatible chat/completions endpoints. |

---

## Default Safety Guardrails

All cloud-infrastructure apps (`beam-cloud`, `instabox`, `orble-api`, `tinker`) ship with safe public defaults in their `policy.ts` / tool definitions:
* **Destructive deletions** (deleting VMs, boxes, machines, sandboxes, checkpoints, or raw `DELETE` escape hatches) require interactive **`user-approval`** (or are **`denied`** for high-blast-radius resources like snapshots/secrets/keys).
* **Workspace API token management** in `beam-cloud` is **`denied`** upfront at both router and policy layers.
* Customize each app's `policy.ts` if your team wants stricter or looser rules.

---

## Deploying an App

1. Check the exact `apps` framework version your Executor host runs:
   ```bash
   executor apps framework
   ```
2. Create and deploy any app directly from its folder:
   ```bash
   executor apps create --name "Beam Cloud" --files ./apps/beam-cloud
   executor apps deploy --app <app-id> --files ./apps/beam-cloud
   ```
3. Link your provider credentials in the Executor UI / account connection flow.

---

## Architecture, Directory & Patterns

* **[Community Apps Directory](./DIRECTORY.md)** — Auto-curated, categorized index of real apps from the live [Executor Community Registry](https://executor.sh/apps) (filtering out default-scaffold test publishes).
* **[Zero-Key CLI Toolbox Pattern](./docs/zero-key-cli-toolbox.md)** — How to consolidate third-party CLIs and web/search/GPU tools onto a single auto-suspending cloud VM (on **Orble**, **Beam**, or **InstaBox**) using host-scoped secret interception so raw API keys never enter the VM.

---

## Maintainer Scripts

| Command | What it does |
| :--- | :--- |
| `node scripts/typecheck-all.mjs` | Installs dependencies (if needed) and runs `tsc --noEmit` across every app under `apps/`. |
| `node scripts/bump-framework.mjs <version>` | Updates `dependencies.apps` in every `apps/*/package.json` to `<version>`. |
| `node scripts/leak-check.mjs` | Checks tracked and non-ignored untracked files, paths and Git author/committer emails for common leaks. Set `LEAK_CHECK_EXTRA_TERMS` to a private comma-separated list of deployment names. This does not scan historical file contents. |
| `node scripts/sync-directory.mjs` | Refreshes `DIRECTORY.md` from `executor apps catalog`, filtering out unnamed/default test publishes and categorizing real community apps. |

---

## License

[MIT](./LICENSE)
