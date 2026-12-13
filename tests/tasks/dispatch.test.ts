import assert from "node:assert/strict";
import test from "node:test";

import type { LinkedWakeAccounts, WakeDispatchInput, WakeDispatchResult } from "../../apps/tasks/dispatch.js";

type FetchCall = { url: string; init: RequestInit };

// The repo root is CommonJS, while apps/tasks is ESM. Loading dispatch through a
// dynamic import keeps the app's module graph on the ESM path in tests.
const dispatchModule = import("../../apps/tasks/dispatch.js");

async function dispatchToLinkedAccount(
  fetchFn: typeof fetch,
  wakeAccounts: LinkedWakeAccounts,
  wakeInput: WakeDispatchInput,
  idempotencyKey: string,
): Promise<WakeDispatchResult> {
  const { dispatchToLinkedAccount: dispatch } = await dispatchModule;
  return dispatch(fetchFn, wakeAccounts, wakeInput, idempotencyKey);
}

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const request = init ?? {};
    calls.push({ url, init: request });
    return handler(url, request);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function headerValue(init: RequestInit, name: string): string | undefined {
  const headers = (init.headers ?? {}) as Record<string, string>;
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

function bodyOf(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

const accounts: LinkedWakeAccounts = {
  t3Bridge: [{ fields: { label: "fleet", bridgeUrl: "https://bridge.test/", bridgeToken: "bridge-token" } }],
  amp: [{ fields: { label: "amp", token: "amp-token" } }],
  hoplite: [{ fields: { workspace: "team", apiKey: "hop_key" } }],
  capy: [{ fields: { label: "capy", apiKey: "capy-key" } }],
  grokWebhooks: [],
  slackWebhooks: [],
};

function input(overrides: Partial<WakeDispatchInput> = {}): WakeDispatchInput {
  return {
    taskId: "tsk_test",
    targetHandle: "t3:worker-a",
    eventKind: "assigned",
    title: "Ship the transport slice",
    summary: "Do the work and report back.",
    priority: "normal",
    ...overrides,
  };
}

test("T3 never sends to an implicit host or an unpinned full-access route", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { threadId: "remote" }));
  for (const request of [input({ targetHandle: "t3" }), input({ targetHandle: "t3:" }),
    input({ agentDefaults: { runtimeMode: "full-access" } })]) {
    const result = await dispatchToLinkedAccount(fetchFn, accounts, request, "delivery");
    assert.equal(result.deliveryState, "dispatch_failed");
  }
  assert.equal(calls.length, 0);
});

test("T3 sends a scoped CLI claim, not the brief, and keeps the exact model", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { threadId: "remote" }));
  const route = { provider: "example", model: "model-a", projectId: "p", runtimeMode: "approval-required" };
  await dispatchToLinkedAccount(fetchFn, accounts, input({ attempt: 3, agentDefaults: route }), "delivery");
  const body = bodyOf(calls[0]!.init);
  assert.equal(body.model, route.model);
  assert.equal(body.runtimeMode, route.runtimeMode);
  const message = String(body.message);
  assert.ok(message.includes(`executor call 'tools["tasks"].claim' --host https://api.executor.sh --input '{"taskId":"tsk_test","actor":"t3:worker-a","attempt":3}'`));
  assert.ok(message.includes('tools["tasks"].complete'));
  assert.match(message, /claimed:true[\s\S]*tools\["workspace"\]\.read/);
  assert.ok(!message.includes(input().summary));
  assert.ok(!message.includes(input().title));
});

test("Capy and Grok can claim via MCP without shell access; webhook acceptance is only delivery", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(202, {}));
  const linked = { ...accounts, grokWebhooks: [{fields:{handle:'grok-bot',webhookUrl:'https://example.test',bearerToken:'test'}}] };
  for (const targetHandle of ['capy','grok-bot']) {
    const result = await dispatchToLinkedAccount(fetchFn,linked,input({targetHandle,attempt:2,targetThreadId:targetHandle==='capy'?'thr_existing':undefined}),'key');
    const payload = bodyOf(calls.at(-1)!.init);
    const message = payload.message ?? payload.text;
    assert.match(message,/^Use your authenticated Executor/);
    assert.match(message, /tools\["workspace"\]\.read/);
    assert.ok(message.includes(`"actor":"${targetHandle}","attempt":2`));
    assert.equal(result.deliveryState,targetHandle==='capy'?'steered':'webhook_fired');
  }
});

