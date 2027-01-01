import { ProviderError, type JsonValue } from "apps";
import {
  DEFAULT_MAX_CONCURRENT,
  INSTABOX_API_ORIGIN,
  accountSnapshotRef,
  type BloodrunnerAccount,
} from "./provider.js";

export const RUNNER_CONTRACT_VERSION = "2.1.0";
export const MANAGED_APP_TAG = "bloodrunner";
export const DEFAULT_TTL_SECONDS = 600;
export const MIN_TTL_SECONDS = 120;
export const MAX_TTL_SECONDS = 1800;
export const MAX_INLINE_FILE_BYTES = 1_500_000;

export function assertPublicHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Blocked URL protocol "${parsed.protocol}" in "${rawUrl}": only http:// and https:// are allowed.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".ts.net") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  ) {
    throw new Error(
      `Blocked private/loopback/tailnet host "${host}" on public tool. For local mock previews, use session.start + session.exec inside the isolated VM.`,
    );
  }
  return parsed.toString();
}

export function assertSafeVmPath(rawPath: string, allowedPrefixes: readonly string[] = ["/tmp/", "/insta_volume/"]): string {
  const normalized = rawPath.replace(/\\/g, "/").trim();
  if (!normalized || normalized.includes("\0") || normalized.split("/").includes("..")) {
    throw new Error(`Unsafe VM file path: "${rawPath}".`);
  }
  if (!allowedPrefixes.some((p) => normalized.startsWith(p))) {
    throw new Error(`Blocked VM path "${rawPath}": must be inside ${allowedPrefixes.join(" or ")}.`);
  }
  return normalized;
}

export interface FetchCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

export interface SnapshotInfo {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly sizeLocked?: boolean;
  readonly defaultSpec?: {
    readonly vcpus?: number;
    readonly memMiB?: number;
    readonly rootDiskGiB?: number;
    readonly persistentDiskGiB?: number;
  };
  readonly createdAt?: string;
}

export interface MachineInfo {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly vcpus?: number;
  readonly memMiB?: number;
  readonly vault?: boolean;
  readonly createdAt?: string;
  readonly readyAt?: string | null;
  readonly deleteAt?: string | null;
  readonly metadata?: Record<string, string>;
  readonly runtime?: {
    readonly ready?: boolean;
    readonly hostUnreachable?: boolean;
  };
}

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly invalidUtf8?: boolean;
  readonly oomKilled?: boolean;
  readonly signal?: string;
}

function encodeSeg(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "." || trimmed === ".." || trimmed.includes("/")) {
    throw new Error(`Invalid ${field}: must be a single non-empty identifier.`);
  }
  return encodeURIComponent(trimmed);
}

function clampTtl(seconds?: number): number {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return DEFAULT_TTL_SECONDS;
  return Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.floor(seconds)));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("Aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function extractApiError(status: number, bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return `InstaBox API error (${status}).`;
  try {
    const parsed = JSON.parse(trimmed) as {
      readonly message?: string;
      readonly error?: string | { readonly message?: string; readonly code?: string };
    };
    const msg =
      (typeof parsed.message === "string" && parsed.message) ||
      (typeof parsed.error === "string" && parsed.error) ||
      (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string"
        ? parsed.error.message
        : "");
    if (msg) return `InstaBox API error (${status}): ${msg.slice(0, 500)}`;
  } catch {
    // Fall through to raw body slice.
  }
  return `InstaBox API error (${status}): ${trimmed.slice(0, 500)}`;
}

async function apiJson<T>(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  method: "GET" | "POST" | "DELETE" | "PATCH",
  path: string,
  options?: {
    readonly body?: unknown;
    readonly idempotent?: boolean;
    readonly allow404?: boolean;
    readonly headers?: Record<string, string>;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    ...account.headers(),
    accept: "application/json",
    ...(options?.headers ?? {}),
  };
  if (options?.idempotent) {
    headers["idempotency-key"] = crypto.randomUUID();
  }
  let body: string | undefined;
  if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await ctx.fetch(`${INSTABOX_API_ORIGIN}${path}`, {
    method,
    signal: ctx.signal,
    headers,
    ...(body !== undefined ? { body } : {}),
  });

  if (options?.allow404 && response.status === 404) {
    return null as T;
  }
  if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
  if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
  if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`[${method} ${path}] ${extractApiError(response.status, text)}`);
  }
  if (text.trim() === "") return { ok: true } as T;
  return JSON.parse(text) as T;
}

