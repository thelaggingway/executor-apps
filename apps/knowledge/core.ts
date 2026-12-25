/**
 * Pure Knowledge app logic (no Executor framework imports) so it can be
 * typechecked and exercised by mock tests without any dependency install.
 */

export const KNOWLEDGE_API_PATH = "/x/knowledge/v1";
export const DEFAULT_BASE_URL = "https://knowledge.example.com";

export const DOMAINS = [
  "Projects",
  "Infrastructure",
  "Decisions",
  "Playbooks",
  "Research",
  "WyrdWerk",
] as const;
export type KnowledgeDomain = (typeof DOMAINS)[number];

export const LIMITS = {
  title: 120,
  project: 72,
  source: 400,
  body: 6000,
  reason: 300,
  searchQuery: 220,
  listLimitMax: 50,
  listLimitDefault: 25,
  listOffsetDefault: 0,
} as const;

/** Dedicated Knowledge bearer key: knw_<16 lowercase hex>_<43 base64url>. */
export const KNOWLEDGE_KEY_PATTERN = /^knw_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/;
export const UUID_V7_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class KnowledgeError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  constructor(code: string, status?: number) {
    super(status === undefined ? code : `${code} (HTTP ${status})`);
    this.name = "KnowledgeError";
    this.code = code;
    this.status = status;
  }
}

function charLength(value: string): number {
  return value.length;
}

export function isValidKnowledgeKey(value: unknown): value is string {
  return typeof value === "string" && KNOWLEDGE_KEY_PATTERN.test(value);
}

export function assertKnowledgeKey(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!isValidKnowledgeKey(trimmed)) {
    // Never echo the supplied value: it may be a malformed secret.
    throw new KnowledgeError("invalid_api_key", 400);
  }
  return trimmed;
}

export function redactSecret(text: string, secret?: string): string {
  let out = text.replace(/knw_[A-Za-z0-9_-]+/g, "knw_[redacted]");
  if (secret && secret.length > 0) out = out.split(secret).join("[redacted]");
  return out;
}

/**
 * Accept only an HTTPS origin (optionally already ending in /x/knowledge/v1).
 * Refuses userinfo, query strings, fragments, non-HTTPS schemes, and any path
 * override (e.g. /other, //evil.example, /x/roam-api/v1).
 */
export function normalizeKnowledgeBaseUrl(rawUrl: string | undefined): string {
  const raw = (rawUrl ?? DEFAULT_BASE_URL).trim();
  if (raw === "" || /[\s\u0000-\u001f]/.test(raw)) {
    throw new KnowledgeError("invalid_base_url", 400);
  }
  if (raw.includes("?") || raw.includes("#") || raw.includes("\\")) {
    throw new KnowledgeError("invalid_base_url", 400);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new KnowledgeError("invalid_base_url", 400);
  }
  if (url.protocol !== "https:") throw new KnowledgeError("invalid_base_url", 400);
  if (url.username !== "" || url.password !== "" || raw.includes("@")) {
    throw new KnowledgeError("invalid_base_url", 400);
  }
  if (url.search !== "" || url.hash !== "") throw new KnowledgeError("invalid_base_url", 400);
  if (url.port !== "" && url.port !== "443") throw new KnowledgeError("invalid_base_url", 400);
  const path = url.pathname.replace(/\/+$/, "");
  if (path !== "" && path !== KNOWLEDGE_API_PATH) {
    // Any path other than the dedicated API prefix is a path override attempt.
    throw new KnowledgeError("invalid_base_url", 400);
  }
  return `${url.origin}${KNOWLEDGE_API_PATH}`;
}

export type QueryValue = string | number | boolean | undefined;

export interface KnowledgeTarget {
  readonly baseUrl: string;
  readonly apiKey: string;
}

/**
 * Build a URL under the fixed Knowledge API base. The path must be a single
 * relative API path; anything resembling an absolute URL, dot-segment, query,
 * fragment, or userinfo is refused. Query parameters are encoded separately.
 */
