import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..", "..");
const script = join(root, "scripts", "tasks-backup.mjs");
const schema = readFileSync(join(root, "apps", "tasks", "migrations", "0001_tasks.sql"), "utf8");

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

function parse(result) {
  return JSON.parse(result.stdout);
}

// Tables only: indexes are covered by the schema comparison in dump().
function readAll(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db
      .prepare("SELECT name, type FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => ({ ...r, rows: db.prepare(`SELECT * FROM "${r.name}"`).all() }));
  } finally {
    db.close();
  }
}

function dump(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db
      .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
      .all();
  } finally {
    db.close();
  }
}

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "tasks-backup-test-"));
  const dbPath = join(dir, "tasks.db");
  const db = new DatabaseSync(dbPath);
  db.exec(schema);
  db.exec(`
    INSERT INTO agents (handle, platform, wake_mode, status, last_seen_at) VALUES
      ('@worker-a', 't3', 'bridge', 'online', 1000),
      ('@worker-b', 'amp', 'message', 'online', 1001),
      ('@coordinator', 'amp', 'message', 'online', 1002);

    INSERT INTO tasks (id, idempotency_key, title, instructions, status, assignee, created_by,
                       callback_to, target_thread_id, delivery_state, created_at, updated_at, completed_at) VALUES
      ('tsk_clear', 'idem-1', 'Clear assignment', 'do it', 'done', '@worker-a', '@coordinator',
       'coord-thread-1', 'worker-thread-1', 'started', 10, 20, 20),
      ('tsk_conflict', NULL, 'Two attempts', 'do it', 'done', '@worker-a', '@coordinator',
       'coord-thread-2', 'worker-thread-2', 'started', 30, 40, 40),
      ('tsk_cross', NULL, 'Cross purpose only', 'do it', 'queued', '@worker-b', '@coordinator',
       'coord-thread-3', 'cross-thread-9', 'event_emitted', 50, 50, NULL),
      ('tsk_none', NULL, 'No thread', 'do it', 'blocked', '@worker-b', '@coordinator',
       NULL, NULL, 'dispatch_failed', 60, 60, NULL);

    INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES
      ('evt_c1', 'tsk_clear', 'system', 'created', 'Assigned to @worker-a (priority: normal)', 10),
      ('evt_d1', 'tsk_clear', 'system', 'dispatched', 'Wake dispatch to @worker-a (assigned): started [thread worker-thread-1]', 11),
      ('evt_r1', 'tsk_clear', 'system', 'dispatched', 'Wake dispatch to @coordinator (completed): started [thread coord-thread-1]', 20),
      ('evt_c2', 'tsk_conflict', 'system', 'created', 'Assigned to @worker-a (priority: normal)', 30),
      ('evt_d2', 'tsk_conflict', 'system', 'dispatched', 'Wake dispatch to @worker-a (assigned): started [thread worker-thread-2]', 31),
      ('evt_d3', 'tsk_conflict', 'system', 'dispatched', 'Wake dispatch to @worker-a (assigned): started [thread worker-thread-2b]', 32),
      ('evt_r2', 'tsk_conflict', 'system', 'dispatched', 'Wake dispatch to @coordinator (completed): started [thread coord-thread-2]', 40),
      ('evt_c3', 'tsk_cross', 'system', 'created', 'Assigned to @worker-b (priority: normal)', 50),
      ('evt_d5', 'tsk_cross', 'system', 'dispatched', 'Wake dispatch to @coordinator (commented): webhook_fired [thread coord-thread-3]', 52);

    CREATE TABLE dispatcher_queue (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
    INSERT INTO dispatcher_queue VALUES ('k1', '{"a":1}'), ('k2', '{"b":2}');
    CREATE INDEX dispatcher_queue_key ON dispatcher_queue (key);
  `);
  db.close();
  return { dir, dbPath };
}

