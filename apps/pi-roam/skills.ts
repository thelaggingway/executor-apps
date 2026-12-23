import { fileSkill } from "apps/skills";

const EXECUTOR_SKILL_MD = `---
name: pi-roam
description: "Orchestrate a self-hosted Pi Roam instance through the pi-roam Executor app. Discover workspaces, projects, machines, providers, models (with reasoning levels) and @presets; create, steer, stop, configure and export Pi & ACP (Antigravity, Mistral Vibe) threads; manage Ascend groups, labels and triage; schedule 24/7 dual-timezone automations; wake/pause/provision InstaBox Fleet VMs; configure guardrails, compaction and auto-continue; and inspect checkpoints & stats."
---

# Pi Roam Orchestration (Executor App)

Operate any connected Pi Roam instance running the standalone \`roam-api\` plugin (\`/x/roam-api/v1\`). Every request executes under the issuing owner's live Pi Roam permissions and is strictly constrained by the connected API key's scopes (\`read-only\` or \`orchestrator\`).

> Looking for direct HTTP / \`curl\`, the zero-dependency \`piroam-api.mjs\` CLI, or the standalone stdio MCP server \`piroam-mcp.mjs\`? Load the companion skill **\`pi-roam-api\`** (\`executor skills --app pi-roam --name pi-roam-api\`).

## Quick Orientation

1. Call \`overview\` first (no \`accountId\` needed) to list connected Pi Roam instances, their \`accountId\`s, key scopes, workspaces, recent threads, automations, InstaBox Fleet VMs, and 7-day spend/usage.
2. For all other routers, pass \`{ accountId: "<ACCOUNT_ID>", input: { ... } }\`.
3. Never guess provider, model, machine, or group IDs — discover them with \`catalog.models\`, \`catalog.presets\`, \`catalog.machines\`, \`acp.providers\`, and \`triage.listGroups\`.

## Complete Tool Map & Guardrails

| Router | Operations | Approval |
| --- | --- | --- |
| \`overview\` | Multi-instance snapshot: capabilities, workspaces, recent threads, automations, fleet VMs, 7d stats | Auto-approved |
| \`catalog\` | \`capabilities\`, \`workspaces\`, \`projects\`, \`machines\`, \`models\`, \`presets\`, \`guardrailPresets\` | Auto-approved |
| \`threads\` | \`list\`, \`create\`, \`get\`, \`rename\`, \`status\`, \`waitEvent\`, \`transcript\`, \`export\`, \`send\`, \`stop\`, \`setModel\`, \`setLocation\`, \`setCompaction\`, \`compact\`, \`getAutoContinue\`, \`setAutoContinue\`, \`getGuardrails\`, \`setGuardrails\`, \`checkpoints\`, \`stats\`, \`pulls\` | Auto-approved |
| \`acp\` | \`providers\`, \`list\`, \`create\`, \`get\`, \`export\`, \`prompt\`, \`stop\`, \`resume\`, \`fork\`, \`configure\` (Antigravity & Mistral Vibe) | Auto-approved |
| \`triage\` | \`listGroups\`, \`createGroup\`, \`updateGroup\`, \`deleteGroup\` (\`user-approval\`), \`listLabels\`, \`setGroup\`, \`patchLabels\`, \`setSettled\`, \`setSnooze\`, \`setPinned\`, \`setUnread\`, \`setParent\` | Auto-approved (deletes gated) |
| \`automations\` | \`list\`, \`create\`, \`get\`, \`update\`, \`deleteAutomation\` (\`user-approval\`), \`toggle\`, \`run\`, \`runs\` | Auto-approved (deletes gated) |
| \`fleet\` | \`list\`, \`create\`, \`wake\`, \`pause\` | Auto-approved |
| \`stats\` | \`summary\` (\`24h\`, \`7d\`, \`30d\`, \`90d\`) | Auto-approved |

## Choosing the Right Surface

- **Standard coding/research thread (\`threads.create\`):** Best default. Supports any native or Bifrost provider + explicit \`thinking\` reasoning level (or saved \`@preset\`), target \`machine\` + \`folder\` (host, Tailscale SSH, or InstaBox Fleet VM), initial \`prompt\`, Ascend \`group\`/\`labels\`/\`parent\`, locked \`guardrails\`, and opt-in \`autoContinue\` in **one atomic call**.
- **Antigravity or Mistral Vibe (\`acp.create\`):** Use when you specifically need Google Antigravity or Mistral Vibe over ACP v1. Pass \`providerId\` (from \`acp.providers\`), \`folder\`, optional \`model\`, \`thoughtLevel\` (reasoning), \`mode\`, and \`prompt\`. Switch mid-thread via \`acp.configure\`.
- **Child / sandboxed execution (\`fleet.create\` + \`threads.create\`):** Provision a fresh InstaBox VM (\`shared: false\` for 1-thread-1-VM isolation, or \`shared: true\` for multi-thread / parallel git worktrees), then pass its \`id\` as \`machine\` and \`/workspace\` as \`folder\`. Attach locked \`guardrails\` (\`{ enabled: true, presetId: "read-only" | "safe-dev", locked: true }\`) when delegating untrusted or autonomous child work.
- **24/7 recurring work (\`automations.create\`):** Runs on the Pi Roam host scheduler even when no browser is open. Always check dual timezone previews (\`nextRunPrimary\` / \`nextRunSecondary\`, e.g. \`Australia/Sydney\` + \`Asia/Kolkata\`) after creating or editing.

## Operational Discipline

- **Wait without busy-polling:** Use \`threads.waitEvent\` (\`waitMs\` up to \`25000\`, passing the previous \`cursor\`) to wait for run state transitions cleanly.
- **Idempotent prompts:** Pass a stable \`requestId\` on \`threads.send\` (and \`threads.create\` with \`prompt\`) so retries never double-submit.
- **Respect the non-destructive boundary:** The v1 API intentionally never exposes API key management, OAuth/sign-in, Secrets vault, or deletion of threads, projects, machines, or InstaBox VMs. Never try to work around that boundary.
- **Clean up with triage, not deletion:** When delegated work finishes, organize threads with \`triage.setSettled({ settled: true })\`, \`triage.patchLabels\`, or \`triage.setGroup\`.

See **[references/recipes.md](references/recipes.md)** for copy-paste JSON call recipes across every router.
`;