export function buildKnowledgeUrl(
  baseUrl: string,
  path: string,
  params?: Record<string, QueryValue>,
): string {
  const base = normalizeKnowledgeBaseUrl(baseUrl);
  if (!path.startsWith("/") || path.startsWith("//") || /[?#@\\]/.test(path)) {
    throw new KnowledgeError("invalid_path", 400);
  }
  for (const segment of path.split("/")) {
    if (segment === "." || segment === ".." || segment.includes("%2e") || segment.includes("%2f")) {
      throw new KnowledgeError("invalid_path", 400);
    }
  }
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined) sp.set(key, String(value));
  }
  const qs = sp.toString();
  const result = `${base}${path}${qs ? `?${qs}` : ""}`;
  const finalUrl = new URL(result);
  const baseUrl_ = new URL(base);
  if (finalUrl.origin !== baseUrl_.origin || finalUrl.username !== "" || finalUrl.password !== "") {
    throw new KnowledgeError("invalid_path", 400);
  }
  if (!finalUrl.pathname.startsWith(`${KNOWLEDGE_API_PATH}/`) && finalUrl.pathname !== `${KNOWLEDGE_API_PATH}${path}`) {
    throw new KnowledgeError("invalid_path", 400);
  }
  return result;
}

export function knowledgeHeaders(apiKey: string, hasBody: boolean): Record<string, string> {
  const key = assertKnowledgeKey(apiKey);
  return {
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
    ...(hasBody ? { "content-type": "application/json" } : {}),
  };
}

export function isUuidV7(value: unknown): value is string {
  return typeof value === "string" && UUID_V7_PATTERN.test(value);
}

export function assertDocumentId(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!isUuidV7(trimmed)) throw new KnowledgeError("invalid_document_id", 400);
  return trimmed;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Generate a lowercase RFC 9562 UUIDv7 (used for client-side ids / mocks). */
export function uuidv7(now: number = Date.now()): string {
  if (!Number.isSafeInteger(now) || now < 0) throw new KnowledgeError("invalid_timestamp", 400);
  const ms = Math.floor(now);
  const ts = new Uint8Array(6);
  let remaining = ms;
  for (let i = 5; i >= 0; i--) {
    ts[i] = remaining % 256;
    remaining = Math.floor(remaining / 256);
  }
  const rand = randomBytes(10);
  const bytes = new Uint8Array(16);
  bytes.set(ts, 0);
  bytes.set(rand, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122/9562 variant
  const h = hex(bytes);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface DocumentContent {
  readonly domain: KnowledgeDomain;
  readonly project: string;
  readonly title: string;
  readonly body: string;
  readonly source: string;
}

export interface DocumentPatch extends DocumentContent {
  readonly version: number;
}

export interface DeletionRequestInput {
  readonly version: number;
  readonly reason: string;
}

export interface ListDocumentsQuery {
  readonly project?: string;
  readonly offset: number;
  readonly limit: number;
}

export interface SearchInput {
  readonly query: string;
  readonly project?: string;
  readonly semantic?: boolean;
}

function requireString(value: unknown, field: string, max: number | null): string {
  if (typeof value !== "string") throw new KnowledgeError(`invalid_${field}`, 400);
  if (value.trim() === "") throw new KnowledgeError(`invalid_${field}`, 400);
  if (max !== null && charLength(value) > max) throw new KnowledgeError(`${field}_too_long`, 400);
  return value;
}

export function assertDomain(value: unknown): KnowledgeDomain {
  if (typeof value !== "string" || !(DOMAINS as readonly string[]).includes(value)) {
    throw new KnowledgeError("invalid_domain", 400);
  }
  return value as KnowledgeDomain;
}

export function validateDocumentContent(input: unknown): DocumentContent {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new KnowledgeError("invalid_document", 400);
  }
  const raw = input as Record<string, unknown>;
  return {
    domain: assertDomain(raw.domain),
    project: requireString(raw.project, "project", LIMITS.project),
    title: requireString(raw.title, "title", LIMITS.title),
    body: requireString(raw.body, "body", LIMITS.body),
    source: requireString(raw.source, "source", LIMITS.source),
  };
}

function requireVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new KnowledgeError("invalid_version", 400);
  }
  return value;
}