test("verify includes sqliteX user tables and indexes outside the reserved sqlite_ prefix", () => {
  const { dir, dbPath } = makeFixture();
  const source = new DatabaseSync(dbPath);
  source.exec("CREATE TABLE sqliteX(value TEXT); INSERT INTO sqliteX VALUES ('original')");
  source.close();
  const copy = join(dir, "copy.db");
  const snapshot = run(["snapshot", "--db", dbPath, "--out", copy]);
  assert.equal(snapshot.status, 0, snapshot.stderr);
  const verify = () => run(["verify", "--db", dbPath, "--copy", copy]);
  const changed = new DatabaseSync(copy);
  try {
    changed.exec("UPDATE sqliteX SET value='changed'");
    assert.match(verify().stderr, /content mismatch.*sqliteX/);
    changed.exec("UPDATE sqliteX SET value='original'; CREATE INDEX sqliteX_idx ON sqliteX(value)");
    assert.match(verify().stderr, /schema mismatch/);
    assert.equal(parse(snapshot).counts.sqliteX, 1);
  } finally {
    changed.close();
  }
});

test("verify detects field drift despite identical counts and timestamps on the latest schema", () => {
  const { dir, dbPath } = makeFixture();
  const migrations = join(root, "apps/tasks/migrations");
  const source = new DatabaseSync(dbPath);
  for (const file of readdirSync(migrations).sort().slice(1)) source.exec(readFileSync(join(migrations, file), "utf8"));
  source.exec(`UPDATE tasks SET progress_evidence='確認' || char(0) || 'A' WHERE id='tsk_clear'`);
  source.close();
  const copy = join(dir, "restored.db");
  const archive = join(dir, "archive.db");
  const snapshot = run(["snapshot", "--db", dbPath, "--out", archive]);
  assert.equal(snapshot.status, 0, snapshot.stderr);
  const restored = run(["restore", "--db", archive, "--out", copy]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(run(["verify", "--db", dbPath, "--copy", dbPath]).stderr, /separate copy/);
  const verify = () => run(["verify", "--db", dbPath, "--copy", copy]);
  const clean = verify();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(parse(clean).hashes.deliveries, /^[a-f0-9]{64}$/);
  const changed = new DatabaseSync(copy);
  changed.exec(`UPDATE tasks SET progress_evidence='確認' || char(0) || 'B' WHERE id='tsk_clear'`);
  assert.match(verify().stderr, /content mismatch.*tasks/);
  changed.exec(`UPDATE tasks SET progress_evidence='確認' || char(0) || 'A' WHERE id='tsk_clear';
                UPDATE deliveries SET retry_count=2 WHERE seq=1`);
  assert.match(verify().stderr, /content mismatch.*deliveries/);
  changed.exec(`UPDATE deliveries SET retry_count=0 WHERE seq=1;
                UPDATE sqlite_sequence SET seq=seq+1 WHERE name='deliveries'`);
  assert.match(verify().stderr, /content mismatch.*sqlite_sequence/);
  changed.exec(`PRAGMA foreign_keys=OFF; UPDATE deliveries SET task_id='missing' WHERE seq=1`);
  assert.match(verify().stderr, /foreign key violation/);
  changed.close();
});

test("snapshot copies a verified backup to a new private file and preserves extra tables", () => {
  const { dir, dbPath } = makeFixture();
  const outDir = join(dir, "backups");
  mkdirSync(outDir, { mode: 0o700 });
  const out = join(outDir, "tasks-backup.db");

  const result = run(["snapshot", "--db", dbPath, "--out", out]);
  assert.equal(result.status, 0, result.stderr);

  const report = parse(result);
  assert.equal(report.mode, "snapshot");
  assert.equal(report.source, dbPath);
  assert.equal(report.output, out);
  assert.equal(report.integrity, "ok");
  assert.deepEqual(report.counts, {
    agents: 3,
    tasks: 4,
    task_events: 9,
    dispatcher_queue: 2,
  });
  assert.equal(report.overwritten, false);
  assert.equal(report.readOnly, false);
  assert.ok(!("workerThreadIds" in report));

  assert.equal(statSync(out).mode & 0o777, 0o600, 'backup must be private');
  assert.equal(statSync(outDir).mode & 0o777, 0o700);
  assert.deepEqual(dump(out), dump(dbPath));
  assert.deepEqual(readAll(out), readAll(dbPath));

  // The source is left untouched.
  assert.equal(statSync(dbPath).mode & 0o777 & 0o200, 0o200);
});

test("snapshot never overwrites an existing output", () => {
  const { dir, dbPath } = makeFixture();
  const out = join(dir, "existing.db");
  writeFileSync(out, "keep me");

  const result = run(["snapshot", "--db", dbPath, "--out", out]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /already exists/);
  assert.equal(readFileSync(out, "utf8"), "keep me");
});

test("snapshot refuses to write inside a directory that did not exist, and to the source", () => {
  const { dir, dbPath } = makeFixture();

  const nested = run(["snapshot", "--db", dbPath, "--out", join(dir, "a", "b", "x.db")]);
  assert.equal(nested.status, 1);
  assert.match(nested.stderr, /parent directory does not exist/);
  assert.ok(!existsSync(join(dir, "a")));

  const same = run(["snapshot", "--db", dbPath, "--out", dbPath]);
  assert.equal(same.status, 1);
  assert.match(same.stderr, /source/);
});

test("a world-readable source and umask 000 still yield a private copy, without deleting or leaving files", () => {
  const { dir, dbPath } = makeFixture();
  const out = join(dir, "permissive.db");
  chmodSync(dbPath, 0o666);
  // A file at the old predictable staging path must be left alone.
  const planted = `${out}.tmp-${process.pid}`;
  writeFileSync(planted, "not mine");

  const result = spawnSync(
    "/bin/sh",
    ["-c", `umask 000 && exec "$0" "$@"`, process.execPath, script, "snapshot", "--db", dbPath, "--out", out],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.equal(readFileSync(planted, "utf8"), "not mine");
  assert.deepEqual(readdirSync(dir).sort(), ["permissive.db", `permissive.db.tmp-${process.pid}`, "tasks.db"]);
});

test("snapshot of a missing database fails cleanly without creating output", () => {
  const dir = mkdtempSync(join(tmpdir(), "tasks-backup-test-"));
  const out = join(dir, "out.db");

  const result = run(["snapshot", "--db", join(dir, "missing.db"), "--out", out]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not found/);
  assert.ok(!existsSync(out));
});

test("restore rebuilds a new database from a snapshot and verifies integrity and counts", () => {
  const { dir, dbPath } = makeFixture();
  const snapshotPath = join(dir, "snapshot.db");
  assert.equal(run(["snapshot", "--db", dbPath, "--out", snapshotPath]).status, 0);

  const restoredPath = join(dir, "restored.db");
  const result = run(["restore", "--db", snapshotPath, "--out", restoredPath]);
  assert.equal(result.status, 0, result.stderr);

  const report = parse(result);
  assert.equal(report.mode, "restore");
  assert.equal(report.integrity, "ok");
  assert.deepEqual(report.counts, parse(run(["snapshot", "--db", dbPath, "--out", join(dir, "again.db")])).counts);
  assert.equal(statSync(restoredPath).mode & 0o777, 0o600, 'restored copy must be private');
  assert.deepEqual(readAll(restoredPath), readAll(dbPath));
});

test("restore never overwrites and never restores over the source", () => {
  const { dir, dbPath } = makeFixture();
  const existing = join(dir, "taken.db");
  writeFileSync(existing, "keep me");

  const taken = run(["restore", "--db", dbPath, "--out", existing]);
  assert.equal(taken.status, 1);
  assert.match(taken.stderr, /already exists/);
  assert.equal(readFileSync(existing, "utf8"), "keep me");

  const same = run(["restore", "--db", dbPath, "--out", dbPath]);
  assert.equal(same.status, 1);
  assert.match(same.stderr, /source/);
});

test("snapshot refuses a corrupted source and leaves no output", () => {
  const dir = mkdtempSync(join(tmpdir(), "tasks-backup-test-"));
  const dbPath = join(dir, "broken.db");
  const db = new DatabaseSync(dbPath);
  db.exec(schema);
  db.exec("INSERT INTO agents (handle, platform, wake_mode, last_seen_at) VALUES ('@a', 'amp', 'message', 1)");
  db.close();

  // Corrupt a byte inside a page, past the header, so quick_check reports damage.
  const bytes = readFileSync(dbPath);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  writeFileSync(dbPath, bytes);

  const out = join(dir, "out.db");
  const result = run(["snapshot", "--db", dbPath, "--out", out]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /integrity|corrupt|malformed/i);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("out")), []);
});

