import {
  accountRouter,
  defineApp,
  json,
  object,
  query,
  router,
  withApprovals,
  type QueryContext,
} from "apps";
import { mcpRouter } from "apps/mcp";
import { createGatewayRouter } from "./gateway.js";
import { vmRequest, workspaceRequest } from "./http.js";
import { createInferenceRouter } from "./inference.js";
import { policy } from "./policy.js";
import { BEAM_MCP_URL, beam, bearerHeaders } from "./provider.js";
import { beamSkill } from "./skills.js";
import { createTasksRouter } from "./tasks.js";
import { createVmRouter } from "./vm.js";
import { createWorkspaceRouter } from "./workspace.js";

const requirements = {
  user: {
    accounts: {
      beam: beam.many(),
    },
  },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#090d16"/><path d="M16 46 32 14l16 32H16Z" fill="none" stroke="#818cf8" stroke-width="4" stroke-linejoin="round"/><circle cx="32" cy="36" r="5" fill="#38bdf8"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

type Context = QueryContext<typeof requirements>;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Read-only MCP tool kinds hint for Beam's hosted MCP server. */
const mcpKinds = {
  whoami: "query",
  get_vm: "query",
  list_vms: "query",
  vm_ports: "query",
  list_secrets: "query",
  api_routes: "query",
} as const;

export const overview = query(
  {
    description:
      "Summarize every linked Beam Cloud workspace in one read-only call: workspace info, limits, persistent VMs, active containers, deployments, and managed databases.",
    input: object({}),
    output: json(),
  },
  async (ctx: Context) => {
    const accounts = ctx.user?.accounts.beam ?? [];
    const workspaces = await Promise.all(
      accounts.map(async (account) => {
        const errors: string[] = [];
        const safe = <T,>(label: string, fn: () => Promise<T>) =>
          fn().catch((error) => {
            errors.push(`${label}: ${errorText(error)}`);
            return null;
          });

        const [workspace, limits, vms, containers, deployments, databases] = await Promise.all([
          safe("workspace", () => workspaceRequest(ctx, account, "GET", "/workspace/current")),
          safe("limits", () => workspaceRequest(ctx, account, "GET", "/workspace/{ws}/limits")),
          safe("vms", () => vmRequest(ctx, account, "GET", "")),
          safe("containers", () => workspaceRequest(ctx, account, "GET", "/container/{ws}")),
          safe("deployments", () => workspaceRequest(ctx, account, "GET", "/deployment/{ws}")),
          safe("databases", () => workspaceRequest(ctx, account, "GET", "/database/{ws}")),
        ]);

        return {
          accountId: account.id,
          label: String(account.fields.workspace),
          workspace,
          limits,
          vms,
          containers,
          deployments,
          databases,
          errors,
        };
      }),
    );
    return { workspaces };
  },
);

export default defineApp(requirements, async (ctx) => {
  const accounts = ctx.user?.accounts.beam ?? [];

  return {
    skills: [await beamSkill],
    tools: router({
      overview,
      vm: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createVmRouter(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Beam (Persistent VMs & Desktop)",
          description:
            "Complete persistent VM suite: lifecycle (list/get/create/update/start/wake/pause/stop/touch/delete), fork, snapshots, templates, ports & access URLs, exec/processes, full filesystem, Docker, and Desktop GUI automation (screenshot/resize/click/scroll/drag/press/write/launch/record).",
        },
      ),
      mcp: router(
        await accountRouter(
          accounts,
          async (account) =>
            withApprovals(
              await mcpRouter(
                {
                  url: BEAM_MCP_URL,
                  account,
                  headers: bearerHeaders(account),
                  cache: ctx.cache,
                  signal: ctx.signal,
                },
                mcpKinds,
              ),
              policy,
            ),
          { signal: ctx.signal },
        ),
        {
          title: "Beam (Workspace MCP)",
          description:
            "Beam's hosted remote MCP server (https://app.beam.cloud/api/v1/mcp): whoami/credits, brokered & plaintext secrets, VM management, and api_routes.",
        },
      ),
      workspace: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createWorkspaceRouter(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Beam (Workspace REST API)",
          description:
            "Beam Workspace REST API (/api/v1): apps, deployments, managed databases (Postgres/Redis/MySQL/MongoDB), tasks, containers, logs, timeseries metrics, events, webhooks, limits, and safe escape hatches.",
        },
      ),
      gateway: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createGatewayRouter(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Beam (Gateway & Pods/Sandboxes)",
          description:
            "Beam Gateway & Pods/Sandboxes API (/api/v1/gateway): disposable pods/sandboxes (create/connect/exec/files/ports/ttl/network/memory-snapshot/image), containers, deployments scale/start/stop/delete, machines, pools, stubs, tasks, and workers. API tokens are excluded.",
        },
      ),
      tasks: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createTasksRouter(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Beam (Tasks v2 API)",
          description: "Task v2 status and batch cancellation (api.beam.cloud/v2/task/).",
        },
      ),
      inference: router(
        await accountRouter(
          accounts,
          async (account) => withApprovals(createInferenceRouter(account), policy),
          { signal: ctx.signal },
        ),
        {
          title: "Beam (Hosted Inference)",
          description:
            "Beam Hosted Model Inference catalog (/v1/models, chat completions, embeddings, custom model invoke).",
        },
      ),
    }),
  };
});