export function validateDocumentPatch(input: unknown): DocumentPatch {
  const content = validateDocumentContent(input);
  const raw = input as Record<string, unknown>;
  return { ...content, version: requireVersion(raw.version) };
}

export function validateDeletionRequest(input: unknown): DeletionRequestInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new KnowledgeError("invalid_deletion_request", 400);
  }
  const raw = input as Record<string, unknown>;
  return {
    version: requireVersion(raw.version),
    reason: requireString(raw.reason, "reason", LIMITS.reason),
  };
}

export function validateListQuery(input: { project?: unknown; offset?: unknown; limit?: unknown }): ListDocumentsQuery {
  let project: string | undefined;
  if (input.project !== undefined) {
    project = requireString(input.project, "project", LIMITS.project);
  }
  let offset: number = LIMITS.listOffsetDefault;
  if (input.offset !== undefined) {
    if (typeof input.offset !== "number" || !Number.isInteger(input.offset) || input.offset < 0) {
      throw new KnowledgeError("invalid_offset", 400);
    }
    offset = input.offset;
  }
  let limit: number = LIMITS.listLimitDefault;
  if (input.limit !== undefined) {
    if (
      typeof input.limit !== "number" ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > LIMITS.listLimitMax
    ) {
      throw new KnowledgeError("invalid_limit", 400);
    }
    limit = input.limit;
  }
  return { ...(project !== undefined ? { project } : {}), offset, limit };
}

export function validateSearch(input: unknown): SearchInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new KnowledgeError("invalid_search", 400);
  }
  const raw = input as Record<string, unknown>;
  const query = requireString(raw.query, "query", LIMITS.searchQuery);
  let project: string | undefined;
  if (raw.project !== undefined) project = requireString(raw.project, "project", LIMITS.project);
  if (raw.semantic !== undefined && typeof raw.semantic !== "boolean") {
    throw new KnowledgeError("invalid_semantic", 400);
  }
  return {
    query,
    ...(project !== undefined ? { project } : {}),
    ...(raw.semantic !== undefined ? { semantic: raw.semantic } : {}),
  };
}
export type KnowledgeEnvelope<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message?: string } };

function sanitizeCode(code: unknown): string {
  if (typeof code === "string" && /^[a-z0-9_.-]{1,64}$/i.test(code)) return code;
  return "upstream_error";
}

/** Validate the Knowledge API envelope and return its data or throw coded errors. */
export function parseKnowledgeEnvelope<T = unknown>(text: string, status: number): T {
  let parsed: unknown;
  try {
    parsed = text.trim() === "" ? undefined : JSON.parse(text);
  } catch {
    throw new KnowledgeError(status >= 400 ? statusCode(status) : "invalid_response", status);
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const envelope = parsed as Record<string, unknown>;
    if (envelope.ok === true && "data" in envelope) {
      if (status >= 200 && status < 300) return envelope.data as T;
      throw new KnowledgeError(statusCode(status), status);
    }
    if (envelope.ok === false && envelope.error && typeof envelope.error === "object") {
      const code = sanitizeCode((envelope.error as Record<string, unknown>).code);
      throw new KnowledgeError(code, status);
    }
  }
  throw new KnowledgeError(status >= 400 ? statusCode(status) : "invalid_response", status);
}

export function statusCode(status: number): string {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "unavailable";
  return `http_${status}`;
}

export function okEnvelope<T>(data: T): { ok: true; data: T } {
  return { ok: true, data };
}

