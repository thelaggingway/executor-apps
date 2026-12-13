import { test } from "node:test";
import assert from "node:assert/strict";

import {
  resolveRoute,
  type RequestedRoute,
  type RouteAgent,
} from "../../apps/tasks/routes.ts";

const NOW = 1_790_000_000_000;

const CERTIFIED = {
  provider: "claudeAgent",
  model: "claude-opus-5-5",
  projectId: "proj-demo",
  runtimeMode: "approval-required",
} as const;

const REQUESTED: RequestedRoute = { ...CERTIFIED };

function t3Agent(
  metadata: Record<string, unknown> = {},
  overrides: Partial<RouteAgent> = {},
): RouteAgent {
  return {
    handle: "t3:worker-a",
    status: "online",
    wakeMode: "control_api",
    metadata: {
      verifiedUntil: NOW + 60_000,
      allowedRoutes: [CERTIFIED],
      ...metadata,
    },
    ...overrides,
  };
}

function reason(result: ReturnType<typeof resolveRoute>): string {
  assert.equal(result.ok, false);
  return result.ok ? "" : result.reason;
}

test("resolves an exactly certified T3 route without inventing defaults", () => {
  const result = resolveRoute(t3Agent(), REQUESTED, null, NOW);

  assert.deepEqual(result, {
    ok: true,
    defaults: { ...CERTIFIED },
    availability: "unknown",
  });
  assert.deepEqual(Object.keys(result.ok ? result.defaults : {}).sort(), [
    "model",
    "projectId",
    "provider",
    "runtimeMode",
  ]);
});

test("marks a fresh positive manual pool available", () => {
  const result = resolveRoute(
    t3Agent(),
    REQUESTED,
    { remaining: 3, expiresAt: NOW + 60_000 },
    NOW,
  );

  assert.equal(result.ok, true);
  assert.equal(result.ok && result.availability, "available");
});

test("treats a stale pool observation as unknown, not as a refusal", () => {
  for (const expiresAt of [NOW, NOW - 1]) {
    const result = resolveRoute(
      t3Agent(),
      REQUESTED,
      { remaining: 0, expiresAt },
      NOW,
    );

    assert.equal(result.ok, true);
    assert.equal(result.ok && result.availability, "unknown");
  }
});

test("treats a pool past its reset as unknown even before expiry", () => {
  for (const resetsAt of [NOW, NOW - 1]) {
    for (const remaining of [0, 4]) {
      const result = resolveRoute(
        t3Agent(),
        REQUESTED,
        { remaining, expiresAt: NOW + 60_000, resetsAt },
        NOW,
      );

      assert.equal(result.ok, true);
      assert.equal(result.ok && result.availability, "unknown");
    }
  }

  const active = resolveRoute(
    t3Agent(),
    REQUESTED,
    { remaining: 4, expiresAt: NOW + 60_000, resetsAt: NOW + 30_000 },
    NOW,
  );
  assert.equal(active.ok && active.availability, "available");
});

test("refuses a fresh exhausted pool", () => {
  for (const remaining of [0, -1]) {
    const result = resolveRoute(
      t3Agent(),
      REQUESTED,
      { remaining, expiresAt: NOW + 60_000 },
      NOW,
    );

    assert.equal(reason(result), "subscription pool is exhausted");
  }
});

test("treats a fresh pool with an unusable reading as unknown", () => {
  const result = resolveRoute(
    t3Agent(),
    REQUESTED,
    { remaining: Number.NaN, expiresAt: NOW + 60_000 },
    NOW,
  );

  assert.equal(result.ok, true);
  assert.equal(result.ok && result.availability, "unknown");
});

