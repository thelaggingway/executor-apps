import { ProviderError, type JsonValue } from "apps";
import {
  BEAM_GATEWAY_API_BASE,
  BEAM_INFERENCE_BASE,
  BEAM_TASKS_V2_BASE,
  BEAM_WORKSPACE_API_BASE,
  bearerHeaders,
  type BeamAccount,
} from "./provider.js";

export interface FetchCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

const workspaceIdCache = new Map<string, string>();

export function encodeSeg(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "." || trimmed === ".." || trimmed.includes("/")) {
    throw new Error(`Invalid ${field}: must be a single non-empty identifier.`);
  }
  return encodeURIComponent(trimmed);
}

export function buildQuery(
  params: Record<string, string | number | boolean | undefined>,
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

export function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

export function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return encodeBytesBase64(bytes);
}

export function encodeBytesBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function decodeBase64Utf8(b64: string): string {
  return new TextDecoder().decode(decodeBase64Bytes(b64));
}

export function normalizeForPolicy(path: string): string {
  let decoded = path;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  return decoded.toLowerCase();
}

export function assertNoApiTokenPath(path: string): void {
  const normalized = normalizeForPolicy(path);
  if (
    /(^|[\/_-])tokens?(\/|$|\?|[._-])/.test(normalized) ||
    /(^|[\/_-])api[-_]?keys?(\/|$|\?|[._-])/.test(normalized)
  ) {
    throw new Error(
      "Beam workspace API token management is explicitly out of scope and denied by policy.",
    );
  }
}

export async function beamFetchJson(
  ctx: FetchCtx,
  account: BeamAccount,
  url: string,
  options?: {
    readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    readonly body?: unknown;
    readonly checkGatewayOk?: boolean;
  },
): Promise<JsonValue> {
  const method = options?.method ?? "GET";
  const headers: Record<string, string> = {
    ...bearerHeaders(account),
    accept: "application/json",
  };

  let body: string | undefined;
  if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await ctx.fetch(url, {
    method,
    signal: ctx.signal,
    headers,
    ...(body !== undefined ? { body } : {}),
  });

  if (response.status === 401) {
    throw new ProviderError({ reason: "unauthorized", status: 401 });
  }
  if (response.status === 403) {
    throw new ProviderError({ reason: "forbidden", status: 403 });
  }
  if (response.status === 429) {
    throw new ProviderError({ reason: "rate_limited", status: 429 });
  }

  const text = await response.text();
  let parsed: JsonValue = null;
  if (text.trim() !== "") {
    try {
      parsed = JSON.parse(text) as JsonValue;
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    const detail =
      typeof parsed === "string"
        ? parsed
        : parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? String(
              (parsed as Record<string, unknown>).message ??
                (parsed as Record<string, unknown>).error ??
                (parsed as Record<string, unknown>).errorMsg ??
                (parsed as Record<string, unknown>).error_msg ??
                JSON.stringify(parsed),
            )
          : `HTTP ${response.status}`;
    throw new Error(`Beam API ${method} ${url} failed (${response.status}): ${detail}`);
  }

  if (
    options?.checkGatewayOk &&
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    (parsed as Record<string, unknown>).ok === false
  ) {
    const obj = parsed as Record<string, unknown>;
    const detail = String(
      obj.errorMsg ?? obj.error_msg ?? obj.error ?? obj.message ?? "Gateway returned ok: false",
    );
    throw new Error(`Beam Gateway error on ${method} ${url}: ${detail}`);
  }

  return parsed;
}

export async function resolveWorkspaceId(
  ctx: FetchCtx,
  account: BeamAccount,
): Promise<string> {
  const cached = workspaceIdCache.get(account.id);
  if (cached) return cached;

  const data = await beamFetchJson(ctx, account, `${BEAM_WORKSPACE_API_BASE}/workspace/current`);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Unable to resolve Beam workspace ID from /api/v1/workspace/current.");
  }
  const obj = data as Record<string, unknown>;
  const id = String(obj.external_id ?? obj.id ?? obj.workspace_id ?? "").trim();
  if (!id) {
    throw new Error("Beam /api/v1/workspace/current did not include an external_id.");
  }
  workspaceIdCache.set(account.id, id);
  return id;
}

export async function workspaceRequest(
  ctx: FetchCtx,
  account: BeamAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  assertNoApiTokenPath(path);
  const ws = await resolveWorkspaceId(ctx, account);
  const resolved = path.replaceAll("{ws}", encodeURIComponent(ws));
  const clean = resolved.startsWith("/") ? resolved : `/${resolved}`;
  return beamFetchJson(ctx, account, `${BEAM_WORKSPACE_API_BASE}${clean}`, { method, body });
}

export async function vmRequest(
  ctx: FetchCtx,
  account: BeamAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  subpath = "",
  body?: unknown,
): Promise<JsonValue> {
  const ws = await resolveWorkspaceId(ctx, account);
  const url = `${BEAM_WORKSPACE_API_BASE}/vm/${encodeURIComponent(ws)}${subpath}`;
  return beamFetchJson(ctx, account, url, { method, body });
}

export async function gatewayRequest(
  ctx: FetchCtx,
  account: BeamAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  checkGatewayOk = true,
): Promise<JsonValue> {
  assertNoApiTokenPath(path);
  const clean = path.startsWith("/") ? path : `/${path}`;
  return beamFetchJson(ctx, account, `${BEAM_GATEWAY_API_BASE}${clean}`, {
    method,
    body,
    checkGatewayOk,
  });
}

export async function tasksV2Request(
  ctx: FetchCtx,
  account: BeamAccount,
  method: "GET" | "DELETE",
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return beamFetchJson(ctx, account, `${BEAM_TASKS_V2_BASE}${clean}`, { method, body });
}

export async function inferenceRequest(
  ctx: FetchCtx,
  account: BeamAccount,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return beamFetchJson(ctx, account, `${BEAM_INFERENCE_BASE}${clean}`, { method, body });
}
