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
  withApprovals,
  type JsonValue,
  type QueryContext,
} from "apps";
import { policy } from "./policy.js";
import { HOPLITE_API_BASE, hoplite, hopliteHeaders, type HopliteAccount } from "./provider.js";
import { hopliteSkill } from "./skills.js";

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

async function hopRequest(
  ctx: FetchCtx,
  account: HopliteAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  const headers: Record<string, string> = { ...hopliteHeaders(account) };
  let encodedBody: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    encodedBody = JSON.stringify(body);
  }
  const response = await ctx.fetch(`${HOPLITE_API_BASE}${path}`, {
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
    throw new Error(
      `Hoplite API ${method} ${path} failed (${response.status}): ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`,
    );
  }
  return parsed;
}

function createReposRouter(account: HopliteAccount) {
  return router({
    installations: query(
      { description: "List GitHub App installations.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/source-control/github/installations"),
    ),
    list: query(
      { description: "List connected GitHub repositories.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/source-control/github/repositories"),
    ),
    branches: query(
      {
        description: "List branches for a connected GitHub repository.",
        input: object({ repo_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/source-control/github/repositories/${encodeSeg(input.repo_id, "repo_id")}/branches`),
    ),
    inspect: query(
      {
        description: "Inspect a connected GitHub repository.",
        input: object({ repo_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/source-control/github/repositories/${encodeSeg(input.repo_id, "repo_id")}/inspect`),
    ),
  });
}

function createProjectsRouter(account: HopliteAccount) {
  return router({
    list: query(
      { description: "List Hoplite projects.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/projects"),
    ),
    create: mutation(
      { description: "Create a Hoplite project.", input: object({ payload: record(json()) }) },
      (ctx, input) => hopRequest(ctx, account, "POST", "/api/projects", input.payload),
    ),
    get: query(
      { description: "Get a Hoplite project by ID.", input: object({ project_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/projects/${encodeSeg(input.project_id, "project_id")}`),
    ),
    update: mutation(
      {
        description: "Update a project's configuration.",
        input: object({ project_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "PATCH", `/api/projects/${encodeSeg(input.project_id, "project_id")}`, input.payload),
    ),
    delete_project: mutation(
      {
        description: "Delete a project. Requires user approval.",
        input: object({ project_id: string({ minLength: 1 }) }),
      },
      (ctx, input) => hopRequest(ctx, account, "DELETE", `/api/projects/${encodeSeg(input.project_id, "project_id")}`),
    ),
    repos_list: query(
      { description: "Read project repository bindings.", input: object({ project_id: string({ minLength: 1 }) }) },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/projects/${encodeSeg(input.project_id, "project_id")}/repositories`),
    ),
    repos_assign: mutation(
      {
        description: "Assign repositories to a project.",
        input: object({ project_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "PUT", `/api/projects/${encodeSeg(input.project_id, "project_id")}/repositories`, input.payload),
    ),
    env_list: query(
      { description: "List project environment variable names.", input: object({ project_id: string({ minLength: 1 }) }) },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/projects/${encodeSeg(input.project_id, "project_id")}/env-vars`),
    ),
    env_set: mutation(
      {
        description: "Set an encrypted project environment variable. Requires user approval.",
        input: object({
          project_id: string({ minLength: 1 }),
          key: string({ minLength: 1 }),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "PUT",
          `/api/projects/${encodeSeg(input.project_id, "project_id")}/env-vars/${encodeSeg(input.key, "key")}`,
          input.payload,
        ),
    ),
    env_delete: mutation(
      {
        description: "Delete a project environment variable. Requires user approval.",
        input: object({ project_id: string({ minLength: 1 }), key: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "DELETE",
          `/api/projects/${encodeSeg(input.project_id, "project_id")}/env-vars/${encodeSeg(input.key, "key")}`,
        ),
    ),
  });
}

function createThreadsRouter(account: HopliteAccount) {
  return router({
    list: query(
      {
        description: "List threads (optionally filtered by projectId/limit/cursor).",
        input: object({
          project_id: string().optional(),
          limit: number().optional(),
          cursor: string().optional(),
        }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "GET",
          `/api/threads${buildQuery({ projectId: input.project_id, limit: input.limit, cursor: input.cursor })}`,
        ),
    ),
    create: mutation(
      { description: "Create a managed cloud thread.", input: object({ payload: record(json()) }) },
      (ctx, input) => hopRequest(ctx, account, "POST", "/api/threads", input.payload),
    ),
    get: query(
      { description: "Get a thread by ID.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}`),
    ),
    update: mutation(
      {
        description: "Update thread state or spending limit.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "PATCH", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}`, input.payload),
    ),
    compact: mutation(
      { description: "Compact a thread's context.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/compact`, {}),
    ),
    messages_list: query(
      { description: "List messages in a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/messages`),
    ),
    message_send: mutation(
      {
        description: "Append/send a message to a thread.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/messages`, input.payload),
    ),
    export_transcript: query(
      { description: "Export a thread transcript.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/export`),
    ),
    runs_list: query(
      { description: "List runs for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/runs`),
    ),
    run_state: query(
      { description: "Read authoritative run state for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/run-state`),
    ),
    active_run: query(
      { description: "Read the active run identity for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/active-run`),
    ),
    stop: mutation(
      {
        description: "Stop an explicitly identified run on a thread.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()).optional() }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/stop`, input.payload ?? {}),
    ),
    retry: mutation(
      {
        description: "Retry a thread run.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()).optional() }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/retry`, input.payload ?? {}),
    ),
    run_failure: query(
      {
        description: "Inspect a failed run.",
        input: object({ thread_id: string({ minLength: 1 }), run_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "GET",
          `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/runs/${encodeSeg(input.run_id, "run_id")}/failure`,
        ),
    ),
    run_activity: query(
      {
        description: "Read tool activity for a run.",
        input: object({ thread_id: string({ minLength: 1 }), run_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "GET",
          `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/runs/${encodeSeg(input.run_id, "run_id")}/activity`,
        ),
    ),
    questions_list: query(
      { description: "List active structured questions waiting on a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/questions`),
    ),
    question_answer: mutation(
      {
        description: "Answer or decline a pending structured question on a thread.",
        input: object({
          thread_id: string({ minLength: 1 }),
          question_id: string({ minLength: 1 }),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "POST",
          `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/questions/${encodeSeg(input.question_id, "question_id")}`,
          input.payload,
        ),
    ),
    diff: query(
      { description: "Read the managed workspace diff for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/diff`),
    ),
    checkpoints_list: query(
      { description: "List durable checkpoints for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/checkpoints`),
    ),
    checkpoint_restore: mutation(
      {
        description: "Restore a durable checkpoint on a thread. Requires user approval.",
        input: object({ thread_id: string({ minLength: 1 }), checkpoint_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "POST",
          `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/checkpoints/${encodeSeg(input.checkpoint_id, "checkpoint_id")}/restore`,
          {},
        ),
    ),
    workspace_recovery_get: query(
      { description: "Read workspace recovery options for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/workspace/recovery`),
    ),
    workspace_recover: mutation(
      {
        description: "Recover or reset a thread workspace. Requires user approval.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/workspace/recovery`, input.payload),
    ),
    preview_get: query(
      { description: "Read managed preview state for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/preview`),
    ),
    preview_start: mutation(
      {
        description: "Start the managed preview for a thread.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()).optional() }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/preview/start`, input.payload ?? {}),
    ),
    preview_access: query(
      {
        description: "Issue short-lived preview gateway access for a thread.",
        input: object({ thread_id: string({ minLength: 1 }), frame_origin: string().optional() }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "GET",
          `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/preview/access${buildQuery({ frameOrigin: input.frame_origin })}`,
        ),
    ),
    usage: query(
      { description: "Read token and cost usage for a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/usage`),
    ),
  });
}

function createPrRouter(account: HopliteAccount) {
  return router({
    create: mutation(
      {
        description: "Create a pull request from a thread workspace.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()).optional() }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/pr`, input.payload ?? {}),
    ),
    mark_ready: mutation(
      { description: "Mark a draft pull request ready for review.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/pr/ready`, {}),
    ),
    status: query(
      { description: "Read pull request checks and reviews.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/pr/status`),
    ),
    comments: query(
      { description: "Read pull request comments.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/pr/comments`),
    ),
    merge: mutation(
      {
        description: "Merge or enqueue a pull request. Requires user approval.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()).optional() }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/pr/merge`, input.payload ?? {}),
    ),
    review_loop_get: query(
      { description: "Read managed PR review-loop state.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/pr/review-loop`),
    ),
    review_loop_update: mutation(
      {
        description: "Configure the managed PR review loop.",
        input: object({ thread_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "PATCH", `/api/threads/${encodeSeg(input.thread_id, "thread_id")}/pr/review-loop`, input.payload),
    ),
  });
}

function createSwarmsRouter(account: HopliteAccount) {
  return router({
    capabilities: query(
      { description: "Check whether swarms are enabled.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/swarms/capabilities"),
    ),
    list: query(
      { description: "List swarms.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/swarms"),
    ),
    create: mutation(
      { description: "Create a swarm.", input: object({ payload: record(json()) }) },
      (ctx, input) => hopRequest(ctx, account, "POST", "/api/swarms", input.payload),
    ),
    promote: mutation(
      { description: "Promote existing threads into a new swarm.", input: object({ payload: record(json()) }) },
      (ctx, input) => hopRequest(ctx, account, "POST", "/api/swarms/promote", input.payload),
    ),
    for_thread: query(
      { description: "Find the swarm directing a thread.", input: object({ thread_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/swarms/for-thread/${encodeSeg(input.thread_id, "thread_id")}`),
    ),
    get: query(
      { description: "Read a swarm by ID.", input: object({ swarm_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/swarms/${encodeSeg(input.swarm_id, "swarm_id")}`),
    ),
    update: mutation(
      {
        description: "Update, archive, or restore a swarm.",
        input: object({ swarm_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "PATCH", `/api/swarms/${encodeSeg(input.swarm_id, "swarm_id")}`, input.payload),
    ),
    message: mutation(
      {
        description: "Send a message to a swarm.",
        input: object({ swarm_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/swarms/${encodeSeg(input.swarm_id, "swarm_id")}/messages`, input.payload),
    ),
    stop: mutation(
      { description: "Stop the active swarm run.", input: object({ swarm_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "POST", `/api/swarms/${encodeSeg(input.swarm_id, "swarm_id")}/stop`, {}),
    ),
    children: query(
      { description: "List child threads belonging to a swarm.", input: object({ swarm_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/swarms/${encodeSeg(input.swarm_id, "swarm_id")}/children`),
    ),
    usage: query(
      { description: "Read cost and token usage for a swarm.", input: object({ swarm_id: string({ minLength: 1 }) }) },
      (ctx, input) => hopRequest(ctx, account, "GET", `/api/swarms/${encodeSeg(input.swarm_id, "swarm_id")}/usage`),
    ),
  });
}

function createAutomationsRouter(account: HopliteAccount) {
  return router({
    list: query(
      { description: "List managed automations for a project.", input: object({ project_id: string({ minLength: 1 }) }) },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/projects/${encodeSeg(input.project_id, "project_id")}/automations`),
    ),
    create: mutation(
      {
        description: "Create a managed automation for a project.",
        input: object({ project_id: string({ minLength: 1 }), payload: record(json()) }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "POST", `/api/projects/${encodeSeg(input.project_id, "project_id")}/automations`, input.payload),
    ),
    status: query(
      { description: "Read automation status for a project.", input: object({ project_id: string({ minLength: 1 }) }) },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/projects/${encodeSeg(input.project_id, "project_id")}/automations/status`),
    ),
    executions: query(
      {
        description: "Read recent executions of an automation.",
        input: object({ project_id: string({ minLength: 1 }), automation_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "GET",
          `/api/projects/${encodeSeg(input.project_id, "project_id")}/automations/${encodeSeg(input.automation_id, "automation_id")}/executions`,
        ),
    ),
    run: mutation(
      {
        description: "Trigger an automation run immediately.",
        input: object({
          project_id: string({ minLength: 1 }),
          automation_id: string({ minLength: 1 }),
          payload: record(json()).optional(),
        }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "POST",
          `/api/projects/${encodeSeg(input.project_id, "project_id")}/automations/${encodeSeg(input.automation_id, "automation_id")}/run`,
          input.payload ?? {},
        ),
    ),
    update: mutation(
      {
        description: "Update a managed automation.",
        input: object({
          project_id: string({ minLength: 1 }),
          automation_id: string({ minLength: 1 }),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "PATCH",
          `/api/projects/${encodeSeg(input.project_id, "project_id")}/automations/${encodeSeg(input.automation_id, "automation_id")}`,
          input.payload,
        ),
    ),
    delete_automation: mutation(
      {
        description: "Delete a managed automation. Requires user approval.",
        input: object({ project_id: string({ minLength: 1 }), automation_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        hopRequest(
          ctx,
          account,
          "DELETE",
          `/api/projects/${encodeSeg(input.project_id, "project_id")}/automations/${encodeSeg(input.automation_id, "automation_id")}`,
        ),
    ),
  });
}

function createOrgRouter(account: HopliteAccount) {
  return router({
    capabilities: query(
      { description: "Read factory capabilities for this API key.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/capabilities"),
    ),
    models: query(
      { description: "Discover authorized model providers and run capabilities.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/model-providers"),
    ),
    billing_plan: query(
      { description: "Read workspace billing plan.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/billing/plan"),
    ),
    billing_summary: query(
      { description: "Read workspace billing summary.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/billing/summary"),
    ),
    usage: query(
      { description: "Read organization token and cost usage.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/usage"),
    ),
    events_head: query(
      { description: "Capture the current event cursor head.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/events/head"),
    ),
    events_list: query(
      {
        description: "Replay public events from an optional cursor.",
        input: object({ cursor: string().optional(), limit: number().optional() }),
      },
      (ctx, input) =>
        hopRequest(ctx, account, "GET", `/api/events${buildQuery({ cursor: input.cursor, limit: input.limit })}`),
    ),
    skills_list: query(
      { description: "List organization skills.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/org/skills"),
    ),
    mcp_servers_list: query(
      { description: "List configured MCP servers.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/mcp/servers"),
    ),
    webhooks_list: query(
      { description: "List webhooks.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/webhooks"),
    ),
    linear_status: query(
      { description: "Read Linear integration status.", input: object({}) },
      (ctx) => hopRequest(ctx, account, "GET", "/api/linear/status"),
    ),
  });
}

const requirements = {
  user: { accounts: { hoplite: hoplite.many() } },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f172a"/><path d="M32 12 48 20v14c0 10-7 16-16 18-9-2-16-8-16-18V20l16-8Z" fill="none" stroke="#f59e0b" stroke-width="4" stroke-linejoin="round"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

type Context = QueryContext<typeof requirements>;

export const overview = query(
  {
    description: "Summarize every linked Hoplite workspace: capabilities, billing summary, projects, recent threads, and swarms.",
    input: object({}),
  },
  async (ctx: Context) => {
    const accounts = ctx.user?.accounts.hoplite ?? [];
    const workspaces = await Promise.all(
      accounts.map(async (account) => {
        const errors: string[] = [];
        const safe = <T,>(label: string, fn: () => Promise<T>) =>
          fn().catch((e) => {
            errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
          });
        const [capabilities, billing, projects, threads, swarms] = await Promise.all([
          safe("capabilities", () => hopRequest(ctx, account, "GET", "/api/capabilities")),
          safe("billing", () => hopRequest(ctx, account, "GET", "/api/billing/summary")),
          safe("projects", () => hopRequest(ctx, account, "GET", "/api/projects")),
          safe("threads", () => hopRequest(ctx, account, "GET", "/api/threads?limit=10")),
          safe("swarms", () => hopRequest(ctx, account, "GET", "/api/swarms")),
        ]);
        return {
          accountId: account.id,
          label: String(account.fields.workspace),
          capabilities,
          billing,
          projects,
          threads,
          swarms,
          errors,
        };
      }),
    );
    return { workspaces };
  },
);

export default defineApp(requirements, async (ctx) => {
  const accounts = ctx.user?.accounts.hoplite ?? [];
  return {
    skills: [await hopliteSkill],
    tools: router({
      overview,
      repos: router(
        await accountRouter(accounts, async (a) => withApprovals(createReposRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Hoplite GitHub Repos", description: "List GitHub installations, repositories, branches, and inspections." },
      ),
      projects: router(
        await accountRouter(accounts, async (a) => withApprovals(createProjectsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Hoplite Projects", description: "Project CRUD, repository bindings, and encrypted env vars." },
      ),
      threads: router(
        await accountRouter(accounts, async (a) => withApprovals(createThreadsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Hoplite Threads & Workspaces", description: "Managed threads, runs, questions, diffs, checkpoints, previews, and recovery." },
      ),
      pr: router(
        await accountRouter(accounts, async (a) => withApprovals(createPrRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Hoplite Pull Requests", description: "Create/ready/inspect/merge PRs and configure managed review loops." },
      ),
      swarms: router(
        await accountRouter(accounts, async (a) => withApprovals(createSwarmsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Hoplite Swarms", description: "Create, promote, message, stop, and inspect multi-thread swarms." },
      ),
      automations: router(
        await accountRouter(accounts, async (a) => withApprovals(createAutomationsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Hoplite Automations", description: "Manage and trigger project automations." },
      ),
      org: router(
        await accountRouter(accounts, async (a) => withApprovals(createOrgRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Hoplite Workspace & Org", description: "Capabilities, models, billing, usage, events, skills, MCP servers, webhooks, Linear." },
      ),
    }),
  };
});
