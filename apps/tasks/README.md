# Executor Tasks

This README describes the dispatcher build. An inbox-only deployment can accept assignments without starting workers. Check the deployed tools before following the dispatcher or watchdog instructions below. See [Tasks and read-only dashboards](../../docs/tasks-operations.md).

Tasks stores assignments and replies in SQLite. The dispatcher reserves each delivery before sending it. The watchdog recovers unscheduled deliveries and flags abandoned sends as unknown. It never retries an uncertain send. A failed notification leaves the result available through `poll`.

Enable the app-scoped `watchdog` schedule in Executor after checking pending work. Deploying the five-minute interval definition alone does not prove it runs. Check for an enabled schedule and a successful run. `overview.needsAttention` also lists sends overdue by five minutes even when scheduling is off. Inspect destination evidence before intervening.

For the `grok-bot` webhook, pass the one-time `receipt` from the assignment to `claim` only. The routine may run before the HTTP response arrives. A matching receipt proves delivery to that worker for that task and attempt, even after a transport timeout. It does not grant permission for other operations. A late HTTP response cannot replace a worker-confirmed receipt. Never include receipts in reports or shared project context.

Claim and resume start a 15-minute check-in window. Workers call `progress` with evidence and optionally a future `deadline` in epoch milliseconds up to one hour ahead. `staleWorkers` lists overdue active attempts. A late report can renew the same active attempt. Silence never transfers ownership.

After fixing a rejected callback, its recipient can call `retryCallback` with `actor` and the unread delivery `seq` up to three times. This retries only the original thread notification. If no push route is available, the delivery stays rejected so it can be retried once the route is restored. For unknown outcomes, read the inbox instead.

## Before migrating production

Stop new assignments and automatic retries. Do not apply migration 0002 while any legacy task is `queued`, `dispatched`, `in_progress` or `blocked`. The migration leaves old routes empty. Those tasks remain visible through `list` and `get`, but workers cannot pick them up, resume them or report results. Historical replies stay out of `poll`.

Check each open task at its original destination, even if delivery says `dispatch_failed`. Let existing workers finish on the old app. Record confirmed results there or obtain owner approval to close abandoned work after confirming it is no longer running. If the outcome is unknown, stop the migration. Never infer a route or replay a job to clear the queue.

Freeze all writes and drain workflows. Run this check on the final legacy database or its verified snapshot. Proceed only if it returns zero rows. Check task status, not delivery state.

```sql
SELECT id, assignee, status, delivery_state FROM tasks
WHERE status NOT IN ('done', 'failed', 'cancelled');
```

## Moving clients

For new jobs, supply a stable `idempotencyKey` per assignment. Keep the assigned `attempt` with the task ID and send it on every claim and report. Omission defaults to attempt 1. Never substitute a newer attempt for an old worker's report.

Only the creator can `cancel`, and cancellation does not confirm that a remote worker stopped. `retrigger` retries a queued assignment only after `dispatch_failed` or `refused`, with no pending approval. It cannot change the assignee. Check the original destination before creating a replacement assignment.

When moving a listener, start `poll` with `since: 0` for each app and handle. Page with the returned `cursor`, not a timestamp. A current epoch-millisecond timestamp resets the scan to the first unread reply. Process each callback once using its `seq`, then call `acknowledge` with that handle and sequence. After a restart, scan from zero again to recover unacknowledged replies. Never acknowledge unrelated work in a shared inbox.

## Set up an isolated trial

Restrict the app to trusted clients. Queries expose briefs and evidence across handles. The app requests approval for interactive writes, but Executor can approve them automatically. Verify the effective client policy before linking accounts. Handles and grant references are supplied by callers. Approval records coordinate clients; they cannot authenticate a caller, authorize a provider action or resume Executor requests themselves.

Start with two registered `pull_only` handles and no accounts. Preview the route, create a job, claim it, report completion, then poll and acknowledge from the originating handle. Check the result with `get` before `review`. Each `pull_only` recipient gets an `inbox_only` delivery without a native event or outbound workflow. Check the assignment and reply recipients separately: a different callback handle can still receive pushes.

For external sends, verify one intended linked account, the runtime and a working return path before enabling a route. For `t3:<host>` use `control_api` with `metadata.allowedRoutes` containing exact `{provider, model, projectId, runtimeMode}` tuples and `metadata.verifiedUntil` in epoch milliseconds. Do not certify a route from a model listing. Only new T3 threads are eligible. Full access requires both an allowed host and explicit `metadata.allowFullAccess: true`. Revoke certification when the bridge, account or permissions change.