test("refuses offline and retired agents regardless of handle casing", () => {
  assert.equal(
    reason(resolveRoute(t3Agent({}, { status: "offline" }), REQUESTED, null, NOW)),
    "agent is offline",
  );
  assert.equal(
    reason(resolveRoute(t3Agent({}, { status: "OFFLINE" }), REQUESTED, null, NOW)),
    "agent is offline",
  );
  assert.equal(
    reason(resolveRoute(t3Agent({}, { status: "retired" }), REQUESTED, null, NOW)),
    "agent is retired",
  );
  assert.equal(
    reason(resolveRoute(t3Agent({}, { status: "Retired" }), REQUESTED, null, NOW)),
    "agent is retired",
  );
});

test("refuses T3 without a complete explicit route even when a certificate exists", () => {
  const fields = ["provider", "model", "projectId", "runtimeMode"] as const;

  for (const field of fields) {
    const incomplete = { ...REQUESTED };
    delete incomplete[field];
    assert.equal(
      reason(resolveRoute(t3Agent(), incomplete, null, NOW)),
      "t3 requires explicit provider, model, projectId and runtimeMode",
    );
  }

  assert.equal(
    reason(resolveRoute(t3Agent(), {}, null, NOW)),
    "t3 requires explicit provider, model, projectId and runtimeMode",
  );
});

test("refuses empty explicit values on T3", () => {
  const result = resolveRoute(
    t3Agent(),
    { ...REQUESTED, projectId: "   " },
    null,
    NOW,
  );

  assert.equal(
    reason(result),
    "t3 requires explicit provider, model, projectId and runtimeMode",
  );
});

test("agent metadata alone cannot authorize full access", () => {
  const route = { ...CERTIFIED, runtimeMode: "full-access" };
  const metadata = { allowedRoutes: [route], allowFullAccess: true };
  assert.equal(resolveRoute(t3Agent(metadata), route, null, NOW).ok, false);
  assert.equal(resolveRoute(t3Agent(metadata), { ...route, model: "other" }, null, NOW).ok, false);
});

test("refuses full-access on T3 even when an operator listed it", () => {
  const fullAccess = { ...CERTIFIED, runtimeMode: "full-access" };
  const result = resolveRoute(
    t3Agent({ allowedRoutes: [fullAccess] }),
    fullAccess,
    null,
    NOW,
  );

  assert.equal(reason(result), "t3 runtimeMode full-access is not permitted");
});

test("refuses unrecognized runtime modes on T3", () => {
  const unsafe = { ...CERTIFIED, runtimeMode: "yolo" };
  const result = resolveRoute(
    t3Agent({ allowedRoutes: [unsafe] }),
    unsafe,
    null,
    NOW,
  );

  assert.equal(reason(result), "t3 runtimeMode is not a recognized safe mode");
});

test("accepts the other explicit safe T3 runtime modes", () => {
  for (const runtimeMode of ["auto-accept-edits", "auto"]) {
    const route = { ...CERTIFIED, runtimeMode };
    const result = resolveRoute(
      t3Agent({ allowedRoutes: [route] }),
      route,
      null,
      NOW,
    );

    assert.equal(result.ok, true);
    assert.deepEqual(result.ok ? result.defaults : null, route);
  }
});

test("refuses an uncertified route without falling back to a listed one", () => {
  const nearMiss = { ...CERTIFIED, model: "gpt-6.2-sol" };
  const result = resolveRoute(t3Agent(), nearMiss, null, NOW);

  assert.equal(reason(result), "requested t3 route is not operator-certified");
});

test("compares every route field exactly", () => {
  for (const field of ["provider", "model", "projectId", "runtimeMode"] as const) {
    const changed = { ...REQUESTED, [field]: `${REQUESTED[field]}-other` };
    const result = resolveRoute(t3Agent(), changed, null, NOW);

    assert.equal(result.ok, false, `expected ${field} mismatch to be refused`);
  }
});

test("does not match a route that differs only by case", () => {
  const result = resolveRoute(
    t3Agent(),
    { ...REQUESTED, provider: "ClaudeAgent" },
    null,
    NOW,
  );

  assert.equal(reason(result), "requested t3 route is not operator-certified");
});