export async function listSnapshots(ctx: FetchCtx, account: BloodrunnerAccount): Promise<SnapshotInfo[]> {
  const raw = await apiJson<SnapshotInfo[] | { snapshots?: SnapshotInfo[] }>(ctx, account, "GET", "/v1/snapshots");
  return Array.isArray(raw) ? raw : (raw?.snapshots ?? []);
}

export async function resolveSnapshot(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  override?: string,
): Promise<SnapshotInfo> {
  const target = (override ?? accountSnapshotRef(account)).trim();
  const snapshots = await listSnapshots(ctx, account);
  const match = snapshots.find((s) => s.id === target || s.name === target);
  if (!match) {
    const names = snapshots.map((s) => s.name).filter(Boolean).join(", ") || "(none)";
    throw new Error(`Bloodrunner snapshot "${target}" not found in workspace. Available snapshots: ${names}`);
  }
  if (match.status && match.status !== "ready") {
    throw new Error(`Bloodrunner snapshot "${match.name}" (${match.id}) is not ready (status: ${match.status}).`);
  }
  return match;
}

export async function listManagedMachines(ctx: FetchCtx, account: BloodrunnerAccount): Promise<MachineInfo[]> {
  const raw = await apiJson<MachineInfo[] | { machines?: MachineInfo[] }>(ctx, account, "GET", "/v1/machines");
  const all = Array.isArray(raw) ? raw : (raw?.machines ?? []);
  return all.filter((m) => m.metadata?.app === MANAGED_APP_TAG);
}

export async function getManagedMachine(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  machineId: string,
): Promise<MachineInfo> {
  const m = await apiJson<MachineInfo>(ctx, account, "GET", `/v1/machines/${encodeSeg(machineId, "machineId")}`);
  if (m.metadata?.app !== MANAGED_APP_TAG) {
    throw new Error(
      `Refused: machine "${m.name ?? machineId}" is not managed by Bloodrunner (missing metadata.app="${MANAGED_APP_TAG}").`,
    );
  }
  return m;
}

export interface CreateEphemeralOptions {
  readonly mode: string;
  readonly snapshot?: string;
  readonly deleteAfterSeconds?: number;
  readonly label?: string;
  readonly maxConcurrent?: number;
  readonly readyTimeoutMs?: number;
}

