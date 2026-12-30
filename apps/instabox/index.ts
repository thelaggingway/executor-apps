import {
  accountRouter,
  defineApp,
  object,
  query,
  router,
  withApprovals,
  type QueryContext,
} from "apps";
import { mcpRouter } from "apps/mcp";
import { policy } from "./policy.js";
import { instabox, url } from "./provider.js";
import { createRestRouter } from "./rest.js";
import { Overview } from "./schema.js";
import { instaboxSkill } from "./skills.js";

const requirements = {
  user: { accounts: { instabox: instabox.many() } },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#111827"/><path d="M14 22 32 12l18 10v20L32 52 14 42Z" fill="none" stroke="#a5f3fc" stroke-width="4" stroke-linejoin="round"/><path d="M14 22l18 10 18-10M32 32v20" fill="none" stroke="#a5f3fc" stroke-width="4" stroke-linejoin="round"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

type Context = QueryContext<typeof requirements>;
type Account = Context["user"]["accounts"]["instabox"][number];

/** Tools that only read; confirmed from InstaBox's MCP docs. */
const kinds = {
  list_machines: "query",
  get_machine: "query",
  list_snapshots: "query",
  get_usage: "query",
  read_file: "query",
} as const;

/** Calls one InstaBox MCP tool with a single stateless JSON-RPC request. */
async function callTool(
  ctx: Context,
  account: Account,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const response = await ctx.fetch(url, {
    method: "POST",
    signal: ctx.signal,
    headers: {
      ...account.headers(),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (response.status === 401 || response.status === 403)
    throw new Error(`InstaBox refused this key (${response.status}).`);
  if (!response.ok) throw new Error(`InstaBox answered ${response.status}.`);
  const text = await response.text();
  const message = (response.headers.get("content-type") ?? "").includes("text/event-stream")
    ? JSON.parse(
        text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .filter((line) => line !== "")
          .at(-1) ?? "{}",
      )
    : JSON.parse(text);
  if (message.error) throw new Error(String(message.error.message ?? "MCP error"));
  const result = message.result ?? {};
  const payload =
    result.structuredContent ??
    (() => {
      const block = (result.content ?? []).find((c: { type?: string }) => c.type === "text");
      if (!block) return null;
      try {
        return JSON.parse(block.text);
      } catch {
        return block.text;
      }
    })();
  if (result.isError) {
    const detail =
      payload && typeof payload === "object" && "message" in payload
        ? String((payload as { message: unknown }).message)
        : typeof payload === "string"
          ? payload
          : "tool error";
    throw new Error(detail);
  }
  return payload;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const overview = query(
  {
    description:
      "Summarize every linked InstaBox workspace: its machines (list_machines) and usage (get_usage). Read-only.",
    input: object({}),
    output: Overview,
  },
  async (ctx: Context) => {
    const workspaces = await Promise.all(
      ctx.user.accounts.instabox.map(async (account) => {
        const errors: string[] = [];
        const [machines, usage] = await Promise.all(
          ["list_machines", "get_usage"].map((tool) =>
            callTool(ctx, account, tool, {}).catch((error) => {
              errors.push(`${tool}: ${errorText(error)}`);
              return null;
            }),
          ),
        );
        return {
          accountId: account.id,
          workspace: String(account.fields.workspace),
          machines: (machines ?? null) as never,
          usage: (usage ?? null) as never,
          errors,
        };
      }),
    );
    return { workspaces };
  },
);

export default defineApp(requirements, async (ctx) => ({
  skills: [await instaboxSkill],
  tools: router({
    overview,
    mcp: router(
      await accountRouter(
        ctx.user?.accounts.instabox ?? [],
        async (account) =>
          withApprovals(
            await mcpRouter(
              { url, account, headers: account.headers(), cache: ctx.cache, signal: ctx.signal },
              kinds,
            ),
            policy,
          ),
        { signal: ctx.signal },
      ),
      {
        title: "InstaBox (MCP)",
        description:
          "Core InstaBox MCP tools: list, create, exec, read/write files, suspend/resume, snapshots, usage and delete. Each call picks the linked account (workspace) with accountId.",
      },
    ),
    rest: router(
      await accountRouter(
        ctx.user?.accounts.instabox ?? [],
        async (account) => withApprovals(createRestRouter(account), policy),
        { signal: ctx.signal },
      ),
      {
        title: "InstaBox (REST)",
        description:
          "Extended InstaBox REST API v1 tools (65 tools): full machine create/patch/resize/start/stop/wake/fork/restore/logs/metrics/processes/disk/history/keep-awake/app lifecycle, HTTP & TCP ports, signed file uploads, SSH tokens/certs, desktop streams & state, snapshot inspection/creation, secret selection/refresh, OIDC machine identities, webhooks, GitHub Actions CI jobs/stats, caller/plan flags (me), templates, app templates, operations, GPU queue (list/cancel), and usage. Each call picks the linked account (workspace) with accountId.",
      },
    ),
  }),
}));
