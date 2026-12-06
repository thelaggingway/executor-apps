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
import { DAYTONA_API_BASE, bearerHeaders, type OrbleApiAccount } from "./provider.js";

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

function assertAllowedOrbleUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid toolbox proxy URL: ${rawUrl}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || (host !== "orble.tech" && host !== "api.orble.tech")) {
    throw new Error(`Toolbox proxy URL host not allowed: ${parsed.hostname}`);
  }
  return rawUrl.replace(/\/+$/, "");
}

async function rawRequest(
  ctx: FetchCtx,
  account: OrbleApiAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  fullUrl: string,
  body?: unknown,
  project?: string,
): Promise<JsonValue> {
  const headers: Record<string, string> = {
    ...bearerHeaders(account),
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

  const response = await ctx.fetch(fullUrl, {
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

  const contentType = response.headers.get("content-type") ?? "";
  if (response.ok && contentType.startsWith("image/")) {
    const buf = new Uint8Array(await response.arrayBuffer());
    let binary = "";
    for (let i = 0; i < buf.length; i++) {
      binary += String.fromCharCode(buf[i]!);
    }
    return {
      mimeType: contentType.split(";")[0]!.trim(),
      bytes: buf.length,
      base64: btoa(binary),
    };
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
        ? `Orble Daytona API error (${response.status}): ${detail.slice(0, 500)}`
        : `Orble Daytona API error (${response.status}).`,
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

async function controlRequest(
  ctx: FetchCtx,
  account: OrbleApiAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  project?: string,
): Promise<JsonValue> {
  return rawRequest(ctx, account, method, `${DAYTONA_API_BASE}${path}`, body, project);
}

async function resolveToolboxBase(
  ctx: FetchCtx,
  account: OrbleApiAccount,
  sandbox: string,
): Promise<string> {
  const seg = encodeSeg(sandbox, "sandbox");
  const res = (await controlRequest(
    ctx,
    account,
    "GET",
    `/sandbox/${seg}/toolbox-proxy-url`,
  )) as { readonly url?: string };
  if (!res || typeof res.url !== "string" || res.url.trim() === "") {
    throw new Error(`Orble did not return a toolbox proxy URL for sandbox '${sandbox}'.`);
  }
  const proxyBase = assertAllowedOrbleUrl(res.url);
  return `${proxyBase}/${seg}`;
}

async function toolboxRequest(
  ctx: FetchCtx,
  account: OrbleApiAccount,
  sandbox: string,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  const base = await resolveToolboxBase(ctx, account, sandbox);
  return rawRequest(ctx, account, method, `${base}${path}`, body);
}

export function createDaytonaRouter(account: OrbleApiAccount) {
  const sandboxes = router(
    {
      list: query(
        {
          description: "List sandboxes via Orble's Daytona API (GET /sandbox).",
          input: object({
            labels: string({ description: "Optional JSON-encoded labels filter." }).optional(),
            project: string({ description: "Optional project slug (Orble-Project header)." }).optional(),
          }),
        },
        async (ctx, { labels, project }) =>
          controlRequest(ctx, account, "GET", `/sandbox${buildQuery({ labels })}`, undefined, project),
      ),

      get: query(
        {
          description: "Get a sandbox by ID or name (GET /sandbox/{sandbox}).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          controlRequest(ctx, account, "GET", `/sandbox/${encodeSeg(sandbox, "sandbox")}`),
      ),

      create: mutation(
        {
          description:
            "Create a sandbox via Orble's Daytona API with CPU/memory sizing, labels, auto-stop/auto-delete, preview visibility, and Pro egress rules.",
          input: object({
            name: string({ description: "Optional sandbox name." }).optional(),
            snapshot: string({ description: "Optional snapshot name." }).optional(),
            cpu: number({ description: "Requested vCPUs (mapped to smallest matching Orble size)." }).optional(),
            memory: number({ description: "Requested RAM in GiB." }).optional(),
            disk: number({ description: "Requested disk in GiB." }).optional(),
            labels: record(string()).optional(),
            env: record(string()).optional(),
            public: boolean({ description: "Make preview links public by default." }).optional(),
            autoStopInterval: number({ description: "Auto-stop idle interval in minutes (0 disables)." }).optional(),
            autoDeleteInterval: number({ description: "Auto-delete interval in minutes." }).optional(),
            networkBlockAll: boolean({ description: "Block all outbound internet except allowlist (Orble Pro)." }).optional(),
            networkAllowList: string({ description: "Comma-separated CIDR/IP allowlist (Orble Pro)." }).optional(),
          }),
        },
        async (ctx, input) =>
          controlRequest(ctx, account, "POST", "/sandbox", stripUndefined(input)),
      ),

      start: mutation(
        {
          description: "Start a stopped/suspended sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          controlRequest(ctx, account, "POST", `/sandbox/${encodeSeg(sandbox, "sandbox")}/start`),
      ),

      stop: mutation(
        {
          description: "Stop/suspend a running sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          controlRequest(ctx, account, "POST", `/sandbox/${encodeSeg(sandbox, "sandbox")}/stop`),
      ),

      fork: mutation(
        {
          description: "Fork a sandbox (preserves disk, memory, and running processes).",
          input: object({
            sandbox: string({ minLength: 1, description: "Source sandbox ID or name." }),
            name: string({ description: "Optional name for the forked sandbox." }).optional(),
          }),
        },
        async (ctx, { sandbox, name }) =>
          controlRequest(
            ctx,
            account,
            "POST",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/fork`,
            stripUndefined({ name }),
          ),
      ),

      delete_sandbox: mutation(
        {
          description: "Permanently delete a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          controlRequest(ctx, account, "DELETE", `/sandbox/${encodeSeg(sandbox, "sandbox")}`),
      ),

      setLabels: mutation(
        {
          description: "Set or replace labels on a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            labels: record(string()),
          }),
        },
        async (ctx, { sandbox, labels }) =>
          controlRequest(ctx, account, "PUT", `/sandbox/${encodeSeg(sandbox, "sandbox")}/labels`, {
            labels,
          }),
      ),

      setAutostop: mutation(
        {
          description: "Configure auto-stop idle interval in minutes (0 disables).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            interval: number({ description: "Minutes before auto-stop (0 disables)." }),
          }),
        },
        async (ctx, { sandbox, interval }) =>
          controlRequest(
            ctx,
            account,
            "POST",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/autostop/${Math.trunc(interval)}`,
          ),
      ),

      setAutodelete: mutation(
        {
          description: "Configure auto-delete interval in minutes after stop.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            interval: number({ description: "Minutes before auto-delete (-1 disables)." }),
          }),
        },
        async (ctx, { sandbox, interval }) =>
          controlRequest(
            ctx,
            account,
            "POST",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/autodelete/${Math.trunc(interval)}`,
          ),
      ),

      setNetworkSettings: mutation(
        {
          description: "Update egress network settings on a running sandbox (Orble Pro).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            networkBlockAll: boolean({ description: "Block all outbound traffic not on allowlist." }).optional(),
            networkAllowList: string({ description: "Comma-separated CIDRs/IPs." }).optional(),
            domainAllowList: array(string()).optional(),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          controlRequest(
            ctx,
            account,
            "POST",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/network-settings`,
            stripUndefined(fields),
          ),
      ),

      getPreviewUrl: query(
        {
          description: "Get the HTTPS preview URL and token for a port on a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            port: number({ description: "Port number." }),
          }),
        },
        async (ctx, { sandbox, port }) =>
          controlRequest(
            ctx,
            account,
            "GET",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/ports/${Math.trunc(port)}/preview-url`,
          ),
      ),

      getSignedPreviewUrl: query(
        {
          description: "Get a time-limited signed preview URL for a port on a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            port: number({ description: "Port number." }),
            expiresInSeconds: number({ description: "Optional TTL in seconds." }).optional(),
          }),
        },
        async (ctx, { sandbox, port, expiresInSeconds }) =>
          controlRequest(
            ctx,
            account,
            "GET",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/ports/${Math.trunc(port)}/signed-preview-url${buildQuery({ expiresInSeconds })}`,
          ),
      ),

      getToolboxProxyUrl: query(
        {
          description: "Get the toolbox proxy base URL for a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          controlRequest(
            ctx,
            account,
            "GET",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/toolbox-proxy-url`,
          ),
      ),
    },
    {
      title: "Daytona Sandboxes",
      description: "Sandbox lifecycle, labels, auto-stop/delete, egress, and preview links.",
    },
  );

  const snapshots = router(
    {
      list: query(
        {
          description: "List snapshots via Daytona API.",
          input: object({}),
        },
        async (ctx) => controlRequest(ctx, account, "GET", "/snapshots"),
      ),

      create: mutation(
        {
          description: "Create a snapshot from a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            name: string({ description: "Optional snapshot name." }).optional(),
          }),
        },
        async (ctx, { sandbox, name }) =>
          controlRequest(
            ctx,
            account,
            "POST",
            `/sandbox/${encodeSeg(sandbox, "sandbox")}/snapshot`,
            stripUndefined({ name }),
          ),
      ),
    },
    {
      title: "Daytona Snapshots",
      description: "List and create snapshots via Daytona API.",
    },
  );

  const processRouter = router(
    {
      exec: mutation(
        {
          description: "Execute a shell command in a sandbox via Daytona toolbox (/process/execute).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            command: string({ minLength: 1, description: "Command to execute." }),
            cwd: string({ description: "Working directory." }).optional(),
            timeout: number({ description: "Timeout in seconds." }).optional(),
          }),
        },
        async (ctx, { sandbox, command, cwd, timeout }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            "/process/execute",
            stripUndefined({ command, cwd, timeout }),
          ),
      ),

      codeRun: mutation(
        {
          description:
            "Run code directly inside the sandbox via Daytona toolbox (/process/code-run) with optional argv and env.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            code: string({ minLength: 1, description: "Code snippet to execute." }),
            argv: array(string()).optional(),
            env: record(string()).optional(),
            timeout: number({ description: "Timeout in seconds." }).optional(),
          }),
        },
        async (ctx, { sandbox, code, argv, env, timeout }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            "/process/code-run",
            stripUndefined({ code, argv, env, timeout }),
          ),
      ),

      sessionCreate: mutation(
        {
          description: "Create a persistent background shell session in a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            sessionId: string({ minLength: 1, description: "Unique session identifier." }),
          }),
        },
        async (ctx, { sandbox, sessionId }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/process/session", { sessionId }),
      ),

      sessionList: query(
        {
          description: "List active shell sessions in a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          toolboxRequest(ctx, account, sandbox, "GET", "/process/session"),
      ),

      sessionGet: query(
        {
          description: "Get status and command history of a shell session.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            sessionId: string({ minLength: 1, description: "Session ID." }),
          }),
        },
        async (ctx, { sandbox, sessionId }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "GET",
            `/process/session/${encodeSeg(sessionId, "sessionId")}`,
          ),
      ),

      sessionExec: mutation(
        {
          description: "Run a command inside an existing persistent shell session (sync or async).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            sessionId: string({ minLength: 1, description: "Session ID." }),
            command: string({ minLength: 1, description: "Shell command." }),
            runAsync: boolean({ description: "Run asynchronously in the background." }).optional(),
          }),
        },
        async (ctx, { sandbox, sessionId, command, runAsync }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            `/process/session/${encodeSeg(sessionId, "sessionId")}/exec`,
            stripUndefined({ command, runAsync }),
          ),
      ),

      sessionCommandLogs: query(
        {
          description: "Fetch stdout/stderr logs for a command executed inside a session.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            sessionId: string({ minLength: 1, description: "Session ID." }),
            commandId: string({ minLength: 1, description: "Command ID." }),
          }),
        },
        async (ctx, { sandbox, sessionId, commandId }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "GET",
            `/process/session/${encodeSeg(sessionId, "sessionId")}/command/${encodeSeg(commandId, "commandId")}/logs`,
          ),
      ),

      delete_session: mutation(
        {
          description: "Delete a persistent shell session in a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            sessionId: string({ minLength: 1, description: "Session ID." }),
          }),
        },
        async (ctx, { sandbox, sessionId }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "DELETE",
            `/process/session/${encodeSeg(sessionId, "sessionId")}`,
          ),
      ),
    },
    {
      title: "Daytona Process & Sessions",
      description: "Shell execution, code_run, and persistent background sessions.",
    },
  );

  const files = router(
    {
      list: query(
        {
          description: "List files in a directory inside a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ description: "Directory path (default '.')." }).optional(),
          }),
        },
        async (ctx, { sandbox, path }) =>
          toolboxRequest(ctx, account, sandbox, "GET", `/files${buildQuery({ path: path ?? "." })}`),
      ),

      info: query(
        {
          description: "Get file metadata (size, permissions, type, modTime).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "File or directory path." }),
          }),
        },
        async (ctx, { sandbox, path }) =>
          toolboxRequest(ctx, account, sandbox, "GET", `/files/info${buildQuery({ path })}`),
      ),

      search: query(
        {
          description: "Search for files by glob/name pattern under a directory.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Root directory to search." }),
            pattern: string({ minLength: 1, description: "Filename/glob pattern." }),
          }),
        },
        async (ctx, { sandbox, path, pattern }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "GET",
            `/files/search${buildQuery({ path, pattern })}`,
          ),
      ),

      find: query(
        {
          description: "Search file contents (grep) for a pattern under a directory.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Directory or file path." }),
            pattern: string({ minLength: 1, description: "Text/regex pattern." }),
          }),
        },
        async (ctx, { sandbox, path, pattern }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "GET",
            `/files/find${buildQuery({ path, pattern })}`,
          ),
      ),

      replace: mutation(
        {
          description: "Search and replace text across one or more files.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            files: array(string()),
            pattern: string({ minLength: 1, description: "Pattern to find." }),
            newValue: string({ description: "Replacement string." }),
          }),
        },
        async (ctx, { sandbox, files: fileList, pattern, newValue }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/files/replace", {
            files: fileList,
            pattern,
            newValue,
          }),
      ),

      move: mutation(
        {
          description: "Move or rename a file or directory.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            source: string({ minLength: 1, description: "Source path." }),
            destination: string({ minLength: 1, description: "Destination path." }),
          }),
        },
        async (ctx, { sandbox, source, destination }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            `/files/move${buildQuery({ source, destination })}`,
          ),
      ),

      mkdir: mutation(
        {
          description: "Create a directory in a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Directory path." }),
            mode: string({ description: "Optional octal permissions (e.g. '0755')." }).optional(),
          }),
        },
        async (ctx, { sandbox, path, mode }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            `/files/folder${buildQuery({ path, mode })}`,
          ),
      ),
    },
    {
      title: "Daytona Files",
      description: "Directory listing, metadata, search/grep, replace, move, and mkdir.",
    },
  );

  const git = router(
    {
      clone: mutation(
        {
          description: "Clone a Git repository into a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            url: string({ minLength: 1, description: "Git repository URL." }),
            path: string({ minLength: 1, description: "Target directory path." }),
            branch: string({ description: "Optional branch to checkout." }).optional(),
            commitId: string({ description: "Optional commit SHA to checkout." }).optional(),
            username: string({ description: "Optional Git username." }).optional(),
            password: string({ description: "Optional Git token/password." }).optional(),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/git/clone", stripUndefined(fields)),
      ),

      status: query(
        {
          description: "Get Git status for a repository inside a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
          }),
        },
        async (ctx, { sandbox, path }) =>
          toolboxRequest(ctx, account, sandbox, "GET", `/git/status${buildQuery({ path })}`),
      ),

      branches: query(
        {
          description: "List Git branches in a repository.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
          }),
        },
        async (ctx, { sandbox, path }) =>
          toolboxRequest(ctx, account, sandbox, "GET", `/git/branches${buildQuery({ path })}`),
      ),

      createBranch: mutation(
        {
          description: "Create a new Git branch.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
            name: string({ minLength: 1, description: "New branch name." }),
          }),
        },
        async (ctx, { sandbox, path, name }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/git/branches", { path, name }),
      ),

      checkout: mutation(
        {
          description: "Checkout a Git branch.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
            branch: string({ minLength: 1, description: "Branch name." }),
          }),
        },
        async (ctx, { sandbox, path, branch }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/git/checkout", { path, branch }),
      ),

      add: mutation(
        {
          description: "Stage files in a Git repository.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
            files: array(string()),
          }),
        },
        async (ctx, { sandbox, path, files: fileList }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/git/add", { path, files: fileList }),
      ),

      commit: mutation(
        {
          description: "Commit staged changes in a Git repository.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
            message: string({ minLength: 1, description: "Commit message." }),
            author: string({ description: "Commit author name." }).optional(),
            email: string({ description: "Commit author email." }).optional(),
            allowEmpty: boolean({ description: "Allow empty commit." }).optional(),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/git/commit", stripUndefined(fields)),
      ),

      pull: mutation(
        {
          description: "Pull latest changes from remote.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
            username: string({ description: "Optional username." }).optional(),
            password: string({ description: "Optional token/password." }).optional(),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/git/pull", stripUndefined(fields)),
      ),

      push: mutation(
        {
          description: "Push commits to remote.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
            username: string({ description: "Optional username." }).optional(),
            password: string({ description: "Optional token/password." }).optional(),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/git/push", stripUndefined(fields)),
      ),

      history: query(
        {
          description: "Get commit history for a repository.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            path: string({ minLength: 1, description: "Repository path." }),
          }),
        },
        async (ctx, { sandbox, path }) =>
          toolboxRequest(ctx, account, sandbox, "GET", `/git/history${buildQuery({ path })}`),
      ),
    },
    {
      title: "Daytona Git",
      description: "Git clone, status, branches, checkout, add, commit, pull, push, and history.",
    },
  );

  const lsp = router(
    {
      start: mutation(
        {
          description: "Start a Language Server Protocol (LSP) server in a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            languageId: string({ minLength: 1, description: "Language ID (e.g. 'typescript', 'python')." }),
            pathToProject: string({ minLength: 1, description: "Project root path." }),
          }),
        },
        async (ctx, { sandbox, languageId, pathToProject }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/lsp/start", {
            languageId,
            pathToProject,
          }),
      ),

      stop: mutation(
        {
          description: "Stop an LSP server in a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            languageId: string({ minLength: 1, description: "Language ID." }),
            pathToProject: string({ minLength: 1, description: "Project root path." }),
          }),
        },
        async (ctx, { sandbox, languageId, pathToProject }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/lsp/stop", {
            languageId,
            pathToProject,
          }),
      ),

      didOpen: mutation(
        {
          description: "Notify LSP that a document was opened.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            languageId: string({ minLength: 1, description: "Language ID." }),
            pathToProject: string({ minLength: 1, description: "Project root path." }),
            uri: string({ minLength: 1, description: "Document file URI (e.g. file:///...)." }),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/lsp/did-open", fields),
      ),

      didClose: mutation(
        {
          description: "Notify LSP that a document was closed.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            languageId: string({ minLength: 1, description: "Language ID." }),
            pathToProject: string({ minLength: 1, description: "Project root path." }),
            uri: string({ minLength: 1, description: "Document file URI." }),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/lsp/did-close", fields),
      ),

      documentSymbols: query(
        {
          description: "List symbols in an open document via LSP.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            languageId: string({ minLength: 1, description: "Language ID." }),
            pathToProject: string({ minLength: 1, description: "Project root path." }),
            uri: string({ minLength: 1, description: "Document file URI." }),
          }),
        },
        async (ctx, { sandbox, languageId, pathToProject, uri }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "GET",
            `/lsp/document-symbols${buildQuery({ languageId, pathToProject, uri })}`,
          ),
      ),

      workspaceSymbols: query(
        {
          description: "Search workspace symbols via LSP.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            languageId: string({ minLength: 1, description: "Language ID." }),
            pathToProject: string({ minLength: 1, description: "Project root path." }),
            query: string({ description: "Symbol search query." }),
          }),
        },
        async (ctx, { sandbox, languageId, pathToProject, query: q }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "GET",
            `/lsp/workspacesymbols${buildQuery({ languageId, pathToProject, query: q })}`,
          ),
      ),

      completions: mutation(
        {
          description: "Get code completions at a document position via LSP.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            languageId: string({ minLength: 1, description: "Language ID." }),
            pathToProject: string({ minLength: 1, description: "Project root path." }),
            uri: string({ minLength: 1, description: "Document file URI." }),
            line: number({ description: "Zero-based line number." }),
            character: number({ description: "Zero-based character offset." }),
          }),
        },
        async (ctx, { sandbox, languageId, pathToProject, uri, line, character }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/lsp/completions", {
            languageId,
            pathToProject,
            uri,
            position: { line, character },
          }),
      ),
    },
    {
      title: "Daytona LSP",
      description: "Language Server Protocol code intelligence inside a sandbox.",
    },
  );

  const computerUse = router(
    {
      start: mutation(
        {
          description: "Start the virtual desktop / computer-use environment in a sandbox.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/computeruse/start"),
      ),

      stop: mutation(
        {
          description: "Stop the virtual desktop / computer-use environment.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/computeruse/stop"),
      ),

      status: query(
        {
          description: "Check computer-use desktop status.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          toolboxRequest(ctx, account, sandbox, "GET", "/computeruse/status"),
      ),

      displayInfo: query(
        {
          description: "Get display resolution and monitor information.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
          }),
        },
        async (ctx, { sandbox }) =>
          toolboxRequest(ctx, account, sandbox, "GET", "/computeruse/display/info"),
      ),

      screenshot: query(
        {
          description: "Take a screenshot of the sandbox desktop (returns base64 image).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            compressed: boolean({ description: "Use compressed JPEG/WebP endpoint if true." }).optional(),
            showCursor: boolean({ description: "Include mouse cursor in screenshot." }).optional(),
          }),
        },
        async (ctx, { sandbox, compressed, showCursor }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "GET",
            `${compressed ? "/computeruse/screenshot/compressed" : "/computeruse/screenshot"}${buildQuery({ showCursor })}`,
          ),
      ),

      mouseMove: mutation(
        {
          description: "Move mouse cursor to (x, y).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            x: number({ description: "X coordinate." }),
            y: number({ description: "Y coordinate." }),
          }),
        },
        async (ctx, { sandbox, x, y }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/computeruse/mouse/move", { x, y }),
      ),

      mouseClick: mutation(
        {
          description: "Click the mouse at (x, y).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            x: number({ description: "X coordinate." }),
            y: number({ description: "Y coordinate." }),
            button: string({ description: "Mouse button: 'left' (default), 'right', or 'middle'." }).optional(),
            double: boolean({ description: "Double-click if true." }).optional(),
          }),
        },
        async (ctx, { sandbox, x, y, button, double }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            "/computeruse/mouse/click",
            stripUndefined({ x, y, button, double }),
          ),
      ),

      mouseDrag: mutation(
        {
          description: "Drag the mouse from (startX, startY) to (endX, endY).",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            startX: number({ description: "Start X coordinate." }),
            startY: number({ description: "Start Y coordinate." }),
            endX: number({ description: "End X coordinate." }),
            endY: number({ description: "End Y coordinate." }),
            button: string({ description: "Mouse button (default 'left')." }).optional(),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            "/computeruse/mouse/drag",
            stripUndefined(fields),
          ),
      ),

      mouseScroll: mutation(
        {
          description: "Scroll at (x, y) in a given direction.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            x: number({ description: "X coordinate." }),
            y: number({ description: "Y coordinate." }),
            direction: string({ description: "Scroll direction: 'up' or 'down'." }),
            amount: number({ description: "Scroll amount." }).optional(),
          }),
        },
        async (ctx, { sandbox, ...fields }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            "/computeruse/mouse/scroll",
            stripUndefined(fields),
          ),
      ),

      keyboardType: mutation(
        {
          description: "Type text into the focused window.",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            text: string({ description: "Text to type." }),
            delay: number({ description: "Optional delay in ms between keystrokes." }).optional(),
          }),
        },
        async (ctx, { sandbox, text, delay }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            "/computeruse/keyboard/type",
            stripUndefined({ text, delay }),
          ),
      ),

      keyboardKey: mutation(
        {
          description: "Press a single key (e.g. 'Return', 'Tab', 'Escape').",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            key: string({ minLength: 1, description: "Key name." }),
            modifiers: array(string()).optional(),
          }),
        },
        async (ctx, { sandbox, key, modifiers }) =>
          toolboxRequest(
            ctx,
            account,
            sandbox,
            "POST",
            "/computeruse/keyboard/key",
            stripUndefined({ key, modifiers }),
          ),
      ),

      keyboardHotkey: mutation(
        {
          description: "Press a hotkey combination (e.g. 'ctrl+c', 'alt+tab').",
          input: object({
            sandbox: string({ minLength: 1, description: "Sandbox ID or name." }),
            keys: string({ minLength: 1, description: "Hotkey string, e.g. 'ctrl+s'." }),
          }),
        },
        async (ctx, { sandbox, keys }) =>
          toolboxRequest(ctx, account, sandbox, "POST", "/computeruse/keyboard/hotkey", { keys }),
      ),
    },
    {
      title: "Daytona Computer Use",
      description:
        "Virtual desktop start/stop, screenshots, mouse, and keyboard control (recordings and a11y tree are not supported on Orble).",
    },
  );

  const request = mutation(
    {
      description:
        "Escape hatch: call any Daytona control-plane endpoint (https://api.orble.tech/daytona<path>) or, when sandbox is provided, any toolbox endpoint on that sandbox.",
      input: object({
        method: string({ description: "HTTP method: GET, POST, PATCH, PUT, or DELETE." }),
        path: string({ minLength: 1, description: "Path starting with / (e.g. /sandbox or /process/execute)." }),
        sandbox: string({ description: "If set, routes to the sandbox's toolbox proxy URL." }).optional(),
        body: json().optional(),
      }),
    },
    async (ctx, { method, path, sandbox, body }) => {
      const m = method.toUpperCase();
      if (m !== "GET" && m !== "POST" && m !== "PATCH" && m !== "PUT" && m !== "DELETE") {
        throw new Error(`Unsupported HTTP method: ${method}`);
      }
      if (!path.startsWith("/") || path.includes("://") || path.includes("..")) {
        throw new Error("Path must start with / and cannot contain '..' or a URL scheme.");
      }
      if (sandbox) {
        return toolboxRequest(ctx, account, sandbox, m, path, body);
      }
      return controlRequest(ctx, account, m, path, body);
    },
  );

  return router(
    {
      sandboxes,
      snapshots,
      process: processRouter,
      files,
      git,
      lsp,
      computerUse,
      request,
    },
    {
      title: "Orble Daytona API",
      description:
        "Orble's Daytona-compatible REST & Toolbox API (https://api.orble.tech/daytona): sandboxes with labels/auto-stop/auto-delete, code_run, persistent sessions, file search/replace, Git, LSP, and Computer Use.",
    },
  );
}
