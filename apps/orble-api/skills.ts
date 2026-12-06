import { fileSkill } from "apps/skills";

const ORBLE_API_SKILL_MD = `---
name: orble-api
description: Operate project-scoped Orble Linux VMs (boxes), exec, files, shared ports, snapshots, Pro egress/networks/secrets, and Daytona/E2B-compatible APIs via Executor. Read first for app setup, project scoping, lifecycle, and guardrails.
---

# Orble API (Project-Scoped)

This Executor app exposes Orble behind a single **project-scoped Orble API key** (\`orble_...\`). Access is restricted to the project(s) granted to the linked key (discover them with \`v1.projects.list\`).

## Project scoping (\`Orble-Project\` header)

- When an API key is scoped to multiple projects (e.g., \`dev\`, \`staging\`, \`toolbox\`), pass \`project: "<slug>"\` on every \`v1.*\` call. The app sends it as the \`Orble-Project\` header.
- Call \`v1.projects.list\` first if you don't know which project slugs the linked account can access.

## Choose the right router

- **\`v1.*\` (primary — full parity with MCP + SDK + Pro):**
  - **Discovery & account:** \`projects.list\`, \`projects.create\`, \`me\`
  - **Boxes:** \`boxes.list\`, \`boxes.get\`, \`boxes.create\`, \`boxes.rename\`, \`boxes.resize\`, \`boxes.keepAwake\`, \`boxes.suspend\`, \`boxes.resume\`, \`boxes.start\`, \`boxes.fork\`, \`boxes.vnc\`, \`boxes.delete_box\`
  - **Exec:** \`exec\` — supports \`cwd\`, \`env\`, \`user\` (\`agent\` or \`root\`), \`timeout_s\` (1–600), \`then: "delete"\`, and auto-polling of long commands (\`wait: true\` by default)
  - **Files:** \`files.read\` (\`offset\`, \`user\`), \`files.write\` (UTF-8 or \`encoding: "base64"\` for binary, plus \`user: "root"\`)
  - **Ports:** \`ports.list\`, \`ports.share\` (\`private\`/\`public\`/\`token\`/\`new_token\`), \`ports.unshare\`
  - **Snapshots:** \`snapshots.list\`, \`snapshots.create\`, \`snapshots.rename\`
  - **Pro features:** \`egress.{get,set}\`, \`networks.{list,create,join,leave}\`, \`secrets.{list,set}\`, \`sshKeys.{list,add}\`
  - **Escape hatch:** \`request\` for any \`/v1/...\` path
- **\`daytona.*\` & \`e2b.*\`:** Orble's Daytona-compatible (\`api.orble.tech/daytona\`) and E2B-compatible (\`api.orble.tech\`) routers. Note: Orble currently accepts multi-project-scoped API keys on \`v1.*\`, while Daytona/E2B compat endpoints require a standard/unscoped key.

## Lifecycle, cost & guardrails

- **Auto-suspend:** Idle boxes suspend after ~1 min and cost **$0 compute** while suspended (storage only). Any \`v1.exec\`, \`v1.files.*\`, or shared-port call wakes a suspended box with memory & processes intact.
- **Keep awake:** Use \`v1.boxes.keepAwake({ box, project, on: true })\` before long-running servers/builds; set \`on: false\` or \`v1.boxes.suspend\` when done.
- **Stopped vs suspended:** If guest software ran \`poweroff\`/\`halt\`, use \`v1.boxes.start\` (not \`resume\`).
- **Deletion policy:** Deleting boxes, sandboxes, sessions, and raw \`DELETE\` requests require **\`user-approval\`**. Deleting snapshots, networks, secrets, or SSH keys is **denied by policy** (customize \`policy.ts\` as needed).

## Copy-Paste JSON Call Examples

\`\`\`json
// 1. Discover projects accessible to this API key
{"path": "tools[\\"orble-api\\"].v1.projects.list", "input": {"accountId": "<accountId>", "input": {}}}

// 2. Run a command in a box
{"path": "tools[\\"orble-api\\"].v1.exec", "input": {"accountId": "<accountId>", "input": {"box": "my-box", "project": "my-project", "command": "uname -a"}}}

// 3. Keep a box awake during a long job
{"path": "tools[\\"orble-api\\"].v1.boxes.keepAwake", "input": {"accountId": "<accountId>", "input": {"box": "my-box", "project": "my-project", "on": true}}}
\`\`\`
`;

export const orbleApiSkill = fileSkill([{ path: "SKILL.md", content: ORBLE_API_SKILL_MD }]);
