import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { runPromise } from "../../apps/tasks/node_modules/effect/dist/Effect.js";
import app from "../../apps/tasks/index.ts";
import { persistentRoutes } from "../../apps/tasks/routes.ts";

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

function fixture({ indexWrites = 0 } = {}) {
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
        // Hosted storage can count index writes as well as logical rows.
        rowsWritten: db.prepare("select changes() n").get().n * (1 + indexWrites),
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
    sql.exec(`INSERT INTO agents(handle,platform,wake_mode,last_seen_at) VALUES(?, 'amp','control_api',0)`, handle);
  return { call, queue, ctx, db };
}

test("only the assignee can claim; stale results cannot overwrite a cancellation", async () => {
  const { call, ctx, queue } = fixture();
  const { task } = await call("create", job);
  const op = { taskId: task.id, actor: "amp" };
  assert.equal((await call("claim", op)).claimed, false);
  await deliver(ctx, queue[0], async () => Response.json({ id: "worker" }));
  assert.equal((await call("claim", { ...op, actor: "other" })).claimed, false);
  assert.equal((await call("claim", op)).claimed, true);
  assert.equal((await call("complete", { ...op, actor: "other", summary: "bad" })).ok, false);
  await call("cancel", { ...op, actor: "origin", reason: "stop" });
  assert.equal((await call("complete", { ...op, summary: "late" })).ok, false);
  assert.equal((await call("get", op)).task.status, "cancelled");
  assert.equal((await call("retrigger", op)).ok, false);
});

function grokFixture() {
  const f = fixture({ indexWrites: 1 });
  f.ctx.sql.exec("UPDATE agents SET handle='grok-bot',platform='grok-bot',wake_mode='webhook' WHERE handle='amp'");
  f.ctx.app.accounts.grokWebhooks = [
    { fields: { handle: "grok-bot", webhookUrl: "https://example.test", bearerToken: "test" } },
  ];
  return f;
}

test("Grok can prove receipt before HTTP returns, without opening queued pickup or overwriting the result", async () => {
  const { call, ctx, queue } = grokFixture();
  const { task } = await call("create", { ...job, assignee: "grok-bot" });
  const op = { taskId: task.id, actor: "grok-bot", attempt: 1 };
  let request;
  const sending = Promise.withResolvers();
  const launched = Promise.withResolvers();
  const workflow = deliver(ctx, queue[0], async (_, init) => {
    request = init;
    launched.resolve();
    return sending.promise;
  });
  await launched.promise;
  const { message } = JSON.parse(request.body);
  const args = JSON.parse(message.match(/--input '([^']+)'/)[1]);
  assert.match(args.receipt, /^[0-9a-f-]{36}$/);
  assert.ok(request.signal instanceof AbortSignal);
  assert.ok(!JSON.stringify(await call("get", op)).includes(args.receipt));
  assert.ok(!message.includes(queue[0].input.token));
  for (const bad of [op, { ...args, receipt: "bogus" }, { ...args, attempt: 2 }, { ...args, actor: "other" }])
    assert.equal((await call("claim", bad)).claimed, false);
  assert.equal((await call("claim", args)).claimed, true);
  assert.equal((await call("claim", args)).claimed, false);
  assert.ok((await call("complete", { ...op, summary: "203" })).ok);
  sending.resolve(new Response(null, { status: 504 }));
  await workflow;
  const result = await call("get", op);
  assert.equal(result.task.status, "done");
  assert.equal(result.deliveries[0].state, "webhook_fired");
  assert.equal(
    (await call("poll", { handle: "origin", since: 0, limit: 10, includeCallbacks: true })).callbacks.length,
    1,
  );
});

test("a delayed Grok receipt can settle its own uncertain send only", async () => {
  const { call, ctx, queue } = grokFixture();
  const create = async () => {
    const { task } = await call("create", { ...job, assignee: "grok-bot" });
    let args;
    await deliver(ctx, queue.at(-1), async (_, init) => {
      args = JSON.parse(JSON.parse(init.body).message.match(/--input '([^']+)'/)[1]);
      throw new DOMException("Timeout", "TimeoutError");
    });
    assert.equal((await call("get", { taskId: task.id })).task.deliveryState, "unknown");
    return args;
  };
  const a = await create(),
    b = await create();
  assert.equal((await call("claim", { ...a, receipt: b.receipt })).claimed, false);
  ctx.sql.exec("UPDATE agents SET status='offline' WHERE handle='grok-bot'");
  assert.equal((await call("claim", a)).claimed, false);
  ctx.sql.exec("UPDATE agents SET status='online' WHERE handle='grok-bot'");
  assert.equal((await call("claim", a)).claimed, true);
  assert.equal((await call("get", b)).task.status, "queued");
  assert.equal(queue.length, 2);
});

