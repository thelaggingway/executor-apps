#!/usr/bin/env node
// Offline backup and recovery rehearsal for a local Tasks SQLite database.
// Uses only node:sqlite (Node 26+). Never opens a live Tasks database and never writes to the source.
//
//   node scripts/tasks-backup.mjs snapshot --db <tasks.db> --out <new.db>
//   node scripts/tasks-backup.mjs restore  --db <backup.db> --out <new.db>
//   node scripts/tasks-backup.mjs verify   --db <tasks.db> --copy <restored.db>
//   node scripts/tasks-backup.mjs report   --db <tasks.db>

import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

const USAGE = `usage:
  node scripts/tasks-backup.mjs snapshot --db <tasks.db> --out <new.db>
  node scripts/tasks-backup.mjs restore  --db <backup.db> --out <new.db>
  node scripts/tasks-backup.mjs verify   --db <tasks.db> --copy <restored.db>
  node scripts/tasks-backup.mjs report   --db <tasks.db>`;

const ALLOWED = {
  snapshot: ["db", "out"],
  restore: ["db", "out"],
  verify: ["db", "copy"],
  report: ["db"],
};

// Shape written by apps/tasks/index.ts recordDispatch and related events.
const DISPATCH_EVENT = /^Wake dispatch to (\S+) \((assigned|completed|blocked|commented)\): (\S+)(?: \[thread (\S+)\])?$/;

class UsageError extends Error {}

function fail(message) {
  throw new Error(message);
}

function parseCli(argv) {
  const [mode, ...rest] = argv;
  if (!ALLOWED[mode]) throw new UsageError(mode ? `unknown command: ${mode}` : "missing command");
  let values;
  try {
    ({ values } = parseArgs({
      args: rest,
      options: Object.fromEntries(ALLOWED[mode].map((name) => [name, { type: "string" }])),
      strict: true,
    }));
  } catch (error) {
    throw new UsageError(error.message);
  }
  for (const name of ALLOWED[mode]) {
    if (!values[name]) throw new UsageError(`--${name} is required`);
    values[name] = resolve(values[name]);
  }
  return { mode, ...values };
}

function openSource(path) {
  if (!existsSync(path)) fail(`source database not found: ${path}`);
  if (!lstatSync(path).isFile()) fail(`source is not a regular file: ${path}`);
  return new DatabaseSync(path, { readOnly: true });
}

function countRows(db) {
  const counts = Object.create(null);
  for (const table of tableNames(db)) {
    counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replaceAll('"', '""')}"`).get().n;
  }
  return counts;
}

function tableNames(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name")
    .all()
    .map((r) => r.name);
}

// quick_check reports corruption without the noise of a full foreign-key sweep on an archived copy.
function checkIntegrity(db) {
  const rows = db.prepare("PRAGMA quick_check").all().map((r) => Object.values(r)[0]);
  if (rows.length !== 1 || rows[0] !== "ok") fail(`integrity check failed: ${rows.join("; ")}`);
  return "ok";
}

function schemaDump(db) {
  return db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name")
    .all();
}

function readCounts(db) {
  const present = new Set(tableNames(db));
  for (const required of ["tasks", "task_events"]) {
    if (!present.has(required)) fail(`not a Tasks database: missing ${required} table`);
  }
  return countRows(db);
}

function fingerprint(db) {
  db.exec("BEGIN");
  try {
    const integrity = checkIntegrity(db);
    if (db.prepare("PRAGMA foreign_key_check").get()) fail("foreign key violation");
    const counts = readCounts(db);
    const hashes = Object.create(null);
    const tables = Object.keys(counts);
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get()) tables.push("sqlite_sequence");
    for (const table of tables) {
      const name = `"${table.replaceAll('"', '""')}"`;
      const columns = db.prepare(`SELECT * FROM ${name} LIMIT 0`).columns().map((c) => c.name);
      // Encode bytes in SQLite before JS can truncate embedded NULs or round 64-bit integers.
      const fields = columns.map((column) => {
        const c = `"${column.replaceAll('"', '""')}"`;
        return `typeof(${c}) || ':' || CASE typeof(${c}) WHEN 'real' THEN printf('%!.26g',${c}) ELSE hex(${c}) END`;
      });
      const order = fields.map((_, i) => i + 1).join(",");
      const rows = db.prepare(`SELECT ${fields.join(",")} FROM ${name} ORDER BY ${order}`);
      rows.setReturnArrays(true);
      const hash = createHash("sha256").update(JSON.stringify(columns));
      for (const row of rows.iterate()) hash.update(JSON.stringify(row));
      hashes[table] = hash.digest("hex");
    }
    return { integrity, counts, hashes, schema: schemaDump(db) };
  } finally {
    db.exec("ROLLBACK");
  }
}

function verifyCopy(targetPath, expected) {
  const db = openSource(targetPath);
  try {
    const { integrity, counts, hashes, schema } = fingerprint(db);
    if (JSON.stringify(schema) !== JSON.stringify(expected.schema)) fail("schema mismatch after copy");
    for (const table of Object.keys(expected.hashes)) {
      if (counts[table] !== expected.counts[table]) fail(`count mismatch after copy: ${table}`);
      if (hashes[table] !== expected.hashes[table]) fail(`content mismatch after copy: ${table}`);
    }
    return { integrity, counts, hashes };
  } finally {
    db.close();
  }
}

