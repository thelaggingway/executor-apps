import {
  ProviderError,
  array,
  boolean,
  json,
  mutation,
  number,
  object,
  query,
  record,
  router,
  string,
  type JsonValue,
} from "apps";
import { E2B_API_ORIGIN, e2bHeaders, type OrbleApiAccount } from "./provider.js";

interface FetchCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

function encodeSeg(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "." || trimmed === ".." || trimmed.includes("/")) {
    throw new Error(`Invalid ${field}: must be a single non-empty identifier.`);
  }
  return encodeURIComponent(trimmed);
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

async function e2bRequest(
  ctx: FetchCtx,
  account: OrbleApiAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  project?: string,
): Promise<JsonValue> {
  const headers: Record<string, string> = {
    ...e2bHeaders(account),
    accept: "application/json",
  };
  if (project && project.trim() !== "") {
    headers["Orble-Project"] = project.trim();
  }

  let serialized: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    serialized = JSON.stringify(body);
  }

  const response = await ctx.fetch(`${E2B_API_ORIGIN}${path}`, {
    method,
    signal: ctx.signal,
    headers,
    ...(serialized !== undefined ? { body: serialized } : {}),
  });

  if (response.status === 429) {
    throw new ProviderError({ reason: "rate_limited", status: 429 });
  }
  if (response.status >= 500) {
    throw new ProviderError({ reason: "unavailable", status: response.status });
  }

  const text = await response.text();
  if (!response.ok) {
    let detail = text.trim();
    if (detail !== "") {
      try {
        const parsed = JSON.parse(detail) as { readonly message?: string; readonly error?: string };
        detail = parsed.message || parsed.error || detail;
      } catch {
        // Keep raw text.
      }
    }
    throw new Error(
      detail !== ""
        ? `Orble E2B API error (${response.status}): ${detail.slice(0, 500)}`
        : `Orble E2B API error (${response.status}).`,
    );
  }

  if (text.trim() === "") {
    return { ok: true, status: response.status };
  }
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return { text };
  }
}