test("watchdog schedules pending work in bounded batches without starving newer deliveries", async () => {
  const { call, ctx, queue } = fixture();
  for (let i = 0; i < 12; i++) await call("create", job);
  const keys = queue.splice(0).map((x) => x.key);
  ctx.sql.exec("UPDATE deliveries SET updated_at=?", Date.now() - 61000);
  for (const count of [10, 2, 0]) assert.equal((await call("watchdog", {})).checked, count);
  assert.deepEqual(
    queue.map((x) => x.key),
    keys,
  );
});

test("overdue sends remain visible even if the watchdog has not run; recovery never resends", async () => {
  const { call, ctx, queue } = grokFixture();
  const { task } = await call("create", { ...job, assignee: "grok-bot" });
  const message = await call("takeDelivery", queue[0].input);
  assert.equal((await call("overview", {})).needsAttention.length, 0);
  ctx.sql.exec("UPDATE deliveries SET updated_at=?", Date.now() - 301000);
  assert.equal((await call("overview", {})).needsAttention[0].state, "sending");
  await call("watchdog", {});
  assert.equal((await call("overview", {})).needsAttention[0].state, "unknown");
  assert.equal(queue.length, 1);
  const op = { taskId: task.id, actor: "grok-bot", receipt: message.receipt };
  assert.equal((await call("retrigger", op)).ok, false);
  await call("cancel", { taskId: task.id, actor: "origin", reason: "test" });
  assert.equal((await call("claim", op)).claimed, false);
});

test("same key deduplicates identical work but rejects a changed brief", async () => {
  const { call, queue } = fixture();
  const input = { ...job, idempotencyKey: "unique" };
  await call("create", input);
  assert.equal((await call("create", input)).deduplicated, true);
  assert.equal((await call("create", { ...input, instructions: "Write" })).ok, false);
  assert.equal(queue.length, 1);
});

test("deliver to exact origin, keep worker receipt, page callbacks without loss", async () => {
  const { call, queue, ctx } = fixture();
  for (let i = 0; i < 26; i++) {
    const { task } = await call("create", { ...job, targetThreadId: "worker" });
    await deliver(ctx, queue.at(-1), async () => Response.json({ ok: true }));
    const op = { taskId: task.id, actor: "amp" };
    await call("claim", op);
    assert.equal((await call("complete", { ...op, summary: "ready" })).ok, true);
  }
  const poll = (since) => call("poll", { handle: "origin", since, limit: 25, includeCallbacks: true });
  const first = await poll(0),
    second = await poll(first.cursor);
  assert.equal(first.callbacks.length, 25);
  assert.equal(second.callbacks.length, 1);
  assert.equal(new Set([...first.callbacks, ...second.callbacks].map((c) => c.id)).size, 26);
  assert.equal(queue.at(-1).input.targetThreadId, "source");
  assert.ok(!tools.recordDispatch);
});

function deliver(ctx, run, fetch) {
  const op = unwrap(declaration.workflows.dispatchWake);
  return runPromise(
    op.run(
      {
        step: {
          runMutation: (_, mutation, input) => {
            assert.ok(!Object.values(input).includes(undefined), "workflow inputs must be JSON values");
            return runPromise(unwrap(mutation).run(ctx, input));
          },
          do: (_, options, fn) => fn({ fetch, app: ctx.app, idempotencyKey: run.key }),
        },
      },
      run.input,
    ),
  );
}

test("a real dispatch workflow records worker and callback separately, never fans out twice", async () => {
  const { call, queue, ctx } = fixture();
  const { task } = await call("create", { ...job, createdBy: "amp:origin" });
  ctx.sql.exec("UPDATE agents SET handle='amp:origin' WHERE handle='origin'");
  const urls = [];
  const send = async (url) => {
    urls.push(url);
    return Response.json({ id: "work" });
  };
  await deliver(ctx, queue[0], send);
  await deliver(ctx, queue[0], send);
  const op = { taskId: task.id, actor: "amp" };
  assert.ok((await call("claim", op)).claimed);
  await call("complete", { ...op, summary: "ready" });
  await deliver(ctx, queue[1], send);
  assert.equal(urls.length, 2);
  assert.match(urls[1], /threads\/source\/messages$/);
  const result = await call("get", op);
  assert.equal(result.task.targetThreadId, "work");
  assert.equal(result.task.deliveryState, "started");
  assert.deepEqual(
    result.deliveries.map((d) => d.thread_id),
    ["work", "source"],
  );
  assert.ok(!JSON.stringify(result).includes(queue[0].input.token));
});

