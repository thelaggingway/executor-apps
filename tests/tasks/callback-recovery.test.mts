import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { runPromise } from "../../apps/tasks/node_modules/effect/dist/Effect.js";
import app from "../../apps/tasks/index.ts";

const declaration = await app.evaluate({});
const unwrap = (obj: any) => obj[Object.getOwnPropertySymbols(obj)[0]];
const tools = unwrap(declaration.tools).children;
const workflow = unwrap(declaration.workflows.dispatchWake);

/**
 * A local stand-in for the Amp External API. It records every message attempt,
 * persists only accepted messages, and deduplicates by messageID like the real
 * endpoint. `outcomes` makes the next message attempts reject, rate-limit or
 * fail with a server error.
 */
async function adapter() {
  const outcomes: Array<number | "accept"> = [];
  const threads: string[] = [];
  const attempts: { threadId: string; messageID: string; message: string }[] = [];
  const messages: { threadId: string; messageID: string; message: string }[] = [];
  let threadSeq = 0;

  const read = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  };
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "POST" && path === "/api/v2/threads") {
      const id = `thr-worker-${++threadSeq}`;
      threads.push(id);
      return reply(res, 200, { threadId: id });
    }
    const match = req.method === "POST" && path.match(/^\/api\/v2\/threads\/([^/]+)\/messages$/);
    if (match) {
      const threadId = decodeURIComponent(match[1]!);
      const body = await read(req);
      const attempt = { threadId, messageID: String(body.messageID), message: String(body.message) };
      attempts.push(attempt);
      const outcome = outcomes.shift() ?? "accept";
      if (outcome !== "accept") return reply(res, outcome, { error: `adapter ${outcome}` });
      if (!messages.some((m) => m.threadId === threadId && m.messageID === attempt.messageID)) messages.push(attempt);
      return reply(res, 200, { ok: true });
    }
    reply(res, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };

  return {
    origin: `http://127.0.0.1:${address.port}`,
    outcomes,
    threads,
    attempts,
    messages,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

function fixture(adapterOrigin: string) {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../apps/tasks/migrations/", import.meta.url);
  for (const name of readdirSync(dir).sort()) db.exec(readFileSync(new URL(name, dir), "utf8"));
  const sql = {
    exec(q: string, ...args: unknown[]) {
      const rows = db.prepare(q).all(...(args as never[]));
      return {
        toArray: () => rows,
        one() {
          assert.equal(rows.length, 1);
          return rows[0];
        },
        rowsWritten: db.prepare("select changes() n").get()!["n"] as number,
      };
    },
    transaction(fn: (s: typeof sql) => unknown) {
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
  const queue: { key: string; input: { token: string; targetThreadId?: string } }[] = [];
  const ctx = {
    sql,
    events: { emit() {} },
    workflows: {
      async start(w: { key: string; input: never }) {
        queue.push(w);
        return { id: w.key };
      },
    },
    app: { accounts: { amp: [{ fields: { label: "local", baseUrl: adapterOrigin, token: "test" } }] } },
  };
  const call = (name: string, input: unknown) => runPromise(tools[name].run(ctx, input));
  for (const handle of ["amp:origin", "amp"])
    sql.exec(`INSERT INTO agents(handle,platform,wake_mode,last_seen_at) VALUES(?, 'amp','control_api',0)`, handle);
  return { call, queue, db, ctx };
}

function deliver(ctx: unknown, run: { key: string; input: never }, fetch: typeof globalThis.fetch) {
  return runPromise(
    workflow.run(
      {
        step: {
          runMutation: (_name: string, mutation: unknown, input: unknown) =>
            runPromise(unwrap(mutation).run(ctx, input)),
          do: (_name: string, _options: unknown, fn: (step: unknown) => unknown) =>
            fn({ fetch, app: (ctx as { app: unknown }).app, idempotencyKey: run.key }),
        },
      },
      run.input,
    ),
  );
}

async function completeOneJob(
  f: ReturnType<typeof fixture>,
  send: typeof globalThis.fetch,
) {
  const { call, queue } = f;
  const { task } = await call("create", {
    createdBy: "amp:origin",
    assignee: "amp",
    title: "Multiply",
    instructions: "Compute 43 × 17 and report the number.",
    priority: "normal",
    originThreadId: "thr-origin",
  });
  await deliver(f.ctx, queue.at(-1)!, send);
  const op = { taskId: task.id, actor: "amp" };
  assert.equal((await call("claim", op)).claimed, true);
  assert.equal((await call("complete", { ...op, summary: "43 × 17 = 731" })).ok, true);
  return { task, op, callbackRun: queue.at(-1)! };
}

test("a rejected notification recovers through the real workflow without replaying work", async (t) => {
  const a = await adapter();
  t.after(() => a.close());
  const f = fixture(a.origin);
  const { task, op } = await completeOneJob(f, fetch);
  const callbackSeq = f.db.prepare("SELECT max(seq) n FROM deliveries").get()!["n"] as number;

  // The first notification is rejected by the destination. Nothing is stored there.
  a.outcomes.push(403);
  const send = (input: string, init?: RequestInit) => fetch(input, init);
  assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "dispatch_failed");
  assert.equal(a.messages.length, 0);
  assert.equal(a.attempts.length, 1);
  let seen = await f.call("get", op);
  assert.equal(seen.deliveries.at(-1).state, "dispatch_failed");
  assert.equal(seen.deliveries.at(-1).thread_id, "thr-origin");
  assert.equal(seen.task.status, "done");
  assert.equal(seen.task.resultSummary, "43 × 17 = 731");
  assert.equal(seen.events.filter((e: { kind: string }) => e.kind === "claimed").length, 1);
  assert.equal(seen.events.filter((e: { kind: string }) => e.kind === "completed").length, 1);
  assert.deepEqual(
    (await f.call("poll", { handle: "amp:origin", since: 0, limit: 10, includeCallbacks: true })).callbacks.map(
      (c: { seq: number }) => c.seq,
    ),
    [callbackSeq],
  );

  // Correcting the cause and retrying sends one notification to the original thread.
  const retry = await f.call("retryCallback", { actor: "amp:origin", seq: callbackSeq });
  assert.equal(retry.ok, true);
  assert.equal(retry.wakeDispatch.workflowRunId, `delivery-${callbackSeq}-retry-1`);
  assert.equal(f.queue.at(-1)!.input.targetThreadId, "thr-origin");
  assert.notEqual(f.queue.at(-1)!.input.token, f.queue.at(-2)!.input.token);
  assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "steered");

  assert.equal(a.threads.length, 1, "no worker thread is created to recover a notification");
  assert.equal(a.messages.length, 1);
  assert.equal(a.messages[0]!.threadId, "thr-origin");
  assert.equal(a.messages[0]!.messageID.startsWith("M-"), true);
  assert.notEqual(a.messages[0]!.messageID, a.attempts[0]!.messageID);
  assert.match(a.messages[0]!.message, new RegExp(`${task.id} completed`));

  seen = await f.call("get", op);
  assert.equal(seen.deliveries.at(-1).state, "steered");
  assert.equal(seen.deliveries.at(-1).acknowledged_at, null);
  assert.equal(f.db.prepare("SELECT retry_count n FROM deliveries WHERE seq=?").get(callbackSeq)!["n"], 1);
  assert.equal(seen.task.status, "done");
  assert.equal(seen.task.attempt, 1);
  assert.equal(seen.task.resultSummary, "43 × 17 = 731");
  assert.equal(seen.task.targetThreadId, "thr-worker-1");

  // Re-running the same workflow reserves nothing new, so duplicate execution
  // cannot post a second notification or rerun the task.
  assert.deepEqual(await deliver(f.ctx, f.queue.at(-1)!, send), { sent: false });
  assert.equal(a.messages.length, 1);
  assert.equal((f.db.prepare("SELECT count(*) n FROM tasks").get()!["n"] as number), 1);
  assert.equal((f.db.prepare("SELECT count(*) n FROM deliveries WHERE kind='assigned'").get()!["n"] as number), 1);
  assert.equal((f.db.prepare("SELECT count(*) n FROM task_events WHERE kind='claimed'").get()!["n"] as number), 1);
  assert.equal((f.db.prepare("SELECT count(*) n FROM task_events WHERE kind='completed'").get()!["n"] as number), 1);
  assert.equal((f.db.prepare("SELECT count(*) n FROM task_events WHERE kind='callback_retry'").get()!["n"] as number), 1);

  // The inbox item stays unread until the recipient processes it.
  const inbox = await f.call("poll", { handle: "amp:origin", since: 0, limit: 10, includeCallbacks: true });
  assert.equal(inbox.pendingCallbacks, 1);
  assert.equal((await f.call("acknowledge", { handle: "amp:origin", seq: callbackSeq })).ok, true);
  assert.equal(
    (await f.call("poll", { handle: "amp:origin", since: 0, limit: 10, includeCallbacks: true })).pendingCallbacks,
    0,
  );
});

test("a retry that races an acknowledgement sends nothing", async (t) => {
  const a = await adapter();
  t.after(() => a.close());
  const f = fixture(a.origin);
  const { op } = await completeOneJob(f, fetch);
  const seq = f.db.prepare("SELECT max(seq) n FROM deliveries").get()!["n"] as number;
  const send = (input: string, init?: RequestInit) => fetch(input, init);

  a.outcomes.push(403);
  await deliver(f.ctx, f.queue.at(-1)!, send);
  assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, true);
  // The recipient reads the item from the inbox while the retry is queued.
  assert.equal((await f.call("acknowledge", { handle: "amp:origin", seq })).ok, true);
  assert.deepEqual(await deliver(f.ctx, f.queue.at(-1)!, send), { sent: false });
  assert.equal(a.messages.length, 0);
  assert.equal((await f.call("get", op)).deliveries.at(-1).state, "superseded");
});

