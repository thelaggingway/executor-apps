import {
  json,
  mutation,
  number,
  object,
  query,
  router,
  string,
  type MutationContext,
  type QueryContext,
  type Sql,
  type SqlCursor,
  type SqlRow,
  type SqlValue,
} from "apps";
import type { requirements } from "./provider.js";

/**
 * Approval continuity for one task attempt.
 *
 * Tasks records that a human-gated step is pending, who may resume it, and what happened.
 * It never resumes Executor requests, replays work, or stores credentials: the resuming
 * client keeps using its own authorized connection, and the outcome is evidence for whoever
 * coordinates next.
 *
 * States: pending -> being_resumed -> answered | unknown | denied | expired.
 *   answered  the resumer reported the step succeeded
 *   unknown   the resumer lost the result (timeout, other grant, no receipt); block for review
 *   denied    a human denied the step
 *   expired   the grant lapsed or nobody resumed it before its deadline
 * Mismatched grant or scope fails closed: the resume is refused and the approval is recorded
 * unknown, because another client may have acted on it.
 */

type QCtx = QueryContext<typeof requirements>;
type MCtx = MutationContext<typeof requirements>;

type ApprovalRow = {
  id: string;
  task_id: string;
  attempt: number;
  assignee: string;
  step: string;
  action: string;
  target: string | null;
  input_fingerprint: string | null;
  scope: string;
  grant_ref: string | null;
  request_id: string | null;
  state: string;
  resuming_by: string | null;
  resume_claimed_at: number | null;
  decision_actor: string | null;
  decision_note: string | null;
  decided_at: number | null;
  outcome: string | null;
  expires_at: number;
  created_by: string;
  created_at: number;
  updated_at: number;
};

type ApprovalEventRow = {
  id: string;
  actor: string;
  kind: string;
  body: string;
  created_at: number;
};

/** Executor keeps an unanswered approval for 15 minutes; `expiresAt` is recorded, never assumed. */
const DEFAULT_TTL_MS = 15 * 60_000;

/** Unresolved states: a task in one of these must not complete or retry. */
const UNRESOLVED_STATES = ["pending", "being_resumed", "unknown", "expired"] as const;

type TaskAttemptRow = {
  id: string;
  assignee: string;
  status: string;
  attempt: number;
};