test("uncertain transport stays on hold, cancellation prevents a queued send", async () => {
  const { call, ctx, queue } = fixture();
  let sends = 0;
  const uncertain = async () => {
    sends++;
    throw new Error("connection closed");
  };
  const { task } = await call("create", job);
  await deliver(ctx, queue[0], uncertain);
  const input = { taskId: task.id };
  assert.equal((await call("get", input)).task.deliveryState, "unknown");
  assert.equal((await call("retrigger", input)).ok, false);
  const next = await call("create", job);
  await call("cancel", { taskId: next.task.id, actor: "origin", reason: "cancelled" });
  await deliver(ctx, queue[1], uncertain);
  assert.equal(sends, 1);
});

test("certified host cannot switch models, use an exhausted pool or silently fall back to full access", async () => {
  const { call, ctx, queue } = fixture();
  const route = { provider: "provider", model: "model-a", projectId: "project", runtimeMode: "approval-required" };
  ctx.sql.exec(
    `UPDATE agents SET handle='t3:host', metadata=? WHERE handle='amp'`,
    JSON.stringify({ pool: "shared", model: "other", verifiedUntil: Date.now() + 60000, allowedRoutes: [route] }),
  );
  const input = { ...job, assignee: "t3:host", route };
  assert.equal((await call("create", { ...input, route: { ...route, runtimeMode: "full-access" } })).ok, false);
  const { task } = await call("create", input);
  assert.equal((await call("poll", { handle: "t3:host", limit: 10, since: 0 })).hasWork, false);
  assert.equal((await call("claim", { taskId: task.id, actor: "t3:host" })).claimed, false);
  await call("observePool", { name: "shared", units: "requests", remaining: 0, expiresAt: Date.now() + 60000 });
  assert.equal((await call("previewRoute", input)).ok, false);
  await deliver(ctx, queue[0], () => assert.fail("no call allowed"));
  assert.equal((await call("get", { taskId: task.id })).task.deliveryState, "refused");
});

test("only an active pull worker can pick up a queued job, never a historical job", async () => {
  const { call, ctx } = fixture();
  ctx.sql.exec("UPDATE agents SET wake_mode='pull_only' WHERE handle='amp'");
  const { task } = await call("create", job);
  const op = { taskId: task.id, actor: "amp" };
  ctx.sql.exec("UPDATE agents SET status='retired' WHERE handle='amp'");
  assert.equal((await call("claim", op)).claimed, false);
  ctx.sql.exec("UPDATE agents SET status='online' WHERE handle='amp'");
  assert.equal((await call("claim", op)).claimed, true);
  assert.equal((await call("claim", op)).claimed, false);
  const legacy = await call("create", job);
  ctx.sql.exec("UPDATE tasks SET route=NULL WHERE id=?", legacy.task.id);
  assert.equal((await call("claim", { ...op, taskId: legacy.task.id })).claimed, false);
});

test("pull-only recipients get durable inbox items without native events or outbound workflows", async () => {
  const { ctx, call, queue } = fixture();
  const emitted = [];
  ctx.events.emit = name => emitted.push(name);
  ctx.sql.exec("UPDATE agents SET wake_mode='pull_only'");
  const { task } = await call("create", job);
  const op = { actor: "amp", taskId: task.id, attempt: 1 };
  assert.equal((await inbox(call, "amp")).assigned[0].id, task.id);
  assert.equal((await call("claim", op)).claimed, true);
  await call("comment", { ...op, body: "private note", wakeHandle: "origin" });
  await call("complete", { ...op, summary: "private answer" });
  assert.deepEqual((await inbox(call, "origin")).callbacks.map(d => d.kind), ["commented", "completed"]);
  ctx.sql.exec("UPDATE deliveries SET updated_at=0");
  assert.equal((await call("watchdog", {})).checked, 0);
  assert.deepEqual(emitted, []);
  assert.equal(queue.length, 0);
  ctx.sql.exec("UPDATE agents SET wake_mode='mcp_event' WHERE handle='amp'");
  await call("create", job);
  assert.deepEqual(emitted, ["task.assigned"]);
});

