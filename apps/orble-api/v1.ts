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
import { V1_ORIGIN, bearerHeaders, type OrbleApiAccount } from "./provider.js";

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

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function v1Request(
  ctx: FetchCtx,
  account: OrbleApiAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options?: {
    readonly body?: unknown;
    readonly rawBody?: Uint8Array;
    readonly project?: string;
  },
): Promise<JsonValue> {
  const headers: Record<string, string> = {
    ...bearerHeaders(account),
    accept: "application/json",
  };
  if (options?.project && options.project.trim() !== "") {
    headers["Orble-Project"] = options.project.trim();
  }

  let body: BodyInit | undefined;
  if (options?.rawBody !== undefined) {
    headers["content-type"] = "application/octet-stream";
    body = options.rawBody as unknown as BodyInit;
  } else if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await ctx.fetch(`${V1_ORIGIN}${path}`, {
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
  if (response.status >= 500) {
    throw new ProviderError({ reason: "unavailable", status: response.status });
  }

  const text = await response.text();
  if (!response.ok) {
    let detail = text.trim();
    if (detail !== "") {
      try {
        const parsed = JSON.parse(detail) as { readonly error?: string; readonly message?: string };
        detail = parsed.error || parsed.message || detail;
      } catch {
        // Keep raw text.
      }
    }
    throw new Error(
      detail !== ""
        ? `Orble v1 API error (${response.status}): ${detail.slice(0, 500)}`
        : `Orble v1 API error (${response.status}).`,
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

export function createV1Router(account: OrbleApiAccount) {
  const me = query(
    {
      description: "Get Orble account details, credit balance, and subscription plan (GET /v1/me).",
      input: object({}),
    },
    async (ctx) => v1Request(ctx, account, "GET", "/v1/me"),
  );

  const projects = router(
    {
      list: query(
        {
          description: "List Orble projects accessible to this API key (GET /v1/projects).",
          input: object({}),
        },
        async (ctx) => v1Request(ctx, account, "GET", "/v1/projects"),
      ),

      create: mutation(
        {
          description: "Create a new Orble project (POST /v1/projects).",
          input: object({
            name: string({ minLength: 1, description: "Project name." }),
          }),
        },
        async (ctx, { name }) =>
          v1Request(ctx, account, "POST", "/v1/projects", { body: { name } }),
      ),
    },
    {
      title: "Orble v1 Projects",
      description: "List and create Orble projects.",
    },
  );

  const boxes = router(
    {
      list: query(
        {
          description: "List Orble boxes visible to this API key (optionally filtered by project).",
          input: object({
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { project }) =>
          v1Request(ctx, account, "GET", "/v1/boxes", { project }),
      ),

      get: query(
        {
          description: "Get full details and current state of a single box (GET /v1/boxes/{box}).",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "GET", `/v1/boxes/${encodeSeg(box, "box")}`, { project }),
      ),

      create: mutation(
        {
          description:
            "Create a new Orble box (size: micro, s, m, l), optionally from a snapshot or in a project.",
          input: object({
            size: string({ description: "Box size: micro, s (default), m, or l." }).optional(),
            name: string({ description: "Optional alias for the new box." }).optional(),
            from: string({ description: "Optional snapshot name to restore from." }).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { size, name, from, project }) =>
          v1Request(ctx, account, "POST", "/v1/boxes", {
            body: stripUndefined({ size, name, from }),
            project,
          }),
      ),

      rename: mutation(
        {
          description:
            "Give a box an alias (POST /v1/boxes/{box}/rename). The original name remains valid.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            name: string({ minLength: 1, description: "New alias for the box." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, name, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/rename`, {
            body: { name },
            project,
          }),
      ),

      resize: mutation(
        {
          description:
            "Resize a box to s, m, or l (POST /v1/boxes/{box}/resize). Preserves disk; restarts VM.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            size: string({ minLength: 1, description: "Target size: 's', 'm', or 'l'." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, size, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/resize`, {
            body: { size },
            project,
          }),
      ),

      keepAwake: mutation(
        {
          description:
            "Enable or disable keep-awake on a box (PATCH /v1/boxes/{box}). on=true prevents idle suspension and wakes a suspended box.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            on: boolean({ description: "True to keep awake, false to allow idle suspension." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, on, project }) =>
          v1Request(ctx, account, "PATCH", `/v1/boxes/${encodeSeg(box, "box")}`, {
            body: { keep_awake: on },
            project,
          }),
      ),

      suspend: mutation(
        {
          description: "Suspend a box with memory, processes, and files preserved.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/suspend`, { project }),
      ),

      resume: mutation(
        {
          description: "Resume a suspended box from saved memory and process state.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/resume`, { project }),
      ),

      start: mutation(
        {
          description:
            "Start a stopped box (powered off by guest software via poweroff/halt/shutdown) from its disk.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/start`, { project }),
      ),

      fork: mutation(
        {
          description: "Fork a box into 1-10 copies with disk, memory, and running processes intact.",
          input: object({
            box: string({ minLength: 1, description: "Source box name or hostname." }),
            count: number({ description: "Number of copies (1-10, default 1)." }).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, count, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/fork`, {
            body: stripUndefined({ count }),
            project,
          }),
      ),

      vnc: mutation(
        {
          description: "Get a signed browser VNC desktop URL for a box (POST /v1/boxes/{box}/vnc).",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/vnc`, { project }),
      ),

      delete_box: mutation(
        {
          description: "Permanently delete a box and its disk.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "DELETE", `/v1/boxes/${encodeSeg(box, "box")}`, { project }),
      ),
    },
    {
      title: "Orble v1 Boxes",
      description: "Full box lifecycle: list, get, create, rename, resize, keepAwake, suspend, resume, start, fork, vnc, delete.",
    },
  );

  const exec = mutation(
    {
      description:
        "Run a shell command in a box via POST /v1/boxes/{box}/exec with full SDK options: cwd, env, user (agent|root), timeout_s (up to 600), then ('delete' to auto-delete box on exit), and optional auto-wait polling for long commands.",
      input: object({
        box: string({ minLength: 1, description: "Box name or hostname." }),
        command: string({ description: "Shell command to run (omit when polling a job)." }).optional(),
        job: string({ description: "Existing job ID returned by an earlier exec call." }).optional(),
        cwd: string({ description: "Working directory inside the box." }).optional(),
        env: record(string()).optional(),
        timeout_s: number({ description: "Timeout in seconds (1-600)." }).optional(),
        user: string({ description: "User to run as: 'agent' (default) or 'root'." }).optional(),
        then: string({ description: "Post-command action, e.g. 'delete' to delete box after exit." }).optional(),
        wait: boolean({
          description: "If true (default), automatically poll running jobs until completion.",
        }).optional(),
        project: string({ description: "Optional project slug." }).optional(),
      }),
    },
    async (ctx, { box, command, job, cwd, env, timeout_s, user, then, wait, project }) => {
      if (!command && !job) {
        throw new Error("Provide either 'command' or 'job'.");
      }
      const path = `/v1/boxes/${encodeSeg(box, "box")}/exec`;
      const body = job
        ? { job }
        : stripUndefined({ command, cwd, env, timeout_s, user, then });
      let res = (await v1Request(ctx, account, "POST", path, { body, project })) as Record<
        string,
        JsonValue
      >;
      if (wait !== false) {
        let polls = 0;
        while (res && res.running === true && typeof res.job === "string" && polls < 15) {
          polls += 1;
          res = (await v1Request(ctx, account, "POST", path, {
            body: { job: res.job },
            project,
          })) as Record<string, JsonValue>;
        }
      }
      return res;
    },
  );

  const files = router(
    {
      read: query(
        {
          description:
            "Read a file from a box via GET /v1/boxes/{box}/files, supporting user ('agent'|'root') and byte offset pagination.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            path: string({ minLength: 1, description: "File path (relative to /home/agent)." }),
            offset: number({ description: "Byte offset (default 0)." }).optional(),
            user: string({ description: "User context: 'agent' (default) or 'root'." }).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, path, offset, user, project }) =>
          v1Request(
            ctx,
            account,
            "GET",
            `/v1/boxes/${encodeSeg(box, "box")}/files${buildQuery({ path, offset, user })}`,
            { project },
          ),
      ),

      write: mutation(
        {
          description:
            "Write UTF-8 text or base64-encoded binary content to a file in a box via PUT /v1/boxes/{box}/files, supporting user ('agent'|'root').",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            path: string({ minLength: 1, description: "Destination path (relative to /home/agent)." }),
            content: string({ description: "File content (UTF-8 text or base64 string)." }),
            encoding: string({
              description: "Content encoding: 'utf-8' (default) or 'base64' for binary files.",
            }).optional(),
            user: string({ description: "User context: 'agent' (default) or 'root'." }).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, path, content, encoding, user, project }) => {
          const rawBody =
            encoding === "base64" ? decodeBase64(content) : new TextEncoder().encode(content);
          return v1Request(
            ctx,
            account,
            "PUT",
            `/v1/boxes/${encodeSeg(box, "box")}/files${buildQuery({ path, user })}`,
            { rawBody, project },
          );
        },
      ),
    },
    {
      title: "Orble v1 Files",
      description: "Read and write text or binary files with optional root user context.",
    },
  );

  const ports = router(
    {
      list: query(
        {
          description: "List shared HTTPS ports on a box (GET /v1/boxes/{box}/ports).",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "GET", `/v1/boxes/${encodeSeg(box, "box")}/ports`, { project }),
      ),

      share: mutation(
        {
          description:
            "Share a port on a box via PUT /v1/boxes/{box}/ports/{port} with private, public, or token access.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            port: number({ description: "Port number (1-65535)." }),
            access: string({
              description: "Access mode: 'private' (default), 'public', or 'token'.",
            }).optional(),
            new_token: boolean({ description: "Rotate token on a token-protected port." }).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, port, access, new_token, project }) =>
          v1Request(
            ctx,
            account,
            "PUT",
            `/v1/boxes/${encodeSeg(box, "box")}/ports/${Math.trunc(port)}`,
            { body: stripUndefined({ access: access ?? "private", new_token }), project },
          ),
      ),

      unshare: mutation(
        {
          description: "Stop sharing a port via DELETE /v1/boxes/{box}/ports/{port}.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            port: number({ description: "Port number (1-65535)." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, port, project }) =>
          v1Request(
            ctx,
            account,
            "DELETE",
            `/v1/boxes/${encodeSeg(box, "box")}/ports/${Math.trunc(port)}`,
            { project },
          ),
      ),
    },
    {
      title: "Orble v1 Ports",
      description: "List, share, and unshare HTTPS ports on a box.",
    },
  );

  const snapshots = router(
    {
      list: query(
        {
          description: "List snapshots available to this API key.",
          input: object({
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { project }) =>
          v1Request(ctx, account, "GET", "/v1/snapshots", { project }),
      ),

      create: mutation(
        {
          description: "Save a box as a snapshot (disk, memory, and running processes).",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            name: string({ description: "Optional snapshot name." }).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, name, project }) =>
          v1Request(ctx, account, "POST", `/v1/boxes/${encodeSeg(box, "box")}/snapshot`, {
            body: stripUndefined({ name }),
            project,
          }),
      ),

      rename: mutation(
        {
          description: "Give a snapshot a new alias (POST /v1/snapshots/{snapshot}/rename).",
          input: object({
            snapshot: string({ minLength: 1, description: "Snapshot name." }),
            name: string({ minLength: 1, description: "New alias." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { snapshot, name, project }) =>
          v1Request(ctx, account, "POST", `/v1/snapshots/${encodeSeg(snapshot, "snapshot")}/rename`, {
            body: { name },
            project,
          }),
      ),

      delete_snapshot: mutation(
        {
          description: "Permanently delete a snapshot (blocked by policy for manual safety).",
          input: object({
            snapshot: string({ minLength: 1, description: "Snapshot name." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { snapshot, project }) =>
          v1Request(ctx, account, "DELETE", `/v1/snapshots/${encodeSeg(snapshot, "snapshot")}`, {
            project,
          }),
      ),
    },
    {
      title: "Orble v1 Snapshots",
      description: "List, create, rename, and delete Orble snapshots.",
    },
  );

  const egress = router(
    {
      get: query(
        {
          description: "Get a box's Pro egress rules (GET /v1/boxes/{box}/egress).",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, project }) =>
          v1Request(ctx, account, "GET", `/v1/boxes/${encodeSeg(box, "box")}/egress`, { project }),
      ),

      set: mutation(
        {
          description:
            "Replace a box's Pro egress rules (PUT /v1/boxes/{box}/egress). Pass empty object (all omitted) to clear all rules.",
          input: object({
            box: string({ minLength: 1, description: "Box name or hostname." }),
            block: boolean({ description: "Default-deny outbound traffic except 'allow'." }).optional(),
            allow: array(string()).optional(),
            deny: array(string()).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { box, block, allow, deny, project }) =>
          v1Request(ctx, account, "PUT", `/v1/boxes/${encodeSeg(box, "box")}/egress`, {
            body: stripUndefined({ block, allow, deny }),
            project,
          }),
      ),
    },
    {
      title: "Orble v1 Egress (Pro)",
      description: "Read and replace per-box outbound egress rules (Orble Pro).",
    },
  );

  const networks = router(
    {
      list: query(
        {
          description: "List private box networks and member boxes (GET /v1/networks).",
          input: object({
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { project }) =>
          v1Request(ctx, account, "GET", "/v1/networks", { project }),
      ),

      create: mutation(
        {
          description: "Create a private box network (PUT /v1/networks/{network}).",
          input: object({
            network: string({ minLength: 1, description: "Network name." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { network, project }) =>
          v1Request(ctx, account, "PUT", `/v1/networks/${encodeSeg(network, "network")}`, {
            project,
          }),
      ),

      join: mutation(
        {
          description: "Add a box to a private network (PUT /v1/networks/{network}/boxes/{box}).",
          input: object({
            network: string({ minLength: 1, description: "Network name." }),
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { network, box, project }) =>
          v1Request(
            ctx,
            account,
            "PUT",
            `/v1/networks/${encodeSeg(network, "network")}/boxes/${encodeSeg(box, "box")}`,
            { project },
          ),
      ),

      leave: mutation(
        {
          description: "Remove a box from a private network (DELETE /v1/networks/{network}/boxes/{box}).",
          input: object({
            network: string({ minLength: 1, description: "Network name." }),
            box: string({ minLength: 1, description: "Box name or hostname." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { network, box, project }) =>
          v1Request(
            ctx,
            account,
            "DELETE",
            `/v1/networks/${encodeSeg(network, "network")}/boxes/${encodeSeg(box, "box")}`,
            { project },
          ),
      ),

      delete_network: mutation(
        {
          description: "Delete a private box network (blocked by policy for manual safety).",
          input: object({
            network: string({ minLength: 1, description: "Network name." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { network, project }) =>
          v1Request(ctx, account, "DELETE", `/v1/networks/${encodeSeg(network, "network")}`, {
            project,
          }),
      ),
    },
    {
      title: "Orble v1 Networks (Pro)",
      description: "Manage private box networks (Orble Pro).",
    },
  );

  const secrets = router(
    {
      list: query(
        {
          description: "List project secrets (names, hosts, placeholders — never values) via GET /v1/secrets.",
          input: object({
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { project }) =>
          v1Request(ctx, account, "GET", "/v1/secrets", { project }),
      ),

      set: mutation(
        {
          description:
            "Create or replace an Orble Pro secret (PUT /v1/secrets/{name}). Value stays in Orble; boxes see a placeholder.",
          input: object({
            name: string({ minLength: 1, description: "Secret env var name (e.g. STRIPE_API_KEY)." }),
            value: string({ minLength: 1, description: "Secret value." }),
            hosts: array(string()),
            header: string({ description: "Optional HTTP header name (e.g. Authorization)." }).optional(),
            format: string({ description: "Optional header value format (e.g. 'Bearer {}')." }).optional(),
            boxes: array(string()).optional(),
            intercept: boolean({ description: "Enable HTTPS interception for the secret's hosts." }).optional(),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { name, project, ...fields }) =>
          v1Request(ctx, account, "PUT", `/v1/secrets/${encodeSeg(name, "name")}`, {
            body: stripUndefined(fields),
            project,
          }),
      ),

      delete_secret: mutation(
        {
          description: "Delete a secret from the project (blocked by policy for manual safety).",
          input: object({
            name: string({ minLength: 1, description: "Secret name." }),
            project: string({ description: "Optional project slug." }).optional(),
          }),
        },
        async (ctx, { name, project }) =>
          v1Request(ctx, account, "DELETE", `/v1/secrets/${encodeSeg(name, "name")}`, { project }),
      ),
    },
    {
      title: "Orble v1 Secrets (Pro)",
      description: "List, set, and manage outbound HTTP credential injection secrets (Orble Pro).",
    },
  );

  const sshKeys = router(
    {
      list: query(
        {
          description: "List registered SSH public keys (GET /v1/ssh-keys).",
          input: object({}),
        },
        async (ctx) => v1Request(ctx, account, "GET", "/v1/ssh-keys"),
      ),

      add: mutation(
        {
          description: "Register an SSH public key (POST /v1/ssh-keys).",
          input: object({
            name: string({ minLength: 1, description: "Key label." }),
            public_key: string({ minLength: 1, description: "SSH public key string." }),
          }),
        },
        async (ctx, { name, public_key }) =>
          v1Request(ctx, account, "POST", "/v1/ssh-keys", { body: { name, public_key } }),
      ),

      delete_ssh_key: mutation(
        {
          description: "Remove an SSH public key (blocked by policy for manual safety).",
          input: object({
            fingerprint: string({ minLength: 1, description: "SSH key fingerprint." }),
          }),
        },
        async (ctx, { fingerprint }) =>
          v1Request(ctx, account, "DELETE", `/v1/ssh-keys/${encodeSeg(fingerprint, "fingerprint")}`),
      ),
    },
    {
      title: "Orble v1 SSH Keys",
      description: "List and add SSH public keys.",
    },
  );

  const request = mutation(
    {
      description:
        "Escape hatch: call any Orble /v1 REST endpoint directly on https://orble.tech (path must start with /v1/).",
      input: object({
        method: string({ description: "HTTP method: GET, POST, PATCH, PUT, or DELETE." }),
        path: string({ minLength: 4, description: "API path starting with /v1/ (may include query string)." }),
        project: string({ description: "Optional project slug (sent as Orble-Project header)." }).optional(),
        body: json().optional(),
      }),
    },
    async (ctx, { method, path, project, body }) => {
      const m = method.toUpperCase();
      if (m !== "GET" && m !== "POST" && m !== "PATCH" && m !== "PUT" && m !== "DELETE") {
        throw new Error(`Unsupported HTTP method: ${method}`);
      }
      if (!path.startsWith("/v1/") || path.includes("://") || path.includes("..")) {
        throw new Error("Path must start with /v1/ and cannot contain '..' or a URL scheme.");
      }
      return v1Request(ctx, account, m, path, { body, project });
    },
  );

  return router(
    {
      me,
      projects,
      boxes,
      exec,
      files,
      ports,
      snapshots,
      egress,
      networks,
      secrets,
      sshKeys,
      request,
    },
    {
      title: "Orble v1 REST",
      description:
        "Complete project-scoped Orble /v1 REST API (100% parity with MCP + SDK + Pro features: boxes, exec, files, ports, snapshots, egress, networks, secrets, SSH keys, VNC URL, and /v1 escape hatch).",
    },
  );
}
