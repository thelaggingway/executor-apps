import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: jarvislabs
description: "Operate JarvisLabs GPU cloud across overview, account (balance, GPU availability/pricing, templates), GPU & CPU VM instances (IN2/IN1/EU1 create, pause, resume, rename, destroy), Serverless deployments (IN2/IN1 managed & custom workers), Token Factory OpenAI-compatible inference (models.jarvislabs.net/v1), persistent filesystems, VPCs, SSH keys, and startup scripts."
---

# JarvisLabs GPU Cloud

This app exposes JarvisLabs across all regions (\`IN2\` = \`india-noida-01\`, \`IN1\` = \`india-chennai-01\`, \`EU1\` = \`europe-01\`), Serverless (\`IN2\`/\`IN1\`), and Token Factory (\`https://models.jarvislabs.net/v1\`).

## Routers

1. **\`overview\`** — One-shot read-only snapshot of balance, active instances, serverless deployments (across IN2 & IN1), and filesystems.
2. **\`account.*\`** — \`balance\`, \`user_info\`, \`resource_metrics\`, \`templates\`, \`gpu_availability\`, \`currency\`.
3. **\`instances.*\`** — \`list\`, \`get\`, \`status\`, \`create\` (GPU), \`create_cpu_vm\`, \`pause\`, \`resume\`, \`rename\`, \`destroy\` *(gated)*.
4. **\`deployments.*\`** — Serverless inference workers on \`IN2\`/\`IN1\`: \`list\`, \`get\`, \`status\`, \`managed_models_list\`, \`create_managed\`, \`create_custom\`, \`update\`, \`delete_deployment\` *(gated)*.
5. **\`models.*\`** — Token Factory (\`https://models.jarvislabs.net/v1\`): \`list\`, \`get\`, \`chat_completions\` (₹0 idle, ₹0 storage, 0s cold start).
6. **\`filesystems.*\`** — Persistent storage: \`list\`, \`create\`, \`edit\`, \`delete_filesystem\` *(gated)*.
7. **\`vpcs.*\`** — Private VPCs: \`list\`, \`create\`, \`ips\`, \`delete_vpc\` *(gated)*.
8. **\`ssh_keys.*\`** & **\`scripts.*\`** — SSH keys and startup scripts (mutations/deletes gated).

## Cost & Operations Tips

- **Bursty inference:** Prefer \`models.*\` (Token Factory) before spinning up a dedicated serverless worker.
- **Pause vs Destroy:** \`instances.pause\` halts GPU compute billing while preserving storage; \`instances.destroy\` permanently removes the instance and requires \`user-approval\`.
- **Large Hugging Face pulls on custom serverless:** Pass \`HF_TOKEN\` in env vars to avoid unauthenticated throttling.
`;

export const jarvislabsSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