test("signed reports reject stale or foreign writes and deduplicate a replay", async () => {
  const { ctx, call, queue } = fixture();
  ctx.sql.exec("UPDATE agents SET wake_mode='pull_only' WHERE handle='amp'");
  const { task } = await call("create", job);
  await call("claim", { taskId: task.id, actor: "amp" });
  const event = {
    taskId: task.id,
    attempt: 1,
    action: "complete",
    eventId: "receipt",
    summary: "verified",
    timestamp: Date.now(),
  };
  async function submit(payload, sourceName = "amp", key = "test") {
    const body = JSON.stringify(payload);
    const signature = createHmac("sha256", key).update(body).digest("hex");
    const request = new Request("https://example.test", {
      method: "POST",
      body,
      headers: { "x-executor-signature": signature },
    });
    return declaration.webhooks.inbound.handle(ctx, { request, secret: "test", account: { fields: { sourceName } } });
  }
  assert.equal((await submit(event, "amp", "invalid")).status, 401);
  assert.equal((await submit({ ...event, timestamp: event.timestamp - 310000 })).status, 400);
  assert.equal((await submit(event, "other")).status, 409);
  assert.equal((await submit(event)).status, 202);
  assert.equal((await (await submit(event)).json()).deduplicated, true);
  assert.equal(queue.length, 1); // Only the control_api recipient gets a workflow.
});

test('compare uses registered balances, returns route expiry and never launches',async()=>{
  const {call,ctx,queue}=fixture();
  const now=Date.now();
  const route={model:'model-a',provider:'antigravity',projectId:'demo',runtimeMode:'approval-required'};
  ctx.sql.exec("UPDATE agents SET handle='t3:host', metadata=? WHERE handle='amp'",JSON.stringify({pool:'shared',allowedRoutes:[route],verifiedUntil:now+60000}));
  const pick={assignee:'t3:host',route};
  assert.equal((await call('previewRoute',pick)).verifiedUntil,now+60000);
  await call('observePool',{name:'shared',units:'jobs',remaining:1,expiresAt:now+60000});
  const choices=await call('compareRoutes',{candidates:[{assignee:'origin',preferredUntil:now+60000},pick,{assignee:'missing'}]});
  assert.deepEqual(choices.ranked.map(r=>r.handle),['t3:host','origin']);
  assert.equal(choices.ranked[0].provenance,'manual');
  assert.equal(choices.rejected[0].handle,'missing');
  assert.equal(queue.length,0);
});

for (const host of ["worker-a", "worker-b"]) {
  test(`persistent ${host} checks the approved account, project and live capabilities`, async (t) => {
    const { call, ctx, queue } = fixture();
    const handle = `t3:${host}`;
    const route = { provider: `provider-${host}`, model: `model/${host}+v2`, projectId: "p", runtimeMode: "full-access" };
    const metadata = { verifiedUntil: 1, allowFullAccess: true, allowedRoutes: [route] };
    const bridge = { id: "account", fields: { label: "test", bridgeUrl: "https://bridge.test", bridgeToken: "test" } };
    ctx.app.accounts.t3Bridge = [bridge];
    ctx.sql.exec("UPDATE agents SET handle=?,metadata=? WHERE handle='amp'",handle,JSON.stringify(metadata));
    const request = { ...job, assignee: handle, route };
    const preview = () => call("previewRoute", {assignee: handle, route});
    assert.equal((await preview()).ok,false);
    persistentRoutes[handle] = { accountId: bridge.id, url: bridge.fields.bridgeUrl, label: "test", projectId: "p", root: "/approved", environmentId: "env", provider: route.provider, model: route.model };
    t.after(() => { delete persistentRoutes[handle]; });
    assert.equal((await preview()).persistent,true);
    assert.equal((await preview()).verifiedUntil,null);
    for (const change of [{projectId:"other"},{provider:"other"},{model:"other"},{runtimeMode:"auto"}]) {
      const changed = {...route,...change};
      ctx.sql.exec("UPDATE agents SET metadata=? WHERE handle=?",JSON.stringify({...metadata,verifiedUntil:Date.now()+60000,allowedRoutes:[changed]}),handle);
      assert.equal((await call("create",{...request,route:changed})).ok,false);
    }
    ctx.sql.exec("UPDATE agents SET metadata=? WHERE handle=?",JSON.stringify(metadata),handle);
    const {task} = await call("create",request);
    bridge.fields.bridgeUrl = "https://other.test";
    assert.equal((await preview()).ok,false);
    await deliver(ctx, queue.at(-1), async () => assert.fail("wrong bridge"));
    assert.equal((await call("get",{taskId:task.id})).task.deliveryState,"refused");
    bridge.fields.bridgeUrl = "https://bridge.test";
    let posts = 0;
    let root = "/changed";
    const fetch = async (url, init) => {
      if ("redirect" in init) throw Error("FetchOptionUnsupported");
      if (init.method === "POST") { posts++; return Response.json({threadId:"worker"}); }
      if (url.includes("/projects?")) return Response.json({env:host,projects:[{id:"p",workspaceRoot:root}]});
      const params = new URL(url).searchParams;
      assert.equal(params.get("provider"), route.provider);
      assert.equal(params.get("q"), route.model);
      return Response.json({env:host,environmentId:"env",providers:[{providerInstanceId:route.provider,enabled:true,status:"ready",models:[{id:route.model}]}]});
    };
    await call("create",request);
    await deliver(ctx,queue.at(-1),fetch);
    assert.equal(posts,0);
    root = "/approved";
    const good = await call("create",request);
    await deliver(ctx,queue.at(-1),fetch);
    assert.equal(posts,1);
    const claim = {taskId:good.task.id,actor:handle};
    bridge.id = "relinked";
    assert.equal((await call("claim",claim)).claimed,false);
    bridge.id = "account";
    assert.equal((await call("claim",claim)).claimed,true);
  });
}

