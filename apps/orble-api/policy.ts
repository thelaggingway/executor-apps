import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for Orble agent calls:
 * - Deleting snapshots, projects, keys, secrets, networks, etc. is DENIED
 *   (those deletions stay manual).
 * - Deleting ephemeral boxes/machines/sandboxes/sessions and raw `request`
 *   DELETE escape hatches require explicit `user-approval`.
 * - Everything else runs without asking.
 */
const DELETION = /(^|[._-])(delete|remove|destroy|revoke|purge)([._-]|$)/;
const EPHEMERAL = /(^|[._-])(box|boxes|machine|machines|sandbox|sandboxes|session|sessions)$/;

export const blocked = (name: string) => DELETION.test(name) && !EPHEMERAL.test(name);

const deny: Approval = () => "denied";
const ask: Approval = () => "user-approval";
const allow: Approval = () => "approved";

/** Policy for withApprovals: name is the tool's name relative to its router. */
export const policy = (_tool: unknown, name: string): Approval => {
  const lower = name.toLowerCase();
  if (lower === "request") {
    return ({ toolInput }) => {
      const method =
        toolInput && typeof toolInput === "object"
          ? String((toolInput as Record<string, unknown>).method ?? "").toUpperCase()
          : "";
      return method === "DELETE" ? "user-approval" : "approved";
    };
  }
  if (blocked(lower)) return deny;
  if (DELETION.test(lower)) return ask;
  return allow;
};
