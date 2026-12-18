import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: instabox
description: "Operate InstaBox cloud Linux sandboxes across overview, mcp.* (core MCP tools), and rest.* (43 extended v1 tools: patch, resize, start, stop, wake, fork, restore, logs, metrics, ports, files, SSH, desktop, snapshots, secrets, GPU queue). Read first before calling InstaBox tools."
---

# InstaBox (Hybrid MCP + REST v1)

This app combines three routers for every linked InstaBox workspace (pass \`accountId\` from \`executor search --namespace instabox\`):

1. **\`tools.instabox.overview\`** — Read-only summary of all linked workspaces (machines + usage). Call with \`{}\` first if you don't know which machine or workspace to target.
2. **\`tools.instabox.mcp.*\` (core MCP tools)** — Standard lifecycle & daily ops: \`list_machines\`, \`get_machine\`, \`create_machine\`, \`exec\`, \`read_file\`, \`write_file\`, \`suspend_machine\`, \`resume_machine\`, \`list_snapshots\`, \`get_usage\`, \`delete_machine\`.
3. **\`tools.instabox.rest.*\` (43 extended REST v1 tools)** — Use whenever \`mcp.*\` doesn't cover the operation:
   - \`rest.machines.*\` — \`patch\` (rename/resize/auto-suspend/networkPolicy), \`start\`, \`stop\`, \`wake\`, \`fork\`, \`restore\`, \`logs\`, \`metrics\`, \`processes\`, \`disk\`, \`history\`, \`usage\`, \`keep_awake\`
   - \`rest.ports.*\` — expose/manage HTTP ports
   - \`rest.files.*\` — signed file uploads/downloads
   - \`rest.ssh.*\` — SSH tokens/certs
   - \`rest.desktop.*\` — desktop/VNC stream URLs
   - \`rest.snapshots.*\` — inspect/create snapshots
   - \`rest.secrets.*\` — select/refresh org secrets on a box
   - \`rest.workspace.*\` — \`templates\`, \`operation\`, \`usage\`, \`usage_machines\`, \`orgs\`, \`org\`, \`gpu_queue\`, \`stats\`

## Copy-Paste Call Examples

\`\`\`json
// 1. Summarize all workspaces (no accountId needed)
{"path": "tools.instabox.overview", "input": {}}

// 2. Wake a suspended machine via REST
{"path": "tools.instabox.rest.machines.wake", "input": {"accountId": "<accountId>", "input": {"id": "<machine-id>"}}}

// 3. Patch auto-suspend or resize via REST
{"path": "tools.instabox.rest.machines.patch", "input": {"accountId": "<accountId>", "input": {"id": "<machine-id>", "autoSuspendAfterSeconds": 1800}}}
\`\`\`

## Guardrails

- **Deletion policy (\`policy.ts\`):** Deleting boxes/machines (\`delete_machine\`) requires **\`user-approval\`**. Deleting snapshots, secrets, keys, or other non-machine resources is **denied by policy** (manual only).
- Always run \`executor describe <path>\` before calling an unfamiliar \`rest.*\` tool to confirm exact field names.
`;

export const instaboxSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