test("Amp notices use the v2 message contract, hide worker content and retain one id per delivery", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { ok: true }));
  const notice = input({targetHandle:'amp',targetThreadId:'T-test',eventKind:'completed',summary:'private result'});
  for(const key of ['a','a','b']) await dispatchToLinkedAccount(fetchFn,accounts,notice,key);
  const [a,b,c] = calls.map(call=>bodyOf(call.init));
  assert.match(a.message,/tsk_test/);
  assert.doesNotMatch(a.message,/private result/);
  assert.match(a.messageID,/^M-[a-zA-Z0-9]{22}$/);
  assert.equal(a.messageID,b.messageID);
  assert.notEqual(a.messageID,c.messageID);
});

test("workspace write-back is opt-in and reads the completed result, never the launch brief",async()=>{
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(201,{threadId:'T-test'}));
  await dispatchToLinkedAccount(fetchFn,accounts,input(),'plain');
  await dispatchToLinkedAccount(fetchFn,accounts,input({writeBack:'state-demo@7'}),'linked');
  assert.doesNotMatch(bodyOf(calls[0].init).message,/recordTaskResult/);
  const prompt=bodyOf(calls[1].init).message;
  assert.match(prompt,/MCP or API[^\n]*recordTaskResult/);
  assert.match(prompt,/tools\["workspace"\]\.read[^\n]*state-demo@7/);
  assert.match(prompt,/recordTaskResult/);
  assert.match(prompt,/state-demo/);
  assert.match(prompt,/resultSummary/);
});

test("ambiguous bridge accounts cannot receive an assignment", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { id: "worker" }));
  const result = await dispatchToLinkedAccount(
    fetchFn,
    { ...accounts, t3Bridge: [...accounts.t3Bridge, ...accounts.t3Bridge] },
    input(),
    "test",
  );
  assert.equal(calls.length, 0);
  assert.equal(result.deliveryState, "dispatch_failed");
});

test("Hoplite thread messages carry the idempotency key", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { ok: true }));

  const result = await dispatchToLinkedAccount(
    fetchFn,
    accounts,
    input({
      targetHandle: "hoplite",
      eventKind: "commented",
      targetThreadId: "thr_hoplite",
    }),
    "step-key-123",
  );

  assert.equal(result.deliveryState, "steered");
  assert.equal(result.externalThreadId, "thr_hoplite");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.hoplite.sh/api/threads/thr_hoplite/messages");
  assert.equal(headerValue(calls[0]!.init, "Idempotency-Key"), "step-key-123");
  assert.match(String(bodyOf(calls[0]!.init).content), /^\[Executor Task tsk_test \| commented\]/);
});

test("a 5xx on create is uncertain, not a clean failure", async () => {
  const marker = "RAW_CREATE_RESPONSE_MARKER";
  const { fetchFn } = fakeFetch(() => jsonResponse(503, { debug: marker }));

  const result = await dispatchToLinkedAccount(
    fetchFn,
    accounts,
    input({ targetHandle: "t3:worker-b" }),
    "step-key-5xx",
  );

  assert.equal(result.deliveryState, "unknown");
  assert.equal(result.externalThreadId, undefined);
  assert.equal(result.detail.kind, "t3-bridge");
  assert.equal(result.detail.mode, "start");
  assert.equal(result.detail.httpStatus, 503);
  assert.equal("snippet" in result.detail, false);
  assert.equal(JSON.stringify(result).includes(marker), false);
});

