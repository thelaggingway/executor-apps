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
      patch: mutation(
        {
          description:
            "Rename, resize (vcpus, memMiB, rootDiskGiB, persistentDiskGiB), or update auto-suspend, metadata, or networkPolicy on a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            name: string({ description: "New sandbox name." }).optional(),
            vcpus: number({ description: "vCPU count (stopped sandbox)." }).optional(),
            memMiB: number({ description: "Memory in MiB (stopped sandbox)." }).optional(),
            rootDiskGiB: number({ description: "Root disk size in GiB." }).optional(),
            persistentDiskGiB: number({ description: "Persistent /data disk size in GiB." }).optional(),
            autoSuspendAfterSeconds: number({ description: "Idle auto-suspend timeout in seconds." }).optional(),
            maxRunMinutes: number({ description: "Maximum run duration in minutes." }).optional(),
            metadata: record(string()).optional(),
            networkPolicy: json().optional(),
            apply: boolean({ description: "Apply changes immediately if supported." }).optional(),
            cancelScheduled: boolean({ description: "Cancel scheduled deletion/suspension." }).optional(),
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
          description: "Start a stopped or paused sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            vcpus: number({ description: "Override vCPUs on start." }).optional(),
            memMiB: number({ description: "Override memory in MiB on start." }).optional(),
            rescue: boolean({ description: "Boot into rescue mode." }).optional(),
            queue: boolean({ description: "Queue if GPU/capacity is full." }).optional(),
            acceptMinimumLease: boolean({ description: "Accept minimum lease for GPU." }).optional(),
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
          description: "Stop a running sandbox (shuts it down cleanly; files are kept).",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            now: boolean({ description: "Force immediate stop." }).optional(),
            timeoutSeconds: number({ description: "Graceful shutdown timeout in seconds." }).optional(),
          }),
        },
        async (ctx, { id, now, timeoutSeconds }) => {
          const qs = buildQuery({ now });
          return restRequest(ctx, account, "POST", `/v1/machines/${encodeSeg(id, "id")}/stop${qs}`, {
            body: stripUndefined({ now, timeoutSeconds }),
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
          description: "Fork a sandbox on its host without creating a snapshot.",
          input: object({
            id: string({ minLength: 1, description: "Source sandbox ID or name." }),
            name: string({ description: "Name for the forked sandbox." }).optional(),
            vcpus: number({ description: "vCPU count for the fork." }).optional(),
            memMiB: number({ description: "Memory in MiB for the fork." }).optional(),
            autoSuspendAfterSeconds: number({ description: "Idle auto-suspend seconds." }).optional(),
            deleteAfterSeconds: number({ description: "Auto-delete after seconds." }).optional(),
            maxRunMinutes: number({ description: "Max run minutes." }).optional(),
            metadata: record(string()).optional(),
            networkPolicy: json().optional(),
            secrets: array(string()).optional(),
            envSecrets: array(string()).optional(),
            directSecrets: array(string()).optional(),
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
          description: "Restore a sandbox's disks in place from a snapshot.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            snapshotId: string({ minLength: 1, description: "Snapshot ID to restore from." }),
            desiredState: string({ description: 'Optional desired state after restore (e.g. "running" or "stopped").' }).optional(),
            timeoutSeconds: number({ description: "Optional timeout in seconds." }).optional(),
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
    },
    {
      title: "Machines (REST)",
      description:
        "Extended sandbox operations: patch/resize, start/stop/wake, live fork, snapshot restore, logs, metrics, processes, disk, exec history, usage, SSH info, and keep-awake leases.",
    },
  );

  const ports = router(
    {
      list_all: query(
        {
          description: "List public ports across all sandboxes in the workspace.",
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
          description: "Expose an HTTP port of a sandbox at an HTTPS URL (public or private).",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            port: number({ description: "Port number inside the sandbox (e.g. 3000)." }),
            access: string({ description: 'Access level (e.g. "public" or "private").' }).optional(),
            name: string({ description: "Optional port label." }).optional(),
            protocol: string({ description: 'Optional protocol (e.g. "http").' }).optional(),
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
          description: "Replace Secret selections attached to a sandbox.",
          input: object({
            id: string({ minLength: 1, description: "Sandbox ID or name." }),
            secrets: array(string()).optional(),
            envSecrets: array(string()).optional(),
            directSecrets: array(string()).optional(),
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

  const workspace = router(
    {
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
      description: "Inspect templates, async operations, orgs, GPU queue, usage, and platform stats.",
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
    workspace,
  });
}
