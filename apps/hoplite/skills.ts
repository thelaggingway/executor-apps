import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: hoplite
description: "Operate Hoplite (api.hoplite.sh) cloud software factory: overview, GitHub repos, projects & env vars, managed agent threads/runs/questions/diffs/checkpoints/previews, pull requests & review loops, swarms, automations, and workspace billing/usage."
---

# Hoplite Cloud Software Factory

This app wraps \`https://api.hoplite.sh\` using an organization-scoped Hoplite API key (\`hop_...\`).

## Routers

1. **\`overview\`** — Read-only snapshot of capabilities, billing summary, projects, recent threads, and swarms.
2. **\`repos.*\`** — GitHub installations, repositories, branches, and repository inspection.
3. **\`projects.*\`** — Project CRUD, repository bindings, and encrypted project environment variables.
4. **\`threads.*\`** — Create/list/get/update/compact threads, messages & transcript export, run state/active-run/stop/retry/failure/activity, structured questions (list & answer), workspace recovery, diffs, checkpoints (list & restore), and managed previews (get/start/access).
5. **\`pr.*\`** — Create draft/ready PRs, mark ready, check status & comments, merge (gated), and configure managed review loops.
6. **\`swarms.*\`** — Check swarm capabilities, create/promote/message/stop/update swarms, inspect child threads & usage, and manage Slack bindings.
7. **\`automations.*\`** — List/create/update/delete/run managed project automations and inspect execution history.
8. **\`org.*\`** — Capabilities, authorized models, billing plan/summary, usage, events, org skills, MCP servers, webhooks, and Linear status.

## Guardrails

- **Denied:** Service account & credential management/rotation endpoints are omitted and denied by policy.
- **Gated (\`user-approval\`):** Deleting projects/env-vars/automations/webhooks/skills/MCP-servers, setting project env vars, merging PRs (\`pr.merge\`), restoring checkpoints, and workspace recovery/resets.
`;

export const hopliteSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
