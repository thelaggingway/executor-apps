import type { Approval } from "apps/operations/approval";
import { normalizeForPolicy } from "./http.js";

/**
 * Default approval policy for Beam Cloud:
 * 1. Workspace API tokens / API keys: DENIED upfront (completely out of scope).
 *    (VM port traffic access helpers like `port_traffic_token` / `vm_access_token`
 *     are short-lived VM port auth, not workspace API keys.)
 * 2. Destructive actions (deleting VMs, snapshots, templates, databases,
 *    deployments, machines, secrets, webhooks, cordoning/draining workers,
 *    or raw write escape hatches): GATED for explicit user approval (`"user-approval"`).
 * 3. Everything else (day-to-day reads, creation, pause/resume/stop/start/fork,
 *    exec, filesystem ops including `fs_rm`, Docker, Desktop GUI automation,
 *    stopping disposable containers/sandboxes/pods, task cancellation, hosted
 *    inference): ALLOWED (`"approved"`).
 */
const VM_PORT_ACCESS =
  /(^|[._-])(port_traffic_token|port_traffic_token_rotate|vm_access_token|vm_rotate_access_token|vm_access_url)$/;
const WORKSPACE_API_TOKEN = /(^|[._-])(api_?key|api_?keys|token|tokens)([._-]|$)/;
const DESTRUCTIVE = /(^|[._-])(delete|remove|destroy|revoke|purge|cordon|drain)([._-]|$)/;

function splitCamel(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function inputTargetsTokenPath(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const obj = input as Record<string, unknown>;
  for (const key of ["path", "url", "route", "endpoint"]) {
    const val = obj[key];
    if (typeof val === "string") {
      const norm = normalizeForPolicy(val);
      if (
        /(^|[\/_-])tokens?(\/|$|\?|[._-])/.test(norm) ||
        /(^|[\/_-])api[-_]?keys?(\/|$|\?|[._-])/.test(norm)
      ) {
        return true;
      }
    }
  }
  return false;
}

function inputIsWriteMethod(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const method = (input as Record<string, unknown>).method;
  if (typeof method !== "string") return false;
  const upper = method.toUpperCase();
  return upper === "POST" || upper === "PUT" || upper === "PATCH" || upper === "DELETE";
}

/** Policy for withApprovals: name is the tool's name relative to its router. */
export const policy = (_tool: unknown, name: string): Approval => {
  const normalized = splitCamel(name);

  // 1. Workspace API token management is always denied upfront.
  if (WORKSPACE_API_TOKEN.test(normalized) && !VM_PORT_ACCESS.test(normalized)) {
    return () => "denied";
  }

  // 2. Raw escape-hatch callers (`workspace.raw_mutate`, `workspace.raw_get`, MCP `api`):
  //    always deny token paths; require user approval for any write method.
  if (normalized === "raw_mutate" || normalized === "raw_get" || normalized === "api") {
    return ({ toolInput }) => {
      if (inputTargetsTokenPath(toolInput)) return "denied";
      if (normalized === "raw_mutate" || inputIsWriteMethod(toolInput)) return "user-approval";
      return "approved";
    };
  }

  // 3. Destructive resource deletions & worker cordon/drain require explicit user approval.
  if (DESTRUCTIVE.test(normalized)) {
    return () => "user-approval";
  }

  // 4. Day-to-day actions are approved by default.
  return () => "approved";
};