export function errorEnvelope(code: string): { ok: false; error: { code: string } } {
  return { ok: false, error: { code: sanitizeCode(code) } };
}

export interface KnowledgeFetchCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

/**
 * Perform one authenticated Knowledge API request against the fixed base.
 * Never follows redirects, never includes the secret in errors or returned data,
 * and unwraps the { ok, data | error } envelope.
 */
export async function knowledgeFetch(
  ctx: KnowledgeFetchCtx,
  target: KnowledgeTarget,
  method: "GET" | "POST" | "PATCH",
  path: string,
  options?: {
    readonly params?: Record<string, QueryValue>;
    readonly body?: unknown;
  },
): Promise<unknown> {
  const url = buildKnowledgeUrl(target.baseUrl, path, options?.params);
  const headers = knowledgeHeaders(target.apiKey, options?.body !== undefined);
  let response: Response;
  try {
    response = await ctx.fetch(url, {
      method,
      signal: ctx.signal,
      redirect: "manual",
      headers,
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new KnowledgeError("unavailable");
  }
  if (response.status >= 300 && response.status < 400) {
    throw new KnowledgeError("redirect_refused", response.status);
  }
  if (response.status === 401) throw new KnowledgeError("unauthorized", 401);
  if (response.status === 403) throw new KnowledgeError("forbidden", 403);
  if (response.status === 429) throw new KnowledgeError("rate_limited", 429);
  if (response.status >= 500) throw new KnowledgeError("unavailable", response.status);
  const text = await response.text().catch(() => "");
  return parseKnowledgeEnvelope(redactSecret(text, target.apiKey), response.status);
}

export interface KnowledgeRoutes {
  capabilities(): Promise<unknown>;
  collections(): Promise<unknown>;
  listDocuments(input: unknown): Promise<unknown>;
  getDocument(documentId: unknown): Promise<unknown>;
  documentHistory(documentId: unknown): Promise<unknown>;
  search(input: unknown): Promise<unknown>;
  createDocument(input: unknown): Promise<unknown>;
  updateDocument(documentId: unknown, input: unknown): Promise<unknown>;
  requestDeletion(documentId: unknown, input: unknown): Promise<unknown>;
}

/** Build the complete set of Knowledge operations over any fetch implementation. */
export function createKnowledgeClient(ctx: KnowledgeFetchCtx, target: KnowledgeTarget): KnowledgeRoutes {
  return {
    capabilities: async () => knowledgeFetch(ctx, target, "GET", "/capabilities"),
    collections: async () => knowledgeFetch(ctx, target, "GET", "/collections"),
    listDocuments: async (input) => {
      const raw = (input ?? {}) as { project?: unknown; offset?: unknown; limit?: unknown };
      const q = validateListQuery(raw);
      return knowledgeFetch(ctx, target, "GET", "/documents", {
        params: { project: q.project, offset: q.offset, limit: q.limit },
      });
    },
    getDocument: async (documentId) =>
      knowledgeFetch(ctx, target, "GET", `/documents/${assertDocumentId(documentId)}`),
    documentHistory: async (documentId) =>
      knowledgeFetch(ctx, target, "GET", `/documents/${assertDocumentId(documentId)}/history`),
    search: async (input) => knowledgeFetch(ctx, target, "POST", "/search", { body: validateSearch(input) }),
    createDocument: async (input) =>
      knowledgeFetch(ctx, target, "POST", "/documents", { body: validateDocumentContent(input) }),
    updateDocument: async (documentId, input) =>
      knowledgeFetch(ctx, target, "PATCH", `/documents/${assertDocumentId(documentId)}`, {
        body: validateDocumentPatch(input),
      }),
    requestDeletion: async (documentId, input) =>
      knowledgeFetch(ctx, target, "POST", `/documents/${assertDocumentId(documentId)}/deletion-requests`, {
        body: validateDeletionRequest(input),
      }),
  };
}
