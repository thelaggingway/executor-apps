import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: instabox
description: "Operate InstaBox cloud Linux sandboxes across overview, mcp.* (core MCP tools), and rest.* (65 extended v1 tools: full create, patch, resize, start, stop/discardMemory, wake, fork, restore, logs, metrics, ports HTTP/TCP, files, SSH, desktop, snapshots, secrets, identities, webhooks, CI, app templates, GPU queue). Read first before calling InstaBox tools."
---

# InstaBox (Hybrid MCP + REST v1)

This app combines three routers for every linked InstaBox workspace (pass \`accountId\` from \`executor search --namespace instabox\`):

1. **\`tools.instabox.overview\`** — Read-only summary of all linked workspaces (machines + usage). Call with \`{}\` first if you don't know which machine or workspace to target.
2. **\`tools.instabox.mcp.*\` (core MCP tools)** — Standard lifecycle & daily ops: \`list_machines\`, \`get_machine\`, \`create_machine\`, \`exec\`, \`read_file\`, \`write_file\`, \`suspend_machine\`, \`resume_machine\`, \`list_snapshots\`, \`get_usage\`, \`delete_machine\`.
3. **\`tools.instabox.rest.*\` (65 extended REST v1 tools)** — Use whenever \`mcp.*\` doesn't cover the operation:
   - \`rest.machines.*\` — \`create\` (full REST v1 flags: \`networkPolicy\`, \`secrets\`, \`identities\`, \`env\`, \`deleteAfterSeconds\`, \`maxRunMinutes\`, \`queue\`, \`gpu\`, \`failFast\`, \`appTemplateId\`), \`patch\` (rename/resize/auto-suspend/\`deleteAfterSeconds\`/\`maxRunMinutes\`/\`networkPolicy\`/\`apply:"restart"\`), \`start\` (\`rescue\`, \`vault\`, \`queue\` object), \`stop\` (\`discardMemory\`), \`wake\`, \`fork\` (\`elsewhere\`), \`restore\`, \`logs\`, \`metrics\`, \`processes\`, \`disk\`, \`history\`, \`history_item\`, \`usage\`, \`connection_info\`, \`keep_awake\`, \`release_lease\`, \`sandbox_app_status\`, \`sandbox_app_open\`, \`sandbox_app_retry\`
   - \`rest.ports.*\` — expose/manage HTTP and raw TCP (\`protocol: "tcp"\`) ports
   - \`rest.files.*\` — signed file uploads/downloads
   - \`rest.ssh.*\` — SSH tokens/certs
   - \`rest.desktop.*\` — desktop/VNC stream URLs and \`stream_state\`
   - \`rest.snapshots.*\` — inspect/create snapshots
   - \`rest.secrets.*\` — select/refresh org secrets on a box
   - \`rest.identities.*\` — list/put org OIDC/JWKS machine identities and attach/read them on sandboxes
   - \`rest.webhooks.*\` — list/get/create/update/test org webhooks, inspect deliveries and retry
   - \`rest.ci.*\` — inspect GitHub Actions runner \`jobs\`, \`job\`, and \`stats\`
   - \`rest.workspace.*\` — \`me\`, \`templates\`, \`catalog_apps\`, \`operation\`, \`usage\`, \`usage_machines\`, \`orgs\`, \`org\`, \`gpu_queue\`, \`cancel_gpu_queue\`, \`stats\`

Note: Session-only dashboard endpoints (such as \`/v1/orgs/{id}/machine-groups\` and \`/v1/machines/{id}/integrations\`) are not accessible with \`ibk_\` API keys and therefore aren't exposed here.

## Copy-Paste Call Examples

\`\`\`json
// 1. Summarize all workspaces (no accountId needed)
{"path": "tools.instabox.overview", "input": {}}

// 2. Stop a paused machine without resuming (discarding saved memory)
{"path": "tools.instabox.rest.machines.stop", "input": {"accountId": "<accountId>", "input": {"id": "<machine-id>", "discardMemory": true}}}

// 3. Patch auto-suspend, deleteAfterSeconds, or outbound network policy via REST
{"path": "tools.instabox.rest.machines.patch", "input": {"accountId": "<accountId>", "input": {"id": "<machine-id>", "autoSuspendAfterSeconds": 1800, "deleteAfterSeconds": 14400}}}
\`\`\`

## Guardrails

- **Deletion policy (\`policy.ts\`):** Deleting boxes/machines (\`delete_machine\`) requires **\`user-approval\`**. Deleting snapshots, secrets, identities, webhooks, keys, or other non-machine resources is **denied by policy** (manual only).
- Always run \`executor describe <path>\` before calling an unfamiliar \`rest.*\` tool to confirm exact field names.
`;

export const instaboxSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