test("report is read-only, lists counts, and only attributes unambiguous assignment threads", () => {
  const { dir, dbPath } = makeFixture();
  const before = readFileSync(dbPath);
  const beforeMode = statSync(dbPath).mode;

  const result = run(["report", "--db", dbPath]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(dbPath), before);
  assert.equal(statSync(dbPath).mode, beforeMode);

  const report = parse(result);
  assert.equal(report.mode, "report");
  assert.equal(report.readOnly, true);
  assert.equal(report.integrity, "ok");
  assert.equal(report.counts.tasks, 4);
  assert.equal(report.counts.task_events, 9);

  assert.deepEqual(report.workerThreadIds.unambiguous, [
    { taskId: "tsk_clear", assignee: "@worker-a", threadId: "worker-thread-1" },
  ]);
  assert.deepEqual(report.workerThreadIds.ambiguous, [
    {
      taskId: "tsk_conflict",
      assignee: "@worker-a",
      threadIds: ["worker-thread-2", "worker-thread-2b"],
    },
  ]);
  // The only thread ID for tsk_cross came from a non-assignment dispatch, so it stays unknown.
  // So does the delivery_detail payload of tsk_clear, which is not event evidence.
  assert.deepEqual(report.workerThreadIds.unresolved, [
    { taskId: "tsk_cross", assignee: "@worker-b" },
    { taskId: "tsk_none", assignee: "@worker-b" },
  ]);
  assert.deepEqual(report.workerThreadIds.callbacksIgnored, [
    "coord-thread-1",
    "coord-thread-2",
    "coord-thread-3",
  ]);
  assert.deepEqual(report.workerThreadIds.ignoredEventIds, []);
  assert.deepEqual(report.workerThreadIds.ignoredEventCount, 0);
  assert.equal(report.workerThreadIds.byThread["worker-thread-1"], 1);
});