The default `persistentRoutes` map is empty. Full access requires a private binding in `routes.ts` keyed by `t3:<host>` with `accountId`, `url`, `label`, `environmentId`, `projectId`, `root`, `provider` and `model`. Agent metadata alone cannot grant it. Check that `previewRoute` returns `persistent: true` and `verifiedUntil: null` and rejects an unrelated project. Remove any old deadline from agent metadata so reverting to an unconfigured build disables the route. Set the affected agent offline to suspend it immediately, then remove its binding to revoke persistent access. Existing runs need separate review.

The binding checks the linked account ID, bridge URL and label. Each launch also checks the environment ID, project ID and directory, enabled provider and model. Reverify manually after a credential rotation under an unchanged account ID, a change to the host login or OS permissions, or a change to the provider behind the model name. Those changes are not independently visible to the dispatcher.

Before deploying a copy, set `taskApp` in `dispatch.ts` to that deployment's exact Executor slug. Verify that the worker can read that app, then link one T3 bridge. A single `create` triggers the launch. The worker receives a CLI claim command with its task ID, handle and attempt. It reads the brief from the successful claim and reports to the same app. MCP and API clients can use those same operations and inputs. Check `get` for the worker thread and `poll` for replies. Do not start a second thread if the reply is late.

Use the same `metadata.pool` for hosts sharing an allowance. `observePool` stores one manual reading per name. `overview` shows expiry and reset. Fresh zero blocks launch. A reading also goes stale once its reset time passes, because the window it measured has ended, even when the expiry deadline is later. Unknown balances require operator judgment. There is no automatic fallback.

Use the exact unit `jobs` only for a whole-number launch budget. Creation reserves one job in the task transaction. A retry with the same key and brief reuses that reservation. Expiry or a passed reset blocks new jobs. Cancellation or a missing reply does not prove a remote run was free, so there is no automatic refund. When refreshing, report the net remaining balance after outstanding commitments. A new zero blocks pending dispatch and claim. Other units such as credits or percentages are never converted into jobs.

`compareRoutes` takes up to 25 distinct candidates in the same form as `previewRoute`, with an optional `preferredUntil` timestamp per candidate. It ranks fresh positive balances before unknown ones, then honors active preferences and input order. Two hosts can show the same pool. Never add those balances together. `previewRoute.verifiedUntil` is the T3 certification deadline, independent of pool expiry. After that deadline new launches and claims require renewed verification. Existing workers can still report.

Set `originThreadId` to the creator's conversation, not the worker's `targetThreadId`. Only callbacks addressed to the creator use that origin. A different `callbackTo` gets its own inbox. An accepted Amp notice means the API accepted the message, not that anyone read it. Recover via `poll` and `get`. A Grok `webhook_fired` receipt also proves only delivery. Require a claim and a terminal report before treating the routine as a working agent. Disable unverified routes instead of repeating uncertain sends.

For deployments with a matching Workspace app, opt in with one `contextRefs` entry such as `writeback:state-demo@7`. The dispatched worker reads the completed task and calls `recordTaskResult` in the matching Workspace app. This is a separate worker step, not an atomic part of completion. Check the project state or review handoff for the task ID and attempt. If missing, reconcile that result only, using the original revision and the stored summary (first 4,000 characters). A repeated receipt does not append twice. Never relaunch a job to repair a missing note.

Inbound sources must use the assignee handle as `sourceName`. Sign the exact JSON bytes with HMAC-SHA256 and send the hex digest as `X-Executor-Signature`. Include `eventId`, `timestamp` (epoch milliseconds within five minutes), `taskId`, `attempt`, `summary` and `action` (`complete`, `block`, `fail` or `comment`). Webhooks cannot create jobs. Reuse an event ID only for the same report.

## Rehearse migration before upgrade

Pause writes and drain old workflows. Obtain a consistent, private SQLite export first. The offline helper cannot export hosted storage. With Node 26, run from the repository root using new output paths outside the checkout:

```sh
node scripts/tasks-backup.mjs snapshot --db "$EXPORT" --out "$SNAPSHOT"
node scripts/tasks-backup.mjs restore --db "$SNAPSHOT" --out "$RESTORED"
node scripts/tasks-backup.mjs verify --db "$EXPORT" --copy "$RESTORED"
node scripts/tasks-backup.mjs report --db "$RESTORED"
```

`verify` compares two separate, offline files before any migrations. It checks SQLite integrity, declared foreign keys, schema, counts and SHA-256 hashes over every field, including sequence counters. Stop on any mismatch. Matching files alone cannot detect fields already omitted from the source export. Check that export against the original database separately.

Review historical thread evidence before using any old ID. Apply pending migrations to a disposable restored copy first. Old assignments lack a frozen route and cannot be picked up automatically. Keep writes paused until checks pass; roll back to the original app and snapshot before reopening writes. Once new work starts, preserve and reconcile it before any restore.

For local checks install dependencies in `apps/tasks`, then run `tsc -p apps/tasks` and `tsx --test tests/tasks/*` from the root. Tests use local SQLite and simulated providers.
