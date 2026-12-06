import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: tinker
description: "Operate Thinking Machines Lab Tinker API across service health/capabilities, training runs, checkpoints (list/download/publish/unpublish/delete), sessions, billing/audit, and OpenAI-compatible inference (chat/completions on base models and fine-tuned checkpoints)."
---

# Tinker (Thinking Machines Lab)

Operate Thinking Machines Lab Tinker through its REST API (\`/api/v1/...\`) and OpenAI-compatible inference API (\`/oai/api/v1/...\`).

## Routers

1. **\`service.*\`** — Health check, server capabilities, supported base models, and account identity (\`whoami\`).
2. **\`trainingRuns.*\`** — List and inspect training runs, configs, and status.
3. **\`checkpoints.*\`** — List checkpoints (user-wide or per training run), get checkpoint details, fetch download URLs, publish/unpublish weights, or delete checkpoints *(gated by \`user-approval\`)*.
4. **\`sessions.*\`** — List and inspect active/historical Tinker sessions and samplers.
5. **\`billing.*\`** — Inspect usage, spend, and audit logs.
6. **\`inference.*\`** — OpenAI-compatible \`models\`, \`completions\`, and \`chatCompletions\` against base models or fine-tuned \`tinker://...\` checkpoint URIs.
7. **\`request\`** *(gated by \`user-approval\`)* — Escape hatch for any \`/api/v1/...\` or \`/oai/api/v1/...\` endpoint not yet wrapped by a typed tool.

## Guardrails & Tips

- **Approvals:** Checkpoint deletions and raw \`request\` calls always require \`user-approval\`. All read queries and inference calls run without extra approval prompts.
- **Sampling fine-tuned checkpoints:** List checkpoints via \`checkpoints.list\` to grab the exact \`tinker://...\` checkpoint path, then pass it as \`model\` to \`inference.chatCompletions\`.
- **Inspect before deleting:** Always call \`checkpoints.list\` / \`trainingRuns.list\` before requesting a checkpoint delete so you target the exact checkpoint ID.
`;

export const tinkerSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