test("a retry with no available push route stays rejected and recoverable", async (t) => {
  const a = await adapter();
  t.after(() => a.close());
  const f = fixture(a.origin);
  const { op } = await completeOneJob(f, fetch);
  const seq = f.db.prepare("SELECT max(seq) n FROM deliveries").get()!["n"] as number;
  const send = (input: string, init?: RequestInit) => fetch(input, init);

  a.outcomes.push(403);
  await deliver(f.ctx, f.queue.at(-1)!, send);
  f.db.prepare("UPDATE agents SET status='offline' WHERE handle='amp:origin'").run();
  assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, true);
  assert.deepEqual(await deliver(f.ctx, f.queue.at(-1)!, send), { sent: false });
  assert.equal(a.messages.length, 0);
  const state = f.db.prepare("SELECT state,retry_count n FROM deliveries WHERE seq=?").get(seq)!;
  assert.equal(state["state"], "dispatch_failed", "a retry that could not push must stay rejected");
  assert.equal(state["n"], 1);
  assert.equal((await f.call("poll", { handle: "amp:origin", since: 0, limit: 10, includeCallbacks: true })).pendingCallbacks, 1);

  // Restoring the route allows the remaining retries to recover the notification.
  f.db.prepare("UPDATE agents SET status='online' WHERE handle='amp:origin'").run();
  assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, true);
  assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "steered");
  assert.equal(a.messages.length, 1);
  assert.equal(a.messages[0]!.threadId, "thr-origin");
  const seen = await f.call("get", op);
  assert.equal(seen.task.status, "done");
  assert.equal(seen.task.attempt, 1);
  assert.equal(seen.task.resultSummary, "43 × 17 = 731");
});

