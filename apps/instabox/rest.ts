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
  type AccountOf,
  type JsonValue,
} from "apps";
import type { instabox } from "./provider.js";

const API_ORIGIN = "https://api.instabox.sh";

type InstaBoxAccount = AccountOf<typeof instabox>;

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

async function restRequest(
  ctx: FetchCtx,
  account: InstaBoxAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options?: {
    readonly body?: unknown;
    readonly idempotent?: boolean;
  },
): Promise<JsonValue> {
  const headers: Record<string, string> = {
    ...account.headers(),
    accept: "application/json",
  };

  if (options?.idempotent) {
    headers["idempotency-key"] = crypto.randomUUID();
  }

  let body: string | undefined;
  if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await ctx.fetch(`${API_ORIGIN}${path}`, {
    method,
    signal: ctx.signal,
    headers,
    ...(body !== undefined ? { body } : {}),
  });

  if (response.status === 401) {
    throw new ProviderError({ reason: "unauthorized", status: 401 });
  }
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
        const parsed = JSON.parse(detail) as {
          readonly error?: string | { readonly message?: string; readonly code?: string };
          readonly message?: string;
        };
        if (typeof parsed.message === "string" && parsed.message !== "") {
          detail = parsed.message;
        } else if (typeof parsed.error === "string" && parsed.error !== "") {
          detail = parsed.error;
        } else if (
          parsed.error &&
          typeof parsed.error === "object" &&
          typeof parsed.error.message === "string"
        ) {
          detail = parsed.error.message;
        }
      } catch {
        // Keep raw text snippet.
      }
    }
    throw new Error(
      detail !== ""
        ? `InstaBox API error (${response.status}): ${detail.slice(0, 500)}`
        : `InstaBox API error (${response.status}).`,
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

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function createRestRouter(account: InstaBoxAccount) {
  const machines = router(
    {
      create: mutation(
        {
          description:
            "Create a sandbox via REST v1 with full options not exposed by MCP (networkPolicy, secrets, identities, env, deleteAfterSeconds, maxRunMinutes, queue, gpu, templateVersion, failFast, appTemplateId, vault).",
          input: object({
            name: string({
              description: "1-63 lowercase letters, digits or '-', starting with a letter or digit. Omit for a random name.",
            }).optional(),
            templateId: string({
              description: 'Template ID (or "id@version"), e.g. "agent-browser", "universal", "gpu", "windows".',
            }).optional(),
            templateVersion: string({ description: "Optional template version." }).optional(),
            snapshotId: string({ description: "Snapshot ID (sn_...) to create from instead of a template." }).optional(),
            orgId: string({ description: "Target organization ID (optional; defaults to the API key's org)." }).optional(),
            vcpus: number({ description: "vCPUs (with memMiB; one of the org's allowedSpecs)." }).optional(),
            memMiB: number({ description: "Memory in MiB (with vcpus)." }).optional(),
            persistentDiskGiB: number({ description: "Persistent /data disk size in GiB." }).optional(),
            rootDiskGiB: number({ description: "Root disk size in GiB (admins only)." }).optional(),
            gpu: string({ description: 'GPU type or type:count (e.g. "l4" or "l4:2").' }).optional(),
            guestUser: string({ description: "Linux user name inside the sandbox." }).optional(),
            desiredState: string({ description: 'Desired initial state (default "running").' }).optional(),
            autoSuspendAfterSeconds: number({
              description: "Idle auto-suspend in seconds (paid: 300-1800 in whole minutes, or 0 for off).",
            }).optional(),
            maxRunMinutes: number({ description: "Max run cap in minutes (-1 for unlimited)." }).optional(),
            deleteAfterSeconds: number({
              description: "Automatically delete the sandbox this many seconds after creation (60-86400).",
            }).optional(),
            archiveSeconds: number({ description: "Stop the sandbox after this many seconds (0 for none)." }).optional(),
            metadata: record(string()).optional(),
            env: record(string()).optional(),
            networkPolicy: json().optional(),
            secrets: json().optional(),
            envSecrets: array(string({ description: "Direct env Secret name." })).optional(),
            directSecrets: array(json()).optional(),
            identities: array(string({ description: "Org machine identity names to attach." })).optional(),
            vault: boolean({ description: "False disables legacy Vault delivery." }).optional(),
            queue: json().optional(),
            failFast: boolean({ description: "Fail immediately with 503 no_capacity if no host has room." }).optional(),
            acceptMinimumLease: boolean({
              description: "Required for macOS templates: accepts the 24-hour minimum Mac lease.",
            }).optional(),
            appTemplateId: string({ description: "Optional app template ID from workspace.catalog_apps." }).optional(),
            appModel: string({ description: "Optional model for the selected app template." }).optional(),
            appServices: array(string({ description: "Optional extra service names for the app template." })).optional(),
          }),
        },
        async (ctx, fields) =>
          restRequest(ctx, account, "POST", "/v1/machines", {
            body: stripUndefined(fields),
            idempotent: true,
          }),
      ),

      patch: mutation(
        {
          description:
            "Rename, resize (vcpus, memMiB, rootDiskGiB, persistentDiskGiB), or update auto-suspend, deleteAfterSeconds, maxRunMinutes, vault, metadata, or networkPolicy on a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            name: string({ description: "New sandbox name." }).optional(),
            vcpus: number({ description: "vCPU count." }).optional(),
            memMiB: number({ description: "Memory in MiB." }).optional(),
            rootDiskGiB: number({ description: "Root disk size in GiB." }).optional(),
            persistentDiskGiB: number({ description: "Persistent /data disk size in GiB." }).optional(),
            autoSuspendAfterSeconds: number({ description: "Idle auto-suspend timeout in seconds (0 for off)." }).optional(),
            deleteAfterSeconds: number({
              description: "Move deleteAt to now + seconds (60-86400); 0 removes the deletion deadline.",
            }).optional(),
            maxRunMinutes: number({ description: "Maximum run duration in minutes (-1 for unlimited)." }).optional(),
            vault: boolean({ description: "False disables legacy Vault delivery." }).optional(),
            metadata: record(string()).optional(),
            networkPolicy: json().optional(),
            apply: string({
              description: 'Set to "restart" to stop, resize, and restart a running/paused sandbox in one operation.',
            }).optional(),
            cancelScheduled: boolean({ description: "Cancel scheduled stop/deletion (macOS lease minimum)." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "PATCH", `/v1/machines/${encodeSeg(id, "id")}`, {
            body: stripUndefined(fields),
            idempotent: true,
          }),
      ),

      start: mutation(
        {
          description: "Start a stopped or paused sandbox (optionally in rescue mode or with a GPU/Mac queue request).",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            vcpus: number({ description: "Override vCPUs on start." }).optional(),
            memMiB: number({ description: "Override memory in MiB on start." }).optional(),
            rescue: boolean({ description: "Boot into rescue mode (skip data-init.d hooks)." }).optional(),
            vault: boolean({ description: "False disables legacy Vault delivery on this start." }).optional(),
            queue: json().optional(),
            acceptMinimumLease: boolean({ description: "Accept 24-hour minimum lease for a macOS sandbox." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/start`, {
            body: stripUndefined(fields),
            idempotent: true,
          }),
      ),

      stop: mutation(
        {
          description:
            "Stop a running or paused sandbox (files on disk are kept; set discardMemory=true to stop a paused sandbox without resuming).",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            discardMemory: boolean({
              description: "Stop a paused sandbox without resuming it, discarding saved memory and running processes.",
            }).optional(),
            now: boolean({ description: "Force immediate stop (macOS inside minimum lease)." }).optional(),
            timeoutSeconds: number({ description: "Graceful shutdown timeout in seconds." }).optional(),
          }),
        },
        async (ctx, { id, discardMemory, now, timeoutSeconds }) => {
          const qs = buildQuery({ now });
          return restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/stop${qs}`, {
            body: stripUndefined({ discardMemory, now, timeoutSeconds }),
            idempotent: true,
          });
        },
      ),

      wake: mutation(
        {
          description: "Wake an idle-suspended sandbox before using it.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/wake`, {
            body: {},
            idempotent: true,
          }),
      ),

      fork: mutation(
        {
          description: "Fork a running or stopped sandbox on its host without creating a snapshot.",
          input: object({
            id: string({ minLength: 1, description: "Source sandbox ID or name." }),
            name: string({ description: "Name for the forked sandbox." }).optional(),
            vcpus: number({ description: "vCPU count for the fork." }).optional(),
            memMiB: number({ description: "Memory in MiB for the fork." }).optional(),
            autoSuspendAfterSeconds: number({ description: "Idle auto-suspend seconds." }).optional(),
            deleteAfterSeconds: number({ description: "Auto-delete after seconds (60-86400)." }).optional(),
            maxRunMinutes: number({ description: "Max run minutes." }).optional(),
            metadata: record(string()).optional(),
            networkPolicy: json().optional(),
            secrets: json().optional(),
            envSecrets: array(string()).optional(),
            directSecrets: array(json()).optional(),
            elsewhere: string({ description: 'Set to "allow" to permit placing the fork on another host if the source host is full.' }).optional(),
            acceptMinimumLease: boolean({ description: "Required to fork a macOS sandbox." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/fork`, {
            body: stripUndefined(fields),
            idempotent: true,
          }),
      ),

      restore: mutation(
        {
          description: "Restore a sandbox's disks in place from a snapshot (defaults to the snapshot it was created from).",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            snapshotId: string({ description: "Snapshot ID to restore from (optional; defaults to creation snapshot)." }).optional(),
            desiredState: string({ description: 'Optional desired state after restore ("running" or "stopped").' }).optional(),
            timeoutSeconds: number({ description: "Optional shutdown timeout in seconds." }).optional(),
            acceptMinimumLease: boolean({ description: "Required when booting a macOS sandbox whose lease ended." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/restore`, {
            body: stripUndefined(fields),
            idempotent: true,
          }),
      ),

      logs: query(
        {
          description: "Read a sandbox's console log and recent operations.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            tail: number({ description: "Number of trailing log lines." }).optional(),
            after: string({ description: "Cursor/timestamp to read logs after." }).optional(),
          }),
        },
        async (ctx, { id, tail, after }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/machines/${encodeSeg(id, "id")}/logs${buildQuery({ tail, after })}`,
          ),
      ),

      metrics: query(
        {
          description: "Read recent CPU, memory, network, and disk I/O metrics for a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            since: string({ description: 'Lookback window or ISO timestamp (e.g. "1h").' }).optional(),
          }),
        },
        async (ctx, { id, since }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/machines/${encodeSeg(id, "id")}/metrics${buildQuery({ since })}`,
          ),
      ),

      processes: query(
        {
          description: "List processes running in a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            all: boolean({ description: "Include all system processes." }).optional(),
          }),
        },
        async (ctx, { id, all }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/machines/${encodeSeg(id, "id")}/processes${buildQuery({ all })}`,
          ),
      ),

      disk: query(
        {
          description: "Inspect how full a running sandbox's disks (/ and /data) are.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/disk`),
      ),

      history: query(
        {
          description: "List past exec commands run in a sandbox, newest first.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            limit: number({ description: "Maximum number of history entries." }).optional(),
            cursor: string({ description: "Pagination cursor." }).optional(),
          }),
        },
        async (ctx, { id, limit, cursor }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/machines/${encodeSeg(id, "id")}/history${buildQuery({ limit, cursor })}`,
          ),
      ),

      history_item: query(
        {
          description: "Get one past exec command and its stored output.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            execId: string({ minLength: 1, description: "Execution ID from machines.history." }),
          }),
        },
        async (ctx, { id, execId }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/machines/${encodeSeg(id, "id")}/history/${encodeSeg(execId, "execId")}`,
          ),
      ),

      usage: query(
        {
          description: "Get compute/disk/egress usage for a single sandbox over a time window.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            from: string({ description: "Start ISO-8601 timestamp." }).optional(),
            to: string({ description: "End ISO-8601 timestamp." }).optional(),
          }),
        },
        async (ctx, { id, from, to }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/machines/${encodeSeg(id, "id")}/usage${buildQuery({ from, to })}`,
          ),
      ),

      connection_info: query(
        {
          description: "Get SSH connection details for a sandbox (no side effects).",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/connection-info`),
      ),

      keep_awake: mutation(
        {
          description: "Create or extend an activity lease to keep a sandbox awake for a bounded period.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            leaseId: string({ minLength: 1, description: "Caller-chosen lease identifier (e.g. task ID)." }),
            ttlSeconds: number({ description: "Lease duration in seconds." }).optional(),
          }),
        },
        async (ctx, { id, leaseId, ttlSeconds }) =>
          restRequest(
            ctx,
            account,
            "PUT",
            `/v1/machines/${encodeSeg(id, "id")}/activity-leases/${encodeSeg(leaseId, "leaseId")}`,
            { body: stripUndefined({ ttlSeconds }) },
          ),
      ),

      release_lease: mutation(
        {
          description: "Release an activity lease on a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            leaseId: string({ minLength: 1, description: "Lease identifier to release." }),
          }),
        },
        async (ctx, { id, leaseId }) =>
          restRequest(
            ctx,
            account,
            "DELETE",
            `/v1/machines/${encodeSeg(id, "id")}/activity-leases/${encodeSeg(leaseId, "leaseId")}`,
          ),
      ),

      sandbox_app_status: query(
        {
          description: "Get app template preparation and running status for a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/app`),
      ),

      sandbox_app_open: mutation(
        {
          description: "Grant private access to the running app on a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            service: string({ description: "Optional extra service name." }).optional(),
          }),
        },
        async (ctx, { id, service }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/app/open`, {
            body: stripUndefined({ service }),
          }),
      ),

      sandbox_app_retry: mutation(
        {
          description: "Retry preparation of a failed app on a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/app/retry`, {
            body: {},
          }),
      ),
    },
    {
      title: "Machines (REST)",
      description:
        "Extended sandbox operations: full create, patch/resize, start/stop/wake, live fork, snapshot restore, logs, metrics, processes, disk, exec history, usage, SSH info, keep-awake leases, and app lifecycle.",
    },
  );

  const ports = router(
    {
      list_all: query(
        {
          description: "List public ports (HTTP and raw TCP) across all sandboxes in the workspace.",
          input: object({}),
        },
        async (ctx) => restRequest(ctx, account, "GET", "/v1/ports"),
      ),

      list: query(
        {
          description: "List exposed ports for a specific sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/ports`),
      ),

      expose: mutation(
        {
          description:
            'Expose an HTTP port at an HTTPS URL (public or private) or a raw TCP service behind TLS/SNI (protocol="tcp", always public, paid plans).',
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            port: number({ description: "Port number inside the sandbox (e.g. 3000 or 5432)." }),
            access: string({ description: 'Access level for HTTP ports ("public" or "private").' }).optional(),
            name: string({ description: "Optional port label." }).optional(),
            protocol: string({ description: 'Protocol: "http" (default) or "tcp" (raw TLS/SNI).' }).optional(),
            rotateToken: boolean({ description: "Rotate private port token." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/ports`, {
            body: stripUndefined(fields),
          }),
      ),

      close: mutation(
        {
          description: "Remove an exposed port's URL and close active connections.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            port: number({ description: "Port number to close." }),
          }),
        },
        async (ctx, { id, port }) =>
          restRequest(
            ctx,
            account,
            "DELETE",
            `/v1/machines/${encodeSeg(id, "id")}/ports/${encodeURIComponent(String(port))}`,
          ),
      ),
    },
    {
      title: "Ports",
      description: "List, expose, and close HTTPS preview ports on InstaBox sandboxes.",
    },
  );

  const files = router(
    {
      list_or_read: query(
        {
          description: "List a directory or read file metadata/content in a running sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ description: "Path inside the sandbox." }).optional(),
          }),
        },
        async (ctx, { id, path }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/machines/${encodeSeg(id, "id")}/files${buildQuery({ path })}`,
          ),
      ),

      upload_url: mutation(
        {
          description: "Generate a short-lived signed URL to upload a file to a running sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Destination path in the sandbox." }),
            expiresInSeconds: number({ description: "Signed URL expiry in seconds." }).optional(),
            mode: string({ description: 'Optional octal file mode (e.g. "0644").' }).optional(),
            parents: boolean({ description: "Create parent directories." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/files/upload-url`, {
            body: stripUndefined(fields),
          }),
      ),
    },
    {
      title: "Files (REST)",
      description: "Browse sandbox directories and create signed file upload URLs.",
    },
  );

  const ssh = router(
    {
      list_tokens: query(
        {
          description: "List SSH token metadata for a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/ssh-tokens`),
      ),

      create_token: mutation(
        {
          description: "Issue an SSH token for connecting to a sandbox without an SSH key.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            name: string({ description: "Optional token label." }).optional(),
            ttlSeconds: number({ description: "Token lifetime in seconds." }).optional(),
            background: boolean({ description: "Allow non-interactive/background sessions." }).optional(),
            noExpiry: boolean({ description: "Create non-expiring token if permitted." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/ssh-tokens`, {
            body: stripUndefined(fields),
          }),
      ),

      issue_cert: mutation(
        {
          description: "Issue a short-lived SSH user certificate for a public key.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            publicKey: string({ minLength: 1, description: "SSH public key string." }),
            ttlSeconds: number({ description: "Certificate lifetime in seconds." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/connections`, {
            body: stripUndefined(fields),
            idempotent: true,
          }),
      ),
    },
    {
      title: "SSH",
      description: "Manage SSH tokens and short-lived SSH certificates for sandboxes.",
    },
  );

  const desktop = router(
    {
      control: mutation(
        {
          description: "Check, install, or start the graphical desktop in a running sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            action: string({ description: 'Optional action (e.g. "status", "install", "start").' }).optional(),
            width: number({ description: "Desktop width in pixels." }).optional(),
            height: number({ description: "Desktop height in pixels." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/desktop`, {
            body: stripUndefined(fields),
          }),
      ),

      create_stream: mutation(
        {
          description: "Create a short-lived browser link to watch or control a sandbox's desktop.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            ttlSeconds: number({ description: "Link TTL in seconds." }).optional(),
            viewOnly: boolean({ description: "Make the desktop stream view-only." }).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/desktop/stream`, {
            body: stripUndefined(fields),
          }),
      ),

      stop_stream: mutation(
        {
          description: "Revoke all desktop stream links on a sandbox and close active sessions.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "DELETE", `/v1/machines/${encodeSeg(id, "id")}/desktop/stream`),
      ),

      stream_state: query(
        {
          description: "Check whether a desktop stream link would connect right now, and why if not.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/desktop/stream/state`),
      ),
    },
    {
      title: "Desktop",
      description: "Start a sandbox desktop and manage browser desktop streaming links.",
    },
  );

  const snapshots = router(
    {
      get: query(
        {
          description: "Get metadata for a snapshot by ID.",
          input: object({
            id: string({ minLength: 1, description: "Snapshot ID." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/snapshots/${encodeSeg(id, "id")}`),
      ),

      files: query(
        {
          description: "Read a file or list a directory inside a snapshot's filesystem.",
          input: object({
            id: string({ minLength: 1, description: "Snapshot ID." }),
            path: string({ description: "Path inside the snapshot." }).optional(),
          }),
        },
        async (ctx, { id, path }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/snapshots/${encodeSeg(id, "id")}/files${buildQuery({ path })}`,
          ),
      ),

      create: mutation(
        {
          description: "Save a sandbox's system files and storage as a named snapshot.",
          input: object({
            machineId: string({ minLength: 1, description: "Sandbox ID or name." }),
            name: string({ minLength: 1, description: "Snapshot name." }),
            description: string({ description: "Optional snapshot description." }).optional(),
            forFork: boolean({ description: "Optimize snapshot for fast forking." }).optional(),
            rootOnly: boolean({ description: "Snapshot root disk only (exclude /data)." }).optional(),
          }),
        },
        async (ctx, { machineId, ...fields }) =>
          restRequest(
            ctx,
            account,
            "POST",
            `/v1/machines/${encodeSeg(machineId, "machineId")}/snapshots`,
            {
              body: stripUndefined(fields),
              idempotent: true,
            },
          ),
      ),
    },
    {
      title: "Snapshots (REST)",
      description: "Inspect snapshot metadata/files and create new snapshots (deletion remains manual).",
    },
  );

  const secrets = router(
    {
      list_org: query(
        {
          description: "List an org's Secret metadata (names and hosts, never values).",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID (from workspace.orgs)." }),
          }),
        },
        async (ctx, { orgId }) =>
          restRequest(ctx, account, "GET", `/v1/orgs/${encodeSeg(orgId, "orgId")}/secrets`),
      ),

      get_machine: query(
        {
          description: "Read a sandbox's Secret selections and delivery status.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/secrets`),
      ),

      select_machine: mutation(
        {
          description: 'Replace Secret selections attached to a sandbox (secrets: "all" or array of Secret names).',
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            secrets: json().optional(),
            envSecrets: array(string()).optional(),
            directSecrets: array(json()).optional(),
          }),
        },
        async (ctx, { id, ...fields }) =>
          restRequest(ctx, account, "PATCH", `/v1/machines/${encodeSeg(id, "id")}/secrets`, {
            body: stripUndefined(fields),
          }),
      ),

      refresh_machine: mutation(
        {
          description: "Refresh managed Secret delivery inside a running sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/secrets`, {
            body: {},
          }),
      ),
    },
    {
      title: "Secrets",
      description: "Inspect org secret metadata and attach or refresh secrets on sandboxes.",
    },
  );

  const identities = router(
    {
      list_org: query(
        {
          description: "List an organization's OIDC/JWKS machine identities.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID (from workspace.orgs)." }),
          }),
        },
        async (ctx, { orgId }) =>
          restRequest(ctx, account, "GET", `/v1/orgs/${encodeSeg(orgId, "orgId")}/identities`),
      ),

      put_org: mutation(
        {
          description: "Create or replace an org machine identity (proxy injects a short-lived signed token for matching hosts).",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            name: string({ minLength: 1, description: "Identity name." }),
            audience: string({ minLength: 1, description: "JWT audience claim." }),
            hosts: array(string({ minLength: 1, description: "Allowed HTTPS host or wildcard." })),
            header: string({ description: "Optional HTTP header name (default Instabox-Machine-Identity)." }).optional(),
            claimMetadata: array(string({ description: "Machine metadata keys to include as JWT claims." })).optional(),
          }),
        },
        async (ctx, { orgId, name, ...fields }) =>
          restRequest(
            ctx,
            account,
            "PUT",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/identities/${encodeSeg(name, "name")}`,
            { body: stripUndefined(fields) },
          ),
      ),

      get_machine: query(
        {
          description: "Read a sandbox's machine identity selection and proxy status.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "GET", `/v1/machines/${encodeSeg(id, "id")}/identities`),
      ),

      select_machine: mutation(
        {
          description: "Replace the machine identities attached to a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            identities: array(string({ description: "Identity names to attach ([] detaches all)." })),
          }),
        },
        async (ctx, { id, identities: ids }) =>
          restRequest(ctx, account, "PUT", `/v1/machines/${encodeSeg(id, "id")}/identities`, {
            body: { identities: ids },
          }),
      ),
    },
    {
      title: "Identities",
      description: "Manage OIDC/JWKS machine identities and sandbox identity attachments (deletion remains manual).",
    },
  );

  const webhooks = router(
    {
      list: query(
        {
          description: "List an organization's webhook endpoints.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
          }),
        },
        async (ctx, { orgId }) =>
          restRequest(ctx, account, "GET", `/v1/orgs/${encodeSeg(orgId, "orgId")}/webhooks`),
      ),

      get: query(
        {
          description: "Get one webhook endpoint by ID.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            webhookId: string({ minLength: 1, description: "Webhook endpoint ID." }),
          }),
        },
        async (ctx, { orgId, webhookId }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/webhooks/${encodeSeg(webhookId, "webhookId")}`,
          ),
      ),

      create: mutation(
        {
          description: "Register a new webhook endpoint for sandbox/snapshot lifecycle events (returns signing secret once).",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            url: string({ minLength: 1, description: "HTTPS destination URL." }),
            events: array(string({ minLength: 1, description: 'Event types, e.g. "sandbox.started", "sandbox.stopped".' })),
            description: string({ description: "Optional description." }).optional(),
            enabled: boolean({ description: "Whether the endpoint is enabled." }).optional(),
          }),
        },
        async (ctx, { orgId, ...fields }) =>
          restRequest(ctx, account, "POST", `/v1/orgs/${encodeSeg(orgId, "orgId")}/webhooks`, {
            body: stripUndefined(fields),
          }),
      ),

      update: mutation(
        {
          description: "Update a webhook endpoint's URL, events, description, or enabled state.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            webhookId: string({ minLength: 1, description: "Webhook endpoint ID." }),
            url: string({ description: "New HTTPS URL." }).optional(),
            events: array(string()).optional(),
            description: string({ description: "New description." }).optional(),
            enabled: boolean({ description: "Enable or disable deliveries." }).optional(),
          }),
        },
        async (ctx, { orgId, webhookId, ...fields }) =>
          restRequest(
            ctx,
            account,
            "PATCH",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/webhooks/${encodeSeg(webhookId, "webhookId")}`,
            { body: stripUndefined(fields) },
          ),
      ),

      test: mutation(
        {
          description: "Queue a webhook.test event to an enabled webhook endpoint.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            webhookId: string({ minLength: 1, description: "Webhook endpoint ID." }),
          }),
        },
        async (ctx, { orgId, webhookId }) =>
          restRequest(
            ctx,
            account,
            "POST",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/webhooks/${encodeSeg(webhookId, "webhookId")}/test`,
            { body: {} },
          ),
      ),

      deliveries: query(
        {
          description: "List a webhook endpoint's deliveries (newest first) with their attempts.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            webhookId: string({ minLength: 1, description: "Webhook endpoint ID." }),
            limit: number({ description: "Max deliveries to return." }).optional(),
            cursor: string({ description: "Pagination cursor." }).optional(),
          }),
        },
        async (ctx, { orgId, webhookId, limit, cursor }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/webhooks/${encodeSeg(webhookId, "webhookId")}/deliveries${buildQuery({ limit, cursor })}`,
          ),
      ),

      retry_delivery: mutation(
        {
          description: "Retry a finished webhook delivery.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            webhookId: string({ minLength: 1, description: "Webhook endpoint ID." }),
            deliveryId: string({ minLength: 1, description: "Delivery ID to retry." }),
          }),
        },
        async (ctx, { orgId, webhookId, deliveryId }) =>
          restRequest(
            ctx,
            account,
            "POST",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/webhooks/${encodeSeg(webhookId, "webhookId")}/deliveries/${encodeSeg(deliveryId, "deliveryId")}/retry`,
            { body: {} },
          ),
      ),
    },
    {
      title: "Webhooks",
      description: "Manage org webhook endpoints, test events, and deliveries (deletion and secret rotation remain manual).",
    },
  );

  const ci = router(
    {
      jobs: query(
        {
          description: "List an org's GitHub Actions CI jobs run on InstaBox runners.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            state: string({ description: "Optional job state filter." }).optional(),
            from: string({ description: "Start ISO-8601 timestamp." }).optional(),
            to: string({ description: "End ISO-8601 timestamp." }).optional(),
            limit: number({ description: "Max jobs to return." }).optional(),
            offset: number({ description: "Pagination offset." }).optional(),
          }),
        },
        async (ctx, { orgId, ...params }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/github/jobs${buildQuery(params)}`,
          ),
      ),

      job: query(
        {
          description: "Get one GitHub Actions CI job with wait breakdown, branch, commit, and failed step.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            jobId: string({ minLength: 1, description: "GitHub Actions job ID." }),
          }),
        },
        async (ctx, { orgId, jobId }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/github/jobs/${encodeSeg(jobId, "jobId")}`,
          ),
      ),

      stats: query(
        {
          description: "Get GitHub Actions CI job statistics for an org over a time window.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
            from: string({ description: "Start ISO-8601 timestamp." }).optional(),
            to: string({ description: "End ISO-8601 timestamp." }).optional(),
            tz: string({ description: "Optional IANA timezone name." }).optional(),
            step: string({ description: "Optional bucket step." }).optional(),
          }),
        },
        async (ctx, { orgId, ...params }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/orgs/${encodeSeg(orgId, "orgId")}/github/stats${buildQuery(params)}`,
          ),
      ),
    },
    {
      title: "CI (GitHub Actions)",
      description: "Inspect GitHub Actions runner jobs and statistics on InstaBox.",
    },
  );

  const workspace = router(
    {
      me: query(
        {
          description:
            "Get current caller info, plan ceilings, allowedSpecs, idleChoicesSeconds, liveResize, networkPolicy, and machineMetrics feature flags.",
          input: object({}),
        },
        async (ctx) => restRequest(ctx, account, "GET", "/v1/me"),
      ),

      templates: query(
        {
          description: "List available templates a sandbox can start from.",
          input: object({
            orgId: string({ description: "Optional organization ID." }).optional(),
          }),
        },
        async (ctx, { orgId }) =>
          restRequest(ctx, account, "GET", `/v1/templates${buildQuery({ orgId })}`),
      ),

      catalog_apps: query(
        {
          description: "List released app templates available to the workspace.",
          input: object({
            org: string({ description: "Optional org ID or slug." }).optional(),
            availableFor: string({ description: "Optional availability filter." }).optional(),
          }),
        },
        async (ctx, params) =>
          restRequest(ctx, account, "GET", `/v1/app-templates${buildQuery(params)}`),
      ),

      operation: query(
        {
          description: "Check the status of an async sandbox operation (optionally long-polling).",
          input: object({
            id: string({ minLength: 1, description: "Operation ID." }),
            wait: boolean({ description: "Long-poll until the operation progresses." }).optional(),
          }),
        },
        async (ctx, { id, wait }) =>
          restRequest(
            ctx,
            account,
            "GET",
            `/v1/operations/${encodeSeg(id, "id")}${buildQuery({ wait })}`,
          ),
      ),

      usage: query(
        {
          description: "Get workspace storage usage, limits, monthly cost, and credit balance.",
          input: object({
            org: string({ description: "Optional org ID or slug." }).optional(),
          }),
        },
        async (ctx, { org }) =>
          restRequest(ctx, account, "GET", `/v1/usage${buildQuery({ org })}`),
      ),

      usage_machines: query(
        {
          description: "Get per-sandbox compute, disk, and egress usage over a time window.",
          input: object({
            org: string({ description: "Optional org ID or slug." }).optional(),
            q: string({ description: "Optional search filter." }).optional(),
            from: string({ description: "Start ISO-8601 timestamp." }).optional(),
            to: string({ description: "End ISO-8601 timestamp." }).optional(),
            sort: string({ description: "Sort field." }).optional(),
            order: string({ description: '"asc" or "desc".' }).optional(),
            limit: number({ description: "Max rows to return." }).optional(),
            offset: number({ description: "Pagination offset." }).optional(),
          }),
        },
        async (ctx, params) =>
          restRequest(ctx, account, "GET", `/v1/usage/machines${buildQuery(params)}`),
      ),

      orgs: query(
        {
          description: "List workspaces/organizations accessible to this API key.",
          input: object({}),
        },
        async (ctx) => restRequest(ctx, account, "GET", "/v1/orgs"),
      ),

      org: query(
        {
          description: "Get workspace limits and monthly usage for an organization.",
          input: object({
            orgId: string({ minLength: 1, description: "Organization ID." }),
          }),
        },
        async (ctx, { orgId }) =>
          restRequest(ctx, account, "GET", `/v1/orgs/${encodeSeg(orgId, "orgId")}`),
      ),

      gpu_queue: query(
        {
          description: "List an organization's GPU queue entries.",
          input: object({
            orgId: string({ description: "Optional organization ID." }).optional(),
            state: string({ description: "Optional queue state filter." }).optional(),
            limit: number({ description: "Max entries." }).optional(),
            cursor: string({ description: "Pagination cursor." }).optional(),
          }),
        },
        async (ctx, params) =>
          restRequest(ctx, account, "GET", `/v1/gpu-queue${buildQuery(params)}`),
      ),

      cancel_gpu_queue: mutation(
        {
          description:
            "Cancel a live GPU queue request (a create's empty sandbox is deleted; a start's stays stopped with its disks).",
          input: object({
            id: string({ minLength: 1, description: "GPU queue entry ID (gq_...)." }),
          }),
        },
        async (ctx, { id }) =>
          restRequest(ctx, account, "DELETE", `/v1/gpu-queue/${encodeSeg(id, "id")}`),
      ),

      stats: query(
        {
          description: "Get public InstaBox platform figures.",
          input: object({}),
        },
        async (ctx) => restRequest(ctx, account, "GET", "/v1/stats"),
      ),
    },
    {
      title: "Workspace",
      description:
        "Inspect caller/plan flags (me), templates, app templates, async operations, orgs, GPU queue (list/cancel), usage, and platform stats.",
    },
  );

  return router({
    machines,
    ports,
    files,
    ssh,
    desktop,
    snapshots,
    secrets,
    identities,
    webhooks,
    ci,
    workspace,
  });
}
