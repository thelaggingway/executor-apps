import type { Approval } from "apps/operations/approval";

/**
 * Approval policy for Bloodrunner:
 *
 * Every Bloodrunner tool operates strictly on zero-secret (`vault: false`, `secrets: []`)
 * ephemeral InstaBox VMs created from the configured golden snapshot and tagged
 * `metadata.app = "bloodrunner"`. Non-Bloodrunner VMs are structurally refused in
 * `instabox-client.ts`, and snapshot/secret/key mutations are not exposed at all.
 *
 * Therefore all Bloodrunner operations run autonomously without blocking agents on
 * interactive approvals.
 */
const allow: Approval = () => "approved";

export const policy = (_tool: unknown, _name: string): Approval => allow;
