import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for Capy:
 * - Reads, thread creation/steering, Captain management, issue updates, and automation triggers
 *   are auto-approved for smooth multi-agent orchestration.
 * - Destructive deletes, webhook URL rotations, and hard removals require `user-approval`.
 */
const GATED = /(^|[._-])(delete|remove|rotate|purge|destroy)([._-]|$)/i;

export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (GATED.test(lower)) return () => "user-approval";
  return () => "approved";
};