test("one shared job funds one launch, including its dispatch and claim", async () => {
  const { call, ctx, queue } = fixture();
  ctx.sql.exec("UPDATE agents SET metadata=?", JSON.stringify({pool:"shared"}));
  const reading = {name:"shared",units:"jobs",remaining:1,expiresAt:Date.now()+60000};
  assert.equal((await call("observePool", reading)).ok,true);
  const first = {...job,idempotencyKey:"single"};
  const [a,b] = await Promise.all([call("create",first),call("create",{...job,assignee:"origin"})]);
  assert.equal(b.ok,false);
  assert.match(b.error,/exhausted/);
  assert.equal((await call("create",first)).task.id,a.task.id);
  assert.equal(queue.length,1);
  assert.equal((await call("previewRoute",{assignee:"amp"})).ok,false);
  await deliver(ctx,queue[0],async()=>Response.json({id:"worker"}));
  assert.equal((await call("claim",{taskId:a.task.id,actor:"amp"})).claimed,true);
  await call("cancel",{taskId:a.task.id,actor:"origin",reason:"stop"});
  assert.equal((await call("previewRoute",{assignee:"amp"})).ok,false);
  ctx.sql.exec("UPDATE usage_pools SET expires_at=0");
  assert.match((await call("create",job)).error,/expired/);
  await call("observePool",reading);
  assert.equal((await call("previewRoute",{assignee:"amp"})).ok,true);
});

test("a past reset makes a job allowance stale and blocks new reservations until refresh", async () => {
  const { call, ctx } = fixture();
  ctx.sql.exec("UPDATE agents SET metadata=?", JSON.stringify({ pool: "shared" }));
  const now = Date.now();
  const reading = { name: "shared", units: "jobs", remaining: 2, expiresAt: now + 60_000, resetsAt: now + 120_000 };
  assert.equal((await call("observePool", reading)).ok, true);
  ctx.sql.exec("UPDATE usage_pools SET resets_at=? WHERE name='shared'", now - 1);
  assert.equal((await call("overview", {})).pools[0].stale, 1);
  const blocked = await call("create", job);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /expired/);
  assert.equal((await call("previewRoute", { assignee: "amp" })).ok, false);
  assert.equal(ctx.sql.exec("SELECT remaining FROM usage_pools WHERE name='shared'").one().remaining, 2);
  assert.equal((await call("observePool", reading)).ok, true);
  assert.equal((await call("overview", {})).pools[0].stale, 0);
  const admitted = await call("create", job);
  assert.equal(admitted.task?.status, "queued");
  assert.equal(ctx.sql.exec("SELECT remaining FROM usage_pools WHERE name='shared'").one().remaining, 1);
});

test("a newer zero revokes admission; fractional credits are not job counts", async () => {
  const {call,ctx,queue}=fixture();
  ctx.sql.exec("UPDATE agents SET metadata=?", JSON.stringify({pool:"shared"}));
  const reading={name:"shared",units:"jobs",remaining:1,expiresAt:Date.now()+60000};
  assert.equal((await call("observePool",{...reading,remaining:0.5})).ok,false);
  await call("observePool",reading);
  const {task}=await call("create",job);
  await call("observePool",{...reading,remaining:0});
  await deliver(ctx,queue[0],async()=>assert.fail("revoked route sent"));
  assert.equal((await call("get",{taskId:task.id})).task.deliveryState,"refused");
  await call("observePool",{...reading,units:"credits",remaining:0.5});
  await call("create",job);
  assert.equal((await call("previewRoute",{assignee:"amp"})).reading.remaining,0.5);
});

