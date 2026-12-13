import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { runPromise } from "../../apps/tasks/node_modules/effect/dist/Effect.js";
import app from "../../apps/tasks/index.ts";

const declaration = await app.evaluate({});
const unwrap = (obj) => obj[Object.getOwnPropertySymbols(obj)[0]];
const tools = unwrap(declaration.tools).children;
const job = {
  createdBy: "origin",
  assignee: "amp",
  title: "Check",
  instructions: "Read",
  priority: "normal",
  originThreadId: "source",
};

function fixture() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../apps/tasks/migrations/", import.meta.url);
  for (const name of readdirSync(dir).sort()) db.exec(readFileSync(new URL(name, dir), "utf8"));
  const sql = {
    exec(q, ...args) {
      const rows = db.prepare(q).all(...args);
      return {
        toArray: () => rows,
        one() {
          assert.equal(rows.length, 1);
          return rows[0];
        },
        rowsWritten: db.prepare("select changes() n").get().n,
      };
    },
    transaction(fn) {
      db.exec("BEGIN");
      try {
        const r = fn(sql);
        db.exec("COMMIT");
        return r;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const queue = [];
  const ctx = {
    sql,
    events: { emit() {} },
    workflows: {
      async start(w) {
        queue.push(w);
        return { id: w.key };
      },
    },
    app: { accounts: { amp: [{ fields: { token: "test" } }] } },
  };
  const call = (name, input) => runPromise(tools[name].run(ctx, input));
  for (const handle of ["origin", "amp"])
    sql.exec(`INSERT INTO agents(handle,platform,wake_mode,last_seen_at) VALUES(?, 'amp','pull_only',0)`, handle);
  return { call, queue, ctx, db };
}

async function claimed(call, overrides = {}) {
  const { task } = await call("create", { ...job, ...overrides });
  assert.equal((await call("claim", { taskId: task.id, actor: task.assignee })).claimed, true);
  return task;
}

function expire(db, taskId, at = Date.now() - 5_000) {
  db.prepare("UPDATE tasks SET progress_deadline=? WHERE id=?").run(at, taskId);
}

test("progress requires the current assignee and active attempt", async () => {
  const { call } = fixture();
  const { task } = await call("create", job);
  const op = { taskId: task.id, actor: "amp", evidence: "tests green" };
  assert.equal((await call("progress", op)).ok, false);
  await call("claim", { taskId: task.id, actor: "amp" });
  assert.equal((await call("progress", { ...op, actor: "other" })).ok, false);
  assert.equal((await call("progress", { ...op, attempt: 2 })).ok, false);
  assert.equal((await call("progress", { ...op, evidence: "   " })).ok, false);

  const reported = await call("progress", op);
  assert.equal(reported.ok, true);
  assert.equal(reported.task.lastEvidence, "tests green");
  assert.ok(reported.task.progressAt <= Date.now());
  assert.ok(reported.task.progressDeadline > Date.now());

  const read = await call("get", { taskId: task.id });
  assert.equal(read.task.lastEvidence, "tests green");
  assert.equal(read.task.progressDeadline, reported.task.progressDeadline);
  assert.deepEqual(
    read.events.filter((e) => e.kind === "progress").map((e) => e.actor),
    ["amp"],
  );

  await call("complete", { taskId: task.id, actor: "amp", summary: "done" });
  assert.equal((await call("progress", { ...op, evidence: "late" })).ok, false);
  assert.equal((await call("get", { taskId: task.id })).task.lastEvidence, "tests green");
});

test("progress deadline stays inside the bounded ownership window", async () => {
  const { call } = fixture();
  const task = await claimed(call);
  const op = { taskId: task.id, actor: "amp", evidence: "bounded" };
  const now = Date.now();
  assert.equal((await call("progress", { ...op, deadline: now - 1_000 })).ok, false);
  assert.equal((await call("progress", { ...op, deadline: now + 2 * 60 * 60_000 })).ok, false);

  const chosen = now + 5 * 60_000;
  assert.equal((await call("progress", { ...op, deadline: chosen })).task.progressDeadline, chosen);

  const renewed = await call("progress", { ...op, evidence: "default window" });
  assert.ok(renewed.task.progressDeadline > Date.now());
  assert.ok(renewed.task.progressDeadline <= Date.now() + 15 * 60_000);
});

test("stale workers expose last evidence and never relaunch or reassign", async () => {
  const { call, queue, db } = fixture();
  const first = await claimed(call);
  const second = await claimed(call);
  const silent = await claimed(call);
  const deadline = Date.now() + 60_000;
  await call("progress", { taskId: first.id, actor: "amp", evidence: "half done", deadline });
  await call("progress", { taskId: second.id, actor: "amp", evidence: "still working", deadline });
  assert.ok((await call("get", { taskId: silent.id })).task.progressDeadline > Date.now());
  expire(db, first.id, Date.now() - 20_000);
  expire(db, silent.id, Date.now() - 5_000);
  const sends = queue.length;
  const deliveries = db.prepare("SELECT count(*) n FROM deliveries").get().n;

  const { stale } = await call("staleWorkers", {});
  assert.deepEqual(stale.map((s) => s.taskId), [first.id, silent.id]);
  assert.equal(stale[0].assignee, "amp");
  assert.equal(stale[0].attempt, 1);
  assert.equal(stale[0].lastEvidence, "half done");
  assert.ok(stale[0].progressDeadline < Date.now());
  assert.ok(stale[0].overdueMs >= 5_000);
  assert.equal(stale[1].lastEvidence, null);

  assert.equal((await call("get", { taskId: first.id })).task.status, "in_progress");
  assert.equal(queue.length, sends);
  assert.equal(db.prepare("SELECT count(*) n FROM deliveries").get().n, deliveries);
});

test("a blocked attempt is not stale until it is resumed and silent again", async () => {
  const { call, db } = fixture();
  const task = await claimed(call);
  const op = { taskId: task.id, actor: "amp", attempt: 1 };
  await call("progress", { ...op, evidence: "waiting on key", deadline: Date.now() + 60_000 });
  expire(db, task.id);
  await call("block", { ...op, reason: "need credential" });
  assert.equal((await call("staleWorkers", {})).stale.length, 0);
  assert.equal((await call("progress", { ...op, evidence: "late" })).ok, false);

  assert.equal((await call("resume", { ...op, resolution: "supplied" })).ok, true);
  const resumed = await call("get", op);
  assert.equal(resumed.task.status, "in_progress");
  assert.ok(resumed.task.progressDeadline > Date.now());
  assert.equal((await call("staleWorkers", {})).stale.length, 0);

  expire(db, task.id);
  assert.deepEqual((await call("staleWorkers", {})).stale.map((s) => s.taskId), [task.id]);
});

test("a failed attempt is never listed as a stale worker", async () => {
  const { call, db } = fixture();
  const task = await claimed(call);
  const op = { taskId: task.id, actor: "amp" };
  expire(db, task.id);
  await call("fail", { ...op, reason: "boom" });
  assert.equal((await call("get", op)).task.status, "failed");
  assert.equal((await call("staleWorkers", {})).stale.length, 0);
});

test("manual cancellation closes the attempt without claiming a remote stop", async () => {
  const { call, db } = fixture();
  const task = await claimed(call);
  expire(db, task.id);
  const cancelled = await call("cancel", { taskId: task.id, actor: "origin", reason: "stop" });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.remoteStopConfirmed, false);
  assert.equal((await call("staleWorkers", {})).stale.length, 0);
});

test("migration bounds pre-existing in-progress attempts for inspection", () => {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../apps/tasks/migrations/", import.meta.url);
  const apply = (name) => db.exec(readFileSync(new URL(name, dir), "utf8"));
  apply("0001_tasks.sql");
  apply("0002_delivery.sql");
  apply("0003_approvals.sql");
  db.prepare(
    `INSERT INTO tasks(id,title,instructions,status,assignee,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`,
  ).run("legacy", "title", "brief", "in_progress", "worker", "owner", 1_000, 2_000);
  apply("0006_worker_progress.sql");
  assert.equal(db.prepare("SELECT progress_deadline FROM tasks WHERE id='legacy'").get().progress_deadline, 902_000);
  assert.equal(db.prepare("SELECT count(*) n FROM deliveries").get().n, 0);
  db.close();
});