export async function createEphemeralMachine(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  options: CreateEphemeralOptions,
): Promise<{ readonly machine: MachineInfo; readonly snapshot: SnapshotInfo; readonly bootMs: number }> {
  const t0 = Date.now();
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;

  const [snapshot, existing] = await Promise.all([
    resolveSnapshot(ctx, account, options.snapshot),
    listManagedMachines(ctx, account),
  ]);

  const active = existing.filter((m) => m.state !== "deleted" && m.state !== "deleting");
  if (active.length >= maxConcurrent) {
    throw new Error(
      `Bloodrunner concurrency limit reached (${active.length}/${maxConcurrent} active VMs). Run bloodrunner.cleanup or wait for running jobs to finish.`,
    );
  }

  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const safeMode = options.mode.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 12) || "job";
  const name = `br-${safeMode}-${suffix}`;
  const ttl = clampTtl(options.deleteAfterSeconds);

  const metadata: Record<string, string> = {
    app: MANAGED_APP_TAG,
    mode: options.mode,
    createdBy: "executor-bloodrunner",
  };
  if (options.label) {
    metadata.label = options.label.slice(0, 120);
  }

  const op = await apiJson<{
    readonly id?: string;
    readonly operationId?: string;
    readonly machineId?: string;
    readonly status?: string;
    readonly error?: string | { readonly message?: string };
  }>(ctx, account, "POST", "/v1/machines", {
    idempotent: true,
    body: {
      name,
      snapshotId: snapshot.id,
      vault: false,
      secrets: [],
      envSecrets: [],
      deleteAfterSeconds: ttl,
      autoSuspendAfterSeconds: 300,
      failFast: true,
      metadata,
    },
  });

  const machineId = op.machineId;
  const opId = op.id ?? op.operationId;
  if (!machineId) {
    throw new Error(`InstaBox create did not return a machineId (response: ${JSON.stringify(op).slice(0, 300)}).`);
  }

  const deadline = Date.now() + (options.readyTimeoutMs ?? 90_000);
  try {
    let machineFromOp: MachineInfo | null = null;
    if (opId) {
      while (Date.now() < deadline) {
        const cur = await apiJson<{
          readonly state?: string;
          readonly status?: string;
          readonly machine?: MachineInfo;
          readonly error?: string | { readonly message?: string };
        }>(ctx, account, "GET", `/v1/operations/${encodeSeg(opId, "operationId")}?wait=20s`);
        const opState = cur.state ?? cur.status;
        if (opState === "succeeded") {
          if (cur.machine) machineFromOp = cur.machine;
          break;
        }
        if (opState === "failed" || opState === "cancelled") {
          const reason =
            typeof cur.error === "string"
              ? cur.error
              : (cur.error?.message ?? `operation ${opState}`);
          throw new Error(`Bloodrunner VM creation failed: ${reason}`);
        }
        await sleep(500, ctx.signal);
      }
    }

    let machine: MachineInfo | null =
      machineFromOp && machineFromOp.state === "running" && machineFromOp.runtime?.ready
        ? machineFromOp
        : null;
    while (!machine && Date.now() < deadline) {
      const m = await apiJson<MachineInfo>(ctx, account, "GET", `/v1/machines/${encodeSeg(machineId, "machineId")}`);
      if (m.state === "running" && m.runtime?.ready) {
        machine = m;
        break;
      }
      if (m.state === "failed" || m.state === "deleted") {
        throw new Error(`Bloodrunner VM entered unexpected state: ${m.state}`);
      }
      await sleep(1000, ctx.signal);
    }

    if (!machine) {
      throw new Error(`Timed out waiting for Bloodrunner VM "${name}" (${machineId}) to become ready.`);
    }

    return { machine, snapshot, bootMs: Date.now() - t0 };
  } catch (err) {
    // Best-effort immediate cleanup on create/readiness failure; deleteAfterSeconds is the backstop.
    await deleteManagedMachine(ctx, account, machineId, { skipTagCheck: true }).catch(() => undefined);
    throw err;
  }
}

export async function execInMachine(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  machineId: string,
  params: {
    readonly argv?: readonly string[];
    readonly cmd?: string;
    readonly stdin?: string;
    readonly cwd?: string;
    readonly timeoutSeconds?: number;
  },
): Promise<ExecResult> {
  const timeoutSeconds = Math.max(5, Math.min(600, Math.floor(params.timeoutSeconds ?? 180)));
  const body: Record<string, unknown> = { timeoutSeconds };
  if (params.argv && params.argv.length > 0) body.argv = [...params.argv];
  else if (params.cmd) body.cmd = params.cmd;
  else throw new Error("execInMachine requires either argv or cmd.");
  if (params.stdin !== undefined) body.stdin = params.stdin;
  if (params.cwd) body.cwd = params.cwd;

  return apiJson<ExecResult>(ctx, account, "POST", `/v1/machines/${encodeSeg(machineId, "machineId")}/exec`, {
    body,
  });
}

export async function writeMachineFile(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  machineId: string,
  remotePath: string,
  content: string | Uint8Array,
): Promise<{ readonly ok: true; readonly path: string; readonly bytes: number }> {
  const qs = new URLSearchParams({ path: remotePath, parents: "true" });
  const raw = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const body = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  const response = await ctx.fetch(
    `${INSTABOX_API_ORIGIN}/v1/machines/${encodeSeg(machineId, "machineId")}/files?${qs.toString()}`,
    {
      method: "PUT",
      signal: ctx.signal,
      headers: {
        ...account.headers(),
        "content-type": "application/octet-stream",
      },
      body,
    },
  );
  if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
  if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
  if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
  if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
  if (!response.ok) {
    throw new Error(extractApiError(response.status, await response.text()));
  }
  return { ok: true, path: remotePath, bytes: raw.byteLength };
}