const EXECUTOR_RECIPES_MD = `# Pi Roam Executor Recipes

Replace \`<ACCOUNT_ID>\` with the connected \`piRoam\` account ID from \`overview\`.

## 1. One-Shot Status Snapshot
\`\`\`json
{"path": "tools[\\"pi-roam\\"].overview", "input": {"threadLimit": 15}}
\`\`\`

## 2. Discover Providers, Models (with Reasoning Levels), Presets & Machines
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].catalog.models",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {"query": "claude"}}
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].catalog.presets",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {}}
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].catalog.machines",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {}}
}
\`\`\`

## 3. Launch a Pi Thread with Model + Reasoning + Group + Labels + Locked Guardrails
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].threads.create",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "name": "Audit API rate limiter",
      "provider": "<PROVIDER_ID>",
      "model": "<MODEL_ID>",
      "thinking": "high",
      "machine": "<MACHINE_ID>",
      "folder": "/workspace/repo",
      "group": "<GROUP_ID>",
      "labels": ["audit", "backend"],
      "parent": "<PARENT_THREAD_ID>",
      "guardrails": {"enabled": true, "presetId": "read-only", "locked": true},
      "autoContinue": {"enabled": true, "maxRetries": 3},
      "prompt": "Audit the rate limiter for race conditions and report concrete findings."
    }
  }
}
\`\`\`

## 4. Steer or Follow-Up on a Running Thread + Wait Cleanly + Export Markdown
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].threads.send",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "threadId": "<THREAD_ID>",
      "prompt": "Focus only on sliding-window memory growth.",
      "whenBusy": "steer",
      "requestId": "steer-rate-limit-1"
    }
  }
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].threads.waitEvent",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {"threadId": "<THREAD_ID>", "waitMs": 20000}
  }
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].threads.export",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {"threadId": "<THREAD_ID>", "format": "md"}
  }
}
\`\`\`

## 5. Launch & Configure an ACP Thread (Google Antigravity or Mistral Vibe)
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].acp.providers",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {}}
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].acp.create",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "providerId": "<ACP_PROVIDER_ID>",
      "folder": "/workspace/repo",
      "name": "Vibe Code Review",
      "model": "<ACP_MODEL_ID>",
      "thoughtLevel": "high",
      "prompt": "Review recent commits and summarize regressions."
    }
  }
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].acp.configure",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "threadId": "<ACP_THREAD_ID>",
      "thoughtLevel": "medium"
    }
  }
}
\`\`\`

## 6. Organize Threads with Groups, Labels & Triage (Works for Pi & ACP)
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].triage.createGroup",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {"name": "Release v1", "color": "blue"}}
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].triage.patchLabels",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {"threadId": "<THREAD_ID>", "add": ["verified"], "remove": ["wip"]}
  }
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].triage.setSettled",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {"threadId": "<THREAD_ID>", "settled": true}}
}
\`\`\`

## 7. Schedule a 24/7 Weekday Automation (Sydney + IST) and Trigger Immediately
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].automations.create",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "name": "Morning CI Digest",
      "prompt": "Summarize overnight CI failures and open PRs.",
      "timezone": "Australia/Sydney",
      "secondaryTimezone": "Asia/Kolkata",
      "schedule": {"type": "fixed_time", "timeOfDay": "09:00", "weekdays": [1, 2, 3, 4, 5]}
    }
  }
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].automations.run",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {"automationId": "<AUTOMATION_ID>"}}
}
\`\`\`

## 8. Provision, Wake, or Pause an InstaBox Fleet VM
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].fleet.create",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {"name": "sandbox-bench", "template": "universal", "shared": false}
  }
}
\`\`\`
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].fleet.wake",
  "input": {"accountId": "<ACCOUNT_ID>", "input": {"boxId": "<MACHINE_ID>"}}
}
\`\`\`
`;

