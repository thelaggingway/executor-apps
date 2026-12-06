import {
  ProviderError,
  accountRouter,
  defineApp,
  json,
  mutation,
  number,
  object,
  query,
  record,
  router,
  string,
  toolAnnotations,
  withApprovals,
  type JsonValue,
  type QueryContext,
} from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { policy } from "./policy.js";
import {
  ampExternal,
  ampHeaders,
  mcpHeaders,
  mcpUrl,
  normalizeOrigin,
  provider,
  type AmpExternalAccount,
} from "./provider.js";
import { ampExternalSkill } from "./skills.js";

interface FetchCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

function encodeSeg(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "." || trimmed === ".." || trimmed.includes("/")) {
    throw new Error(`Invalid ${field}: must be a single non-empty identifier.`);
  }
  return encodeURIComponent(trimmed);
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

async function ampRequest(
  ctx: FetchCtx,
  account: AmpExternalAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  const origin = normalizeOrigin(account.fields.baseUrl);
  const headers: Record<string, string> = { ...ampHeaders(account) };
  let encodedBody: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    encodedBody = JSON.stringify(body);
  }
  const response = await ctx.fetch(`${origin}/api/v2${path}`, {
    method,
    signal: ctx.signal,
    headers,
    ...(encodedBody !== undefined ? { body: encodedBody } : {}),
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
    throw new Error(`Amp API ${method} /api/v2${path} failed (${response.status}): ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`);
  }
  return parsed;
}

