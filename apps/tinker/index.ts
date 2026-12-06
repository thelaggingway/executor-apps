import {
  accountRouter,
  array,
  defineApp,
  json,
  mutation,
  number,
  object,
  query,
  router,
  string,
  type JsonValue,
} from "apps";
import { always } from "apps/operations/approval";
import {
  TINKER_API_BASE,
  TINKER_OAI_BASE,
  extractWhoamiFromJwt,
  parseTinkerJsonResponse,
  tinkerProvider,
} from "./provider.js";
import { tinkerSkill } from "./skills.js";

const icons = [
  {
    src:
      "data:image/svg+xml;base64," +
      btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#111827"/><path d="M18 20h28v6H35v22h-6V26H18z" fill="#F9FAFB"/><circle cx="46" cy="44" r="4" fill="#38BDF8"/></svg>',
      ),
    mimeType: "image/svg+xml",
  },
] as const;

const requirements = {
  user: { accounts: { tinker: tinkerProvider.many() } },
  icons,
} as const;

interface TinkerAccount {
  readonly fields: { readonly apiKey: string };
}

interface HttpCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

function encodeSegment(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "." || trimmed === ".." || /[/?#]/.test(trimmed)) {
    throw new Error(`Invalid ${fieldName}: must be a single non-empty path segment.`);
  }
  return encodeURIComponent(trimmed);
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs === "" ? "" : `?${qs}`;
}