export async function downloadMachineFileBase64(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  machineId: string,
  remotePath: string,
  maxBytes = MAX_INLINE_FILE_BYTES,
): Promise<{ readonly path: string; readonly bytes: number; readonly base64: string; readonly truncated?: boolean }> {
  const qs = new URLSearchParams({ path: remotePath });
  const response = await ctx.fetch(
    `${INSTABOX_API_ORIGIN}/v1/machines/${encodeSeg(machineId, "machineId")}/files/content?${qs.toString()}`,
    {
      method: "GET",
      signal: ctx.signal,
      headers: {
        ...account.headers(),
      },
    },
  );
  if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
  if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
  if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
  if (!response.ok) {
    throw new Error(extractApiError(response.status, await response.text()));
  }
  const buf = new Uint8Array(await response.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new Error(
      `Artifact "${remotePath}" is ${buf.byteLength} bytes, exceeding the inline limit of ${maxBytes} bytes. Use saveToVolumeDir or session.start + session.readFile to handle large artifacts.`,
    );
  }
  return {
    path: remotePath,
    bytes: buf.byteLength,
    base64: bytesToBase64(buf),
  };
}

export async function deleteManagedMachine(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  machineId: string,
  options?: { readonly skipTagCheck?: boolean },
): Promise<{ readonly deleted: boolean; readonly machineId: string }> {
  if (!options?.skipTagCheck) {
    const m = await apiJson<MachineInfo | null>(
      ctx,
      account,
      "GET",
      `/v1/machines/${encodeSeg(machineId, "machineId")}`,
      { allow404: true },
    );
    if (!m) return { deleted: true, machineId };
    if (m.metadata?.app !== MANAGED_APP_TAG) {
      throw new Error(
        `Refused to delete "${m.name ?? machineId}": not a Bloodrunner VM (missing metadata.app="${MANAGED_APP_TAG}").`,
      );
    }
  }
  await apiJson(ctx, account, "DELETE", `/v1/machines/${encodeSeg(machineId, "machineId")}`, {
    allow404: true,
    idempotent: true,
    headers: { "X-Confirm-Delete": machineId },
  });
  return { deleted: true, machineId };
}

export async function syncVolumeDir(
  ctx: FetchCtx,
  account: BloodrunnerAccount,
  machineId: string,
  srcDir: string,
  volumeSubdir: string,
): Promise<{ readonly volumePath: string; readonly synced: boolean; readonly error?: string }> {
  const cleanSub = volumeSubdir.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9._/-]+/g, "_");
  if (!cleanSub || cleanSub.includes("..")) {
    throw new Error(`Invalid saveToVolumeDir: "${volumeSubdir}".`);
  }
  const dest = `/insta_volume/${cleanSub}`;
  const res = await execInMachine(ctx, account, machineId, {
    argv: [
      "bash",
      "-lc",
      `set -euo pipefail; mkdir -p "$2"; cp -a "$1"/. "$2"/; sync /insta_volume`,
      "_",
      srcDir,
      dest,
    ],
    timeoutSeconds: 60,
  });
  if (res.exitCode !== 0) {
    return { volumePath: dest, synced: false, error: (res.stderr || res.stdout || "sync failed").slice(0, 400) };
  }
  return { volumePath: dest, synced: true };
}

export function parseRunnerJson(execRes: ExecResult, contextLabel: string): JsonValue {
  if (execRes.timedOut) {
    throw new Error(`Bloodrunner ${contextLabel} timed out after command limit.`);
  }
  if (execRes.truncated) {
    throw new Error(
      `Bloodrunner ${contextLabel} output exceeded the 1 MiB exec transport cap and was truncated. Reduce batch size or maxChars, or use saveToVolumeDir.`,
    );
  }
  const stdout = execRes.stdout.trim();
  if (execRes.exitCode !== 0) {
    throw new Error(
      `Bloodrunner ${contextLabel} failed (exit ${execRes.exitCode}): ${(execRes.stderr || stdout).slice(0, 800)}`,
    );
  }
  if (!stdout) {
    throw new Error(`Bloodrunner ${contextLabel} returned empty output.`);
  }
  try {
    return JSON.parse(stdout) as JsonValue;
  } catch {
    throw new Error(`Bloodrunner ${contextLabel} returned non-JSON output: ${stdout.slice(0, 500)}`);
  }
}
