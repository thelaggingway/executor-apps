import type { Approval } from "apps/operations/approval";

/**
 * Knowledge policy:
 * - Reads and searches are auto-approved (the dedicated knw_ key enforces scope server-side).
 * - Creating documents, revisions and deletion requests are non-destructive now
 *   (the server has no direct delete endpoint; deletion is a reviewed request), so
 *   they are approved once the connected account and validated input pass.
 * - There is intentionally no delete tool: the remote API exposes no DELETE route.
 */
export const policy = (_tool: unknown, name: string): Approval => {
  if (/(^|[._-])(delete|remove|destroy|purge)(Document)?$/i.test(name)) {
    return () => "user-approval";
  }
  return () => "approved";
};

/** Only the documented Knowledge API methods are ever issued; no delete method exists. */
export const ALLOWED_METHODS = ["GET", "POST", "PATCH"] as const;
export type KnowledgeMethod = (typeof ALLOWED_METHODS)[number];
