import {
  ProviderError,
  accountRouter,
  boolean,
  defineApp,
  json,
  mutation,
  number,
  object,
  query,
  record,
  router,
  string,
  withApprovals,
  type JsonValue,
  type QueryContext,
} from "apps";
import { policy } from "./policy.js";
import { bridgeBaseUrl, bridgeHeaders, t3Bridge, type T3BridgeAccount } from "./provider.js";
import { t3CodeSkill } from "./skills.js";

interface FetchCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

const ENV_DESC = "Target T3 Code VPS environment: `lucky-fox` (default) or `clever-otter` (`noble-meerkat` is ring-fenced & detached).";

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

async function bridgeRequest(
  ctx: FetchCtx,
  account: T3BridgeAccount,
  method: "GET" | "POST",
  path: string,
  options?: {
    readonly params?: Record<string, string | number | boolean | undefined>;
    readonly body?: unknown;
  },
): Promise<JsonValue> {
  const base = bridgeBaseUrl(account);
  const clean = path.replace(/^\/+/, "");
  const qs = options?.params ? buildQuery(options.params) : "";
  const url = `${base}/${clean}${qs}`;

  const headers: Record<string, string> = { ...bridgeHeaders(account) };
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

  if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
  if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
  if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });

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
    throw new Error(
      `T3 Bridge ${method} ${path} failed (${response.status}): ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`,
    );
  }
  return parsed;
}

function createEnvironmentsRouter(account: T3BridgeAccount) {
  return router({
    list: query(
      {
        description: "Check reachability, T3 server version, environmentId, and scoped token expiry for all 3 VPSes.",
        input: object({}),
      },
      (ctx) => bridgeRequest(ctx, account, "GET", "/v1/environments"),
    ),
  });
}

function createCapabilitiesRouter(account: T3BridgeAccount) {
  return router({
    list: query(
      {
        description:
          "List enabled T3 Code agent providers (Antigravity, Claude, Codex, OpenCode, Pi, Perch, Mistral Vibe), available models, and model options on a VPS.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          provider: string({
            description:
              "Optional provider filter substring (e.g. `claude`, `codex`, `antigravity`, `opencode`, `pi`, `perch`, `mistral`).",
          }).optional(),
          q: string({
            description: "Optional model id/name substring filter (e.g. `opus`, `gpt-6`, `gemini-4`, `bifrost`).",
          }).optional(),
          maxModels: number({ description: "Max models returned per provider (1-200, default 25)." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "GET", "/v1/capabilities", {
          params: {
            env: input.env,
            provider: input.provider,
            q: input.q,
            maxModels: input.maxModels,
          },
        }),
    ),
  });
}

function createProjectsRouter(account: T3BridgeAccount) {
  return router({
    list: query(
      {
        description: "List registered T3 Code projects on a VPS, optionally filtered by title or workspace path.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          q: string({ description: "Optional substring filter on project title or workspaceRoot." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "GET", "/v1/projects", {
          params: { env: input.env, q: input.q },
        }),
    ),

    add: mutation(
      {
        description: "Register an existing folder on a VPS as a T3 Code project.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          title: string({ description: "Display title for the project.", minLength: 1 }),
          workspaceRoot: string({ description: "Absolute path on the target VPS.", minLength: 1 }),
          createWorkspaceRootIfMissing: boolean({
            description: "Create the directory if it does not exist yet (default false).",
          }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "POST", "/v1/projects", {
          body: {
            env: input.env,
            title: input.title,
            workspaceRoot: input.workspaceRoot,
            ...(input.createWorkspaceRootIfMissing !== undefined
              ? { createWorkspaceRootIfMissing: input.createWorkspaceRootIfMissing }
              : {}),
          },
        }),
    ),
  });
}