test("migration preserves old replies for acknowledgement without scheduling any jobs", async () => {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../apps/tasks/migrations/", import.meta.url);
  db.exec(readFileSync(new URL("0001_tasks.sql", dir), "utf8"));
  for (const state of ["blocked", "queued", "done", "failed", "cancelled"])
    db.prepare(
      `INSERT INTO tasks(id,title,instructions,status,assignee,created_by,created_at,updated_at) VALUES(?,'title','brief',?,'worker','owner',1,2)`,
    ).run(state, state);
  db.exec(readFileSync(new URL("0002_delivery.sql", dir), "utf8"));
  assert.deepEqual(
    db
      .prepare("SELECT task_id,state,recipient FROM deliveries ORDER BY seq")
      .all()
      .map((r) => [r.task_id, r.state, r.recipient]),
    ["blocked", "done", "failed"].map((id) => [id, "historical", "owner"]),
  );
  assert.equal(db.prepare("SELECT count(*) n FROM tasks").get().n, 5);
  db.close();
});

test("historical jobs cannot generate new notifications through comments or resumed work", async () => {
  const { call, ctx, queue } = fixture();
  for (const status of ["done", "blocked", "in_progress"]) {
    ctx.sql.exec(`INSERT INTO tasks(id,title,instructions,status,assignee,created_by,created_at,updated_at)
      VALUES(?,'old','old',?,'amp','origin',1,2)`, status, status);
  }
  const op = { actor: "amp", attempt: 1 };
  assert.equal((await call("comment", { ...op, taskId: "done", body: "late", wakeHandle: "origin" })).ok, false);
  assert.equal((await call("resume", { ...op, taskId: "blocked", resolution: "late" })).ok, false);
  assert.equal((await call("complete", { ...op, taskId: "in_progress", summary: "late" })).ok, false);
  assert.equal(ctx.sql.exec("SELECT COUNT(*) n FROM deliveries").one().n, 0);
  assert.equal(queue.length, 0);
  ctx.sql.exec(`INSERT INTO deliveries(token,task_id,attempt,kind,recipient,summary,task_status,state,created_at,updated_at)
    VALUES('legacy-done','done',1,'completed','origin','archived','done','historical',1,2)`);
  assert.equal((await inbox(call, "origin")).hasWork, false);
  const archived = await call("get", { taskId: "done" });
  assert.equal(archived.task.status, "done");
  assert.equal(archived.deliveries[0].state, "historical");
});

function inbox(call, handle, since = 0, limit = 10) {
  return call("poll", { handle, since, limit, includeCallbacks: true });
}

test("a distinct callbackTo gets its own inbox, never the origin thread", async () => {
  const { call, ctx, queue } = fixture();
  ctx.sql.exec(
    "INSERT INTO agents(handle,platform,wake_mode,last_seen_at) VALUES('reviewer','amp','control_api',0)",
  );
  const { task } = await call("create", { ...job, callbackTo: "reviewer" });
  await deliver(ctx, queue[0], async () => Response.json({ id: "worker" }));
  const op = { taskId: task.id, actor: "amp" };
  await call("claim", op);
  await call("complete", { ...op, summary: "ready" });
  assert.equal((await inbox(call, "origin")).pendingCallbacks, 0);
  const reviewer = await inbox(call, "reviewer");
  assert.equal(reviewer.pendingCallbacks, 1);
  assert.equal(reviewer.callbacks[0].kind, "completed");
  assert.equal(reviewer.callbacks[0].resultSummary, "ready");
  const dispatch = await deliver(ctx, queue[1], () => assert.fail("a callback without a thread must not push"));
  assert.equal(dispatch.deliveryState, "event_emitted");
  const seen = await call("get", op);
  assert.deepEqual(
    seen.deliveries.map((d) => [d.recipient, d.thread_id]),
    [
      ["amp", "worker"],
      ["reviewer", null],
    ],
  );
});

test("only the original recipient can repair a rejected push, retaining one inbox item and worker", async () => {
  for (const status of [403, 408, 503]) {
    const { call, ctx, queue } = fixture();
    ctx.sql.exec("UPDATE agents SET handle='amp:origin' WHERE handle='origin'");
    const { task } = await call("create", { ...job, createdBy: "amp:origin" });
    await deliver(ctx, queue[0], async () => Response.json({ id: "worker" }));
    const op = { taskId: task.id, actor: "amp" };
    await call("claim", op);
    await call("complete", { ...op, summary: "done" });
    await deliver(ctx, queue[1], async () => new Response(null, { status }));
    const [item] = (await inbox(call, "amp:origin")).callbacks;
    const request = { actor: "amp:origin", seq: item.seq };
    assert.equal((await call("retryCallback", { ...request, actor: "amp" })).ok, false);
    assert.equal((await call("retryCallback", request)).ok, status === 403);
    assert.equal((await call("retryCallback", request)).ok, false);
    if (status !== 403) {
      assert.equal(queue.length, 2);
      continue;
    }
    assert.notEqual(queue[2].key, queue[1].key);
    assert.notEqual(queue[2].input.token, queue[1].input.token);
    assert.equal(queue[2].input.targetThreadId, "source");
    await deliver(ctx, queue[2], async () => Response.json({ ok: true }));
    const result = await call("get", op);
    assert.equal(result.task.targetThreadId, "worker");
    assert.deepEqual(result.deliveries.map(d => d.state), ["started", "steered"]);
    assert.deepEqual((await inbox(call, "amp:origin")).callbacks.map(c => c.seq), [item.seq]);
  }
});