function makeApprovalId(): string {
  return `apr_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function makeEventId(): string {
  return `ape_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function parseJsonSafe(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function formatApproval(row: ApprovalRow, now = Date.now()) {
  const expired = row.state === "pending" && row.expires_at <= now;
  return {
    id: row.id,
    taskId: row.task_id,
    attempt: row.attempt,
    assignee: row.assignee,
    step: row.step,
    action: row.action,
    target: row.target,
    inputFingerprint: row.input_fingerprint,
    scope: row.scope,
    grantRef: row.grant_ref,
    requestId: row.request_id,
    state: expired ? "expired" : row.state,
    resumingBy: row.resuming_by,
    decisionActor: row.decision_actor,
    decisionNote: row.decision_note,
    decidedAt: row.decided_at,
    outcome: parseJsonSafe(row.outcome),
    expiresAt: row.expires_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listEvents(
  sql: { exec: <Row extends SqlRow>(q: string, ...b: SqlValue[]) => SqlCursor<Row> },
  approvalId: string,
): ApprovalEventRow[] {
  return sql
    .exec<ApprovalEventRow>(
      "SELECT * FROM task_approval_events WHERE approval_id = ? ORDER BY created_at ASC",
      approvalId,
    )
    .toArray();
}

/**
 * Move pending approvals whose deadline passed to `expired`, appending an event per approval.
 * Run before every read or state change so `pending` always means a live deadline.
 */
function expireDue(sql: Sql, now = Date.now()): number {
  const due = sql
    .exec<ApprovalRow>("SELECT * FROM task_approvals WHERE state = 'pending' AND expires_at <= CAST(? AS INTEGER)", now)
    .toArray();
  for (const row of due) {
    sql.exec(
      "UPDATE task_approvals SET state = 'expired', updated_at = ? WHERE id = ? AND state = 'pending'",
      now,
      row.id,
    );
    sql.exec(
      "INSERT INTO task_approval_events (id, approval_id, actor, kind, body, created_at) VALUES (?, ?, 'system', 'expired', ?, ?)",
      makeEventId(),
      row.id,
      `Deadline passed at ${row.expires_at}; seek fresh approval only for a confirmed outstanding action`,
      now,
    );
  }
  return due.length;
}

/** Expiry alone cannot establish whether another grant already acted. */
export function hasPendingApproval(
  sql: { exec: <Row extends SqlRow>(q: string, ...b: SqlValue[]) => SqlCursor<Row> },
  taskId: string,
): boolean {
  const task = sql
    .exec<TaskAttemptRow>("SELECT id, assignee, status, attempt FROM tasks WHERE id = ? LIMIT 1", taskId)
    .toArray();
  if (task.length === 0) return false;
  const row = sql
    .exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM task_approvals
       WHERE task_id = ? AND attempt = ?
         AND state IN ('pending','being_resumed','unknown','expired')`,
      taskId,
      task[0]!.attempt,
    )
    .toArray();
  return (row[0]?.n ?? 0) > 0;
}

/**
 * Look up the task's current attempt. Callers pass the task and attempt they were given, so a
 * stale caller cannot act on a newer attempt.
 */
function loadTask(sql: { exec: <Row extends SqlRow>(q: string, ...b: SqlValue[]) => SqlCursor<Row> }, taskId: string) {
  const rows = sql
    .exec<TaskAttemptRow>("SELECT id, assignee, status, attempt FROM tasks WHERE id = ? LIMIT 1", taskId)
    .toArray();
  return rows[0] ?? null;
}

function loadApproval(
  sql: { exec: <Row extends SqlRow>(q: string, ...b: SqlValue[]) => SqlCursor<Row> },
  approvalId: string,
) {
  const rows = sql.exec<ApprovalRow>("SELECT * FROM task_approvals WHERE id = ? LIMIT 1", approvalId).toArray();
  return rows[0] ?? null;
}

function recordEvent(sql: Sql, approvalId: string, actor: string, kind: string, body: string, now: number) {
  sql.exec(
    "INSERT INTO task_approval_events (id, approval_id, actor, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    makeEventId(),
    approvalId,
    actor,
    kind,
    body,
    now,
  );
}

/** JSON with object keys sorted, so equal scopes compare equal regardless of key order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Compare two possibly-undefined scope values; `undefined` matches nothing except `undefined`. */
function same(a: string | undefined, b: string | null): boolean {
  return (a ?? null) === b;
}

const request = mutation(
  {
    description:
      "Record a human-gated step as pending for the task's current attempt. Stores the action, target, and a fingerprint of protected inputs, never the inputs themselves. Only the task assignee may request; one pending approval per attempt.",
    input: object({
      taskId: string({ minLength: 1 }),
      attempt: number({ description: "The attempt the caller is working on; must equal the task's current attempt" }),
      actor: string({ minLength: 1, description: "Handle requesting approval; must be the task assignee" }),
      step: string({ minLength: 1, description: "Stable step name, e.g. notion.create_page" }),
      action: string({ minLength: 1, description: "Exact pending action a human will approve" }),
      target: string({ description: "What the action acts on, e.g. a page or repository" }).optional(),
      inputFingerprint: string({
        description: "Hash or opaque reference of the protected inputs (never the inputs)",
      }).optional(),
      // The recorded scope, e.g. { project, tool, account }; compared by canonical JSON.
      scope: json(),
      grantRef: string({
        description: "Originating grant reference; another grant may not see the approval",
      }).optional(),
      requestId: string({ description: "Executor request ID, if known" }).optional(),
      expiresAt: number({ description: "Recorded deadline in epoch ms; defaults to now + 15 minutes" }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const actor = input.actor.trim();
    const expiresAt = Math.min(Math.floor(input.expiresAt ?? now + DEFAULT_TTL_MS), now + DEFAULT_TTL_MS);
    const scope = canonicalJson(input.scope ?? {});

    return ctx.sql.transaction(() => {
      expireDue(ctx.sql, now);

      const task = loadTask(ctx.sql, input.taskId);
      if (!task) return { ok: false as const, reason: "task_not_found" as const };
      if (task.status !== "in_progress") return { ok: false as const, reason: "task_not_in_progress" as const };
      if (task.assignee !== actor) return { ok: false as const, reason: "not_assignee" as const };
      if (task.attempt !== Math.floor(input.attempt)) {
        return { ok: false as const, reason: "attempt_mismatch" as const, currentAttempt: task.attempt };
      }
      if (expiresAt <= now) return { ok: false as const, reason: "already_expired" as const };

      const live = ctx.sql
        .exec<{ id: string }>(
          "SELECT id FROM task_approvals WHERE task_id = ? AND attempt = ? AND state IN ('pending', 'being_resumed','unknown','expired') LIMIT 1",
          task.id,
          task.attempt,
        )
        .toArray();
      if (live.length > 0) {
        return { ok: false as const, reason: "pending_exists" as const, approvalId: live[0]!.id };
      }

      const id = makeApprovalId();
      const row = ctx.sql
        .exec<ApprovalRow>(
          `INSERT INTO task_approvals (
             id, task_id, attempt, assignee, step, action, target, input_fingerprint, scope,
             grant_ref, request_id, state, expires_at, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
           RETURNING *`,
          id,
          task.id,
          task.attempt,
          task.assignee,
          input.step.trim(),
          input.action,
          input.target?.trim() || null,
          input.inputFingerprint?.trim() || null,
          scope,
          input.grantRef?.trim() || null,
          input.requestId?.trim() || null,
          expiresAt,
          actor,
          now,
          now,
        )
        .one();

      recordEvent(
        ctx.sql,
        id,
        actor,
        "requested",
        `${input.action}${input.target ? ` -> ${input.target}` : ""} (expires ${expiresAt})`,
        now,
      );

      return { ok: true as const, approval: formatApproval(row, now) };
    });
  },
);

const claim = mutation(
  {
    description:
      "Atomically take ownership of resuming a pending approval. Only one client may resume: the caller's grant and scope must match the recorded ones, and the task must still be in_progress on the same attempt. A mismatch is refused and recorded unknown.",
    input: object({
      approvalId: string({ minLength: 1 }),
      actor: string({ minLength: 1, description: "Client or agent resuming, e.g. amp, grok" }),
      taskId: string({ minLength: 1 }),
      attempt: number(),
      assignee: string({ minLength: 1 }),
      grantRef: string({ description: "The grant the caller will resume on" }).optional(),
      scope: json(),
      inputFingerprint: string({
        description: "The caller's fingerprint; must equal the recorded one when recorded",
      }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const actor = input.actor.trim();

    return ctx.sql.transaction(() => {
      expireDue(ctx.sql, now);

      const approval = loadApproval(ctx.sql, input.approvalId);
      if (!approval) return { ok: false as const, reason: "not_found" as const };
      if (approval.task_id !== input.taskId || approval.attempt !== Math.floor(input.attempt)) {
        return { ok: false as const, reason: "scope_mismatch" as const, state: approval.state };
      }
      if (approval.assignee !== input.assignee.trim()) {
        return { ok: false as const, reason: "scope_mismatch" as const, state: approval.state };
      }
      const task = loadTask(ctx.sql, approval.task_id);
      if (!task) return { ok: false as const, reason: "task_not_found" as const };
      if (task.attempt !== approval.attempt || task.status !== "in_progress") {
        return { ok: false as const, reason: "task_not_current" as const, state: approval.state };
      }

      if (approval.state !== "pending") {
        // Already answered, being resumed by someone else, unknown or expired: never take over.
        return {
          ok: false as const,
          reason: approval.state === "being_resumed" ? "already_resuming" : "not_pending",
          state: approval.state,
          resumingBy: approval.resuming_by,
        };
      }

      const grantMatches = same(input.grantRef?.trim(), approval.grant_ref);
      const scopeMatches = canonicalJson(input.scope ?? {}) === approval.scope;
      // An input that was never fingerprinted cannot be proven unchanged, so it fails closed.
      const fingerprintMatches =
        approval.input_fingerprint !== null && same(input.inputFingerprint?.trim(), approval.input_fingerprint);

      if (!grantMatches || !scopeMatches || !fingerprintMatches) {
        ctx.sql.exec(
          "UPDATE task_approvals SET state = 'unknown', resuming_by = ?, decision_actor = ?, decision_note = ?, decided_at = ?, updated_at = ? WHERE id = ? AND state = 'pending'",
          actor,
          actor,
          `Resume refused: ${!grantMatches ? "grant mismatch" : !scopeMatches ? "scope mismatch" : "input fingerprint mismatch"}`,
          now,
          now,
          approval.id,
        );
        recordEvent(
          ctx.sql,
          approval.id,
          actor,
          "unknown",
          "Resume refused for mismatched grant, scope, or inputs; another grant may have acted. Check the originating connection and destination before deciding what remains.",
          now,
        );
        return { ok: false as const, reason: "scope_mismatch" as const, state: "unknown" as const };
      }

      const won =
        ctx.sql.exec(
          "UPDATE task_approvals SET state = 'being_resumed', resuming_by = ?, resume_claimed_at = ?, updated_at = ? WHERE id = ? AND state = 'pending'",
          actor,
          now,
          now,
          approval.id,
        ).rowsWritten > 0;
      if (!won) {
        const current = loadApproval(ctx.sql, approval.id);
        return {
          ok: false as const,
          reason: "already_resuming" as const,
          state: current?.state ?? "unknown",
          resumingBy: current?.resuming_by ?? null,
        };
      }

      recordEvent(ctx.sql, approval.id, actor, "resuming", `${actor} took ownership of resuming`, now);
      return {
        ok: true as const,
        approval: formatApproval(loadApproval(ctx.sql, approval.id)!, now),
        instructions:
          "Resume the same Executor request on your own authorized connection only. Then call resolve with the outcome; never replay the workflow.",
      };
    });
  },
);

const resolve = mutation(
  {
    description:
      "Record how a resume ended: answered (with an outcome receipt), unknown (result lost or uncertain), or expired (the grant lapsed before resuming). Only the client holding the resume may record; only the assignee may mark pending or being_resumed as expired.",
    input: object({
      approvalId: string({ minLength: 1 }),
      actor: string({ minLength: 1 }),
      state: string({ description: "answered | unknown | expired" }),
      outcome: json().optional(),
      note: string({ description: "Short explanation, e.g. why the result is unknown" }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const actor = input.actor.trim();
    const next = input.state.trim();

    if (next !== "answered" && next !== "unknown" && next !== "expired") {
      return { ok: false as const, reason: "invalid_state" as const };
    }

    return ctx.sql.transaction(() => {
      expireDue(ctx.sql, now);

      const approval = loadApproval(ctx.sql, input.approvalId);
      if (!approval) return { ok: false as const, reason: "not_found" as const };
      if (approval.state !== "pending" && approval.state !== "being_resumed") {
        return { ok: false as const, reason: "not_pending" as const, state: approval.state };
      }
      if (next === "answered" && approval.state !== "being_resumed") {
        return { ok: false as const, reason: "not_resuming" as const, state: approval.state };
      }
      const holder = approval.state === "being_resumed" ? approval.resuming_by : approval.assignee;
      if (holder !== actor) {
        return { ok: false as const, reason: "not_owner" as const, state: approval.state, owner: holder };
      }
      if (next === "answered" && input.outcome == null) return { ok: false, reason: "receipt_required" };
      if (next === "unknown" && approval.state === "being_resumed" && !input.note && input.outcome === undefined) {
        return { ok: false as const, reason: "note_required" as const };
      }

      const decidedAt = next === "expired" ? (approval.decided_at ?? now) : now;
      ctx.sql.exec(
        `UPDATE task_approvals
         SET state = ?, decision_actor = ?, decision_note = ?, decided_at = ?, outcome = ?, updated_at = ?
         WHERE id = ?`,
        next,
        actor,
        input.note ?? null,
        decidedAt,
        input.outcome !== undefined ? JSON.stringify(input.outcome) : null,
        now,
        approval.id,
      );

      const body =
        next === "answered"
          ? `Answered by ${actor}${input.note ? `: ${input.note}` : ""}`
          : next === "unknown"
            ? `Outcome unknown for ${actor}${input.note ? `: ${input.note}` : ""}. Block for review; do not replay.`
            : `Expired${input.note ? `: ${input.note}` : ""}`;
      recordEvent(ctx.sql, approval.id, actor, next, body, now);

      return { ok: true as const, approval: formatApproval(loadApproval(ctx.sql, approval.id)!, now) };
    });
  },
);

const deny = mutation(
  {
    description:
      "Record a human denial of a pending or being-resumed step. The step must not be performed; a denied step never becomes resumable.",
    input: object({
      approvalId: string({ minLength: 1 }),
      actor: string({ minLength: 1, description: "Person or client recording the decision" }),
      note: string({ description: "Why the step was denied" }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const actor = input.actor.trim();

    return ctx.sql.transaction(() => {
      expireDue(ctx.sql, now);

      const approval = loadApproval(ctx.sql, input.approvalId);
      if (!approval) return { ok: false as const, reason: "not_found" as const };
      if (approval.state !== "pending" && approval.state !== "being_resumed") {
        return { ok: false as const, reason: "not_pending" as const, state: approval.state };
      }
      if (approval.state === "being_resumed" && approval.resuming_by === actor) {
        return { ok: false as const, reason: "resumer_cannot_decide" as const };
      }

      ctx.sql.exec(
        "UPDATE task_approvals SET state = 'denied', decision_actor = ?, decision_note = ?, decided_at = ?, updated_at = ? WHERE id = ?",
        actor,
        input.note ?? null,
        now,
        now,
        approval.id,
      );
      recordEvent(ctx.sql, approval.id, actor, "denied", `Denied${input.note ? `: ${input.note}` : ""}`, now);
      return { ok: true as const, approval: formatApproval(loadApproval(ctx.sql, approval.id)!, now) };
    });
  },
);

const reconcile = mutation(
  {
    description:
      "Record evidence from the destination. Use confirmed for a proven effect, no_effect only after ruling out an outstanding call. Never rerun the original request.",
    input: object({
      taskId: string({ minLength: 1 }),
      attempt: number(),
      actor: string({ minLength: 1 }),
      verdict: string({ description: "observed | confirmed | no_effect" }),
      approvalId: string({ description: "Required for confirmed and no_effect" }).optional(),
      evidence: json(),
      note: string().optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const actor = input.actor.trim();
    const verdict = input.verdict.trim();

    return ctx.sql.transaction(() => {
      expireDue(ctx.sql, now);

      const task = loadTask(ctx.sql, input.taskId);
      if (!task) return { ok: false as const, reason: "task_not_found" as const };
      if (task.attempt !== Math.floor(input.attempt)) {
        return { ok: false as const, reason: "attempt_mismatch" as const, currentAttempt: task.attempt };
      }

      if (verdict === "observed") {
        const approvals = ctx.sql
          .exec<ApprovalRow>(
            "SELECT * FROM task_approvals WHERE task_id = ? AND attempt = ? ORDER BY created_at DESC",
            task.id,
            task.attempt,
          )
          .toArray()
          .map((row) => formatApproval(row, now));
        return {
          ok: true as const,
          verdict,
          requiresReview: approvals.some(
            (a) => a.state === "unknown" || a.state === "being_resumed" || a.state === "expired",
          ),
          approvals,
        };
      }

      if (verdict !== "confirmed" && verdict !== "no_effect") {
        return { ok: false as const, reason: "invalid_verdict" as const };
      }
      if (!input.approvalId) return { ok: false as const, reason: "approval_required" as const };

      const approval = loadApproval(ctx.sql, input.approvalId);
      if (!approval || approval.task_id !== task.id || approval.attempt !== task.attempt) {
        return { ok: false as const, reason: "not_found" as const };
      }

      const allowed =
        ["unknown", "expired"].includes(approval.state) ||
        (verdict === "confirmed" ? approval.state === "being_resumed" : approval.state === "denied");
      if (!allowed) {
        return { ok: false as const, reason: "not_reconcilable" as const, state: approval.state };
      }
      if (input.evidence == null || !Object.keys(input.evidence).length)
        return { ok: false, reason: "evidence_required" };
      if (approval.state !== "denied") {
        ctx.sql.exec(
          "UPDATE task_approvals SET state = ?, outcome=?, decided_at = COALESCE(decided_at, ?), updated_at = ? WHERE id = ?",
          verdict === "confirmed" ? "answered" : "no_effect",
          JSON.stringify(input.evidence),
          now,
          now,
          approval.id,
        );
      }

      recordEvent(
        ctx.sql,
        approval.id,
        actor,
        `reconciled:${verdict}`,
        `${verdict === "confirmed" ? "Effect confirmed" : "No effect found"}${input.note ? `: ${input.note}` : ""} ${JSON.stringify(input.evidence ?? {})}`,
        now,
      );

      return {
        ok: true as const,
        verdict,
        approval: formatApproval(loadApproval(ctx.sql, approval.id)!, now),
      };
    });
  },
);

const get = query(
  {
    description:
      "Inspect one approval with its event log, or every approval for a task. Pending approvals past their deadline are reported expired.",
    input: object({
      approvalId: string().optional(),
      taskId: string().optional(),
    }),
  },
  async (ctx: QCtx, input) => {
    const now = Date.now();
    if (input.approvalId) {
      const approval = loadApproval(ctx.sql, input.approvalId);
      if (!approval) return { found: false, approval: null, events: [] };
      return {
        found: true,
        approval: formatApproval(approval, now),
        events: listEvents(ctx.sql, approval.id).map((e) => ({
          id: e.id,
          actor: e.actor,
          kind: e.kind,
          body: e.body,
          createdAt: e.created_at,
        })),
      };
    }
    if (input.taskId) {
      const approvals = ctx.sql
        .exec<ApprovalRow>(
          "SELECT * FROM task_approvals WHERE task_id = ? ORDER BY attempt ASC, created_at ASC LIMIT 100",
          input.taskId,
        )
        .toArray()
        .map((row) => formatApproval(row, now));
      return {
        found: approvals.length > 0,
        taskId: input.taskId,
        hasPending: approvals.some((a) => (UNRESOLVED_STATES as readonly string[]).includes(a.state)),
        approvals,
        events: [],
      };
    }
    return { found: false, approval: null, events: [] };
  },
);

const list = query(
  {
    description:
      "List approvals that need attention: pending (live deadline), being resumed, unknown, or denied. Filter by task, assignee, or state.",
    input: object({
      taskId: string().optional(),
      assignee: string().optional(),
      state: string({ description: "pending | being_resumed | unknown | denied | answered | expired" }).optional(),
      limit: number().default(25),
    }),
  },
  async (ctx: QCtx, input) => {
    const now = Date.now();
    const clauses: string[] = [];
    const bindings: (string | number)[] = [];
    if (input.taskId) {
      clauses.push("task_id = ?");
      bindings.push(input.taskId);
    }
    if (input.assignee) {
      clauses.push("assignee = ?");
      bindings.push(input.assignee.trim());
    }
    if (input.state) {
      clauses.push("state = ?");
      bindings.push(input.state.trim());
    } else {
      clauses.push("state IN ('pending', 'being_resumed', 'unknown', 'denied','expired')");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(100, Math.floor(input.limit)));
    bindings.push(limit);

    const approvals = ctx.sql
      .exec<ApprovalRow>(
        `SELECT * FROM task_approvals ${where} ORDER BY updated_at DESC LIMIT CAST(? AS INTEGER)`,
        ...bindings,
      )
      .toArray()
      .map((row) => formatApproval(row, now))
      .filter((a) => !input.state || a.state === input.state);

    return { count: approvals.length, approvals };
  },
);

export const approvals = router(
  { request, claim, resolve, deny, reconcile, get, list },
  {
    title: "Approvals",
    description:
      "Durable human-gated approval records scoped to a task attempt. One client resumes; Tasks records the outcome and never resumes or replays Executor requests itself.",
    instructions:
      "Before a human-gated step, call request with the current attempt. On handover, recheck identity and scope, then claim; only one client may resume. After resuming on your own connection, call resolve with a receipt, or unknown when the result is uncertain. Denied steps must not run. Use get or list to inspect. Block completion and retry while hasPendingApproval reports unresolved work.",
  },
);