function createThreadsRouter(account: T3BridgeAccount) {
  return router({
    list: query(
      {
        description: "List T3 Code threads newest-first on a VPS, with optional filters by project, status, or title.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          projectId: string({ description: "Filter to a specific projectId." }).optional(),
          status: string({
            description: "Optional status filter (e.g. `running`, `waiting`, `completed`, `failed`, `idle`).",
          }).optional(),
          q: string({ description: "Optional substring filter on thread title." }).optional(),
          includeSettled: boolean({ description: "Include settled threads (default true)." }).optional(),
          limit: number({ description: "Max threads to return (1-200, default 30)." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "GET", "/v1/threads", {
          params: {
            env: input.env,
            projectId: input.projectId,
            status: input.status,
            q: input.q,
            includeSettled: input.includeSettled,
            limit: input.limit,
          },
        }),
    ),

    search: query(
      {
        description: "Full-text search across thread titles and messages on a VPS.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          q: string({ description: "Search query string.", minLength: 1 }),
          projectId: string({ description: "Optional projectId scope." }).optional(),
          titlesOnly: boolean({ description: "Search titles only instead of full message history." }).optional(),
          limit: number({ description: "Max results (1-100, default 20)." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "GET", "/v1/threads/search", {
          params: {
            env: input.env,
            q: input.q,
            projectId: input.projectId,
            titlesOnly: input.titlesOnly,
            limit: input.limit,
          },
        }),
    ),

    read: query(
      {
        description: "Read a T3 Code thread's metadata, current status, clickable link, and latest messages/items.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          threadId: string({ description: "Thread ID to read.", minLength: 1 }),
          messages: number({ description: "How many latest items to return (1-100, default 20)." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "GET", `/v1/threads/${encodeURIComponent(input.threadId)}`, {
          params: { env: input.env, messages: input.messages },
        }),
    ),

    diff: query(
      {
        description: "Get the full git diff produced by a T3 Code thread.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          threadId: string({ description: "Thread ID.", minLength: 1 }),
          toTurnCount: number({ description: "Optional turn count ceiling (defaults to latest turn)." }).optional(),
          ignoreWhitespace: boolean({ description: "Ignore whitespace changes in diff." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "GET", `/v1/threads/${encodeURIComponent(input.threadId)}/diff`, {
          params: {
            env: input.env,
            toTurnCount: input.toTurnCount,
            ignoreWhitespace: input.ignoreWhitespace,
          },
        }),
    ),

    start: mutation(
      {
        description:
          "Start a new T3 Code thread on a VPS with an explicit agent provider, model, optional reasoning options, and optional isolated git worktree/branch.",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          projectId: string({ description: "Target projectId (from `projects.list`).", minLength: 1 }),
          message: string({ description: "Initial prompt/instructions for the agent.", minLength: 1 }),
          provider: string({
            description:
              "Provider instanceId (e.g. `claudeAgent`, `codex`, `antigravity`, `opencode`, `pi`, `acpRegistry_perch`, `acpRegistry_mistral_vibe`). Default `claudeAgent`.",
          }).optional(),
          model: string({
            description:
              "Exact model slug from `capabilities.list` (e.g. `claude-opus-5-5`, `gpt-6.2-sol`, `gemini-4-neon`).",
            minLength: 1,
          }),
          options: record(json()).optional(),
          title: string({ description: "Optional thread title (defaults to first line of message)." }).optional(),
          generateTitle: boolean({ description: "Auto-generate a title from the message." }).optional(),
          runtimeMode: string({
            description:
              "Runtime permission mode: `approval-required`, `auto-accept-edits`, `auto`, or `full-access` (default).",
          }).optional(),
          interactionMode: string({ description: "`default` (default) or `plan`." }).optional(),
          worktreeBaseRef: string({
            description:
              "Optional git ref (e.g. `origin/main` or `main`) to create an isolated git worktree for this thread.",
          }).optional(),
          branch: string({ description: "Optional git branch name for the worktree or checkout." }).optional(),
          startFromOrigin: boolean({ description: "Fetch and branch from origin when creating a worktree." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "POST", "/v1/threads", {
          body: {
            env: input.env,
            projectId: input.projectId,
            message: input.message,
            provider: input.provider,
            model: input.model,
            ...(input.options !== undefined ? { options: input.options } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.generateTitle !== undefined ? { generateTitle: input.generateTitle } : {}),
            ...(input.runtimeMode !== undefined ? { runtimeMode: input.runtimeMode } : {}),
            ...(input.interactionMode !== undefined ? { interactionMode: input.interactionMode } : {}),
            ...(input.worktreeBaseRef !== undefined ? { worktreeBaseRef: input.worktreeBaseRef } : {}),
            ...(input.branch !== undefined ? { branch: input.branch } : {}),
            ...(input.startFromOrigin !== undefined ? { startFromOrigin: input.startFromOrigin } : {}),
          },
        }),
    ),

    send: mutation(
      {
        description:
          "Send a follow-up message to an existing T3 Code thread (optionally switching model, clearing context, or requiring a JSON outputSchema).",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          threadId: string({ description: "Target threadId.", minLength: 1 }),
          message: string({ description: "Follow-up message text.", minLength: 1 }),
          provider: string({ description: "Optional provider instanceId override (pass with `model`)." }).optional(),
          model: string({ description: "Optional model slug override (pass with `provider`)." }).optional(),
          options: record(json()).optional(),
          freshContext: boolean({
            description: "Start a fresh provider session without earlier context (like /clear).",
          }).optional(),
          outputSchema: record(json()).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "POST", `/v1/threads/${encodeURIComponent(input.threadId)}/messages`, {
          body: {
            env: input.env,
            message: input.message,
            ...(input.provider !== undefined ? { provider: input.provider } : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(input.options !== undefined ? { options: input.options } : {}),
            ...(input.freshContext !== undefined ? { freshContext: input.freshContext } : {}),
            ...(input.outputSchema !== undefined ? { outputSchema: input.outputSchema } : {}),
          },
        }),
    ),

    stop: mutation(
      {
        description:
          "Stop a running T3 Code thread turn (graceful stop by default, or `force: true` to force-stop its agent process).",
        input: object({
          env: string({ description: ENV_DESC }).optional(),
          threadId: string({ description: "Thread ID to stop.", minLength: 1 }),
          force: boolean({
            description: "Force-stop the underlying agent process instead of graceful stop.",
          }).optional(),
          reason: string({ description: "Optional stop reason." }).optional(),
          runId: string({ description: "Optional runId guard when `force: true`." }).optional(),
        }),
      },
      (ctx, input) =>
        bridgeRequest(ctx, account, "POST", `/v1/threads/${encodeURIComponent(input.threadId)}/stop`, {
          body: {
            env: input.env,
            ...(input.force !== undefined ? { force: input.force } : {}),
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
            ...(input.runId !== undefined ? { runId: input.runId } : {}),
          },
        }),
    ),
  });
}

const requirements = {
  user: {
    accounts: {
      t3Bridge: t3Bridge.many(),
    },
  },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#111827"/><text x="32" y="42" text-anchor="middle" font-family="monospace" font-weight="700" font-size="28" fill="#38bdf8">T3</text></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

const overview = query(
  {
    description:
      "Fleet-wide (or single-VPS) status snapshot: reachability, project & thread counts by status, active/waiting/failed threads with T3 links, and scoped token expiry.",
    input: object({
      env: string({ description: `Optional single environment filter. ${ENV_DESC}` }).optional(),
    }),
  },
  async (ctx: QueryContext<typeof requirements>, input) => {
    const accounts = ctx.user?.accounts.t3Bridge ?? [];
    const bridges = await Promise.all(
      accounts.map(async (account) => {
        const data = await bridgeRequest(ctx, account, "GET", "/v1/overview", {
          params: { env: input.env },
        });
        return {
          accountId: account.id,
          label: String(account.fields.label ?? "T3 Bridge"),
          data,
        };
      }),
    );
    return { bridges };
  },
);

export default defineApp(requirements, async (ctx) => {
  const accounts = ctx.user?.accounts.t3Bridge ?? [];
  return {
    skills: [await t3CodeSkill],
    tools: router({
      overview,
      environments: router(
        await accountRouter(accounts, async (a) => withApprovals(createEnvironmentsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "T3 Code Environments", description: "Reachability, server version, and token expiry across VPSes." },
      ),
      capabilities: router(
        await accountRouter(accounts, async (a) => withApprovals(createCapabilitiesRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "T3 Code Capabilities", description: "Enabled agent providers, models, and reasoning options." },
      ),
      projects: router(
        await accountRouter(accounts, async (a) => withApprovals(createProjectsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "T3 Code Projects", description: "List and register T3 Code projects on a VPS." },
      ),
      threads: router(
        await accountRouter(accounts, async (a) => withApprovals(createThreadsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "T3 Code Threads", description: "List, search, read, diff, start, message, and stop T3 threads." },
      ),
    }),
  };
});
