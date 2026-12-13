import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { after, describe, test } from "node:test";
import type { Sql, SqlRow, SqlValue } from "../../apps/tasks/node_modules/apps/types/apps/src/index.js";
// Operation handlers return Effect values; run them the way a host would.
import * as Effect from "../../apps/tasks/node_modules/effect/dist/Effect.js";
import { approvals, hasPendingApproval } from "../../apps/tasks/approvals.ts";

// --- Harness: node:sqlite behind the apps Sql interface, migrations applied in order ---

const MIGRATIONS = ["0001_tasks.sql", "0002_delivery.sql", "0003_approvals.sql"];

function openDb() {
  const db = new DatabaseSync(":memory:");
  for (const file of MIGRATIONS) {
    db.exec(readFileSync(new URL(`../../apps/tasks/migrations/${file}`, import.meta.url), "utf8"));
  }
  return db;
}

function reader(db: DatabaseSync) {
  return {
    exec<Row extends SqlRow>(query: string, ...bindings: SqlValue[]) {
      const statement = db.prepare(query);
      const rows = statement.all(...(bindings as never[])) as Row[];
      return {
        columnNames: [],
        rowsRead: rows.length,
        rowsWritten: db.prepare("SELECT changes() AS n").get()?.["n"] as number,
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error(`expected one row, got ${rows.length}`);
          return rows[0]!;
        },
        [Symbol.iterator]: () => rows[Symbol.iterator](),
      };
    },
  };
}

