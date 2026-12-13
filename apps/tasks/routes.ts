/**
 * Manual route eligibility for Agent Tasks.
 *
 * Route choice is manual: a caller names a T3 route and this function only
 * accepts it when the operator certified that exact tuple for the agent.
 * Nothing is selected automatically, no fallback is substituted, and no
 * agent metadata is copied into the launch defaults beyond the four route
 * fields. Availability comes from a manual pool observation and is only
 * trusted while it is fresh.
 */

// Private deployments supply these values. Agent registration cannot grant trust.
export const persistentRoutes: Record<string, {
  accountId: string; url: string; label: string; environmentId: string; projectId: string; root: string;
  provider: string; model: string;
}> = {};

type Bridge = { id?: string; fields: { label: string; bridgeUrl: string } };

export function matchesBridge(handle: string, bridges?: readonly Bridge[]) {
  const pin = persistentRoutes[handle];
  return bridges?.length === 1 && bridges[0].id === pin.accountId &&
    bridges[0].fields.label === pin.label && bridges[0].fields.bridgeUrl === pin.url;
}

export type RouteAgent = {
  bridges?: readonly Bridge[];
  handle: string;
  status: string;
  wakeMode: string;
  metadata: Record<string, unknown>;
};

export type RequestedRoute = {
  provider?: string;
  model?: string;
  projectId?: string;
  runtimeMode?: string;
};

export type ManualPool = {
  remaining: number;
  expiresAt: number;
  /** Epoch ms when the allowance window resets. */
  resetsAt?: number | null;
};

export type RouteDecision =
  | {
      ok: true;
      defaults: Record<string, unknown>;
      availability: "unknown" | "available";
    }
  | { ok: false; reason: string };

type CertifiedRoute = {
  provider: string;
  model: string;
  projectId: string;
  runtimeMode: string;
};

const ROUTE_FIELDS = ["provider", "model", "projectId", "runtimeMode"] as const;

/** T3's documented runtime modes, minus `full-access`. */
const SAFE_RUNTIME_MODES = new Set([
  "approval-required",
  "auto-accept-edits",
  "auto",
]);

function refuse(reason: string): RouteDecision {
  return { ok: false, reason };
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function isT3(handle: string): boolean {
  const normalized = handle.trim().toLowerCase();
  return normalized === "t3" || normalized.startsWith("t3:");
}

function readRoute(value: unknown): CertifiedRoute | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const provider = text(record.provider);
  const model = text(record.model);
  const projectId = text(record.projectId);
  const runtimeMode = text(record.runtimeMode);
  if (!provider || !model || !projectId || !runtimeMode) return null;
  return { provider, model, projectId, runtimeMode };
}

export function isFreshReading(
  reading: { expiresAt: number; resetsAt?: number | null },
  now: number,
): boolean {
  return Number.isFinite(reading.expiresAt) && reading.expiresAt > now &&
    (reading.resetsAt == null || (Number.isFinite(reading.resetsAt) && reading.resetsAt > now));
}

function poolAvailability(
  pool: ManualPool | null,
  now: number,
): "unknown" | "available" | "exhausted" {
  if (!pool || !isFreshReading(pool, now)) {
    return "unknown";
  }
  if (!Number.isFinite(pool.remaining)) return "unknown";
  return pool.remaining > 0 ? "available" : "exhausted";
}

export function resolveRoute(
  agent: RouteAgent,
  requested: RequestedRoute,
  pool: ManualPool | null,
  now: number,
): RouteDecision {
  const status = text(agent.status)?.toLowerCase();
  if (status === "offline") return refuse("agent is offline");
  if (status === "retired") return refuse("agent is retired");

  const availability = poolAvailability(pool, now);
  const metadata = agent.metadata ?? {};

  if (isT3(agent.handle)) {
    const verifiedUntil = metadata.verifiedUntil;
    const pin = persistentRoutes[agent.handle];
    if (pin) {
      if (!matchesBridge(agent.handle, agent.bridges) || agent.wakeMode !== "control_api" ||
          requested.projectId !== pin.projectId || requested.provider !== pin.provider ||
          requested.model !== pin.model || requested.runtimeMode !== "full-access")
        return refuse("Persistent T3 authorization mismatch; reverify the route");
    } else if (typeof verifiedUntil !== "number" || !Number.isFinite(verifiedUntil)) {
      return refuse("t3 route verification is missing");
    } else if (verifiedUntil <= now) {
      return refuse("t3 route verification has expired");
    }
    if (!Array.isArray(metadata.allowedRoutes)) {
      return refuse("t3 route verification is missing");
    }

    const route = readRoute(requested);
    if (!route) {
      return refuse(
        "t3 requires explicit provider, model, projectId and runtimeMode",
      );
    }

    const mode = route.runtimeMode;
    if (mode === "full-access") {
      if (!pin || metadata.allowFullAccess !== true) {
        return refuse("t3 runtimeMode full-access is not permitted");
      }
    } else if (!SAFE_RUNTIME_MODES.has(mode)) {
      return refuse("t3 runtimeMode is not a recognized safe mode");
    }

    if (availability === "exhausted") {
      return refuse("subscription pool is exhausted");
    }

    for (const candidate of metadata.allowedRoutes) {
      const certified = readRoute(candidate);
      if (!certified) continue;
      const matches = ROUTE_FIELDS.every(
        (field) => certified[field] === route[field],
      );
      if (matches) {
        return {
          ok: true,
          defaults: { ...certified },
          availability: availability === "available" ? "available" : "unknown",
        };
      }
    }

    return refuse("requested t3 route is not operator-certified");
  }

  if (ROUTE_FIELDS.some((field) => requested[field] !== undefined)) {
    return refuse("explicit route overrides are not supported for this platform");
  }
  if (availability === "exhausted") {
    return refuse("subscription pool is exhausted");
  }

  return {
    ok: true,
    defaults: {},
    availability: availability === "available" ? "available" : "unknown",
  };
}
