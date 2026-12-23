import type { Approval } from "apps/operations/approval";

/**
 * Default approval policy for Pi Roam:
 * - Reads and non-destructive orchestration (threads, ACP, triage, automations create/toggle/run,
 *   InstaBox Fleet create/wake/pause, guardrails) are auto-approved; the minted Pi Roam API key's
 *   scopes (`read-only` vs `orchestrator`) enforce exact permissions server-side.
 * - Destructive deletions (`deleteGroup`, `deleteAutomation`) require explicit `user-approval`.
 *   (Thread, project, machine, and InstaBox VM deletion are never exposed by the v1 API.)
 */
const GATED = /(^|[._-])(delete|remove|destroy|purge)(Group|Automation)?$/i;

export const policy = (_tool: unknown, name: string): Approval => {
  if (GATED.test(name)) return () => "user-approval";
  return () => "approved";
};
