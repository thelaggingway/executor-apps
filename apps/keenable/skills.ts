import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: keenable
description: "Search the live web, fetch clean markdown pages, query historical web snapshots (Time Machine), and manage standing Monitors with Keenable across overview, mcp.* (authenticated MCP tools), and rest.* (full REST v1 API). Read first before calling Keenable tools."
---

# Keenable (Hybrid MCP + REST v1)

This app combines three surfaces for every linked Keenable API key (pass \`accountId\` from \`executor search --namespace keenable\`):

1. **\`tools.keenable.overview\`** — Read-only summary of all linked Keenable accounts (API key identity, billing/balance, and monitor counts). Call with \`{}\` first if you need to see linked \`accountId\`s or current balance.
2. **\`tools.keenable.mcp.*\` (authenticated MCP tools)** — Hosted Keenable MCP server (\`https://api.keenable.ai/mcp\`) authenticated with your API key (\`search_web_pages\`, \`fetch_page_content\`, \`get_billing\`, and authenticated monitor tools).
3. **\`tools.keenable.rest.*\` (full REST v1 API)** — Direct typed endpoints on \`https://api.keenable.ai/v1\`:
   - **\`rest.search\`** — Live semantic web search (\`POST /v1/search\`) with \`mode\` (\`pro\` | \`realtime\`), \`site\`, \`exclude_domains\`, date filters, \`objective\`, and \`moderation\`.
   - **\`rest.fetch\`** — Batch clean-markdown page fetch (\`POST /v1/fetch\`, 1–20 URLs).
   - **\`rest.timeMachine.*\`** — Point-in-time web research:
     - \`rest.timeMachine.search\` — Search the web as of a past timestamp (\`as_of\`).
     - \`rest.timeMachine.fetch\` — Read 1–10 pages as they were at a past timestamp.
     - \`rest.timeMachine.versions\` — List captured historical versions of a URL.
   - **\`rest.monitors.*\`** — Full standing-monitor lifecycle:
     - \`list\`, \`stats\`, \`get\`, \`create\`, \`update\`, \`delete\`, \`bulk\`, \`trigger\`, \`runs\`, \`getRun\`, \`results\`, \`versions\`, \`deliveries\`.
   - **\`rest.account.*\`** — \`whoami\` (\`/v1/auth/user\`), \`billing\` (\`/v1/billing\`), \`usage\` (\`/v1/usage\`).

## Copy-Paste Call Examples

\`\`\`json
// 1. Check linked accounts, balance, and monitor counts (no accountId needed)
{"path": "tools.keenable.overview", "input": {}}

// 2. Search the web via REST v1
{"path": "tools.keenable.rest.search", "input": {"accountId": "<accountId>", "input": {"query": "latest TypeScript release notes", "mode": "pro", "max_results": 5}}}

// 3. Search the web as of a past date (Time Machine)
{"path": "tools.keenable.rest.timeMachine.search", "input": {"accountId": "<accountId>", "input": {"query": "Anthropic Claude pricing", "as_of": "2025-06-01T00:00:00Z"}}}

// 4. List active monitors
{"path": "tools.keenable.rest.monitors.list", "input": {"accountId": "<accountId>", "input": {"status": "active", "limit": 20}}}
\`\`\`

## Guardrails

- **Approval policy (\`policy.ts\`):** Deleting monitors (\`rest.monitors.delete\`), bulk monitor operations (\`rest.monitors.bulk\`), and any MCP tool marked destructive require **\`user-approval\`**.
- Always run \`executor describe <path>\` before calling an unfamiliar \`rest.*\` tool to confirm exact field names.
`;

export const keenableSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
