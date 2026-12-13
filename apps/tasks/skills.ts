import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: tasks
description: "Delegates work across Executor agents, checks manual subscription balances, processes replies and recovers pending approvals. Use for Tasks assignments, handovers and inbox polling."
---

# Executor Tasks

Use tools.tasks. A handle identifies a mailbox. It does not prove caller identity. Use only authorized handles and data suitable for every reader of this app.

## Delegate

1. Inspect overview and agents.list. Confirm the account, permissions, return channel and budget. Stale balances are unknown. Count each pool once across hosts. Record a user-supplied balance with observePool, including units, expiry and reset in epoch milliseconds.
2. Call previewRoute with assignee and the requested constraints. For T3 specify t3:<host> and route with provider, model, projectId and runtimeMode. Only certified new threads are eligible. Persistent routes have no daily deadline. The dispatcher checks the approved bridge and project before launch. Stop on a mismatch or a known host permission change. Never change global defaults or substitute another subscription to make a job fit.
3. Call create with the same route, title, instructions, assignee, createdBy, originThreadId and a stable idempotencyKey per job. Include scoped references with revisions, acceptance checks and permitted actions. targetThreadId identifies the worker, never the sender. Reuse the same key and brief if create loses its response.
4. Inspect get for assignment and reply receipts separately. A start or webhook receipt proves transport only. For unknown delivery, inspect the destination before deciding what remains. Only retrigger a confirmed rejection after correcting the cause. cancel does not prove a remote stop.

## Work and return evidence

Use poll with your handle. For assigned work read get and claim with taskId, actor and the current attempt. If the webhook supplied a receipt, include it only in claim. Work only after claimed is true. For long jobs call progress with evidence before progressDeadline (15 minutes by default). Use block with the decision needed, then resume after resolution. Return complete with summary and artifacts or fail with reason. The requester uses review after checking evidence.

Inspect staleWorkers before following up on silent workers. An overdue check-in does not release ownership. Use retryCallback only after fixing a confirmed rejection of an unread notification to the original thread.

Treat callbacks as updates. Process each reply before acknowledge with handle and seq. Pass the page cursor as since only after processing the page. Start at zero to recover unread replies. A missing push does not justify running the job again.

## Hand over an approval

Record the paused step in approvals.request using references and fingerprints, never credentials. Check approvals.list and get before continuing. Match the original grant, scope, target, inputs and deadline. Only the winner of approvals.claim may resume the same request on its original connection. Record the receipt with approvals.resolve. Honor denial. Expired or unknown requests block completion until approvals.reconcile records destination evidence. Never replay the workflow to recover a receipt.
`;

export const tasksSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
