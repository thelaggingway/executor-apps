import {
  accountRouter,
  defineApp,
  object,
  query,
  router,
  withApprovals,
  type QueryContext,
} from "apps";
import { liveOpenapiRouter } from "apps/openapi";
import { policy } from "./policy.js";
import { CAPY_API_BASE, CAPY_OPENAPI_URL, capy, capyHeaders } from "./provider.js";
import { capySkill } from "./skills.js";

const requirements = {
  user: {
    accounts: {
      capy: capy.many(),
    },
  },
};

type QCtx = QueryContext<typeof requirements>;

async function fetchJsonOrNull(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  try {
    const res = await fetchFn(url, { method: "GET", headers, signal });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const overview = query(
  {
    description:
      "One-shot read-only summary across linked Capy accounts: projects, recent threads, Captains, and available models.",
    input: object({}),
  },
  async (ctx: QCtx) => {
    const accounts = ctx.user.accounts.capy ?? [];
    const results = await Promise.all(
      accounts.map(async (account) => {
        const headers = capyHeaders(account);
        const [projects, threads, captains, models] = await Promise.all([
          fetchJsonOrNull(ctx.fetch, `${CAPY_API_BASE}/api/v1/projects?limit=20`, headers, ctx.signal),
          fetchJsonOrNull(ctx.fetch, `${CAPY_API_BASE}/api/v1/threads?limit=15`, headers, ctx.signal),
          fetchJsonOrNull(ctx.fetch, `${CAPY_API_BASE}/api/v1/captains?limit=10`, headers, ctx.signal),
          fetchJsonOrNull(ctx.fetch, `${CAPY_API_BASE}/api/v1/models`, headers, ctx.signal),
        ]);
        return {
          accountId: account.id,
          label: account.fields.label,
          projects,
          threads,
          captains,
          models,
        };
      }),
    );
    return { accounts: results };
  },
);

export default defineApp(requirements, async (ctx) => {
  const accounts = ctx.user?.accounts.capy ?? [];

  const api = await accountRouter(
    accounts,
    async (account) =>
      withApprovals(
        liveOpenapiRouter({
          cache: ctx.cache,
          fetch: ctx.fetch,
          signal: ctx.signal,
          account,
          source: { url: CAPY_OPENAPI_URL },
          allowedOrigin: CAPY_API_BASE,
          baseUrl: CAPY_API_BASE,
          securitySchemes: {
            bearerAuth: {
              type: "http",
              scheme: "bearer",
            },
          },
          methods: {
            apiKey: [{ scheme: "bearerAuth", field: "apiKey", part: "value", prefix: "" }],
          },
          oauth: [],
        }),
        policy,
      ),
    { signal: ctx.signal },
  );

  return {
    skills: [await capySkill],
    tools: router(
      {
        overview,
        api: router(api, {
          title: "Capy API v1",
          description:
            "Full Capy OpenAPI v1 surface: threads, Captains, subagents, automations, projects, issues, reviews, folders, files, usage, and models.",
        }),
      },
      {
        title: "Capy",
        description: "Orchestrate Capy cloud coding threads, Captains, crews, issues, reviews, and automations.",
      },
    ),
  };
});
