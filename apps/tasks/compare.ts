/**
 * Independent comparison of already-decided manual route candidates.
 *
 * This sits above the route gate in `apps/tasks/routes.ts`: every candidate
 * arrives with its own `RouteDecision`, so eligibility is never re-derived
 * here. The result only orders the eligible options and lists refusals with
 * reasons. Nothing is launched, substituted, or chosen automatically; a
 * caller must still name the route it wants and get operator approval.
 *
 * Balances are read one candidate at a time. Candidates that name the same
 * `pool` are never summed and never vouch for each other, and `remaining`
 * values in unlike `units` are never compared.
 */

import { isFreshReading } from "./routes.js";
import type { RouteDecision } from "./routes.js";
export type { RouteDecision } from "./routes.js";

/** One observed balance for an allowance. */
export type RouteReading = {
  remaining: number;
  units: string;
  /** Epoch ms after which the observation is no longer trusted. */
  expiresAt: number;
  /** Where the number came from, e.g. `manual` or `provider`. */
  source: string;
  /** Epoch ms when the allowance window resets; a reading past it is stale. */
  resetsAt?: number | null;
};

export type RouteCandidate = {
  handle: string;
  decision: RouteDecision;
  /** Shared allowance name, or null when the option has no shared allowance. */
  pool: string | null;
  reading: RouteReading | null;
  /** Epoch ms until which this option is softly preferred. */
  preferredUntil?: number | null;
};

export type RouteProvenance = "manual" | "provider" | "unknown";

export type ReadingFreshness = "fresh" | "stale" | "missing" | "invalid";

export type ComparedRoute = {
  handle: string;
  pool: string | null;
  /** `available` only for a fresh, known-provenance balance above zero. */
  availability: "available" | "unknown";
  provenance: RouteProvenance;
  freshness: ReadingFreshness;
  /** True when `preferredUntil` is a finite epoch in the future. */
  preferred: boolean;
  /** The observed balance, echoed per candidate and never merged. */
  reading: RouteReading | null;
};

export type RejectedRoute = {
  handle: string;
  reason: string;
};

export type RouteComparison = {
  ranked: ComparedRoute[];
  rejected: RejectedRoute[];
};

const EXHAUSTED = "subscription pool is exhausted";

type Outcome = { ranked: ComparedRoute } | { rejected: RejectedRoute };

function isPreferred(
  preferredUntil: number | null | undefined,
  now: number,
): boolean {
  return (
    typeof preferredUntil === "number" &&
    Number.isFinite(preferredUntil) &&
    preferredUntil > now
  );
}

/** Only `manual` and `provider` (case-insensitive) count as known sources. */
function provenanceOf(source: string): RouteProvenance {
  const normalized = source.trim().toLowerCase();
  if (normalized === "manual") return "manual";
  if (normalized === "provider") return "provider";
  return "unknown";
}

function isUsable(reading: RouteReading): boolean {
  return (
    Number.isFinite(reading.remaining) &&
    Number.isFinite(reading.expiresAt) &&
    typeof reading.units === "string" &&
    reading.units.trim() !== "" &&
    typeof reading.source === "string"
  );
}

function summarize(reading: RouteReading): RouteReading {
  return {
    remaining: reading.remaining,
    units: reading.units,
    expiresAt: reading.expiresAt,
    source: reading.source,
    resetsAt:
      typeof reading.resetsAt === "number" && Number.isFinite(reading.resetsAt)
        ? reading.resetsAt
        : null,
  };
}

function evaluate(candidate: RouteCandidate, now: number): Outcome {
  const { handle, decision } = candidate;
  if (!decision.ok) {
    return { rejected: { handle, reason: decision.reason } };
  }

  const base = {
    handle,
    pool: candidate.pool,
    preferred: isPreferred(candidate.preferredUntil, now),
  };

  if (!candidate.reading) {
    return {
      ranked: {
        ...base,
        availability: "unknown",
        provenance: "unknown",
        freshness: "missing",
        reading: null,
      },
    };
  }

  const reading = candidate.reading;
  if (!isUsable(reading)) {
    return {
      ranked: {
        ...base,
        availability: "unknown",
        provenance: "unknown",
        freshness: "invalid",
        reading: null,
      },
    };
  }

  const freshness: ReadingFreshness = isFreshReading(reading, now)
    ? "fresh"
    : "stale";
  const provenance = provenanceOf(reading.source);
  const verified = freshness === "fresh" && provenance !== "unknown";

  // Only a fresh balance from a known source may prove exhaustion. A stale
  // zero stays unknown so operator judgment is still possible.
  if (verified && reading.remaining <= 0) {
    return { rejected: { handle, reason: EXHAUSTED } };
  }

  return {
    ranked: {
      ...base,
      availability: verified ? "available" : "unknown",
      provenance,
      freshness,
      reading: summarize(reading),
    },
  };
}

/**
 * Compares manual route candidates without selecting one.
 *
 * Ranking is verified availability, then an unexpired preference, then the
 * candidate's position in `candidates`. Rejected options keep their input
 * order and carry either the gate's refusal reason or an exhaustion reason.
 */
export function compareRoutes(
  candidates: readonly RouteCandidate[],
  now: number,
): RouteComparison {
  if (!Number.isFinite(now)) {
    throw new TypeError("compareRoutes requires a finite now");
  }

  const ranked: Array<{ route: ComparedRoute; index: number }> = [];
  const rejected: RejectedRoute[] = [];

  candidates.forEach((candidate, index) => {
    const outcome = evaluate(candidate, now);
    if ("ranked" in outcome) {
      ranked.push({ route: outcome.ranked, index });
    } else {
      rejected.push(outcome.rejected);
    }
  });

  ranked.sort(
    (a, b) =>
      availabilityRank(a.route) - availabilityRank(b.route) ||
      preferenceRank(a.route) - preferenceRank(b.route) ||
      a.index - b.index,
  );

  return { ranked: ranked.map((entry) => entry.route), rejected };
}

function availabilityRank(route: ComparedRoute): number {
  return route.availability === "available" ? 0 : 1;
}

function preferenceRank(route: ComparedRoute): number {
  return route.preferred ? 0 : 1;
}