async function tinkerRestRequest(
  account: TinkerAccount,
  ctx: HttpCtx,
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
  path: string,
  options?: {
    readonly query?: Record<string, string | number | undefined>;
    readonly body?: unknown;
  },
): Promise<JsonValue> {
  const apiKey = account.fields.apiKey.trim();
  const qs = options?.query ? buildQuery(options.query) : "";
  const url = `${TINKER_API_BASE}${path}${qs}`;
  const headers: Record<string, string> = {
    "X-API-Key": apiKey,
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
  return parseTinkerJsonResponse(response);
}

async function tinkerOaiRequest(
  account: TinkerAccount,
  ctx: HttpCtx,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  const apiKey = account.fields.apiKey.trim();
  const url = `${TINKER_OAI_BASE}${path}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    accept: "application/json",
  };
  let serialized: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    serialized = JSON.stringify(body);
  }
  const response = await ctx.fetch(url, {
    method,
    signal: ctx.signal,
    headers,
    ...(serialized !== undefined ? { body: serialized } : {}),
  });
  return parseTinkerJsonResponse(response);
}

function createTinkerRouter(account: TinkerAccount) {
  return router({
    service: router(
      {
        healthCheck: query(
          {
            description: "Check Tinker API service health (/api/v1/healthz).",
            input: object({}),
            output: json(),
          },
          async (ctx) => tinkerRestRequest(account, ctx, "GET", "/api/v1/healthz"),
        ),

        getServerCapabilities: query(
          {
            description:
              "Return Tinker server capabilities and supported base models (/api/v1/get_server_capabilities).",
            input: object({}),
            output: json(),
          },
          async (ctx) => tinkerRestRequest(account, ctx, "GET", "/api/v1/get_server_capabilities"),
        ),

        whoami: query(
          {
            description:
              "Return the authenticated Tinker principal (user_urn, org_urn, email) by exchanging the API key for a short-lived JWT and decoding its claims.",
            input: object({}),
            output: json(),
          },
          async (ctx): Promise<JsonValue> => {
            const payload = await tinkerRestRequest(account, ctx, "POST", "/api/v1/auth/token", {
              body: {},
            });
            const jwt =
              payload &&
              typeof payload === "object" &&
              !Array.isArray(payload) &&
              typeof (payload as Record<string, unknown>).jwt === "string"
                ? ((payload as Record<string, unknown>).jwt as string)
                : undefined;
            if (!jwt) {
              return { raw: payload };
            }
            const whoami = extractWhoamiFromJwt(jwt);
            if (!whoami) {
              return { error: "Unable to decode JWT claims from /api/v1/auth/token response." };
            }
            return {
              user_urn: whoami.user_urn ?? null,
              org_urn: whoami.org_urn ?? null,
              email: whoami.email ?? null,
              sub: whoami.sub ?? null,
              claims: whoami.claims as JsonValue,
            };
          },
        ),
      },
      {
        title: "Service",
        description: "Tinker server health, supported base models/capabilities, and principal identity.",
      },
    ),

    trainingRuns: router(
      {
        list: query(
          {
            description: "List Tinker training runs (/api/v1/training_runs).",
            input: object({
              limit: number({ description: "Maximum number of training runs to return (default 20)." }).optional(),
              offset: number({ description: "Pagination offset (default 0)." }).optional(),
              accessScope: string({
                description: 'Access scope: "owned" (default) or "accessible".',
              }).optional(),
              projectId: string({ description: "Optional project ID filter." }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) =>
            tinkerRestRequest(account, ctx, "GET", "/api/v1/training_runs", {
              query: {
                limit: input.limit,
                offset: input.offset,
                access_scope: input.accessScope,
                project_id: input.projectId,
              },
            }),
        ),

        get: query(
          {
            description: "Get details for a single training run by ID (/api/v1/training_runs/{training_run_id}).",
            input: object({
              trainingRunId: string({ description: "Training run ID.", minLength: 1 }),
              accessScope: string({
                description: 'Access scope: "owned" (default) or "accessible".',
              }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const runId = encodeSegment(input.trainingRunId, "trainingRunId");
            return tinkerRestRequest(account, ctx, "GET", `/api/v1/training_runs/${runId}`, {
              query: { access_scope: input.accessScope },
            });
          },
        ),
      },
      {
        title: "Training Runs",
        description: "List and inspect Tinker fine-tuning training runs.",
      },
    ),

    checkpoints: router(
      {
        list: query(
          {
            description: "List all checkpoints for the authenticated user (/api/v1/checkpoints).",
            input: object({
              limit: number({ description: "Maximum number of checkpoints to return (default 100)." }).optional(),
              offset: number({ description: "Pagination offset (default 0)." }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) =>
            tinkerRestRequest(account, ctx, "GET", "/api/v1/checkpoints", {
              query: { limit: input.limit, offset: input.offset },
            }),
        ),

        listForRun: query(
          {
            description:
              "List checkpoints for a specific training run (/api/v1/training_runs/{training_run_id}/checkpoints).",
            input: object({
              trainingRunId: string({ description: "Training run / model ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const runId = encodeSegment(input.trainingRunId, "trainingRunId");
            return tinkerRestRequest(account, ctx, "GET", `/api/v1/training_runs/${runId}/checkpoints`);
          },
        ),

        search: query(
          {
            description:
              "Search checkpoints by project, metadata, type, base model, or owner (/api/v1/checkpoints/search).",
            input: object({
              projectIds: array(string()).optional(),
              userMetadata: json().optional(),
              checkpointType: string({
                description: 'Checkpoint type filter (e.g. "training" or "sampler").',
              }).optional(),
              baseModels: array(string()).optional(),
              owner: json().optional(),
              limit: number({ description: "Page size (1 to 200, default 50)." }).optional(),
              cursor: json().optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const body: Record<string, unknown> = {};
            if (input.projectIds !== undefined) body.project_ids = input.projectIds;
            if (input.userMetadata !== undefined) body.user_metadata = input.userMetadata;
            if (input.checkpointType !== undefined) body.checkpoint_type = input.checkpointType;
            if (input.baseModels !== undefined) body.base_models = input.baseModels;
            if (input.owner !== undefined) body.owner = input.owner;
            if (input.limit !== undefined) body.limit = input.limit;
            if (input.cursor !== undefined) body.cursor = input.cursor;
            return tinkerRestRequest(account, ctx, "POST", "/api/v1/checkpoints/search", { body });
          },
        ),

        weightsInfo: query(
          {
            description: "Inspect weights metadata for a tinker:// checkpoint URI (/api/v1/weights_info).",
            input: object({
              tinkerPath: string({
                description: "Checkpoint Tinker URI (e.g. tinker://<run-id>/weights/<checkpoint-id>).",
                minLength: 1,
              }),
            }),
            output: json(),
          },
          async (ctx, input) =>
            tinkerRestRequest(account, ctx, "POST", "/api/v1/weights_info", {
              body: { tinker_path: input.tinkerPath },
            }),
        ),

        getExternalWeightsUrls: query(
          {
            description:
              "Get signed download URLs for a checkpoint's external weights (/api/v1/training_runs/{training_run_id}/checkpoints/{checkpoint_id}/external_weights_urls).",
            input: object({
              trainingRunId: string({ description: "Training run / model ID.", minLength: 1 }),
              checkpointId: string({ description: "Checkpoint ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const runId = encodeSegment(input.trainingRunId, "trainingRunId");
            const ckptId = encodeSegment(input.checkpointId, "checkpointId");
            return tinkerRestRequest(
              account,
              ctx,
              "GET",
              `/api/v1/training_runs/${runId}/checkpoints/${ckptId}/external_weights_urls`,
            );
          },
        ),

        copyWeights: mutation(
          {
            description: "Copy checkpoint weights to another project or session (/api/v1/copy_weights).",
            input: object({
              sourcePath: string({ description: "Source tinker:// weights URI.", minLength: 1 }),
              destinationProjectId: string({
                description: "Destination project ID (when not copying into a session).",
              }).optional(),
              sessionId: string({ description: "Destination session ID (optional)." }).optional(),
              modelSeqId: number({ description: "Training run slot within sessionId (optional)." }).optional(),
              ttlSeconds: number({
                description: "Seconds until the copied weights expire (3600 to 10 years).",
              }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const body: Record<string, unknown> = { source_path: input.sourcePath };
            if (input.destinationProjectId !== undefined) body.destination_project_id = input.destinationProjectId;
            if (input.sessionId !== undefined) body.session_id = input.sessionId;
            if (input.modelSeqId !== undefined) body.model_seq_id = input.modelSeqId;
            if (input.ttlSeconds !== undefined) body.ttl_seconds = input.ttlSeconds;
            return tinkerRestRequest(account, ctx, "POST", "/api/v1/copy_weights", { body });
          },
        ),

        setTtl: mutation(
          {
            description:
              "Set or clear the expiration TTL (in seconds) on a checkpoint (/api/v1/training_runs/{training_run_id}/checkpoints/{checkpoint_id}/ttl).",
            input: object({
              trainingRunId: string({ description: "Training run ID.", minLength: 1 }),
              checkpointId: string({ description: "Checkpoint ID.", minLength: 1 }),
              ttlSeconds: number({
                description: "TTL in seconds (omit to remove expiration).",
              }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const runId = encodeSegment(input.trainingRunId, "trainingRunId");
            const ckptId = encodeSegment(input.checkpointId, "checkpointId");
            return tinkerRestRequest(
              account,
              ctx,
              "PUT",
              `/api/v1/training_runs/${runId}/checkpoints/${ckptId}/ttl`,
              { body: { ttl_seconds: input.ttlSeconds ?? null } },
            );
          },
        ),

        publish: mutation(
          {
            description:
              "Publish a checkpoint so others can access it (/api/v1/training_runs/{training_run_id}/checkpoints/{checkpoint_id}/publish).",
            approval: always(),
            input: object({
              trainingRunId: string({ description: "Training run ID.", minLength: 1 }),
              checkpointId: string({ description: "Checkpoint ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const runId = encodeSegment(input.trainingRunId, "trainingRunId");
            const ckptId = encodeSegment(input.checkpointId, "checkpointId");
            return tinkerRestRequest(
              account,
              ctx,
              "POST",
              `/api/v1/training_runs/${runId}/checkpoints/${ckptId}/publish`,
            );
          },
        ),

        unpublish: mutation(
          {
            description:
              "Unpublish a previously published checkpoint (DELETE /api/v1/training_runs/{training_run_id}/checkpoints/{checkpoint_id}/publish).",
            approval: always(),
            input: object({
              trainingRunId: string({ description: "Training run ID.", minLength: 1 }),
              checkpointId: string({ description: "Checkpoint ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const runId = encodeSegment(input.trainingRunId, "trainingRunId");
            const ckptId = encodeSegment(input.checkpointId, "checkpointId");
            return tinkerRestRequest(
              account,
              ctx,
              "DELETE",
              `/api/v1/training_runs/${runId}/checkpoints/${ckptId}/publish`,
            );
          },
        ),

        delete: mutation(
          {
            description:
              "Permanently delete a checkpoint (DELETE /api/v1/training_runs/{training_run_id}/checkpoints/{checkpoint_id}).",
            approval: always(),
            input: object({
              trainingRunId: string({ description: "Training run ID.", minLength: 1 }),
              checkpointId: string({ description: "Checkpoint ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const runId = encodeSegment(input.trainingRunId, "trainingRunId");
            const ckptId = encodeSegment(input.checkpointId, "checkpointId");
            return tinkerRestRequest(
              account,
              ctx,
              "DELETE",
              `/api/v1/training_runs/${runId}/checkpoints/${ckptId}`,
            );
          },
        ),
      },
      {
        title: "Checkpoints",
        description: "List, search, inspect, copy, publish, set TTL, and delete Tinker checkpoints.",
      },
    ),

    sessions: router(
      {
        list: query(
          {
            description: "List Tinker sessions (/api/v1/sessions).",
            input: object({
              limit: number({ description: "Maximum number of sessions to return (default 20)." }).optional(),
              offset: number({ description: "Pagination offset (default 0)." }).optional(),
              accessScope: string({
                description: 'Access scope: "owned" (default) or "accessible".',
              }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) =>
            tinkerRestRequest(account, ctx, "GET", "/api/v1/sessions", {
              query: {
                limit: input.limit,
                offset: input.offset,
                access_scope: input.accessScope,
              },
            }),
        ),

        get: query(
          {
            description: "Get details for a single Tinker session (/api/v1/sessions/{session_id}).",
            input: object({
              sessionId: string({ description: "Session ID.", minLength: 1 }),
              accessScope: string({
                description: 'Access scope: "owned" (default) or "accessible".',
              }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const id = encodeSegment(input.sessionId, "sessionId");
            return tinkerRestRequest(account, ctx, "GET", `/api/v1/sessions/${id}`, {
              query: { access_scope: input.accessScope },
            });
          },
        ),

        search: query(
          {
            description:
              "Search Tinker sessions by ID, project, display name, metadata, status, or owner (/api/v1/sessions/search).",
            input: object({
              sessionId: string().optional(),
              projectIds: array(string()).optional(),
              userMetadata: json().optional(),
              displayName: string({ description: "Case-insensitive substring filter on display name." }).optional(),
              owner: json().optional(),
              statuses: json().optional(),
              limit: number({ description: "Page size (default 50)." }).optional(),
              cursor: json().optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const body: Record<string, unknown> = {};
            if (input.sessionId !== undefined) body.session_id = input.sessionId;
            if (input.projectIds !== undefined) body.project_ids = input.projectIds;
            if (input.userMetadata !== undefined) body.user_metadata = input.userMetadata;
            if (input.displayName !== undefined) body.display_name = input.displayName;
            if (input.owner !== undefined) body.owner = input.owner;
            if (input.statuses !== undefined) body.statuses = input.statuses;
            if (input.limit !== undefined) body.limit = input.limit;
            if (input.cursor !== undefined) body.cursor = input.cursor;
            return tinkerRestRequest(account, ctx, "POST", "/api/v1/sessions/search", { body });
          },
        ),

        assignProject: mutation(
          {
            description: "Assign a session to a project (PUT /api/v1/sessions/{session_id}/project).",
            input: object({
              sessionId: string({ description: "Session ID.", minLength: 1 }),
              projectId: string({ description: "Target project ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const id = encodeSegment(input.sessionId, "sessionId");
            return tinkerRestRequest(account, ctx, "PUT", `/api/v1/sessions/${id}/project`, {
              body: { project_id: input.projectId },
            });
          },
        ),

        exportTrace: query(
          {
            description: "Poll or fetch the trace export URL for a session (/api/v1/sessions/{session_id}/trace_export).",
            input: object({
              sessionId: string({ description: "Session ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const id = encodeSegment(input.sessionId, "sessionId");
            return tinkerRestRequest(account, ctx, "GET", `/api/v1/sessions/${id}/trace_export`);
          },
        ),

        getSampler: query(
          {
            description: "Get details for a sampler by ID (/api/v1/samplers/{sampler_id}).",
            input: object({
              samplerId: string({ description: "Sampler ID.", minLength: 1 }),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const id = encodeSegment(input.samplerId, "samplerId");
            return tinkerRestRequest(account, ctx, "GET", `/api/v1/samplers/${id}`);
          },
        ),
      },
      {
        title: "Sessions",
        description: "List, inspect, search, and manage Tinker sessions and samplers.",
      },
    ),

    billing: router(
      {
        getUsageEvents: query(
          {
            description:
              "Get hourly-bucketed billing usage events (/api/v1/billing/usage/events). Requires admin or billing-admin role.",
            input: object({
              startTime: string({ description: "ISO-8601 start timestamp (e.g. 2026-11-01T00:00:00Z)." }).optional(),
              endTime: string({ description: "ISO-8601 end timestamp (e.g. 2026-12-01T00:00:00Z)." }).optional(),
              limit: number().optional(),
              offset: number().optional(),
              projectId: string().optional(),
              modelName: string().optional(),
              eventType: string().optional(),
            }),
            output: json(),
          },
          async (ctx, input) =>
            tinkerRestRequest(account, ctx, "GET", "/api/v1/billing/usage/events", {
              query: {
                start_time: input.startTime,
                end_time: input.endTime,
                limit: input.limit,
                offset: input.offset,
                project_id: input.projectId,
                model_name: input.modelName,
                event_type: input.eventType,
              },
            }),
        ),

        getCurrentCheckpointStorage: query(
          {
            description:
              "Get current checkpoint storage count, size, and projected cost (/api/v1/billing/usage/checkpoints/current). Requires admin or billing-admin role.",
            input: object({
              projectId: string({ description: "Optional project ID filter." }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) =>
            tinkerRestRequest(account, ctx, "GET", "/api/v1/billing/usage/checkpoints/current", {
              query: { project_id: input.projectId },
            }),
        ),

        getAuditLog: query(
          {
            description: "Get organization audit log events (/api/v1/audit). Requires tinker-admin role.",
            input: object({
              eventType: string({
                description:
                  'Resource filter: "all" (default), "checkpoints", "projects", "teams", or "organizations".',
              }).optional(),
              day: string({ description: "UTC date YYYY-MM-DD (defaults to today)." }).optional(),
            }),
            output: json(),
          },
          async (ctx, input) =>
            tinkerRestRequest(account, ctx, "GET", "/api/v1/audit", {
              query: {
                event_type: input.eventType,
                day: input.day,
              },
            }),
        ),
      },
      {
        title: "Billing & Admin",
        description: "Organization billing usage events, checkpoint storage usage, and audit logs.",
      },
    ),

    inference: router(
      {
        listModels: query(
          {
            description:
              "List models available through Tinker's OpenAI-compatible inference API (/oai/api/v1/models).",
            input: object({}),
            output: json(),
          },
          async (ctx) => tinkerOaiRequest(account, ctx, "GET", "/models"),
        ),

        chatCompletions: mutation(
          {
            description:
              "Run chat completions against a Tinker base model or fine-tuned checkpoint (tinker://...) via /oai/api/v1/chat/completions.",
            input: object({
              model: string({
                description: "Base model name or tinker:// checkpoint URI.",
                minLength: 1,
              }),
              messages: array(
                object({
                  role: string({ description: 'Message role ("system", "user", "assistant").', minLength: 1 }),
                  content: string({ description: "Message text content." }),
                }),
              ),
              temperature: number().optional(),
              maxTokens: number().optional(),
              topP: number().optional(),
              stop: array(string()).optional(),
              n: number().optional(),
              seed: number().optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const body: Record<string, unknown> = {
              model: input.model,
              messages: input.messages,
            };
            if (input.temperature !== undefined) body.temperature = input.temperature;
            if (input.maxTokens !== undefined) body.max_tokens = input.maxTokens;
            if (input.topP !== undefined) body.top_p = input.topP;
            if (input.stop !== undefined) body.stop = input.stop;
            if (input.n !== undefined) body.n = input.n;
            if (input.seed !== undefined) body.seed = input.seed;
            return tinkerOaiRequest(account, ctx, "POST", "/chat/completions", body);
          },
        ),

        completions: mutation(
          {
            description:
              "Run text completions against a Tinker base model or fine-tuned checkpoint (tinker://...) via /oai/api/v1/completions.",
            input: object({
              model: string({
                description: "Base model name or tinker:// checkpoint URI.",
                minLength: 1,
              }),
              prompt: string({ description: "Prompt string.", minLength: 1 }),
              temperature: number().optional(),
              maxTokens: number().optional(),
              topP: number().optional(),
              stop: array(string()).optional(),
              n: number().optional(),
              seed: number().optional(),
            }),
            output: json(),
          },
          async (ctx, input) => {
            const body: Record<string, unknown> = {
              model: input.model,
              prompt: input.prompt,
            };
            if (input.temperature !== undefined) body.temperature = input.temperature;
            if (input.maxTokens !== undefined) body.max_tokens = input.maxTokens;
            if (input.topP !== undefined) body.top_p = input.topP;
            if (input.stop !== undefined) body.stop = input.stop;
            if (input.n !== undefined) body.n = input.n;
            if (input.seed !== undefined) body.seed = input.seed;
            return tinkerOaiRequest(account, ctx, "POST", "/completions", body);
          },
        ),
      },
      {
        title: "Inference (OpenAI-compatible)",
        description: "Sample from Tinker base models or fine-tuned checkpoints via /oai/api/v1.",
      },
    ),

    request: mutation(
      {
        description:
          "Escape hatch: send a raw request to any Tinker /api/v1/... or /oai/api/v1/... path using the connected API key.",
        approval: always(),
        input: object({
          method: string({ description: 'HTTP method: "GET", "POST", "PUT", "PATCH", or "DELETE".', minLength: 3 }),
          path: string({
            description: 'Path starting with "/api/v1/" or "/oai/api/v1/".',
            minLength: 8,
          }),
          query: json().optional(),
          body: json().optional(),
        }),
        output: json(),
      },
      async (ctx, input) => {
        const method = input.method.toUpperCase();
        if (method !== "GET" && method !== "POST" && method !== "PUT" && method !== "PATCH" && method !== "DELETE") {
          throw new Error(`Unsupported HTTP method: ${input.method}`);
        }
        const path = input.path.trim();
        if (!path.startsWith("/api/v1/") && !path.startsWith("/oai/api/v1/")) {
          throw new Error('Path must start with "/api/v1/" or "/oai/api/v1/".');
        }
        if (path.startsWith("/oai/api/v1/")) {
          if (method !== "GET" && method !== "POST") {
            throw new Error("OpenAI-compatible endpoints only support GET and POST.");
          }
          return tinkerOaiRequest(account, ctx, method, path.slice("/oai/api/v1".length), input.body);
        }
        const queryRecord: Record<string, string | number | undefined> = {};
        if (input.query && typeof input.query === "object" && !Array.isArray(input.query)) {
          for (const [k, v] of Object.entries(input.query)) {
            if (typeof v === "string" || typeof v === "number") {
              queryRecord[k] = v;
            }
          }
        }
        return tinkerRestRequest(account, ctx, method, path, {
          query: queryRecord,
          body: input.body,
        });
      },
    ),
  });
}

export default defineApp(requirements, async ({ user, signal }) => {
  const accounts = user?.accounts.tinker ?? [];
  return {
    skills: [await tinkerSkill],
    tools: router(
      await accountRouter(accounts, (account) => createTinkerRouter(account), { signal }),
      {
        title: "Tinker",
        description:
          "Thinking Machines Lab Tinker API: server capabilities, training runs, checkpoints, sessions, billing/audit, and OpenAI-compatible inference on base models and fine-tuned checkpoints.",
        icons,
      },
    ),
  };
});
