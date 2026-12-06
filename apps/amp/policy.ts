import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for Amp External API v2:
 * - Model provider (BYOK) key management is DENIED upfront (out of scope).
 * - Destructive deletes (deleting threads, groups, entitlements) and admin
 *   group/entitlement writes require explicit `user-approval`.
 * - Reads, thread creation/messaging, repo search/diff, analytics, and
 *   inference calls are approved by default.
 */
const KEY_MGMT = /(^|[._-])(model_?provider_?key|api_?key|token)s?([._-]|$)/i;
const GATED = /(^|[._-])(delete|remove|group_create|group_update|group_members|entitlement_create|entitlement_update)([._-]|$)/i;

export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (KEY_MGMT.test(lower)) return () => "denied";
  if (GATED.test(lower)) return () => "user-approval";
  return () => "approved";
};
