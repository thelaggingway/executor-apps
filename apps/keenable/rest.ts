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
import { API_ORIGIN, type KeenableAccount } from "./provider.js";

export interface FetchCtx {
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

function buildQuery(
  params: Record<string, string | number | boolean | undefined>,
  metadata?: Record<string, string>,
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") {
      sp.set(k, String(v));
    }
  }
  if (metadata) {
    for (const [k, v] of Object.entries(metadata)) {
      if (k !== "" && v !== "") {
        sp.set(`metadata[${k}]`, v);
      }
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

function compact<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export async function keenableRequest(
  ctx: FetchCtx,
  account: KeenableAccount,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  options?: {
    readonly body?: unknown;
    readonly idempotencyKey?: string;
  },
): Promise<JsonValue> {
  const headers: Record<string, string> = {
    ...account.headers(),
    accept: "application/json",
  };

  if (options?.idempotencyKey && options.idempotencyKey.trim() !== "") {
    headers["Idempotency-Key"] = options.idempotencyKey.trim();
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
          typeof parsed.error.message === "string" &&
          parsed.error.message !== ""
        ) {
          detail = parsed.error.message;
        }
      } catch {
        // Keep raw body text when response is not JSON.
      }
    }
    throw new Error(
      `Keenable ${method} ${path} failed (${response.status})${detail ? `: ${detail}` : ""}`,
    );
  }

  if (text.trim() === "") {
    return { ok: true, status: response.status };
  }
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
}

