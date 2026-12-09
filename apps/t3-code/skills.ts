import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: t3-code
description: "Orchestrate T3 Code coding & research agents (Antigravity, Claude, Codex, OpenCode, Pi, Perch, Mistral Vibe) across the always-on VPS fleet (lucky-fox, clever-otter): inspect fleet status, discover providers/models/options, list/add projects, search & read threads and git diffs, launch scoped threads in isolated git worktrees, send follow-ups, and stop runaway runs."
---

# T3 Code Fleet Orchestration

Operate T3 Code across the 2 always-on VPS environments through the auth-gated T3 Bridge (\`accountId\` required for account-scoped routers; \`overview\` spans all connected bridges automatically):

- **\`lucky-fox\`** *(default)* — main agent host (Claude, Codex, Antigravity, OpenCode + 78 Bifrost models, Pi + 78 Bifrost models, Perch, Mistral Vibe)
- **\`clever-otter\`** — secondary VPS (\`infra-fleet\`, \`gpu-ops\`, etc.)
- **\`noble-meerkat\`** *(Gateway Server)* & **\`omarchy-yoga\`** *(laptop)* — intentionally excluded from \`t3-bridge\` to preserve the ring-fenced security boundary. *(Note: \`lucky-fox\`, \`clever-otter\`, and \`noble-meerkat\` hold server-enforced \`read-only\` (\`orchestration:read\`) T3 linked-environment access to \`omarchy-yoga\` while the laptop's T3 Code app is open; \`t3-bridge\` itself targets only \`lucky-fox\` and \`clever-otter\`.)*

## Tool Map & Guardrails

| Router / Tool | Purpose | Approval |
| --- | --- | --- |
| \`overview\` | Fleet-wide (or single-VPS) health, project/thread counts, active/waiting/failed threads + T3 links, token expiry | Auto-approved |
| \`environments.list\` | Reachability, T3 server version, \`environmentId\`, and \`daysUntilExpiry\` for the connected VPSes | Auto-approved |
| \`capabilities.list\` | Discover enabled providers, exact model slugs, and model options (\`effort\`, \`reasoningEffort\`, \`thought_level\`) | Auto-approved |
| \`projects.list\` | List registered projects on an \`env\` (filterable by \`q\`) | Auto-approved |
| \`projects.add\` | Register an existing VPS directory as a T3 project | \`user-approval\` |
| \`threads.list\` | List threads newest-first (filter by \`projectId\`, \`status\`, \`q\`, \`includeSettled\`, \`limit\`) | Auto-approved |
| \`threads.search\` | Full-text search across thread titles & messages | Auto-approved |
| \`threads.read\` | Read thread metadata, status, clickable link, and latest messages/items | Auto-approved |
| \`threads.diff\` | Read the full git diff produced by a thread | Auto-approved |
| \`threads.start\` | Launch a new thread with explicit \`provider\`, \`model\`, \`options\`, and optional isolated git worktree/branch | \`user-approval\` |
| \`threads.send\` | Send a follow-up turn (supports model override, \`freshContext\`, and structured \`outputSchema\`) | \`user-approval\` |
| \`threads.stop\` | Stop a running turn gracefully, or \`force: true\` to kill its agent process | \`user-approval\` |

## Standard Operating Flow

1. **Orient first:** Call \`overview\` (or \`environments.list\`) to see what is reachable and whether any threads are \`running\`, \`waiting\`, or \`failed\`.
2. **Discover IDs before starting work:**
   - Call \`projects.list\` on the target \`env\` to get the exact \`projectId\`.
   - Call \`capabilities.list\` with \`provider\` / \`q\` filters to get the exact \`providerInstanceId\` (e.g. \`claudeAgent\`, \`codex\`, \`antigravity\`, \`opencode\`, \`pi\`, \`acpRegistry_perch\`, \`acpRegistry_mistral_vibe\`) and \`model\` slug.
3. **Prefer isolated worktrees:** On \`threads.start\`, pass \`worktreeBaseRef\` (e.g. \`origin/main\` or \`main\`) and \`branch\` (e.g. \`feat/my-change\`) so the agent never dirties the main checkout.
4. **Always surface the clickable link:** Every thread response includes \`link\` (\`https://app.t3.codes/threads/<envId>/<threadId>\`). Include it verbatim when reporting results so the user can jump straight into T3 Code's UI.

See **[references/recipes.md](references/recipes.md)** for copy-paste JSON call recipes (worktree dispatch, multi-model bake-off, structured JSON follow-up, and token rotation).
`;

const RECIPES_MD = `# T3 Code Executor Recipes

Replace \`<ACCOUNT_ID>\` with the connected \`t3Bridge\` account ID from \`executor search "" --namespace t3-code\`.

## 1. Fleet-Wide Status Check
\`\`\`json
{"path": "tools[\\"t3-code\\"].overview", "input": {}}
\`\`\`

## 2. Discover Provider + Model Slugs
\`\`\`json
{
  "path": "tools[\\"t3-code\\"].capabilities.list",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {"env": "lucky-fox", "provider": "codex", "maxModels": 10}
  }
}
\`\`\`

## 3. Start a Scoped Coding Thread in a Fresh Worktree
\`\`\`json
{
  "path": "tools[\\"t3-code\\"].threads.start",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "env": "lucky-fox",
      "projectId": "<PROJECT_ID>",
      "provider": "codex",
      "model": "gpt-6.2-sol",
      "options": {"reasoningEffort": "high"},
      "worktreeBaseRef": "origin/main",
      "branch": "fix/example-task",
      "startFromOrigin": true,
      "title": "Fix example issue",
      "message": "Investigate and fix X, add a unit test, and summarize the diff."
    }
  }
}
\`\`\`

## 4. Multi-Model Parallel Review (Claude Opus + Codex + Antigravity)
Call \`threads.start\` in parallel on the same \`projectId\` with 3 distinct branches (\`review/opus\`, \`review/codex\`, \`review/gemini\`) using:
- \`provider: "claudeAgent"\`, \`model: "claude-opus-5-5"\`, \`options: {"effort": "high"}\`
- \`provider: "codex"\`, \`model: "gpt-6.2-sol"\`, \`options: {"reasoningEffort": "high"}\`
- \`provider: "antigravity"\`, \`model: "gemini-4-neon"\`, \`options: {"thought_level": "high"}\`

Then inspect results with \`threads.read\` and \`threads.diff\`.

## 5. Follow-Up Turn with Structured JSON Output
\`\`\`json
{
  "path": "tools[\\"t3-code\\"].threads.send",
  "input": {
    "accountId": "<ACCOUNT_ID>",
    "input": {
      "env": "lucky-fox",
      "threadId": "<THREAD_ID>",
      "message": "Summarize all findings as JSON.",
      "outputSchema": {
        "type": "object",
        "properties": {
          "summary": {"type": "string"},
          "risks": {"type": "array", "items": {"type": "string"}}
        },
        "required": ["summary", "risks"]
      }
    }
  }
}
\`\`\`

## 6. Token Expiry Check & Rotation
\`environments.list\` reports \`tokenExpiresAt\`, \`daysUntilExpiry\`, and \`expiryWarning: true\` when under 14 days.
To rotate a VPS token, mint a fresh 90-day scoped token on that host with:
\`t3 auth session issue --scope orchestration:read --scope orchestration:operate --ttl 90d --label "executor-t3-bridge" --json\`
Update \`~/.secrets/t3-bridge.env\` on \`lucky-fox\` and run \`systemctl --user restart t3-bridge.service\`.
`;

export const t3CodeSkill = fileSkill([
  { path: "SKILL.md", content: SKILL_MD },
  { path: "references/recipes.md", content: RECIPES_MD },
]);
