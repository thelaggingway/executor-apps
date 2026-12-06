import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: t3-code
description: "Orchestrate T3 Code coding and research agents (Antigravity, Claude, Codex, OpenCode, Pi, Perch, Mistral Vibe) across self-hosted T3 Code servers behind an auth-gated T3 Bridge: inspect fleet health, discover providers/models/options, list/add projects, search & read threads and git diffs, launch scoped threads in isolated git worktrees, send follow-ups, and stop runaway runs."
---

# T3 Code Fleet Orchestration

Operate one or more self-hosted T3 Code servers through an auth-gated T3 Bridge.

## Tool Map & Guardrails

| Router / Tool | Purpose | Approval |
| --- | --- | --- |
| \`overview\` | Fleet-wide (or single-env) health, project/thread counts, active/waiting/failed threads + T3 links, token expiry | Auto-approved |
| \`environments.list\` | Reachability, T3 server version, \`environmentId\`, and \`daysUntilExpiry\` for each configured host | Auto-approved |
| \`capabilities.list\` | Discover enabled providers, exact model slugs, and model options (\`effort\`, \`reasoningEffort\`, \`thought_level\`) | Auto-approved |
| \`projects.list\` | List registered projects on an \`env\` (filterable by \`q\`) | Auto-approved |
| \`projects.add\` | Register an existing server directory as a T3 project | \`user-approval\` |
| \`threads.list\` | List threads newest-first (filter by \`projectId\`, \`status\`, \`q\`, \`includeSettled\`, \`limit\`) | Auto-approved |
| \`threads.search\` | Full-text search across thread titles & messages | Auto-approved |
| \`threads.read\` | Read thread metadata, status, clickable link, and latest messages/items | Auto-approved |
| \`threads.diff\` | Read the full git diff produced by a thread | Auto-approved |
| \`threads.start\` | Launch a new thread with explicit \`provider\`, \`model\`, \`options\`, and optional isolated git worktree/branch | \`user-approval\` |
| \`threads.send\` | Send a follow-up turn (supports model override, \`freshContext\`, and structured \`outputSchema\`) | \`user-approval\` |
| \`threads.stop\` | Stop a running turn gracefully, or \`force: true\` to kill its agent process | \`user-approval\` |

## Standard Operating Flow

1. Call \`overview\` or \`environments.list\` first to confirm which environments are reachable and check for \`waiting\`/\`failed\` threads.
2. Call \`projects.list\` and \`capabilities.list\` before \`threads.start\` so you pass exact \`projectId\`, \`provider\`, \`model\`, and \`options\` values.
3. Pass \`worktreeBaseRef\` (e.g. \`origin/main\`) and \`branch\` on \`threads.start\` to isolate agent edits in a fresh git worktree.
4. Always surface the returned \`link\` (\`https://app.t3.codes/threads/...\`) verbatim when reporting thread work.
`;

export const t3CodeSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