export function createRestRouter(account: KeenableAccount) {
  const search = query(
    {
      description:
        "Search the live web with Keenable REST v1 (POST /v1/search). Supports pro/realtime modes, site/domain filters, publish/acquire date bounds, objective, and moderation.",
      input: object({
        query: string({
          description: "Plain-language search query (operators like site:, -, quotes allowed).",
          minLength: 1,
        }),
        mode: string({
          description: "Search mode: `pro` (default, deep retrieval) or `realtime` (low latency).",
        }).optional(),
        site: string({
          description: "Restrict results to one site/domain (subdomains included, optional path).",
        }).optional(),
        exclude_domains: array(string()).optional(),
        acquired_after: string({
          description: "Filter pages indexed after this time (YYYY-MM-DD, ISO 8601, or relative like `7d`).",
        }).optional(),
        acquired_before: string({
          description: "Filter pages indexed at or before this time.",
        }).optional(),
        published_after: string({
          description: "Filter pages published at or after this time.",
        }).optional(),
        published_before: string({
          description: "Filter pages published at or before this time.",
        }).optional(),
        query_time: string({
          description: "Optional upper time bound for a point-in-time search.",
        }).optional(),
        snippet_max_length: number({
          description: "Maximum snippet length in characters per result.",
        }).optional(),
        max_results: number({
          description: "Maximum number of results to return (default 10).",
        }).optional(),
        disable_cards: boolean({
          description: "Set true to omit Keenable cards from results.",
        }).optional(),
        moderation: string({
          description: "Safety filter: `moderate` or `strict`.",
        }).optional(),
        objective: string({
          description: "Optional 1–3 sentence goal for multi-step or ambiguous searches.",
        }).optional(),
        session_id: string({
          description: "Optional caller-defined ID for grouping related requests.",
        }).optional(),
      }),
      output: json(),
    },
    (ctx, input) =>
      keenableRequest(ctx, account, "POST", "/v1/search", { body: compact(input) }),
  );

  const fetchPages = query(
    {
      description:
        "Fetch 1 to 20 webpages as clean markdown via Keenable REST v1 (POST /v1/fetch).",
      input: object({
        urls: array(string({ minLength: 1 })),
        content: json().optional(),
        retrieval: json().optional(),
      }),
      output: json(),
    },
    (ctx, input) =>
      keenableRequest(ctx, account, "POST", "/v1/fetch", { body: compact(input) }),
  );

  const timeMachine = router(
    {
      search: query(
        {
          description:
            "Search the web as of a past timestamp using Keenable Time Machine (POST /v1/time-machine/search).",
          input: object({
            query: string({
              description: "Plain-language search query (not a URL).",
              minLength: 1,
            }),
            as_of: string({
              description:
                "RFC 3339 timestamp to read the web as of (only copies captured at or before this time are used).",
            }).optional(),
            include_domains: array(string()).optional(),
            published_after: string({
              description: "Keep only pages published after this RFC 3339 timestamp.",
            }).optional(),
            published_before: string({
              description: "Keep only pages published before this RFC 3339 timestamp.",
            }).optional(),
            max_results: number({
              description: "Maximum number of results to return.",
            }).optional(),
            snippet_max_length: number({
              description: "Maximum snippet length in characters (180–10000).",
            }).optional(),
            session_id: string({
              description: "Optional caller-defined session ID.",
            }).optional(),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(ctx, account, "POST", "/v1/time-machine/search", {
            body: compact(input),
          }),
      ),

      fetch: query(
        {
          description:
            "Read 1 to 10 pages as they existed at a past timestamp (POST /v1/time-machine/fetch).",
          input: object({
            urls: array(string({ minLength: 1 })),
            as_of: string({
              description: "RFC 3339 timestamp to read the pages as of.",
            }).optional(),
            content: json().optional(),
            session_id: string({
              description: "Optional caller-defined session ID.",
            }).optional(),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(ctx, account, "POST", "/v1/time-machine/fetch", {
            body: compact(input),
          }),
      ),

      versions: query(
        {
          description:
            "List captured historical versions of a URL in Keenable Time Machine (POST /v1/time-machine/versions).",
          input: object({
            url: string({
              description: "Absolute http/https URL whose versions to list.",
              minLength: 1,
            }),
            from: string({
              description: "Earliest capture time (inclusive, RFC 3339).",
            }).optional(),
            to: string({
              description: "Latest capture time (inclusive, RFC 3339).",
            }).optional(),
            collapse: string({
              description: "Keep only the newest version per UTC `hour`, `day`, `week`, `month`, or `year`.",
            }).optional(),
            limit: number({
              description: "Versions per page (1 to 1000).",
            }).optional(),
            cursor: string({
              description: "Pagination cursor (`next_cursor` from a previous call).",
            }).optional(),
            session_id: string({
              description: "Optional caller-defined session ID.",
            }).optional(),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(ctx, account, "POST", "/v1/time-machine/versions", {
            body: compact(input),
          }),
      ),
    },
    {
      title: "Time Machine",
      description: "Point-in-time historical web search, page fetching, and version history.",
    },
  );

  const monitors = router(
    {
      list: query(
        {
          description: "List monitors in the organization (GET /v1/monitors).",
          input: object({
            status: string({
              description: "Optional status filter (e.g. `active`, `paused`, `completed`, `disabled`).",
            }).optional(),
            name: string({
              description: "Optional name filter.",
            }).optional(),
            metadata: record(string()).optional(),
            limit: number({
              description: "Maximum monitors to return per page.",
            }).optional(),
            cursor: string({
              description: "Pagination cursor.",
            }).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const qs = buildQuery(
            {
              status: input.status,
              name: input.name,
              limit: input.limit,
              cursor: input.cursor,
            },
            input.metadata,
          );
          return keenableRequest(ctx, account, "GET", `/v1/monitors${qs}`);
        },
      ),

      stats: query(
        {
          description: "Count monitors by status (GET /v1/monitors/stats).",
          input: object({}),
          output: json(),
        },
        (ctx) => keenableRequest(ctx, account, "GET", "/v1/monitors/stats"),
      ),

      get: query(
        {
          description: "Get a single monitor by ID (GET /v1/monitors/{id}).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(ctx, account, "GET", `/v1/monitors/${encodeSeg(input.id, "id")}`),
      ),

      create: mutation(
        {
          description:
            "Create a new search or page monitor (POST /v1/monitors). Provide `type` (`search` or `page`) plus the matching `search` or `page` config object.",
          input: object({
            name: string({ description: "Display name (defaults to query)." }).optional(),
            type: string({ description: "Monitor type: `search` or `page`." }).optional(),
            search: json().optional(),
            page: json().optional(),
            schedule: json().optional(),
            webhook: json().optional(),
            output_schema: json().optional(),
            metadata: record(string()).optional(),
            idempotency_key: string({
              description: "Optional Idempotency-Key header value.",
            }).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const { idempotency_key, ...body } = input;
          return keenableRequest(ctx, account, "POST", "/v1/monitors", {
            body: compact(body),
            idempotencyKey: idempotency_key,
          });
        },
      ),

      update: mutation(
        {
          description:
            "Update a monitor's name, status (`active` | `paused`), config, schedule, webhook, or metadata (PATCH /v1/monitors/{id}).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
            name: string({ description: "Updated display name." }).optional(),
            status: string({ description: "Set `paused` to stop runs or `active` to resume." }).optional(),
            search: json().optional(),
            page: json().optional(),
            schedule: json().optional(),
            webhook: json().optional(),
            output_schema: json().optional(),
            metadata: record(string()).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const { id, ...body } = input;
          return keenableRequest(ctx, account, "PATCH", `/v1/monitors/${encodeSeg(id, "id")}`, {
            body: compact(body),
          });
        },
      ),

      delete: mutation(
        {
          description: "Delete a monitor permanently (DELETE /v1/monitors/{id}). Requires user approval.",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(ctx, account, "DELETE", `/v1/monitors/${encodeSeg(input.id, "id")}`),
      ),

      bulk: mutation(
        {
          description:
            "Bulk pause, resume, or delete monitors (POST /v1/monitors/bulk). Defaults to `dry_run: true`; pass `dry_run: false` to apply. Requires user approval.",
          input: object({
            action: string({ description: "Bulk action: `pause`, `resume`, or `delete`.", minLength: 1 }),
            ids: array(string()).optional(),
            filter: json().optional(),
            limit: number({ description: "Maximum number of monitors to affect." }).optional(),
            dry_run: boolean({
              description: "When true (default), previews affected monitors without modifying them.",
            }).optional(),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(ctx, account, "POST", "/v1/monitors/bulk", {
            body: compact(input),
          }),
      ),

      trigger: mutation(
        {
          description: "Trigger an immediate run of a monitor (POST /v1/monitors/{id}/trigger).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(ctx, account, "POST", `/v1/monitors/${encodeSeg(input.id, "id")}/trigger`),
      ),

      runs: query(
        {
          description: "List runs for a monitor (GET /v1/monitors/{id}/runs).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
            limit: number({ description: "Maximum runs per page." }).optional(),
            cursor: string({ description: "Pagination cursor." }).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const qs = buildQuery({ limit: input.limit, cursor: input.cursor });
          return keenableRequest(
            ctx,
            account,
            "GET",
            `/v1/monitors/${encodeSeg(input.id, "id")}/runs${qs}`,
          );
        },
      ),

      getRun: query(
        {
          description: "Get details of a specific monitor run (GET /v1/monitors/{id}/runs/{run_id}).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
            run_id: string({ description: "Run ID.", minLength: 1 }),
          }),
          output: json(),
        },
        (ctx, input) =>
          keenableRequest(
            ctx,
            account,
            "GET",
            `/v1/monitors/${encodeSeg(input.id, "id")}/runs/${encodeSeg(input.run_id, "run_id")}`,
          ),
      ),

      results: query(
        {
          description: "List results produced by a monitor (GET /v1/monitors/{id}/results).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
            min_importance: number({ description: "Minimum importance threshold." }).optional(),
            limit: number({ description: "Maximum results per page." }).optional(),
            cursor: string({ description: "Pagination cursor." }).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const qs = buildQuery({
            min_importance: input.min_importance,
            limit: input.limit,
            cursor: input.cursor,
          });
          return keenableRequest(
            ctx,
            account,
            "GET",
            `/v1/monitors/${encodeSeg(input.id, "id")}/results${qs}`,
          );
        },
      ),

      versions: query(
        {
          description: "List captured versions for a page monitor (GET /v1/monitors/{id}/versions).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
            limit: number({ description: "Maximum versions per page." }).optional(),
            cursor: string({ description: "Pagination cursor." }).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const qs = buildQuery({ limit: input.limit, cursor: input.cursor });
          return keenableRequest(
            ctx,
            account,
            "GET",
            `/v1/monitors/${encodeSeg(input.id, "id")}/versions${qs}`,
          );
        },
      ),

      deliveries: query(
        {
          description: "List webhook deliveries for a monitor (GET /v1/monitors/{id}/deliveries).",
          input: object({
            id: string({ description: "Monitor ID.", minLength: 1 }),
            limit: number({ description: "Maximum deliveries per page." }).optional(),
            cursor: string({ description: "Pagination cursor." }).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const qs = buildQuery({ limit: input.limit, cursor: input.cursor });
          return keenableRequest(
            ctx,
            account,
            "GET",
            `/v1/monitors/${encodeSeg(input.id, "id")}/deliveries${qs}`,
          );
        },
      ),
    },
    {
      title: "Monitors",
      description: "Standing search and page-change monitors, runs, results, versions, and webhook deliveries.",
    },
  );

  const accountRouterGroup = router(
    {
      whoami: query(
        {
          description: "Get the organization and identity associated with this API key (GET /v1/auth/user).",
          input: object({}),
          output: json(),
        },
        (ctx) => keenableRequest(ctx, account, "GET", "/v1/auth/user"),
      ),

      billing: query(
        {
          description: "Get current balance and SKU pricing for the organization (GET /v1/billing).",
          input: object({}),
          output: json(),
        },
        (ctx) => keenableRequest(ctx, account, "GET", "/v1/billing"),
      ),

      usage: query(
        {
          description: "Get API usage breakdown by API key (GET /v1/usage).",
          input: object({
            from: string({ description: "Start date/time (ISO 8601 or YYYY-MM-DD)." }).optional(),
            to: string({ description: "End date/time (ISO 8601 or YYYY-MM-DD)." }).optional(),
            days: number({ description: "Number of recent days to summarize." }).optional(),
          }),
          output: json(),
        },
        (ctx, input) => {
          const qs = buildQuery({ from: input.from, to: input.to, days: input.days });
          return keenableRequest(ctx, account, "GET", `/v1/usage${qs}`);
        },
      ),
    },
    {
      title: "Account",
      description: "API key identity, organization billing balance, and usage breakdown.",
    },
  );

  return router({
    search,
    fetch: fetchPages,
    timeMachine,
    monitors,
    account: accountRouterGroup,
  });
}