test("a retry whose dispatcher can only emit an event stays rejected", async (t) => {
  const a = await adapter();
  t.after(() => a.close());
  const f = fixture(a.origin);
  const { op } = await completeOneJob(f, fetch);
  const seq = f.db.prepare("SELECT max(seq) n FROM deliveries").get()!["n"] as number;
  const send = (input: string, init?: RequestInit) => fetch(input, init);

  a.outcomes.push(403);
  await deliver(f.ctx, f.queue.at(-1)!, send);
  const accounts = f.ctx.app.accounts.amp.splice(0);
  assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, true);
  assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "dispatch_failed");
  assert.equal(a.messages.length, 0);
  const state = f.db.prepare("SELECT state,retry_count n FROM deliveries WHERE seq=?").get(seq)!;
  assert.equal(state["state"], "dispatch_failed", "an event fallback must not report a recovered push");
  assert.equal(state["n"], 1);

  f.ctx.app.accounts.amp.push(...accounts);
  assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, true);
  assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "steered");
  assert.equal(a.messages.length, 1);
  assert.equal(a.messages[0]!.threadId, "thr-origin");
  const seen = await f.call("get", op);
  assert.equal(seen.task.status, "done");
  assert.equal(seen.task.attempt, 1);
});

test("uncertain sends need review, rate limits are retryable and permanent rejection stops at three", async (t) => {
  const send = (input: string, init?: RequestInit) => fetch(input, init);

  // A server error leaves the outcome unknown: no blind retry, but the inbox
  // still has the result and can be acknowledged without rerunning work.
  {
    const a = await adapter();
    t.after(() => a.close());
    const f = fixture(a.origin);
    const { op } = await completeOneJob(f, fetch);
    const seq = f.db.prepare("SELECT max(seq) n FROM deliveries").get()!["n"] as number;
    a.outcomes.push(500);
    assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "unknown");
    assert.equal((await f.call("get", op)).deliveries.at(-1).state, "unknown");
    assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, false);
    assert.equal(a.messages.length, 0);
    assert.equal((await f.call("poll", { handle: "amp:origin", since: 0, limit: 10, includeCallbacks: true })).pendingCallbacks, 1);
    assert.equal((await f.call("acknowledge", { handle: "amp:origin", seq })).ok, true);
  }

  // A rate limit is a definite rejection with a stable key, so one retry succeeds.
  {
    const a = await adapter();
    t.after(() => a.close());
    const f = fixture(a.origin);
    await completeOneJob(f, fetch);
    const seq = f.db.prepare("SELECT max(seq) n FROM deliveries").get()!["n"] as number;
    a.outcomes.push(429);
    assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "dispatch_failed");
    assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, true);
    assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "steered");
    assert.equal(a.messages.length, 1);
    assert.equal(a.messages[0]!.threadId, "thr-origin");
  }

  // A permanent rejection uses the three bounded attempts, then holds the item
  // readable in the inbox for a person instead of replaying the task.
  {
    const a = await adapter();
    t.after(() => a.close());
    const f = fixture(a.origin);
    const { op } = await completeOneJob(f, fetch);
    const seq = f.db.prepare("SELECT max(seq) n FROM deliveries").get()!["n"] as number;
    a.outcomes.push(403);
    await deliver(f.ctx, f.queue.at(-1)!, send);
    for (let attempt = 1; attempt <= 3; attempt++) {
      a.outcomes.push(403);
      assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, true);
      assert.equal((await deliver(f.ctx, f.queue.at(-1)!, send)).deliveryState, "dispatch_failed");
    }
    assert.equal(f.db.prepare("SELECT retry_count n FROM deliveries WHERE seq=?").get(seq)!["n"], 3);
    assert.equal((await f.call("retryCallback", { actor: "amp:origin", seq })).ok, false);
    assert.equal(a.messages.length, 0);
    assert.equal(a.attempts.length, 4);
    const seen = await f.call("get", op);
    assert.equal(seen.task.status, "done");
    assert.equal(seen.task.attempt, 1);
    assert.equal(seen.task.resultSummary, "43 × 17 = 731");
    assert.equal((await f.call("poll", { handle: "amp:origin", since: 0, limit: 10, includeCallbacks: true })).pendingCallbacks, 1);
    assert.equal((await f.call("acknowledge", { handle: "amp:origin", seq })).ok, true);
  }
});
