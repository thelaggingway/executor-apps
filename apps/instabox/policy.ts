import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for InstaBox agent calls:
 * - Deleting snapshots, projects, keys, secrets, networks, etc. is DENIED
 *   (those deletions stay manual).
 * - Deleting boxes/machines requires explicit `user-approval`.
 * - Everything else runs without asking.
 */
const DELETION = /(^|[._-])(delete|remove|destroy|revoke|purge)([._-]|$)/;
const MACHINE = /(^|[._-])(box|boxes|machine|machines)$/;

export const blocked = (name: string) => DELETION.test(name) && !MACHINE.test(name);

const deny: Approval = () => "denied";
const ask: Approval = () => "user-approval";
const allow: Approval = () => "approved";

/** Policy for withApprovals: name is the tool's name relative to its router. */
export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (blocked(lower)) return deny;
  if (DELETION.test(lower)) return ask;
  return allow;
};
