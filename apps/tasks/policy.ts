import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for Agent Tasks:
 * - Normal coordination (register, poll, list, get, create, claim, comment, block,
 *   complete, fail, cancel, retrigger) is auto-approved so cross-platform agent
 *   delegation works without friction.
 * - Destructive permanent deletion (purge/delete) requires `user-approval`.
 */
const GATED = /(^|[._-])(delete|purge|wipe|drop)([._-]|$)/i;

export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (GATED.test(lower)) return () => "user-approval";
  return () => "approved";
};
