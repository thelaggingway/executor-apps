import {
  accountRouter,
  array,
  defineApp,
  json,
  object,
  query,
  router,
  string,
  withApprovals,
  type QueryContext,
} from "apps";
import { mcpRouter } from "apps/mcp";
import { policy } from "./policy.js";
import { keenable, mcpUrl } from "./provider.js";
import { createRestRouter, keenableRequest } from "./rest.js";
import { keenableSkill } from "./skills.js";

const requirements = {
  user: { accounts: { keenable: keenable.many() } },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f172a"/><circle cx="28" cy="28" r="13" fill="none" stroke="#38bdf8" stroke-width="4.5"/><path d="M38 38l12 12" stroke="#38bdf8" stroke-width="4.5" stroke-linecap="round"/><circle cx="28" cy="28" r="4" fill="#e0f2fe"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

type Context = QueryContext<typeof requirements>;

/** MCP tools that are read-only queries. */
const mcpKinds = {
  search_web_pages: "query",
  fetch_page_content: "query",
  get_billing: "query",
  list_monitors: "query",
  get_monitor: "query",
  get_monitor_results: "query",
} as const;

const OverviewAccount = object({
  accountId: string(),
  label: string(),
  user: json(),
  billing: json(),
  monitorStats: json(),
  errors: array(string()),
});

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const overview = query(
  {
    description:
      "Summarize every linked Keenable account: API key identity (/v1/auth/user), billing balance (/v1/billing), and monitor counts (/v1/monitors/stats). Read-only.",
    input: object({}),
    output: object({ accounts: array(OverviewAccount) }),
  },
  async (ctx: Context) => {
    const accounts = await Promise.all(
      ctx.user.accounts.keenable.map(async (account) => {
        const errors: string[] = [];
        const [user, billing, monitorStats] = await Promise.all(
          [
            ["user", "/v1/auth/user"],
            ["billing", "/v1/billing"],
            ["monitorStats", "/v1/monitors/stats"],
          ].map(([label, path]) =>
            keenableRequest(ctx, account, "GET", path).catch((error) => {
              errors.push(`${label}: ${errorText(error)}`);
              return null;
            }),
          ),
        );
        return {
          accountId: account.id,
          label: String(account.fields.label),
          user,
          billing,
          monitorStats,
          errors,
        };
      }),
    );
    return { accounts };
  },
);

export default defineApp(requirements, async (ctx) => ({
  skills: [await keenableSkill],
  tools: router({
    overview,
    mcp: router(
      await accountRouter(
        ctx.user?.accounts.keenable ?? [],
        async (account) =>
          withApprovals(
            await mcpRouter(
              { url: mcpUrl, account, headers: account.headers(), cache: ctx.cache, signal: ctx.signal },
              mcpKinds,
            ),
            policy,
          ),
        { signal: ctx.signal },
      ),
      {
        title: "Keenable (MCP)",
        description:
          "Authenticated Keenable hosted MCP tools (search_web_pages, fetch_page_content, get_billing, and authenticated monitor tools). Each call picks the linked account with accountId.",
      },
    ),
    rest: router(
      await accountRouter(
        ctx.user?.accounts.keenable ?? [],
        async (account) => withApprovals(createRestRouter(account), policy),
        { signal: ctx.signal },
      ),
      {
        title: "Keenable (REST v1)",
        description:
          "Full Keenable REST v1 API: search, batch page fetch, Time Machine (historical search/fetch/versions), Monitors (CRUD, bulk, trigger, runs, results, versions, deliveries), and account identity/billing/usage. Each call picks the linked account with accountId.",
      },
    ),
  }),
}));