function openSql(): { sql: Sql; db: DatabaseSync } {
  const db = openDb();
  return {
    db,
    sql: {
      exec: reader(db).exec,
      transaction<T>(work: () => T): T {
        db.exec("BEGIN");
        try {
          const result = work();
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
}

// The handlers only read `ctx.sql`; the test calls the declared operations directly.
// `router()` keeps its children behind a private symbol, so read them through it.
type Declared = { description: string; kind: "query" | "mutation"; run: (ctx: unknown, input: unknown) => unknown };
type Handler = (ctx: { sql: Sql }, input: unknown) => Promise<any>;

function tools(): Record<string, Handler> {
  const root = (approvals as unknown as Record<symbol, { children: Record<string, Declared> }>)[
    Object.getOwnPropertySymbols(approvals)[0]!
  ]!;
  return Object.fromEntries(
    Object.entries(root.children).map(([name, op]) => [
      name,
      (ctx: { sql: Sql }, input: unknown) => Effect.runPromise(op.run(ctx, input) as Effect.Effect<unknown>),
    ]),
  );
}

const t = tools();
const NOW = Date.now();
const HOUR = 3_600_000;

function seedTask(db: DatabaseSync, opts: { id?: string; status?: string; assignee?: string; attempt?: number } = {}) {
  const id = opts.id ?? `tsk_${Math.random().toString(36).slice(2, 10)}`;
  db.prepare(
    `INSERT INTO tasks (id, title, instructions, status, priority, assignee, created_by, delivery_state, created_at, updated_at)
     VALUES (?, 'Approval fixture', 'Do the gated step', ?, 'normal', ?, 'tester', 'event_emitted', ?, ?)`,
  ).run(id, opts.status ?? "in_progress", opts.assignee ?? "amp", NOW, NOW);
  if (opts.attempt !== undefined) db.prepare("UPDATE tasks SET attempt = ? WHERE id = ?").run(opts.attempt, id);
  return id;
}

const SCOPE = { project: "demo", tool: "notion.write" };

async function requestStep(sql: Sql, taskId: string, overrides: Record<string, unknown> = {}) {
  return t.request!(
    { sql },
    {
      taskId,
      attempt: 1,
      actor: "amp",
      step: "notion.create_page",
      action: "Create Demo release page",
      target: "notion:page",
      inputFingerprint: "fp_abc",
      scope: SCOPE,
      grantRef: "grant_amp",
      requestId: "req_1",
      ...overrides,
    },
  );
}

function claimAs(sql: Sql, approvalId: string, taskId: string, actor: string, overrides: Record<string, unknown> = {}) {
  return t.claim!(
    { sql },
    {
      approvalId,
      actor,
      taskId,
      attempt: 1,
      assignee: "amp",
      grantRef: "grant_amp",
      scope: SCOPE,
      inputFingerprint: "fp_abc",
      ...overrides,
    },
  );
}

const openDbs: DatabaseSync[] = [];
after(() => {
  for (const db of openDbs) db.close();
});

describe("approvals", () => {
  test("request records a pending step without protected inputs and blocks completion", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);

    const created = await requestStep(sql, taskId);
    assert.equal(created.ok, true);
    assert.equal(created.approval.state, "pending");
    assert.equal(created.approval.attempt, 1);
    assert.equal(created.approval.inputFingerprint, "fp_abc");
    assert.equal(created.approval.requestId, "req_1");
    assert.equal(created.approval.expiresAt > Date.now(), true);
    assert.equal(hasPendingApproval(sql, taskId), true);

    // Only a fingerprint is stored, never the protected input itself.
    const raw = db.prepare("SELECT * FROM task_approvals WHERE id = ?").get(created.approval.id) as Record<
      string,
      unknown
    >;
    assert.equal(raw["input_fingerprint"], "fp_abc");
    assert.equal(JSON.stringify(raw).includes("fp_abc"), true);
    assert.equal(
      Object.keys(raw).some((k) => /secret|token|credential|input_value/.test(k)),
      false,
    );

    const events = db
      .prepare("SELECT kind FROM task_approval_events WHERE approval_id = ?")
      .all(created.approval.id) as { kind: string }[];
    assert.deepEqual(
      events.map((e) => e.kind),
      ["requested"],
    );
  });

  test("request enforces assignee, in_progress status, current attempt, and one pending per attempt", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);

    const queued = seedTask(db, { status: "queued" });
    assert.equal((await requestStep(sql, queued)).reason, "task_not_in_progress");

    const other = seedTask(db, { assignee: "grok-bot" });
    assert.equal((await requestStep(sql, other)).reason, "not_assignee");

    const stale = seedTask(db, { attempt: 2 });
    const mismatch = await requestStep(sql, stale);
    assert.equal(mismatch.reason, "attempt_mismatch");
    assert.equal(mismatch.currentAttempt, 2);

    const taskId = seedTask(db);
    assert.equal((await requestStep(sql, taskId)).ok, true);
    const second = await requestStep(sql, taskId);
    assert.equal(second.reason, "pending_exists");

    // The race guard holds at the database level too.
    assert.throws(() =>
      db
        .prepare(
          `INSERT INTO task_approvals (id, task_id, attempt, assignee, step, action, scope, expires_at, created_by, created_at, updated_at)
         VALUES ('apr_dup', ?, 1, 'amp', 's', 'a', '{}', ?, 'amp', ?, ?)`,
        )
        .run(taskId, NOW + HOUR, NOW, NOW),
    );
  });

  test("only one client can claim; a second concurrent claim waits", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);

    const first = await claimAs(sql, approval.id, taskId, "amp");
    assert.equal(first.ok, true);
    assert.equal(first.approval.state, "being_resumed");
    assert.equal(first.approval.resumingBy, "amp");

    const second = await claimAs(sql, approval.id, taskId, "grok");
    assert.equal(second.ok, false);
    assert.equal(second.reason, "already_resuming");
    assert.equal(second.resumingBy, "amp");

    // The wait does not disturb the holder's ownership.
    const current = await t.get!({ sql }, { approvalId: approval.id });
    assert.equal(current.approval.state, "being_resumed");
    assert.equal(current.approval.resumingBy, "amp");
  });

  test("a different grant or scope fails closed and is recorded unknown", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);

    const refused = await claimAs(sql, approval.id, taskId, "grok", { grantRef: "grant_grok" });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "scope_mismatch");
    assert.equal(refused.state, "unknown");

    const after = await t.get!({ sql }, { approvalId: approval.id });
    assert.equal(after.approval.state, "unknown");
    assert.equal(after.events.at(-1).kind, "unknown");
    // Unknown is unresolved: completion and retry stay blocked.
    assert.equal(hasPendingApproval(sql, taskId), true);

    // And it cannot be claimed afterwards.
    const again = await claimAs(sql, approval.id, taskId, "amp");
    assert.equal(again.ok, false);
    assert.equal(again.reason, "not_pending");
  });

  test("scope mismatch alone fails closed", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);

    const refused = await claimAs(sql, approval.id, taskId, "amp", {
      scope: { project: "demo", tool: "notion.delete" },
    });
    assert.equal(refused.state, "unknown");
    assert.equal((await t.get!({ sql }, { approvalId: approval.id })).approval.state, "unknown");
  });

  test("scope is compared by JSON value, not key order", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId, { scope: { project: "demo", tool: "notion.write" } });

    const claimed = await claimAs(sql, approval.id, taskId, "amp", {
      scope: { tool: "notion.write", project: "demo" },
    });
    assert.equal(claimed.ok, true);
  });

  test("answered records the resumer's receipt and unblocks", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);
    await claimAs(sql, approval.id, taskId, "grok");

    const notHolder = await t.resolve!(
      { sql },
      { approvalId: approval.id, actor: "amp", state: "answered", outcome: { ref: "x" } },
    );
    assert.equal(notHolder.reason, "not_owner");

    const done = await t.resolve!(
      { sql },
      {
        approvalId: approval.id,
        actor: "grok",
        state: "answered",
        outcome: { ref: "notion:page:abc", effect: "created" },
      },
    );
    assert.equal(done.ok, true);
    assert.equal(done.approval.state, "answered");
    assert.deepEqual(done.approval.outcome, { ref: "notion:page:abc", effect: "created" });
    assert.equal(hasPendingApproval(sql, taskId), false);

    const late = await t.resolve!({ sql }, { approvalId: approval.id, actor: "grok", state: "answered" });
    assert.equal(late.reason, "not_pending");
  });

  test("answered requires a claim first", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);
    const early = await t.resolve!({ sql }, { approvalId: approval.id, actor: "amp", state: "answered" });
    assert.equal(early.reason, "not_resuming");
  });

  test("unknown after a lost result stays unresolved until reconciled with evidence", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);
    await claimAs(sql, approval.id, taskId, "amp");

    const missingNote = await t.resolve!({ sql }, { approvalId: approval.id, actor: "amp", state: "unknown" });
    assert.equal(missingNote.reason, "note_required");

    const unknown = await t.resolve!(
      { sql },
      {
        approvalId: approval.id,
        actor: "amp",
        state: "unknown",
        note: "Timeout after submit; write may have landed",
      },
    );
    assert.equal(unknown.approval.state, "unknown");
    assert.equal(hasPendingApproval(sql, taskId), true);
    assert.equal((await requestStep(sql, taskId)).reason, "pending_exists");

    const observed = await t.reconcile!(
      { sql },
      {
        taskId,
        attempt: 1,
        actor: "grok",
        verdict: "observed",
        evidence: { searched: "notion:demo" },
      },
    );
    assert.equal(observed.requiresReview, true);

    const confirmed = await t.reconcile!(
      { sql },
      {
        taskId,
        attempt: 1,
        actor: "grok",
        verdict: "confirmed",
        approvalId: approval.id,
        evidence: { ref: "notion:page:abc" },
        note: "Page exists from the first write",
      },
    );
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.approval.state, "answered");
    assert.equal(hasPendingApproval(sql, taskId), false);
  });

  test("denied is terminal and never resumable; no_effect confirms a denied step did not run", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);

    const denied = await t.deny!({ sql }, { approvalId: approval.id, actor: "reviewer", note: "Wrong page" });
    assert.equal(denied.approval.state, "denied");
    assert.equal(hasPendingApproval(sql, taskId), false);

    assert.equal((await claimAs(sql, approval.id, taskId, "amp")).reason, "not_pending");

    const confirmed = await t.reconcile!(
      { sql },
      {
        taskId,
        attempt: 1,
        actor: "amp",
        verdict: "confirmed",
        approvalId: approval.id,
        evidence: { ref: "notion:page:abc" },
      },
    );
    assert.equal(confirmed.reason, "not_reconcilable");

    const none = await t.reconcile!(
      { sql },
      {
        taskId,
        attempt: 1,
        actor: "amp",
        verdict: "no_effect",
        approvalId: approval.id,
        evidence: { searched: "notion:demo" },
      },
    );
    assert.equal(none.ok, true);
    assert.equal(none.approval.state, "denied");
  });

  test("the resumer cannot deny its own resume", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);
    await claimAs(sql, approval.id, taskId, "grok");
    const refused = await t.deny!({ sql }, { approvalId: approval.id, actor: "grok" });
    assert.equal(refused.reason, "resumer_cannot_decide");
    assert.equal((await t.get!({ sql }, { approvalId: approval.id })).approval.state, "being_resumed");
  });

  test("expiry prevents resume and requires reconciliation before retry", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId, { expiresAt: Date.now() + 1500 });
    assert.equal(hasPendingApproval(sql, taskId), true);
    db.prepare("UPDATE task_approvals SET expires_at=0 WHERE id=?").run(approval.id);
    assert.equal(hasPendingApproval(sql, taskId), true);

    const expired = await claimAs(sql, approval.id, taskId, "amp");
    assert.equal(expired.ok, false);
    assert.equal(expired.reason, "not_pending");
    assert.equal(expired.state, "expired");

    const inspected = await t.get!({ sql }, { approvalId: approval.id });
    assert.equal(inspected.approval.state, "expired");
    assert.deepEqual(
      inspected.events.map((e: { kind: string }) => e.kind),
      ["requested", "expired"],
    );

    // The stored row moved too, so a later inspection without the due check still reads expired.
    assert.equal(db.prepare("SELECT state FROM task_approvals WHERE id = ?").get(approval.id)?.state, "expired");
    assert.equal((await requestStep(sql, taskId)).reason, "pending_exists");
    const reconciled = await t.reconcile!(
      { sql },
      {
        taskId,
        attempt: 1,
        approvalId: approval.id,
        actor: "amp",
        verdict: "no_effect",
        evidence: { checked: "page history" },
      },
    );
    assert.equal(reconciled.ok, true);
    assert.equal(hasPendingApproval(sql, taskId), false);
  });

  test("claim and resolve refuse when the task moved past the approval's attempt", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const taskId = seedTask(db);
    const { approval } = await requestStep(sql, taskId);
    db.prepare("UPDATE tasks SET attempt = 2 WHERE id = ?").run(taskId);

    const claim = await claimAs(sql, approval.id, taskId, "amp");
    assert.equal(claim.reason, "task_not_current");
    assert.equal(hasPendingApproval(sql, taskId), false);

    const resolve = await t.resolve!({ sql }, { approvalId: approval.id, actor: "amp", state: "expired" });
    assert.equal(resolve.ok, true);
    assert.equal(resolve.approval.state, "expired");
  });

  test("inspection lists unresolved approvals and hides resolved ones by default", async () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    const pendingTask = seedTask(db);
    const answeredTask = seedTask(db);
    const a = await requestStep(sql, pendingTask);
    const b = await requestStep(sql, answeredTask);
    await claimAs(sql, b.approval.id, answeredTask, "amp");
    await t.resolve!({ sql }, { approvalId: b.approval.id, actor: "amp", state: "answered", outcome: { ref: "x" } });

    const open = await t.list!({ sql }, { limit: 25 });
    assert.deepEqual(
      open.approvals.map((x: { id: string }) => x.id),
      [a.approval.id],
    );

    const byTask = await t.get!({ sql }, { taskId: pendingTask });
    assert.equal(byTask.hasPending, true);
    assert.equal(byTask.approvals[0].state, "pending");

    const answered = await t.list!({ sql }, { state: "answered", limit: 25 });
    assert.equal(answered.count, 1);
    assert.equal(answered.approvals[0].taskId, answeredTask);
  });

  test("hasPendingApproval ignores unknown tasks", () => {
    const { sql, db } = openSql();
    openDbs.push(db);
    assert.equal(hasPendingApproval(sql, "tsk_missing"), false);
  });
});