function createThreadsRouter(account: AmpExternalAccount) {
  return router({
    list_workspace: query(
      {
        description: "List workspace threads (GET /api/v2/workspace/threads).",
        input: object({
          limit: number().optional(),
          cursor: string().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "GET", `/workspace/threads${buildQuery({ limit: input.limit, cursor: input.cursor })}`),
    ),

    list_user: query(
      {
        description: "List the authenticated user's threads (GET /api/v2/user/threads).",
        input: object({
          limit: number().optional(),
          cursor: string().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "GET", `/user/threads${buildQuery({ limit: input.limit, cursor: input.cursor })}`),
    ),

    create: mutation(
      {
        description: "Create a new Amp thread (POST /api/v2/threads; requires PAT with amp.api:threads:write).",
        input: object({
          payload: record(json()),
        }),
      },
      (ctx, input) => ampRequest(ctx, account, "POST", "/threads", input.payload),
    ),

    metadata: query(
      {
        description: "Get thread metadata (GET /api/v2/threads/{threadID}/metadata).",
        input: object({ thread_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "GET", `/threads/${encodeSeg(input.thread_id, "thread_id")}/metadata`),
    ),

    messages_list: query(
      {
        description: "List messages in a thread (GET /api/v2/threads/{threadID}/messages).",
        input: object({
          thread_id: string({ minLength: 1 }),
          limit: number().optional(),
          cursor: string().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/threads/${encodeSeg(input.thread_id, "thread_id")}/messages${buildQuery({ limit: input.limit, cursor: input.cursor })}`,
        ),
    ),

    message_post: mutation(
      {
        description: "Post a message to an existing thread (POST /api/v2/threads/{threadID}/messages).",
        input: object({
          thread_id: string({ minLength: 1 }),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "POST", `/threads/${encodeSeg(input.thread_id, "thread_id")}/messages`, input.payload),
    ),

    usage: query(
      {
        description: "Get token & credit usage for a thread (GET /api/v2/threads/{threadID}/usage).",
        input: object({ thread_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "GET", `/threads/${encodeSeg(input.thread_id, "thread_id")}/usage`),
    ),

    delete_thread: mutation(
      {
        description: "Delete a thread (DELETE /api/v2/threads/{threadID}). Requires user approval.",
        input: object({ thread_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "DELETE", `/threads/${encodeSeg(input.thread_id, "thread_id")}`),
    ),
  });
}

function createProjectsRouter(account: AmpExternalAccount) {
  return router({
    list_workspace: query(
      {
        description: "List workspace projects (GET /api/v2/workspace/projects).",
        input: object({}),
      },
      (ctx) => ampRequest(ctx, account, "GET", "/workspace/projects"),
    ),

    get: query(
      {
        description: "Get a project by ID (GET /api/v2/projects/{projectID}).",
        input: object({ project_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "GET", `/projects/${encodeSeg(input.project_id, "project_id")}`),
    ),

    repo_search_commits: query(
      {
        description: "Search commits in an Amp-hosted project repository.",
        input: object({
          project_id: string({ minLength: 1 }),
          query: string({ minLength: 1 }),
          limit: number().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/workspace/projects/${encodeSeg(input.project_id, "project_id")}/repository/commits/search${buildQuery({ query: input.query, limit: input.limit })}`,
        ),
    ),

    repo_search_content: query(
      {
        description: "Search file contents in an Amp-hosted project repository.",
        input: object({
          project_id: string({ minLength: 1 }),
          query: string({ minLength: 1 }),
          limit: number().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/workspace/projects/${encodeSeg(input.project_id, "project_id")}/repository/content/search${buildQuery({ query: input.query, limit: input.limit })}`,
        ),
    ),

    repo_search_paths: query(
      {
        description: "Search file paths in an Amp-hosted project repository.",
        input: object({
          project_id: string({ minLength: 1 }),
          query: string({ minLength: 1 }),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/workspace/projects/${encodeSeg(input.project_id, "project_id")}/repository/paths/search${buildQuery({ query: input.query })}`,
        ),
    ),

    repo_diff: query(
      {
        description: "Compare two commits/refs in an Amp-hosted project repository.",
        input: object({
          project_id: string({ minLength: 1 }),
          base: string({ minLength: 1 }),
          head: string({ minLength: 1 }),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/workspace/projects/${encodeSeg(input.project_id, "project_id")}/repository/diff${buildQuery({ base: input.base, head: input.head })}`,
        ),
    ),

    repo_list_root: query(
      {
        description: "List root entries of an Amp-hosted project repository.",
        input: object({
          project_id: string({ minLength: 1 }),
          ref: string().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/workspace/projects/${encodeSeg(input.project_id, "project_id")}/repository/contents${buildQuery({ ref: input.ref })}`,
        ),
    ),

    repo_get_contents: query(
      {
        description: "Read a file or directory at a path in an Amp-hosted project repository.",
        input: object({
          project_id: string({ minLength: 1 }),
          path: string({ minLength: 1 }),
          ref: string().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/workspace/projects/${encodeSeg(input.project_id, "project_id")}/repository/contents/${encodeURIComponent(input.path)}${buildQuery({ ref: input.ref })}`,
        ),
    ),
  });
}

function createWorkspaceRouter(account: AmpExternalAccount) {
  return router({
    actor: query(
      {
        description: "Inspect the authenticated actor, workspace, and granted scopes (GET /api/v2/actor).",
        input: object({}),
      },
      (ctx) => ampRequest(ctx, account, "GET", "/actor"),
    ),

    members_list: query(
      {
        description: "List workspace members (GET /api/v2/workspace/members).",
        input: object({}),
      },
      (ctx) => ampRequest(ctx, account, "GET", "/workspace/members"),
    ),

    analytics_daily_usage: query(
      {
        description: "Get workspace daily usage analytics (GET /api/v2/workspace/analytics/daily-usage).",
        input: object({
          start_date: string().optional(),
          end_date: string().optional(),
        }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "GET",
          `/workspace/analytics/daily-usage${buildQuery({ startDate: input.start_date, endDate: input.end_date })}`,
        ),
    ),

    groups_list: query(
      {
        description: "List workspace groups (GET /api/v2/workspace/groups).",
        input: object({}),
      },
      (ctx) => ampRequest(ctx, account, "GET", "/workspace/groups"),
    ),

    group_create: mutation(
      {
        description: "Create a workspace group (POST /api/v2/workspace/groups). Requires user approval.",
        input: object({ payload: record(json()) }),
      },
      (ctx, input) => ampRequest(ctx, account, "POST", "/workspace/groups", input.payload),
    ),

    group_delete: mutation(
      {
        description: "Delete a workspace group (DELETE /api/v2/workspace/groups/{groupID}). Requires user approval.",
        input: object({ group_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        ampRequest(ctx, account, "DELETE", `/workspace/groups/${encodeSeg(input.group_id, "group_id")}`),
    ),

    entitlements_list: query(
      {
        description: "List workspace entitlements (GET /api/v2/workspace/entitlements).",
        input: object({}),
      },
      (ctx) => ampRequest(ctx, account, "GET", "/workspace/entitlements"),
    ),

    entitlement_delete: mutation(
      {
        description: "Delete a workspace entitlement. Requires user approval.",
        input: object({ entitlement_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        ampRequest(
          ctx,
          account,
          "DELETE",
          `/workspace/entitlements/${encodeSeg(input.entitlement_id, "entitlement_id")}`,
        ),
    ),
  });
}

function createInferenceRouter(account: AmpExternalAccount) {
  return router({
    models: query(
      {
        description: "List available Amp inference models (GET /api/v2/inference/models).",
        input: object({}),
      },
      (ctx) => ampRequest(ctx, account, "GET", "/inference/models"),
    ),

    complete: mutation(
      {
        description: "Run an Amp inference request (POST /api/v2/inference).",
        input: object({ payload: record(json()) }),
      },
      (ctx, input) => ampRequest(ctx, account, "POST", "/inference", input.payload),
    ),

    embeddings: mutation(
      {
        description: "Generate embeddings via Amp (POST /api/v2/inference/embeddings).",
        input: object({ payload: record(json()) }),
      },
      (ctx, input) => ampRequest(ctx, account, "POST", "/inference/embeddings", input.payload),
    ),

    decisions: mutation(
      {
        description: "Run structured decisions via Amp (POST /api/v2/inference/decisions).",
        input: object({ payload: record(json()) }),
      },
      (ctx, input) => ampRequest(ctx, account, "POST", "/inference/decisions", input.payload),
    ),
  });
}

const requirements = {
  user: {
    accounts: {
      service: provider.many(),
      amp: ampExternal.many(),
    },
  },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#111311"/><path d="M18 46 32 16l14 30h-6l-8-18-8 18h-6Z" fill="#f97316"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

type Context = QueryContext<typeof requirements>;

export const overview = query(
  {
    description: "Summarize every linked Amp External API account: actor/scopes, recent user threads, and workspace projects.",
    input: object({}),
  },
  async (ctx: Context) => {
    const accounts = ctx.user?.accounts.amp ?? [];
    const workspaces = await Promise.all(
      accounts.map(async (account) => {
        const errors: string[] = [];
        const safe = <T,>(label: string, fn: () => Promise<T>) =>
          fn().catch((e) => {
            errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
          });
        const [actor, threads, projects] = await Promise.all([
          safe("actor", () => ampRequest(ctx, account, "GET", "/actor")),
          safe("threads", () => ampRequest(ctx, account, "GET", "/user/threads?limit=10")),
          safe("projects", () => ampRequest(ctx, account, "GET", "/workspace/projects")),
        ]);
        return { accountId: account.id, label: String(account.fields.label), actor, threads, projects, errors };
      }),
    );
    return { workspaces };
  },
);

export default defineApp(requirements, async (ctx) => {
  const mcpAccounts = ctx.user?.accounts.service ?? [];
  const apiAccounts = ctx.user?.accounts.amp ?? [];
  return {
    skills: [await ampExternalSkill],
    tools: router({
      overview,
      mcp: router(
        await accountRouter(
          mcpAccounts,
          async (account) =>
            withApprovals(
              await mcpRouter({
                url: mcpUrl,
                account,
                cache: ctx.cache,
                headers: mcpHeaders(account),
                signal: ctx.signal,
              }),
              (tool) => (toolAnnotations(tool)?.destructiveHint === true ? always() : undefined),
            ),
          { signal: ctx.signal },
        ),
        {
          title: "Amp MCP (Puck & Orbs)",
          description: "Amp's hosted remote MCP server (https://ampcode.com/mcp): Puck assistant and Orbs cloud environments.",
        },
      ),
      threads: router(
        await accountRouter(apiAccounts, async (a) => withApprovals(createThreadsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Amp Threads", description: "List, create, read, message, check usage, and delete Amp threads." },
      ),
      projects: router(
        await accountRouter(apiAccounts, async (a) => withApprovals(createProjectsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Amp Projects & Repos", description: "Inspect Amp projects and search/diff/read Amp-hosted repositories." },
      ),
      workspace: router(
        await accountRouter(apiAccounts, async (a) => withApprovals(createWorkspaceRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Amp Workspace", description: "Actor/scopes, members, daily analytics, groups, and entitlements." },
      ),
      inference: router(
        await accountRouter(apiAccounts, async (a) => withApprovals(createInferenceRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Amp Inference", description: "Amp /api/v2/inference models, completions, embeddings, and decisions." },
      ),
    }),
  };
});
