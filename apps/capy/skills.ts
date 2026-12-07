import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: capy
description: "Operate Capy cloud agent swarms via its full OpenAPI v1 surface: projects, threads (create/steer/queue), Captains & crews, subagents, issues, automations & incoming webhooks, PR reviews, files, usage, and models."
---

# Capy Cloud Agent Swarms

Full Capy API v1 integration (121 OpenAPI operations) plus a quick \`overview\` summary.

## Key Workflows

1. **Inspect workspace state:** Call \`overview\` first to see linked Capy accounts, projects, recent threads, and Captains.
2. **Start a thread (idempotent):** Pass a unique \`requestId\` and \`message\` (plus optional \`projectId\`, \`model\`, \`machineSize\`, \`captainId\`). Note: a newly created thread may briefly read \`idle\` before the agent picks up the message.
3. **Steer or queue a running thread:** Call the thread message endpoint — by default a message interrupts current work; pass \`delivery: "queue"\` to let the current turn finish first.
4. **Captains & Crews:** Create a Captain or pass \`captainId\` when creating threads to run coordinated multi-thread crews.
5. **Automations:** Webhook \`webhookUrl\` is returned **only once** at creation/rotation — save it immediately if needed.

## Guardrails

- Destructive deletes, removals, and webhook URL rotations are gated with \`user-approval\`.
- API keys are host-pinned strictly to \`api.capy.ai\`.
`;

export const capySkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