const DIRECT_API_SKILL_MD = `---
name: pi-roam-api
description: "Operate Pi Roam's roam-api v1 REST endpoints directly over HTTPS, via the zero-dependency piroam-api.mjs CLI, or via the zero-dependency piroam-mcp.mjs stdio MCP server. Covers Bearer auth, hardening rules, scope presets, rate limits, error envelope, and the full endpoint catalog."
---

# Pi Roam Direct v1 API, CLI & Stdio MCP

Use this skill when interacting with a Pi Roam instance **directly** (from a shell script, CI job, remote agent, or local MCP client) rather than through Executor's \`pi-roam\` app.

## Base URL & Authentication

- **Base URL:** \`https://<your-pi-roam-host>/x/roam-api/v1\`
- **Header:** \`Authorization: Bearer piroam_<12-hex-id>_<secret>\`
- **Minting / Revoking Keys:** Strictly owner-only inside the Pi Roam web UI (**Global Settings → API (v1)**, **Views → API (v1)**, or **Your Preferences → API (v1)**). Plaintext tokens are shown **once** on creation and stored only as SHA-256 digests.

### Hardening & Limits
- **Never** pass credentials in query strings (\`?token=\`, \`?api_key=\`, \`?key=\` → \`400 query_credential_forbidden\`).
- Cross-site browser requests (\`Sec-Fetch-Site: cross-site\`) are rejected (\`403 cross_site_forbidden\`).
- Pi sign-in tokens never authenticate v1 API endpoints (\`401 invalid_token\`).
- Every response sets \`Cache-Control: no-store\` and \`X-Request-Id: <uuidv7>\`.
- **Rate limits (per key, sliding window):** 120 reads/min, 30 mutations/min (\`429 rate_limited\` with \`Retry-After\`).
- **Response envelope:**
  - Success: \`{ "ok": true, "data": ..., "requestId": "..." }\`
  - Error: \`{ "ok": false, "error": { "code": "...", "message": "..." }, "requestId": "..." }\`

## Scope Presets

- **\`read-only\`:** \`catalog:read\`, \`threads:read\`, \`transcripts:read\`, \`acp:read\`, \`triage:read\`, \`pulls:read\`, \`automations:read\`, \`fleet:read\`, \`guardrails:read\`, \`checkpoints:read\`, \`stats:read\`.
- **\`orchestrator\`:** All \`read-only\` scopes plus \`threads:create\`, \`prompts:send\`, \`runs:stop\`, \`threads:configure\`, \`acp:operate\`, \`triage:write\`, \`automations:write\`, \`automations:run\`, \`fleet:manage\`, \`guardrails:write\`.
- **Never exposed to API keys:** API key CRUD, Pi sign-in/OAuth, ACP login/binary config, \`roam.secrets\` vault, or deletion of threads, projects, machines, or InstaBox VMs.

## Zero-Dependency Clients (in \`pi-roam-plugins/roam-api/clients/\`)

\`\`\`bash
export PIROAM_API_URL="https://<your-pi-roam-host>"
export PIROAM_API_KEY="piroam_..."

# 1. CLI (zero npm dependencies, Node ESM)
node roam-api/clients/piroam-api.mjs capabilities
node roam-api/clients/piroam-api.mjs models
node roam-api/clients/piroam-api.mjs threads list --status working
node roam-api/clients/piroam-api.mjs threads create --name "Smoke" --preset deep --prompt "Hello"
node roam-api/clients/piroam-api.mjs acp providers
node roam-api/clients/piroam-api.mjs automations list
node roam-api/clients/piroam-api.mjs fleet list

# 2. Stdio MCP server (dynamically filters tools/list against GET /capabilities)
# command: node
# args: ["/path/to/pi-roam-plugins/roam-api/clients/piroam-mcp.mjs"]
# env: { "PIROAM_API_URL": "https://<your-pi-roam-host>", "PIROAM_API_KEY": "piroam_..." }
\`\`\`

See **[references/endpoints.md](references/endpoints.md)** for the complete Phase 1 REST endpoint reference table.
`;