test("an inbox acknowledgement before retry dispatch suppresses the push", async () => {
  const { call, ctx, queue } = fixture();
  ctx.sql.exec("UPDATE agents SET handle='amp:origin' WHERE handle='origin'");
  const { task } = await call("create", { ...job, createdBy: "amp:origin" });
  await deliver(ctx, queue[0], async () => Response.json({ id: "worker" }));
  const op = { taskId: task.id, actor: "amp" };
  await call("claim", op);
  await call("complete", { ...op, summary: "done" });
  await deliver(ctx, queue[1], async () => new Response(null, {status:403}));
  const [{seq}] = (await inbox(call, "amp:origin")).callbacks;
  await call("retryCallback", {actor:"amp:origin",seq});
  await call("acknowledge", {handle:"amp:origin",seq});
  let sends = 0;
  await deliver(ctx,queue[2],async () => { sends++; return Response.json({}); });
  assert.equal(sends,0);
});

test("a closed or unlinked push never loses the callback", async () => {
  const { call, ctx, queue } = fixture();
  ctx.sql.exec(
    "INSERT INTO agents(handle,platform,wake_mode,last_seen_at) VALUES('amp:origin','amp','control_api',0)",
  );
  ctx.sql.exec(
    "INSERT INTO agents(handle,platform,wake_mode,last_seen_at) VALUES('capy:bot','capy','control_api',0)",
  );
  const first = await call("create", { ...job, createdBy: "amp:origin" });
  await deliver(ctx, queue[0], async () => Response.json({ id: "worker" }));
  await call("claim", { taskId: first.task.id, actor: "amp" });
  await call("complete", { taskId: first.task.id, actor: "amp", summary: "ready" });
  const closed = await deliver(ctx, queue[1], async () =>
    Response.json({ error: "thread closed" }, { status: 404 }),
  );
  assert.equal(closed.deliveryState, "dispatch_failed");
  const [callback] = (await call("get", { taskId: first.task.id })).deliveries.filter(
    (d) => d.kind === "completed",
  );
  assert.equal(callback.state, "dispatch_failed");
  assert.equal(callback.thread_id, "source");
  assert.equal(JSON.parse(callback.detail).httpStatus, 404);

  const second = await call("create", { ...job, createdBy: "capy:bot" });
  await deliver(ctx, queue[2], async () => Response.json({ id: "worker" }));
  await call("claim", { taskId: second.task.id, actor: "amp" });
  await call("complete", { taskId: second.task.id, actor: "amp", summary: "ready" });
  const unlinked = await deliver(ctx, queue[3], () => assert.fail("no account to push to"));
  assert.equal(unlinked.deliveryState, "event_emitted");
  const [unpushed] = (await call("get", { taskId: second.task.id })).deliveries.filter(
    (d) => d.kind === "completed",
  );
  assert.match(JSON.parse(unpushed.detail).note, /No Capy account linked/);

  const origin = await inbox(call, "amp:origin");
  assert.deepEqual(
    origin.callbacks.map((c) => [c.id, c.kind]),
    [[first.task.id, "completed"]],
  );
  const capy = await inbox(call, "capy:bot");
  assert.deepEqual(
    capy.callbacks.map((c) => [c.id, c.kind]),
    [[second.task.id, "completed"]],
  );
});

test("a comment wakes only the handle it names", async () => {
  const { call, ctx, queue } = fixture();
  const { task } = await call("create", job);
  await deliver(ctx, queue[0], async () => Response.json({ id: "worker" }));
  const op = { taskId: task.id, actor: "amp" };
  await call("claim", op);
  await call("comment", { taskId: task.id, actor: "origin", body: "note for the record" });
  assert.equal((await inbox(call, "amp")).pendingCallbacks, 0);
  assert.equal((await inbox(call, "origin")).pendingCallbacks, 0);
  await call("comment", { taskId: task.id, actor: "origin", body: "check the edge case", wakeHandle: "amp" });
  const amp = await inbox(call, "amp");
  assert.deepEqual(
    amp.callbacks.map((c) => [c.kind, c.resultSummary]),
    [["commented", "check the edge case"]],
  );
  assert.equal((await inbox(call, "origin")).pendingCallbacks, 0);
  const seen = await call("get", op);
  assert.equal(seen.task.status, "in_progress");
  assert.deepEqual(
    seen.events.filter((e) => e.kind === "comment").map((e) => e.body),
    ["note for the record", "check the edge case"],
  );
  assert.deepEqual(
    seen.deliveries.filter((d) => d.kind === "commented").map((d) => [d.recipient, d.thread_id]),
    [["amp", null]],
  );
});