function isPrivate(path) {
  return (lstatSync(path).mode & 0o077) === 0;
}

// SQLite creates the copy with the umask's permissions, so a permissive umask would leave it
// readable while it is being written. The copy is built with umask 077 in a fresh 0700 directory
// in the output's parent, checked to be 0600, then hard-linked into place. link() fails on an
// existing target and is atomic, so an existing file is never replaced and --out never holds a
// partial copy.
function writeNewFile(out, sourcePath, fill) {
  if (out === sourcePath) fail("--out must differ from --db (the source is never modified)");
  if (existsSync(out)) fail(`output already exists, refusing to overwrite: ${out}`);
  const parent = dirname(out);
  if (!existsSync(parent)) fail(`parent directory does not exist: ${parent}`);
  if (!lstatSync(parent).isDirectory()) fail(`parent is not a directory: ${parent}`);

  const staging = mkdtempSync(join(parent, ".tasks-backup-"));
  const umask = process.umask(0o077);
  try {
    chmodSync(staging, 0o700);
    const tmp = join(staging, "copy.db");
    fill(tmp);
    if (!isPrivate(tmp)) fail(`copy is not private (mode ${(lstatSync(tmp).mode & 0o777).toString(8)})`);
    linkSync(tmp, out);
  } finally {
    process.umask(umask);
    rmSync(staging, { recursive: true, force: true });
  }
}

// Both commands copy through SQLite (VACUUM INTO) rather than a raw file copy: it reads the source
// read-only, writes a private temporary database, and carries every table and index across.
function copyDatabase({ mode, db, out, copy }) {
  const source = openSource(db);
  try {
    const version = () => source.prepare("PRAGMA data_version").get().data_version;
    const before = version();
    const expected = fingerprint(source);
    let verified;
    const check = (path) => {
      verified = verifyCopy(path, expected);
      if (version() !== before) fail("source changed during verification");
    };
    if (mode === "verify") {
      const original = lstatSync(db), candidate = lstatSync(copy);
      if (original.dev === candidate.dev && original.ino === candidate.ino) fail("verify requires a separate copy");
      check(copy);
      return { mode, source: db, copy, readOnly: true, ...verified };
    }
    writeNewFile(out, db, (tmp) => {
      source.prepare("VACUUM INTO ?").run(tmp);
      check(tmp);
    });
    return { mode, source: db, output: out, overwritten: false, readOnly: false, ...verified };
  } finally {
    source.close();
  }
}

function analyzeWorkerThreads(db) {
  const present = new Set(tableNames(db));
  const assigned = new Map(
    db
      .prepare("SELECT id, assignee FROM tasks ORDER BY created_at, id")
      .all()
      .map((r) => [r.id, r.assignee]),
  );
  const candidates = new Map();
  const callbacksIgnored = new Set();
  const ignoredEventIds = [];

  const events = present.has("task_events")
    ? db
        .prepare(
          `SELECT id, task_id, body FROM task_events
           WHERE kind = 'dispatched' ORDER BY task_id, created_at, rowid`,
        )
        .all()
    : [];

  for (const event of events) {
    const match = DISPATCH_EVENT.exec(event.body);
    if (!match) continue;
    const [, target, eventKind, , threadId] = match;
    if (eventKind !== "assigned") {
      if (threadId) callbacksIgnored.add(threadId);
      continue;
    }
    const assignee = assigned.get(event.task_id);
    if (!assignee || target !== assignee) {
      // The task was reassigned or the event names another handle: not evidence for this task's worker.
      ignoredEventIds.push(event.id);
      continue;
    }
    if (!threadId) continue;
    const ids = candidates.get(event.task_id) ?? new Set();
    ids.add(threadId);
    candidates.set(event.task_id, ids);
  }

  const unambiguous = [];
  const ambiguous = [];
  const unresolved = [];
  const byThread = {};
  for (const [taskId, assignee] of assigned) {
    const ids = [...(candidates.get(taskId) ?? [])].sort();
    if (ids.length === 0) unresolved.push({ taskId, assignee });
    else if (ids.length === 1) {
      unambiguous.push({ taskId, assignee, threadId: ids[0] });
      byThread[ids[0]] = (byThread[ids[0]] ?? 0) + 1;
    } else ambiguous.push({ taskId, assignee, threadIds: ids });
  }

  return {
    rule:
      "Worker thread IDs come only from 'dispatched' events whose body names the task's current assignee with the assigned purpose. Zero matches are unresolved; more than one distinct ID is ambiguous and never picked.",
    unambiguous,
    ambiguous,
    unresolved,
    callbacksIgnored: [...callbacksIgnored].sort(),
    ignoredEventIds,
    ignoredEventCount: ignoredEventIds.length,
    byThread,
  };
}

function report({ db }) {
  const source = openSource(db);
  try {
    const integrity = checkIntegrity(source);
    const counts = readCounts(source);
    return {
      mode: "report",
      source: db,
      readOnly: true,
      integrity,
      counts,
      workerThreadIds: analyzeWorkerThreads(source),
    };
  } finally {
    source.close();
  }
}

function main(argv) {
  let parsed;
  try {
    parsed = parseCli(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`error: ${error.message}\n\n${USAGE}`);
    return 1;
  }

  try {
    const result = parsed.mode === "report" ? report(parsed) : copyDatabase(parsed);
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