const ENDPOINTS_MD = `# Pi Roam v1 REST Endpoint Reference

All paths are relative to \`https://<host>/x/roam-api/v1\`.

## Discovery (\`catalog:read\`)
| Method | Path | Notes |
| --- | --- | --- |
| \`GET\` | \`/capabilities\` | Key scopes, version, basePath, and permitted endpoint catalog |
| \`GET\` | \`/workspaces\` | List Pi root + project workspaces |
| \`GET\` | \`/projects\` | List Coding project workspaces |
| \`GET\` | \`/machines\` | List machines (\`?workspace=\`) |
| \`GET\` | \`/models\` | List providers, chat models, \`thinkingLevels\`, context windows & pricing (\`?provider=&query=&workspace=\`) |
| \`GET\` | \`/presets\` | List Composer \`@presets\` |

## Pi Threads
| Method | Path | Scope | Notes |
| --- | --- | --- | --- |
| \`GET\` | \`/threads\` | \`threads:read\` | Filters: \`status\`, \`project\`/\`projectId\`, \`group\`, \`label\`, \`parent\`/\`parentId\`, \`search\`, \`sinceMs\`, \`untilMs\`, \`limit\` (<=200). Returns \`{ items, total }\` |
| \`POST\` | \`/threads\` | \`threads:create\` | Body: \`name\`, \`workspace\`, \`provider\`+\`model\`+\`thinking\` OR \`preset\`, \`machine\`+\`folder\`, optional \`prompt\`+\`requestId\` (\`prompts:send\`), \`group\`/\`labels\`/\`parent\` (\`triage:write\`), \`guardrails\` (\`guardrails:write\`), \`autoContinue\` |
| \`GET\` | \`/threads/:id\` | \`threads:read\` | Name, active model/thinking, location, main conversation, conversations |
| \`PATCH\` | \`/threads/:id\` | \`threads:configure\` | Body: \`{ name }\` |
| \`GET\` | \`/threads/:id/status\` | \`threads:read\` | Live run state & conversations |
| \`GET\` | \`/threads/:id/events\` | \`threads:read\` | Bounded long-poll (\`?cursor=&waitMs=\`, max 25000ms) |
| \`GET\` | \`/threads/:id/transcript\` | \`transcripts:read\` | Paginated entries (\`?conversation=&order=descending\|ascending&limit=\`, max 100) |
| \`GET\` | \`/threads/:id/export\` | \`transcripts:read\` | Paginated export (\`?format=md\|html\`) |
| \`POST\` | \`/threads/:id/prompts\` | \`prompts:send\` | Body: \`{ prompt\|text, whenBusy\|delivery: "followUp"\|"steer", conversation?, requestId? }\` |
| \`POST\` | \`/threads/:id/stop\` | \`runs:stop\` | Abort active run (\`?conversation=\`) |
| \`PUT\` | \`/threads/:id/model\` | \`threads:configure\` | Body: \`{ provider, model, thinking? }\` |
| \`PUT\` | \`/threads/:id/location\` | \`threads:configure\` | Body: \`{ machine, folder }\` |
| \`PUT\` | \`/threads/:id/compaction\` | \`threads:configure\` | Body: \`{ enabled?, reserveTokens?, conversation? }\` |
| \`POST\` | \`/threads/:id/compact\` | \`threads:configure\` | Body: \`{ instructions?, conversation? }\` |
| \`GET\` | \`/threads/:id/auto-continue\` | \`threads:read\` | Read transient-drop auto-continue policy |
| \`PUT\` | \`/threads/:id/auto-continue\` | \`threads:configure\` | Body: \`{ enabled, maxRetries?, baseDelaySeconds?, continueOnLength? }\` |

## ACP Threads (Antigravity & Mistral Vibe)
| Method | Path | Scope | Notes |
| --- | --- | --- | --- |
| \`GET\` | \`/acp/providers\` | \`acp:read\` | Secret-free provider list with models, modes & configOptions |
| \`GET\` | \`/acp/threads\` | \`acp:read\` | List ACP sessions |
| \`POST\` | \`/acp/threads\` | \`acp:operate\` | Body: \`{ providerId, folder, name?, workspace?, model?, thoughtLevel?, mode?, prompt? }\` |
| \`GET\` | \`/acp/threads/:id\` | \`acp:read\` | Full ACP state + transcript (\`?workspace=\`) |
| \`GET\` | \`/acp/threads/:id/export\` | \`acp:read\` | Export ACP transcript (\`?format=md\|html\`) |
| \`POST\` | \`/acp/threads/:id/prompts\` | \`acp:operate\` | Body: \`{ prompt\|text }\` |
| \`POST\` | \`/acp/threads/:id/stop\` | \`acp:operate\` | Cancel active ACP turn |
| \`POST\` | \`/acp/threads/:id/resume\` | \`acp:operate\` | Reconnect/resume ACP session |
| \`POST\` | \`/acp/threads/:id/fork\` | \`acp:operate\` | Fork ACP session |
| \`PUT\` | \`/acp/threads/:id/config\` | \`acp:operate\` | Body: \`{ model?, thoughtLevel?, mode?, configId?, value? }\` |

## Groups, Labels & Triage (Pi & ACP)
| Method | Path | Scope | Notes |
| --- | --- | --- | --- |
| \`GET\` | \`/triage/groups\` | \`triage:read\` | List Ascend groups |
| \`POST\` | \`/triage/groups\` | \`triage:write\` | Body: \`{ name, color? }\` |
| \`PATCH\` | \`/triage/groups/:id\` | \`triage:write\` | Body: \`{ name?, color? }\` |
| \`DELETE\` | \`/triage/groups/:id\` | \`triage:write\` | Deletes group; threads stay intact |
| \`GET\` | \`/triage/labels\` | \`triage:read\` | Returns \`[{ label, count }]\` |
| \`PUT\` | \`/threads/:id/triage/group\` | \`triage:write\` | Body: \`{ group\|groupId }\` |
| \`PATCH\` | \`/threads/:id/triage/labels\` | \`triage:write\` | Body: \`{ add?, remove?, set? }\` |
| \`PUT\` | \`/threads/:id/triage/settled\` | \`triage:write\` | Body: \`{ settled }\` |
| \`PUT\` | \`/threads/:id/triage/snooze\` | \`triage:write\` | Body: \`{ until }\` (\`0\` wakes) |
| \`PUT\` | \`/threads/:id/triage/pinned\` | \`triage:write\` | Body: \`{ pinned }\` |
| \`PUT\` | \`/threads/:id/triage/unread\` | \`triage:write\` | Body: \`{ unread }\` |
| \`PUT\` | \`/threads/:id/triage/parent\` | \`triage:write\` | Body: \`{ parent\|parentId }\` (1-level nesting) |
| \`GET\` | \`/threads/:id/pulls\` | \`pulls:read\` | Detected GitHub PR status pills |

## Automations, Fleet, Guardrails, Checkpoints & Stats
| Method | Path | Scope | Notes |
| --- | --- | --- | --- |
| \`GET\` | \`/automations\` | \`automations:read\` | Includes \`nextRunPrimary\` & \`nextRunSecondary\` |
| \`POST\` | \`/automations\` | \`automations:write\` | Create \`fixed_time\` / \`interval\` / \`once\` schedule |
| \`GET\` | \`/automations/:id\` | \`automations:read\` | Automation + recent runs |
| \`PATCH\` | \`/automations/:id\` | \`automations:write\` | Patch schedule/prompt/model/target |
| \`DELETE\` | \`/automations/:id\` | \`automations:write\` | Delete automation |
| \`POST\` | \`/automations/:id/toggle\` | \`automations:write\` | Pause/resume |
| \`POST\` | \`/automations/:id/run\` | \`automations:run\` | Trigger immediately |
| \`GET\` | \`/automations/runs\` | \`automations:read\` | Recent runs (\`?automationId=&limit=\`) |
| \`GET\` | \`/fleet/boxes\` | \`fleet:read\` | List InstaBox Fleet VMs |
| \`POST\` | \`/fleet/boxes\` | \`fleet:manage\` | Provision dedicated/shared VM |
| \`POST\` | \`/fleet/boxes/:id/wake\` | \`fleet:manage\` | Wake paused/stopped VM |
| \`POST\` | \`/fleet/boxes/:id/pause\` | \`fleet:manage\` | Suspend running VM |
| \`GET\` | \`/guardrails/presets\` | \`guardrails:read\` | Built-in + custom guardrail presets |
| \`GET\` | \`/threads/:id/guardrails\` | \`guardrails:read\` | Policy + effectiveRules |
| \`PUT\` | \`/threads/:id/guardrails\` | \`guardrails:write\` | Set/lock thread guardrails |
| \`GET\` | \`/threads/:id/checkpoints\` | \`checkpoints:read\` | Per-turn git-object checkpoints |
| \`GET\` | \`/threads/:id/stats\` | \`stats:read\` | Token/cost/TTFT/TPS totals |
| \`GET\` | \`/stats/summary\` | \`stats:read\` | Aggregated report (\`?range=24h\|7d\|30d\|90d\`) |
`;

export const piRoamSkill = fileSkill([
  { path: "SKILL.md", content: EXECUTOR_SKILL_MD },
  { path: "references/recipes.md", content: EXECUTOR_RECIPES_MD },
]);

export const piRoamApiDirectSkill = fileSkill([
  { path: "SKILL.md", content: DIRECT_API_SKILL_MD },
  { path: "references/endpoints.md", content: ENDPOINTS_MD },
]);
