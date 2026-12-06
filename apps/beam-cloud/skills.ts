import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: beam
description: "Operate Beam Cloud across persistent VMs (lifecycle, snapshots, templates, fork, Docker, Desktop GUI automation, ports, egress), Workspace MCP, Workspace REST (apps, deployments, managed databases, logs, metrics, events, webhooks), Gateway/Pods/Sandboxes, Tasks v2, and Hosted Model Inference. Read first before calling Beam tools."
---

# Beam Cloud (Hybrid MCP + REST + VM/Desktop Suite)

This app exposes **seven** surfaces for every linked Beam Cloud workspace (pass \`accountId\` from \`executor search --namespace beam-cloud\`):

1. **\`tools["beam-cloud"].overview\`** — One-shot read-only summary of all linked workspaces: workspace info/limits, persistent VMs, active containers, deployments, and managed databases.
2. **\`tools["beam-cloud"].vm.*\`** — Full persistent VM suite:
   - **Lifecycle:** \`list\`, \`get\`, \`create\`, \`update\`, \`start\`, \`wake\`, \`pause\`, \`stop\`, \`touch\`, \`delete_vm\`
   - **Snapshots, Templates & Fork:** \`fork\`, \`snapshot_create\`, \`snapshot_list\`, \`snapshot_fork\`, \`snapshot_delete\`, \`template_create\`, \`template_list\`, \`template_delete\`
   - **Ports & Traffic Auth:** \`port_expose\`, \`port_unexpose\`, \`port_bind\`, \`port_access_url\`, \`port_traffic_token\`, \`port_traffic_token_rotate\`
   - **Exec, Processes, Filesystem & Docker:** \`exec\`, \`processes\`, \`process_kill\`, \`fs_list\`, \`fs_stat\`, \`fs_read\`, \`fs_write\`, \`fs_mkdir\`, \`fs_find\`, \`fs_replace\`, \`fs_rm\`, \`docker_exec\`
   - **Desktop GUI Automation (pure HTTP):** \`desktop_screenshot\`, \`desktop_screen_size\`, \`desktop_resize\`, \`desktop_move_mouse\`, \`desktop_click\`, \`desktop_scroll\`, \`desktop_drag\`, \`desktop_press\`, \`desktop_write\`, \`desktop_launch\`, \`desktop_record_start\`, \`desktop_record_stop\`
3. **\`tools["beam-cloud"].mcp.*\`** — Live proxy of Beam's hosted Workspace MCP (\`https://app.beam.cloud/api/v1/mcp\`) for \`whoami\` (credits), brokered/plaintext secrets (\`create_secret\`, \`list_secrets\`, \`update_secret\`), \`api_routes\`, and VM tools.
4. **\`tools["beam-cloud"].workspace.*\`** — Workspace REST (\`/api/v1\`, auto-resolves \`{ws}\`): apps, deployments, managed databases (Postgres/Redis/MySQL/MongoDB), tasks, containers, logs, timeseries metrics, events, webhooks, limits, plus \`raw_get\` / \`raw_mutate\`.
5. **\`tools["beam-cloud"].gateway.*\`** — Gateway & Pods/Sandboxes (\`/api/v1/gateway\`): pod/sandbox create, connect, exec, processes, stdout/stderr, kill, expose ports, TTL, egress, memory snapshots, image creation, full pod filesystem, containers, deployment scale/start/stop/delete, machines, pools, stubs, tasks, and workers.
6. **\`tools["beam-cloud"].tasks.*\`** — Task v2 API (\`api.beam.cloud/v2/task/\`): \`status\` and batch \`cancel\`.
7. **\`tools["beam-cloud"].inference.*\`** — Hosted Model Inference (\`app.beam.cloud/v1\`): \`models\`, \`chat_completions\`, \`embeddings\`, \`invoke\`.

## Best Practices & Mental Model

- **Always set idle auto-pause on VMs:** Beam bills running VMs by the millisecond. When creating a VM, set \`idle_timeout: 300\`, \`idle_action: "pause"\`, \`auto_resume: true\` unless the user specifically asks for an always-on machine.
- **Pause vs Stop:** \`pause\` keeps RAM + running processes intact; \`stop\` keeps the durable root disk and discards RAM/processes.
- **Protected ports:** Terminal (7681) and Desktop (8080) are protected by default. Use \`vm.port_access_url\` to mint a short-lived signed browser link (default 600s).
- **Brokered secrets:** When creating secrets for VMs/sandboxes via \`mcp.create_secret\`, pass \`hosts: ["api.example.com"]\` so the guest gets a safe placeholder rather than the raw secret.
- **Gateway \`ok: false\` errors:** Handled automatically by this app's HTTP wrapper.

## Approval & Safety Guardrails (\`policy.ts\`)

- **Allowed by default:** All reads, creation, pause/resume/stop/start/wake/fork, exec, filesystem ops, Docker, Desktop GUI automation, stopping disposable containers/sandboxes/pods, task cancellation, and hosted inference.
- **Gated for user approval (\`user-approval\`):** Deleting persistent VMs, VM snapshots, VM templates, managed databases, deployments, machines, secrets, or webhooks; cordoning/draining workers; and raw \`DELETE\` calls.
- **Denied upfront (\`denied\`):** All Beam Workspace API token / API key management is completely out of scope and blocked at both router and policy levels.
`;

export const beamSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
