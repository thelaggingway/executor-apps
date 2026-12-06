import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for Hoplite:
 * - Service account & credential management/rotation is DENIED upfront (out of scope).
 * - Destructive deletes (projects, env vars, automations, webhooks, org skills,
 *   MCP servers), PR merges, checkpoint restores, and workspace resets require
 *   explicit `user-approval`.
 * - Reads, thread/swarm execution, messages, questions, diffs, previews, and
 *   draft PR creation are approved by default.
 */
const CRED_MGMT = /(^|[._-])(service_?account|credential|rotate_?secret)s?([._-]|$)/i;
const GATED =
  /(^|[._-])(delete|remove|destroy|revoke|merge|checkpoint_restore|workspace_recover|env_set)([._-]|$)/i;

export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (CRED_MGMT.test(lower)) return () => "denied";
  if (GATED.test(lower)) return () => "user-approval";
  return () => "approved";
};
