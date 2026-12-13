import test from "node:test";
import assert from "node:assert/strict";
import { compareRoutes } from "../../apps/tasks/compare.ts";
import type {
  RouteCandidate,
  RouteDecision,
  RouteReading,
} from "../../apps/tasks/compare.ts";

const NOW = Date.UTC(2026, 11, 12, 4, 0);

function accepted(
  availability: "available" | "unknown" = "unknown",
): RouteDecision {
  return { ok: true, defaults: {}, availability };
}

function refused(reason: string): RouteDecision {
  return { ok: false, reason };
}

function reading(
  values: Partial<RouteReading> & { remaining: number },
): RouteReading {
  return {
    units: "credits",
    expiresAt: NOW + 60_000,
    source: "manual",
    ...values,
  };
}

function candidate(
  handle: string,
  values: Partial<RouteCandidate> = {},
): RouteCandidate {
  return { handle, decision: accepted(), pool: null, reading: null, ...values };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

test("ranks verified availability above unknown and reports refusals", () => {
  const result = compareRoutes(
    [
      candidate("t3:worker-b"),
      candidate("t3:worker-a", {
        pool: "model-a",
        reading: reading({ remaining: 12 }),
      }),
      candidate("t3:retired", { decision: refused("agent is retired") }),
    ],
    NOW,
  );

  assert.deepEqual(
    result.ranked.map((route) => [route.handle, route.availability]),
    [
      ["t3:worker-a", "available"],
      ["t3:worker-b", "unknown"],
    ],
  );
  assert.deepEqual(result.rejected, [
    { handle: "t3:retired", reason: "agent is retired" },
  ]);
});

test("treats stale readings as unknown, never as exhaustion", () => {
  const result = compareRoutes(
    [
      candidate("stale", {
        pool: "model-a",
        reading: reading({ remaining: 0, expiresAt: NOW - 1 }),
      }),
      candidate("missing"),
    ],
    NOW,
  );

  assert.deepEqual(result.rejected, []);
  const [stale, missing] = result.ranked;
  assert.equal(stale.freshness, "stale");
  assert.equal(stale.availability, "unknown");
  assert.deepEqual(stale.reading, {
    remaining: 0,
    units: "credits",
    expiresAt: NOW - 1,
    source: "manual",
    resetsAt: null,
  });
  assert.equal(missing.freshness, "missing");
  assert.equal(missing.reading, null);
});

test("treats a reading past its reset as stale even before expiry", () => {
  const result = compareRoutes(
    [
      candidate("reset-zero", {
        pool: "model-a",
        reading: reading({ remaining: 0, resetsAt: NOW - 1 }),
      }),
      candidate("reset-positive", {
        pool: "provider-roster",
        reading: reading({
          remaining: 5,
          source: "provider",
          resetsAt: NOW - 1,
        }),
      }),
    ],
    NOW,
  );

  assert.deepEqual(result.rejected, []);
  assert.deepEqual(
    result.ranked.map((route) => [
      route.handle,
      route.freshness,
      route.availability,
    ]),
    [
      ["reset-zero", "stale", "unknown"],
      ["reset-positive", "stale", "unknown"],
    ],
  );
});

test("rejects fresh known balances at zero but leaves unknown provenance eligible", () => {
  const result = compareRoutes(
    [
      candidate("manual-zero", {
        pool: "model-a",
        reading: reading({ remaining: 0 }),
      }),
      candidate("provider-zero", {
        pool: "provider-roster",
        reading: reading({ remaining: 0, source: "Provider" }),
      }),
      candidate("unlabelled-zero", {
        pool: "model-a",
        reading: reading({ remaining: 0, source: "scrape" }),
      }),
    ],
    NOW,
  );

  assert.deepEqual(result.rejected, [
    { handle: "manual-zero", reason: "subscription pool is exhausted" },
    { handle: "provider-zero", reason: "subscription pool is exhausted" },
  ]);
  assert.deepEqual(
    result.ranked.map((route) => [
      route.handle,
      route.provenance,
      route.availability,
    ]),
    [["unlabelled-zero", "unknown", "unknown"]],
  );
});

test("keeps shared-pool readings separate instead of aggregating them", () => {
  const result = compareRoutes(
    [
      candidate("t3:worker-a", {
        pool: "model-a",
        reading: reading({ remaining: 40 }),
      }),
      candidate("t3:worker-b", { pool: "model-a" }),
      candidate("t3:quiet", {
        pool: "model-a",
        reading: reading({ remaining: 40, expiresAt: NOW - 1 }),
      }),
    ],
    NOW,
  );

  const byHandle = new Map(result.ranked.map((route) => [route.handle, route]));
  assert.equal(byHandle.get("t3:worker-a")?.reading?.remaining, 40);
  assert.equal(byHandle.get("t3:worker-b")?.reading, null);
  assert.equal(byHandle.get("t3:worker-b")?.freshness, "missing");
  assert.equal(byHandle.get("t3:quiet")?.availability, "unknown");
  assert.equal(byHandle.get("t3:quiet")?.reading?.remaining, 40);
  assert.deepEqual(
    result.ranked.map((route) => route.handle),
    ["t3:worker-a", "t3:worker-b", "t3:quiet"],
  );
});

test("uses only an unexpired preference inside an availability tier", () => {
  const result = compareRoutes(
    [
      candidate("available-plain", {
        pool: "a",
        reading: reading({ remaining: 5 }),
      }),
      candidate("available-preferred", {
        pool: "b",
        reading: reading({ remaining: 5 }),
        preferredUntil: NOW + 86_400_000,
      }),
      candidate("available-expired-pref", {
        pool: "c",
        reading: reading({ remaining: 5 }),
        preferredUntil: NOW,
      }),
      candidate("unknown-preferred", { preferredUntil: NOW + 86_400_000 }),
    ],
    NOW,
  );

  assert.deepEqual(
    result.ranked.map((route) => [route.handle, route.preferred]),
    [
      ["available-preferred", true],
      ["available-plain", false],
      ["available-expired-pref", false],
      ["unknown-preferred", true],
    ],
  );
});

test("keeps input order when availability and preference tie", () => {
  const handles = ["z", "a", "m"];
  const result = compareRoutes(
    handles.map((handle) => candidate(handle)),
    NOW,
  );

  assert.deepEqual(
    result.ranked.map((route) => route.handle),
    handles,
  );
});

test("orders without comparing magnitudes or unlike units", () => {
  const result = compareRoutes(
    [
      candidate("one-credit", {
        pool: "model-a",
        reading: reading({ remaining: 1 }),
      }),
      candidate("many-requests", {
        pool: "provider-roster",
        reading: reading({
          remaining: 900_000,
          units: "requests",
          source: "provider",
        }),
      }),
      candidate("unmeasured", { pool: "model-a" }),
    ],
    NOW,
  );

  assert.deepEqual(
    result.ranked.map((route) => [
      route.handle,
      route.availability,
      route.reading?.units ?? null,
    ]),
    [
      ["one-credit", "available", "credits"],
      ["many-requests", "available", "requests"],
      ["unmeasured", "unknown", null],
    ],
  );
});

test("marks unusable readings invalid but keeps the option eligible", () => {
  const result = compareRoutes(
    [
      candidate("nan-remaining", {
        pool: "model-a",
        reading: reading({ remaining: Number.NaN }),
      }),
      candidate("blank-units", {
        pool: "model-a",
        reading: reading({ remaining: 5, units: "  " }),
      }),
      candidate("nan-expiry", {
        pool: "model-a",
        reading: reading({ remaining: 5, expiresAt: Number.NaN }),
      }),
    ],
    NOW,
  );

  assert.deepEqual(result.rejected, []);
  assert.deepEqual(
    result.ranked.map((route) => [
      route.handle,
      route.freshness,
      route.availability,
      route.reading,
    ]),
    [
      ["nan-remaining", "invalid", "unknown", null],
      ["blank-units", "invalid", "unknown", null],
      ["nan-expiry", "invalid", "unknown", null],
    ],
  );
});

test("is pure and returns only ranked and rejected", () => {
  const candidates = deepFreeze([
    candidate("a", {
      pool: "model-a",
      reading: reading({ remaining: 2 }),
      preferredUntil: NOW + 1,
    }),
    candidate("b", { decision: refused("agent is offline") }),
  ]);

  const first = compareRoutes(candidates, NOW);
  const second = compareRoutes(candidates, NOW);

  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(first).sort(), ["ranked", "rejected"]);
  assert.deepEqual(Object.keys(first.ranked[0]).sort(), [
    "availability",
    "freshness",
    "handle",
    "pool",
    "preferred",
    "provenance",
    "reading",
  ]);
  assert.equal(candidates[0].reading?.remaining, 2);
});

test("refuses a non-finite now", () => {
  assert.throws(() => compareRoutes([], Number.NaN), TypeError);
});
