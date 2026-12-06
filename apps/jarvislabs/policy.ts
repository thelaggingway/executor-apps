import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for JarvisLabs:
 * - Destructive actions (destroying instances, deleting serverless deployments,
 *   filesystems, VPCs, startup scripts, or adding/removing SSH keys) require
 *   explicit `user-approval`.
 * - Reads, balance/GPU availability checks, Token Factory inference, creating/
 *   pausing/resuming instances, and deploying serverless workers are approved.
 */
const GATED = /(^|[._-])(destroy|delete|remove|ssh_add|add_ssh)([._-]|$)/i;

export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (GATED.test(lower)) return () => "user-approval";
  return () => "approved";
};