test("a successful create without a thread id is uncertain", async () => {
  const marker = "RAW_CREATE_BODY_MARKER";
  const { fetchFn } = fakeFetch(() => jsonResponse(201, { ok: true, debug: marker }));

  const result = await dispatchToLinkedAccount(fetchFn, accounts, input({ targetHandle: "amp" }), "step-key-no-id");

  assert.equal(result.deliveryState, "unknown");
  assert.equal(result.externalThreadId, undefined);
  assert.equal(result.detail.kind, "amp");
  assert.equal(result.detail.mode, "create");
  assert.equal(result.detail.threadId, null);
  assert.equal("snippet" in result.detail, false);
  assert.equal(JSON.stringify(result).includes(marker), false);
});

test("a successful create with a thread id starts and keeps response bodies out of details", async () => {
  const marker = "RAW_CREATE_BODY_MARKER";
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(201, { threadId: "thr_new", debug: marker }));

  const result = await dispatchToLinkedAccount(fetchFn, accounts, input({ targetHandle: "capy" }), "step-key-started");

  assert.equal(result.deliveryState, "started");
  assert.equal(result.externalThreadId, "thr_new");
  assert.equal(result.detail.kind, "capy");
  assert.equal(result.detail.mode, "create");
  assert.equal(result.detail.threadId, "thr_new");
  assert.equal(bodyOf(calls[0]!.init).requestId, "step-key-started");
  assert.equal("snippet" in result.detail, false);
  assert.equal(JSON.stringify(result).includes(marker), false);
});

test("a timeout while steering is uncertain", async () => {
  const { fetchFn } = fakeFetch(() => {
    throw Object.assign(new Error("The operation was aborted due to timeout"), {
      name: "TimeoutError",
    });
  });

  const result = await dispatchToLinkedAccount(
    fetchFn,
    accounts,
    input({ targetHandle: "capy", targetThreadId: "thr_capy" }),
    "step-key-timeout",
  );

  assert.equal(result.deliveryState, "unknown");
  assert.equal(result.externalThreadId, undefined);
  assert.match(String(result.detail.error), /timeout/i);
  assert.equal("snippet" in result.detail, false);
});

test("a 4xx while steering stays a clean failure", async () => {
  const marker = "RAW_ERROR_BODY_MARKER";
  const { fetchFn } = fakeFetch(() => jsonResponse(400, { error: marker }));

  const result = await dispatchToLinkedAccount(
    fetchFn,
    accounts,
    input({ targetThreadId: "thr_existing" }),
    "step-key-4xx",
  );

  assert.equal(result.deliveryState, "dispatch_failed");
  assert.equal(result.detail.httpStatus, 400);
  assert.equal(result.detail.mode, "send");
  assert.equal("snippet" in result.detail, false);
  assert.equal(JSON.stringify(result).includes(marker), false);
});

test("non-assignment events without an explicit target never touch a default thread", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { ok: true }));

  const result = await dispatchToLinkedAccount(
    fetchFn,
    accounts,
    input({
      eventKind: "completed",
      agentDefaults: { defaultThreadId: "thr_default", model: "claude-sonnet-5" },
    }),
    "step-key-event",
  );

  assert.equal(result.deliveryState, "event_emitted");
  assert.equal(result.externalThreadId, undefined);
  assert.equal(calls.length, 0);
  assert.match(String(result.detail.note), /explicit target thread/i);
});

test("assignments still steer the default T3 thread with current defaults", async () => {
  const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { ok: true }));

  const result = await dispatchToLinkedAccount(
    fetchFn,
    accounts,
    input({
      targetHandle: "t3:worker-a",
      agentDefaults: { defaultThreadId: "thr_default", model: "claude-sonnet-5" },
    }),
    "step-key-default",
  );

  assert.equal(result.deliveryState, "steered");
  assert.equal(result.externalThreadId, "thr_default");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://bridge.test/v1/threads/thr_default/messages");
  const body = bodyOf(calls[0]!.init);
  assert.equal(body.env, "worker-a");
  assert.equal(body.model, "claude-sonnet-5");
  assert.equal("defaultThreadId" in body, false);
});
