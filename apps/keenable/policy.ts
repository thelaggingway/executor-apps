import { toolAnnotations } from "apps";
import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for Keenable agent calls:
 * - Deleting monitors (or bulk monitor mutations, which can bulk-delete) requires `user-approval`.
 * - Any MCP tool marked destructive (`destructiveHint === true`) requires `user-approval`.
 * - Reads, searches, fetches, Time Machine queries, and single monitor create/update/trigger run without asking.
 */
const DESTRUCTIVE = /(^|[._-])(delete|remove|destroy|revoke|purge|bulk)([._-]|$)/;

const ask: Approval = () => "user-approval";
const allow: Approval = () => "approved";

/** Policy for withApprovals: name is the tool's name relative to its router. */
export const policy = (tool: unknown, name: string): Approval => {
  if (toolAnnotations(tool as Parameters<typeof toolAnnotations>[0])?.destructiveHint === true) {
    return ask;
  }
  if (DESTRUCTIVE.test(name.toLowerCase())) {
    return ask;
  }
  return allow;
};
