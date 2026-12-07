import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: tasks
description: "Operate the unified cross-platform Agent Tasks bus across T3 Code (lucky-fox, clever-otter, noble-meerkat), Capy (Yamamoto Chief of Staff + crew), AmpCode, Hoplite, Grok Bot, OpenAI dots, Gemini Web, Muse, and Mistral Vibe. Covers task delegation, automatic threadId capture, agent handle defaults, changing defaults, MCP Events, inbound webhooks, and ultra-compact scheduled polling."
---

# Agent Tasks — Cross-Platform Delegation & Wake Bus

Use \`tools.tasks.*\` whenever you need to delegate work across different agent platforms, wake a remote agent, track delegated work, or receive completed results without manual copy-pasting.

## Tool Map

| Tool | Purpose |
| --- | --- |
| \`overview\` | Counts by status, open tasks per assignee, registered agents, and linked host-pinned wake accounts |
| \`agents.list\` | Inspect all registered agent handles, their capabilities, default dispatch metadata, and whether a wake account is linked |
| \`agents.register\` | Register a new handle or **update any handle's default cold-start \`metadata\`** (model, provider, projectId, defaultThreadId) |
| \`create\` | Create & delegate a task (\`title\`, \`instructions\`, \`assignee\`, \`createdBy\`, optional \`callbackTo\`, \`targetThreadId\`, \`priority\`, \`contextRefs\`, \`idempotencyKey\`). Emits \`tasks.task.assigned\` MCP Event and runs durable \`dispatchWake\` workflow. |
| \`poll\` | **Ultra-compact inbox poll** for pull/scheduled agents (\`{ hasWork: false }\` when idle ~25 tokens; returns priority-ordered assigned tasks + completed/blocked callbacks when work exists) |
| \`list\` | Filter tasks by \`assignee\`, \`createdBy\`, \`callbackTo\`, or \`status\` |
| \`get\` | Full task details (including auto-captured \`targetThreadId\` and \`deliveryDetail\`) + chronological event/comment log |
| \`claim\` | Atomically claim a \`queued\` / \`dispatched\` task (\`in_progress\`) |
| \`comment\` | Append a progress note or question (optional \`wakeHandle\` to nudge a peer) |
| \`block\` | Mark \`blocked\` with \`reason\`; emits \`tasks.task.blocked\` and wakes \`callbackTo\` |
| \`complete\` | Mark \`done\` with \`summary\` + optional \`artifacts\`; emits \`tasks.task.completed\` and wakes \`callbackTo\` |
| \`fail\` | Mark \`failed\` with \`reason\`; emits \`tasks.task.completed\` (\`status: "failed"\`) and wakes \`callbackTo\` |
| \`cancel\` | Cancel a non-terminal task |
| \`retrigger\` | Re-run outbound \`dispatchWake\` for an existing task (optionally to an override \`targetHandle\`) |

## Standard Registered Agent Handles & Defaults

Call \`tools.tasks.agents.list({})\` for the live source of truth. Standard handles:

| Handle | Platform | Wake Mode | Default Cold-Start Behavior |
| --- | --- | --- | --- |
| \`t3:lucky-fox\` | T3 Code | \`control_api\` | Starts a thread in the \`Agent\` container project on \`antigravity\` / \`gemini-4-neon\` (\`thought_level: "medium"\`) |
| \`t3:clever-otter\` | T3 Code | \`control_api\` | Starts a thread in the \`projects\` container project on \`claudeAgent\` / \`claude-sonnet-5-5\` (\`effort: "high"\`) |
| \`t3:noble-meerkat\` | T3 Code | \`control_api\` | Starts a thread in the \`projects\` container project on \`codex\` / \`gpt-6.2-sol\` (\`reasoningEffort: "medium"\`) |
| \`capy\` | Capy | \`control_api\` | Messages your Chief-of-Staff Captain thread directly (\`defaultThreadId\`) |
| \`capy:crew\` | Capy | \`control_api\` | Spawns a fresh \`small\` crew thread reporting to your Captain (\`captainId\`) |
| \`hoplite\` | Hoplite | \`control_api\` | Starts a thread in Hoplite's \`sandbox\` project |
| \`amp\` | AmpCode | \`control_api\` | Starts a standalone Amp thread (no default project) |
| \`grok-bot\` | Grok Bot | \`webhook\` | Fires Grok Routine Webhook (if linked) or queues for \`poll\` |
| \`openai-dot\` | OpenAI dots | \`mcp_event\` | Emits \`tasks.task.assigned\` MCP Event (or Slack webhook nudge if linked) |
| \`gemini-web\`, \`muse\`, \`mistral-vibe\` | Pull web | \`pull_only\` | Queues in SQLite for scheduled \`tasks.poll\` |

## How to Change Any Agent's Defaults (No Redeploy Needed)

Defaults are stored live in SQLite on the \`agents\` table. To change a handle's default model, provider, reasoning effort, project, or Captain thread, call \`tools.tasks.agents.register\` with the same \`handle\` and updated \`metadata\`:

\`\`\`json
{
  "handle": "t3:clever-otter",
  "platform": "t3-code",
  "wakeMode": "control_api",
  "status": "online",
  "metadata": {
    "projectId": "<project-id>",
    "provider": "claudeAgent",
    "model": "claude-opus-5-5",
    "options": { "effort": "high" }
  }
}
\`\`\`

- **Steer an existing thread instead of cold-starting:** Pass \`targetThreadId\` on \`tools.tasks.create\`, or set \`metadata.defaultThreadId\` on the handle (as \`capy\` does for Yamamoto).
- **Automatic thread ID capture:** Whenever \`dispatchWake\` creates a thread on T3 Code, Capy, Amp, or Hoplite, it automatically writes the returned external thread ID into \`task.targetThreadId\` — call \`tools.tasks.get({ taskId })\` to read it.

## Honest Delivery States

Inspect \`task.deliveryState\` (never assume creation = completion):
- \`started\` / \`steered\` — Control API accepted a new or steered turn (T3 Code, Capy, Amp, Hoplite)
- \`webhook_fired\` — Outbound Routine/HTTP webhook accepted (Grok Bot)
- \`nudged\` — Slack channel nudge sent (OpenAI dots fallback)
- \`event_emitted\` — Stored in SQLite and emitted via Executor MCP Event (\`tasks.task.assigned\`)
- \`queued\` — Waiting in mailbox for \`tasks.poll\`
- \`dispatch_failed\` — Outbound wake call failed; inspect \`deliveryDetail\` and call \`tasks.retrigger\`

## Scheduled Polling Recipe (Gemini Web, Muse, Mistral Vibe)

Run on a 10–15 minute schedule:
1. Call \`tools.tasks.poll({ handle: "<your-handle>" })\`.
2. If \`hasWork === false\`, reply \`IDLE\` and stop immediately.
3. For each item in \`assigned\`: call \`tools.tasks.claim\`, execute the work, then call \`tools.tasks.complete\` (or \`block\` / \`fail\`).
4. For each item in \`callbacks\`: process the completed/blocked reply from your earlier delegation.
`;

export const tasksSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