function signedReport(ctx, payload, sourceName = "amp", key = "test") {
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", key).update(body).digest("hex");
  const request = new Request("https://example.test", {
    method: "POST",
    body,
    headers: { "x-executor-signature": signature },
  });
  return declaration.webhooks.inbound.handle(ctx, { request, secret: "test", account: { fields: { sourceName } } });
}

test("signed failure and blocker reports settle one attempt and keep each callback", async () => {
  const { call, ctx, queue } = fixture();
  const { task } = await call("create", job);
  await deliver(ctx, queue[0], async () => Response.json({ id: "worker" }));
  const op = { taskId: task.id, actor: "amp", attempt: 1 };
  await call("claim", op);
  const now = Date.now();
  const block = { taskId: task.id, attempt: 1, action: "block", eventId: "blocked", summary: "needs a key", timestamp: now };
  assert.equal((await signedReport(ctx, block)).status, 202);
  let seen = await call("get", op);
  assert.equal(seen.task.status, "blocked");
  assert.equal(seen.task.completedAt, null);
  assert.equal(seen.deliveries.at(-1).kind, "blocked");
  assert.equal(seen.deliveries.at(-1).recipient, "origin");

  // A replay after resolving the blocker is still a receipt, not a second block.
  assert.equal((await call("resume", { ...op, resolution: "key issued" })).ok, true);
  assert.equal((await signedReport(ctx, block)).status, 202);
  assert.equal((await call("get", op)).task.status, "in_progress");

  assert.equal(
    (await signedReport(ctx, { ...block, action: "fail", eventId: "failed", summary: "key rejected" })).status,
    202,
  );
  seen = await call("get", op);
  assert.equal(seen.task.status, "failed");
  assert.ok(seen.task.completedAt);
  assert.deepEqual(
    seen.deliveries.slice(-2).map((d) => d.kind),
    ["blocked", "completed"],
  );
  const origin = await inbox(call, "origin");
  assert.deepEqual(
    origin.callbacks.map((c) => [c.kind, c.status]),
    [
      ["blocked", "blocked"],
      ["completed", "failed"],
    ],
  );
});

test("acknowledgement drains one item and keeps later callbacks recoverable", async () => {
  const { call, ctx, queue } = fixture();
  for (const summary of ["one", "two"]) {
    const { task } = await call("create", job);
    await deliver(ctx, queue.at(-1), async () => Response.json({ id: "worker" }));
    await call("claim", { taskId: task.id, actor: "amp" });
    await call("complete", { taskId: task.id, actor: "amp", summary });
  }
  const page = await inbox(call, "origin", 0, 1);
  assert.equal(page.callbacks.length, 1);
  const [first] = page.callbacks;
  assert.equal((await call("acknowledge", { handle: "amp", seq: first.seq })).ok, false);
  assert.equal((await inbox(call, "origin")).pendingCallbacks, 2);
  assert.equal((await call("acknowledge", { handle: "origin", seq: first.seq })).ok, true);
  assert.equal((await call("acknowledge", { handle: "origin", seq: first.seq })).ok, true);
  const after = await inbox(call, "origin");
  assert.equal(after.pendingCallbacks, 1);
  assert.ok(after.callbacks[0].seq > first.seq);
  assert.equal((await call("acknowledge", { handle: "origin", seq: after.callbacks[0].seq })).ok, true);
  assert.equal((await inbox(call, "origin")).pendingCallbacks, 0);

  // A stale cursor must not hide a callback created after it.
  const third = await call("create", job);
  await deliver(ctx, queue.at(-1), async () => Response.json({ id: "worker" }));
  await call("claim", { taskId: third.task.id, actor: "amp" });
  await call("complete", { taskId: third.task.id, actor: "amp", summary: "three" });
  const recovered = await inbox(call, "origin", after.callbacks[0].seq);
  assert.deepEqual(
    recovered.callbacks.map((c) => [c.id, c.resultSummary]),
    [[third.task.id, "three"]],
  );
  const record = await call("get", { taskId: first.id });
  assert.ok(record.deliveries.filter((d) => d.kind !== "assigned").every((d) => d.acknowledged_at));
  assert.equal(record.task.resultSummary, "one");
  assert.equal((await call("acknowledge", { handle: "origin", seq: record.deliveries[0].seq })).ok, false);
});