test("requires fresh T3 verification", () => {
  assert.equal(
    reason(
      resolveRoute(
        t3Agent({ verifiedUntil: undefined }),
        REQUESTED,
        null,
        NOW,
      ),
    ),
    "t3 route verification is missing",
  );
  assert.equal(
    reason(
      resolveRoute(
        t3Agent({ verifiedUntil: "1790000060000" }),
        REQUESTED,
        null,
        NOW,
      ),
    ),
    "t3 route verification is missing",
  );
  assert.equal(
    reason(resolveRoute(t3Agent({ verifiedUntil: NOW }), REQUESTED, null, NOW)),
    "t3 route verification has expired",
  );
  assert.equal(
    reason(
      resolveRoute(
        t3Agent({ verifiedUntil: NOW - 1 }),
        REQUESTED,
        null,
        NOW,
      ),
    ),
    "t3 route verification has expired",
  );
});

test("requires an allowedRoutes array of complete route objects", () => {
  assert.equal(
    reason(
      resolveRoute(
        t3Agent({ allowedRoutes: { ...CERTIFIED } }),
        REQUESTED,
        null,
        NOW,
      ),
    ),
    "t3 route verification is missing",
  );

  for (const allowedRoutes of [
    [],
    [null],
    ["claudeAgent"],
    [{ ...CERTIFIED, projectId: undefined }],
    [{ ...CERTIFIED, runtimeMode: 42 }],
  ]) {
    assert.equal(
      reason(resolveRoute(t3Agent({ allowedRoutes }), REQUESTED, null, NOW)),
      "requested t3 route is not operator-certified",
    );
  }
});

test("never returns defaultThreadId or other private metadata on T3", () => {
  const result = resolveRoute(
    t3Agent({
      defaultThreadId: "thread-private-123",
      allowedRoutes: [{ ...CERTIFIED, token: "secret-value" }],
    }),
    REQUESTED,
    null,
    NOW,
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.ok ? result.defaults : null, { ...CERTIFIED });
  assert.equal(result.ok && "defaultThreadId" in result.defaults, false);
  assert.equal(result.ok && "token" in result.defaults, false);
});

test("other platforms allow a plain manual pick with no overrides", () => {
  const result = resolveRoute(
    { handle: "amp", status: "online", wakeMode: "mcp_event", metadata: {} },
    {},
    { remaining: 1, expiresAt: NOW + 60_000 },
    NOW,
  );

  assert.deepEqual(result, {
    ok: true,
    defaults: {},
    availability: "available",
  });
});

test("other platforms decline every unsupported explicit override", () => {
  const fields = ["provider", "model", "projectId", "runtimeMode"] as const;

  for (const field of fields) {
    const result = resolveRoute(
      { handle: "grok-bot", status: "online", wakeMode: "webhook", metadata: {} },
      { [field]: "anything" },
      null,
      NOW,
    );

    assert.equal(
      reason(result),
      "explicit route overrides are not supported for this platform",
      `expected ${field} to be declined`,
    );
  }
});

test("other platforms still refuse offline agents and exhausted pools", () => {
  const agent: RouteAgent = {
    handle: "capy",
    status: "offline",
    wakeMode: "control_api",
    metadata: {},
  };
  assert.equal(reason(resolveRoute(agent, {}, null, NOW)), "agent is offline");

  assert.equal(
    reason(
      resolveRoute(
        { ...agent, status: "online" },
        {},
        { remaining: 0, expiresAt: NOW + 1 },
        NOW,
      ),
    ),
    "subscription pool is exhausted",
  );
});

test("treats the bare t3 handle as T3", () => {
  const agent = t3Agent({}, { handle: "t3" });
  assert.equal(resolveRoute(agent, REQUESTED, null, NOW).ok, true);
  assert.equal(
    reason(resolveRoute(agent, {}, null, NOW)),
    "t3 requires explicit provider, model, projectId and runtimeMode",
  );
});