test("report ignores dispatch events whose target differs from the current assignee", () => {
  const { dir, dbPath } = makeFixture();
  const db = new DatabaseSync(dbPath);
  db.exec(`
    UPDATE tasks SET assignee = '@worker-b' WHERE id = 'tsk_clear';
    INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES
      ('evt_x1', 'tsk_clear', 'system', 'dispatched', 'Wake dispatch to @worker-a (assigned): started [thread worker-thread-1]', 12),
      ('evt_x2', 'tsk_clear', 'system', 'dispatched', 'Wake dispatch to @worker-a (assigned): started [thread stale-thread]', 13);
  `);
  db.close();

  const report = parse(run(["report", "--db", dbPath]));
  assert.deepEqual(report.workerThreadIds.unambiguous, []);
  assert.deepEqual(report.workerThreadIds.ambiguous, [
    { taskId: "tsk_conflict", assignee: "@worker-a", threadIds: ["worker-thread-2", "worker-thread-2b"] },
  ]);
  assert.deepEqual(report.workerThreadIds.unresolved, [
    { taskId: "tsk_clear", assignee: "@worker-b" },
    { taskId: "tsk_cross", assignee: "@worker-b" },
    { taskId: "tsk_none", assignee: "@worker-b" },
  ]);
  // tsk_clear's original assignment event now names a handle that is no longer its assignee.
  assert.deepEqual(report.workerThreadIds.ignoredEventIds, ["evt_d1", "evt_x1", "evt_x2"]);
  assert.equal(report.workerThreadIds.ignoredEventCount, 3);
});

test("report rejects unknown arguments and missing databases", () => {
  const { dir, dbPath } = makeFixture();

  const bad = run(["report", "--db", dbPath, "--out", join(dir, "x.db")]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--out/);

  const missing = run(["report", "--db", join(dir, "nope.db")]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /not found/);

  const unknown = run(["frobnicate", "--db", dbPath]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /usage/);
});
