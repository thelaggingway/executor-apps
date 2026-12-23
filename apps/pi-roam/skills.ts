import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: pi-roam
description: "Orchestrate a self-hosted Pi Roam instance via the roam-api v1 plugin. Discover models, presets, workspaces and machines; launch and steer Pi & ACP (Antigravity, Mistral Vibe) threads; manage Ascend groups/labels/triage; schedule 24/7 Sydney/IST automations; operate InstaBox Fleet VMs; configure guardrails, compaction and auto-continue; and inspect checkpoints & stats."
---

# Pi Roam v1 Orchestration

Use \`overview\` for a fast snapshot across connected Pi Roam instances. For account-scoped calls, pass \`accountId\` from \`overview\` or \`executor search "" --namespace pi-roam\`.

## Tool Map

| Router | Operations | Approval |
| --- | --- | --- |
| \`overview\` | Snapshot of capabilities, workspaces, recent threads, automations, fleet VMs, and 7d stats | Auto-approved |
| \`catalog\` | \`capabilities\`, \`workspaces\`, \`projects\`, \`machines\`, \`models\`, \`presets\`, \`guardrailPresets\` | Auto-approved |
| \`threads\` | \`list\`, \`create\`, \`get\`, \`rename\`, \`status\`, \`transcript\`, \`export\`, \`send\`, \`stop\`, \`setModel\`, \`setLocation\`, \`setCompaction\`, \`compact\`, \`getAutoContinue\`, \`setAutoContinue\`, \`getGuardrails\`, \`setGuardrails\`, \`checkpoints\`, \`stats\`, \`pulls\`, \`waitEvent\` | Auto-approved |
| \`acp\` | \`providers\`, \`list\`, \`create\`, \`get\`, \`export\`, \`prompt\`, \`stop\`, \`resume\`, \`fork\`, \`configure\` (Antigravity & Mistral Vibe, including \`thoughtLevel\` reasoning) | Auto-approved |
| \`triage\` | \`listGroups\`, \`createGroup\`, \`updateGroup\`, \`deleteGroup\` (\`user-approval\`), \`listLabels\`, \`setGroup\`, \`patchLabels\`, \`setSettled\`, \`setSnooze\`, \`setPinned\`, \`setUnread\`, \`setParent\` | Auto-approved (deletes gated) |
| \`automations\` | \`list\`, \`create\`, \`get\`, \`update\`, \`delete\` (\`user-approval\`), \`toggle\`, \`run\`, \`runs\` | Auto-approved (deletes gated) |
| \`fleet\` | \`list\`, \`create\`, \`wake\`, \`pause\` (non-destructive; VM deletion stays in Pi Roam UI) | Auto-approved |
| \`stats\` | \`summary\` (\`24h\`, \`7d\`, \`30d\`, \`90d\`) | Auto-approved |

## Standard Flow

1. **Orient:** Call \`overview\` or \`catalog.capabilities\` to verify scopes on the connected API key.
2. **Discover targets:** Call \`catalog.models\` (or \`catalog.presets\`) and \`catalog.machines\` / \`catalog.projects\` before launching a thread.
3. **Launch & organize:** \`threads.create\` accepts \`provider\`+\`model\`+\`thinking\` (or \`preset\`), \`machine\`+\`folder\`, initial \`prompt\`, \`group\`, \`labels\`, \`parent\`, \`guardrails\`, and \`autoContinue\` in one call.
4. **Wait cleanly:** Use \`threads.waitEvent\` (bounded long-poll up to 25s) or \`threads.status\` rather than tight polling loops, then read \`threads.transcript\` or \`threads.export\`.

See **[references/recipes.md](references/recipes.md)** for copy-paste JSON recipes.
`;

const RECIPES_MD = `# Pi Roam Executor Recipes

Replace \`<ACCOUNT_ID>\` with the connected \`piRoam\` account ID from \`overview\`.

## 1. Snapshot Everything
\`\`\`json
{"path": "tools[\\"pi-roam\\"].overview", "input": {}}
\`\`\`

## 2. Create a Pi Thread with Model, Reasoning, Group, Labels & Guardrails
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].threads.create",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "name": "Audit build pipeline",
      "preset": "deep",
      "group": "<GROUP_ID>",
      "labels": ["ci", "audit"],
      "guardrails": {"enabled": true, "presetId": "read-only", "locked": true},
      "autoContinue": {"enabled": true, "maxRetries": 3},
      "prompt": "Inspect the CI workflow and list the top 3 latency bottlenecks."
    }
  }
}
\`\`\`

## 3. Start an ACP Thread (Antigravity or Mistral Vibe)
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].acp.create",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "providerId": "<ACP_PROVIDER_ID>",
      "folder": "/path/to/repo",
      "name": "ACP Architecture Review",
      "thoughtLevel": "high",
      "prompt": "Review the API layer for edge cases."
    }
  }
}
\`\`\`

## 4. Schedule a 24/7 Weekday Automation (Sydney + IST)
\`\`\`json
{
  "path": "tools[\\"pi-roam\\"].automations.create",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "name": "Morning Health Digest",
      "prompt": "Check recent errors and post a short summary.",
      "timezone": "Australia/Sydney",
      "secondaryTimezone": "Asia/Kolkata",
      "schedule": {"type": "fixed_time", "timeOfDay": "09:00", "weekdays": [1, 2, 3, 4, 5]}
    }
  }
}
\`\`\`
`;

export const piRoamSkill = fileSkill([
  { path: "SKILL.md", content: SKILL_MD },
  { path: "references/recipes.md", content: RECIPES_MD },
]);
