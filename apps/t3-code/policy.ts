import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for T3 Code:
 * - All read operations (overview, environments, capabilities, projects.list,
 *   threads.list, threads.search, threads.read, threads.diff) are approved.
 * - All mutating operations (threads.start, threads.send, threads.stop,
 *   projects.add) require explicit `user-approval`.
 */
const GATED = /(^|[._-])(start|send|stop|add|create|delete|remove|mutate)([._-]|$)/i;

export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (GATED.test(lower)) return () => "user-approval";
  return () => "approved";
};
