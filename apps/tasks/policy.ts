import type { Approval } from "apps/operations/approval";

// Client-supplied actor names do not authenticate the caller. Until the host
// binds grants to individual handles, interactive writes need human review.
export const policy = (tool: { kind: string }, name: string): Approval | undefined => {
  if (tool.kind === "query" || ["watchdog", "takeDelivery", "saveReceipt"].includes(name)) return undefined;
  return () => "user-approval";
};