export function createE2bRouter(account: OrbleApiAccount) {
  const sandboxes = router(
    {
      list: query(
        {
          description: "List sandboxes via Orble's E2B API (GET /v2/sandboxes).",
          input: object({
            state: string({ description: "Optional state filter (e.g. 'running', 'paused')." }).optional(),
            metadata: string({ description: "Optional metadata filter query string." }).optional(),
            project: string({ description: "Optional project slug (Orble-Project header)." }).optional(),
          }),
        },
        async (ctx, { state, metadata, project }) =>
          e2bRequest(
            ctx,
            account,
            "GET",
            `/v2/sandboxes${buildQuery({ state, metadata })}`,
            undefined,
            project,
          ),
      ),

      get: query(
        {
          description: "Get details of an E2B sandbox (GET /sandboxes/{sandboxId}).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
          }),
        },
        async (ctx, { sandboxId }) =>
          e2bRequest(ctx, account, "GET", `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}`),
      ),

      create: mutation(
        {
          description:
            "Create a sandbox via Orble's E2B API (POST /sandboxes). Templates: 'base' (s), 'micro', 'm', 'l', or a snapshot name.",
          input: object({
            templateID: string({ description: "Template ID ('base', 'micro', 'm', 'l', or snapshot)." }).optional(),
            timeout: number({ description: "Sandbox timeout in seconds." }).optional(),
            metadata: record(string()).optional(),
            envVars: record(string()).optional(),
            allowInternetAccess: boolean({ description: "Allow outbound internet (Orble Pro)." }).optional(),
            allowOut: array(string()).optional(),
            denyOut: array(string()).optional(),
          }),
        },
        async (ctx, { templateID, timeout, metadata, envVars, allowInternetAccess, allowOut, denyOut }) => {
          const network =
            allowOut !== undefined || denyOut !== undefined
              ? stripUndefined({ allowOut, denyOut })
              : undefined;
          return e2bRequest(
            ctx,
            account,
            "POST",
            "/sandboxes",
            stripUndefined({
              templateID: templateID ?? "base",
              timeout,
              metadata,
              envVars,
              allowInternetAccess,
              network,
            }),
          );
        },
      ),

      connect: mutation(
        {
          description: "Connect to (and wake if paused) an E2B sandbox (POST /v2/sandboxes/{sandboxId}/connect).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
            timeout: number({ description: "Updated timeout in seconds." }).optional(),
          }),
        },
        async (ctx, { sandboxId, timeout }) =>
          e2bRequest(
            ctx,
            account,
            "POST",
            `/v2/sandboxes/${encodeSeg(sandboxId, "sandboxId")}/connect`,
            stripUndefined({ timeout }),
          ),
      ),

      setTimeout: mutation(
        {
          description: "Update timeout for an E2B sandbox (POST /sandboxes/{sandboxId}/timeout).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
            timeout: number({ description: "New timeout in seconds." }),
          }),
        },
        async (ctx, { sandboxId, timeout }) =>
          e2bRequest(
            ctx,
            account,
            "POST",
            `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}/timeout`,
            { timeout },
          ),
      ),

      pause: mutation(
        {
          description: "Pause/suspend an E2B sandbox (POST /sandboxes/{sandboxId}/pause).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
          }),
        },
        async (ctx, { sandboxId }) =>
          e2bRequest(ctx, account, "POST", `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}/pause`),
      ),

      resume: mutation(
        {
          description: "Resume a paused E2B sandbox (POST /sandboxes/{sandboxId}/resume).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
            timeout: number({ description: "Optional timeout in seconds." }).optional(),
          }),
        },
        async (ctx, { sandboxId, timeout }) =>
          e2bRequest(
            ctx,
            account,
            "POST",
            `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}/resume`,
            stripUndefined({ timeout }),
          ),
      ),

      fork: mutation(
        {
          description: "Fork an E2B sandbox (POST /sandboxes/{sandboxId}/fork).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
            timeout: number({ description: "Optional timeout in seconds." }).optional(),
          }),
        },
        async (ctx, { sandboxId, timeout }) =>
          e2bRequest(
            ctx,
            account,
            "POST",
            `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}/fork`,
            stripUndefined({ timeout }),
          ),
      ),

      createSnapshot: mutation(
        {
          description: "Create a snapshot of an E2B sandbox (POST /sandboxes/{sandboxId}/snapshots).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
            name: string({ description: "Optional snapshot name." }).optional(),
          }),
        },
        async (ctx, { sandboxId, name }) =>
          e2bRequest(
            ctx,
            account,
            "POST",
            `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}/snapshots`,
            stripUndefined({ name }),
          ),
      ),

      updateNetwork: mutation(
        {
          description: "Update E2B egress network rules on a sandbox (PUT /sandboxes/{sandboxId}/network, Orble Pro).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
            allowOut: array(string()).optional(),
            denyOut: array(string()).optional(),
          }),
        },
        async (ctx, { sandboxId, allowOut, denyOut }) =>
          e2bRequest(
            ctx,
            account,
            "PUT",
            `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}/network`,
            stripUndefined({ allowOut, denyOut }),
          ),
      ),

      delete_sandbox: mutation(
        {
          description: "Kill/delete an E2B sandbox (DELETE /sandboxes/{sandboxId}).",
          input: object({
            sandboxId: string({ minLength: 1, description: "Sandbox ID." }),
          }),
        },
        async (ctx, { sandboxId }) =>
          e2bRequest(ctx, account, "DELETE", `/sandboxes/${encodeSeg(sandboxId, "sandboxId")}`),
      ),
    },
    {
      title: "E2B Sandboxes",
      description: "E2B control-plane sandbox lifecycle, timeouts, pause/resume, fork, snapshots, and egress.",
    },
  );

  const request = mutation(
    {
      description:
        "Escape hatch: call any E2B-compatible REST endpoint on https://api.orble.tech (path must start with /).",
      input: object({
        method: string({ description: "HTTP method: GET, POST, PATCH, PUT, or DELETE." }),
        path: string({ minLength: 1, description: "API path starting with / (e.g. /sandboxes)." }),
        body: json().optional(),
      }),
    },
    async (ctx, { method, path, body }) => {
      const m = method.toUpperCase();
      if (m !== "GET" && m !== "POST" && m !== "PATCH" && m !== "PUT" && m !== "DELETE") {
        throw new Error(`Unsupported HTTP method: ${method}`);
      }
      if (!path.startsWith("/") || path.includes("://") || path.includes("..")) {
        throw new Error("Path must start with / and cannot contain '..' or a URL scheme.");
      }
      return e2bRequest(ctx, account, m, path, body);
    },
  );

  return router(
    {
      sandboxes,
      request,
    },
    {
      title: "Orble E2B API",
      description:
        "Orble's E2B-compatible REST API (https://api.orble.tech, X-API-Key): sandboxes, timeouts, pause/resume, fork, snapshots, and Pro egress.",
    },
  );
}
