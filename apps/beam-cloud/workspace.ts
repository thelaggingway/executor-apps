import {
  json,
  mutation,
  number,
  object,
  query,
  record,
  router,
  string,
} from "apps";
import {
  assertNoApiTokenPath,
  buildQuery,
  encodeSeg,
  stripUndefined,
  workspaceRequest,
} from "./http.js";
import type { BeamAccount } from "./provider.js";

export function createWorkspaceRouter(account: BeamAccount) {
  return router({
    current: query(
      {
        description: "Get the current Beam workspace metadata (including external_id).",
        input: object({}),
      },
      (ctx) => workspaceRequest(ctx, account, "GET", "/workspace/current"),
    ),

    limits: query(
      {
        description: "Get workspace resource limits and quotas.",
        input: object({}),
      },
      (ctx) => workspaceRequest(ctx, account, "GET", "/workspace/{ws}/limits"),
    ),

    // ── Apps & Deployments ───────────────────────────────────────────────────
    apps_list: query(
      {
        description: "List apps in this Beam workspace.",
        input: object({
          limit: number({ description: "Optional pagination limit."  }).optional(),
          offset: number({ description: "Optional pagination offset."  }).optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/app/{ws}${buildQuery({ limit: input.limit, offset: input.offset })}`,
        ),
    ),

    apps_latest: query(
      {
        description: "List the latest version of each app in this workspace.",
        input: object({}),
      },
      (ctx) => workspaceRequest(ctx, account, "GET", "/app/{ws}/latest"),
    ),

    app_get: query(
      {
        description: "Get a single app by ID.",
        input: object({ app_id: string({ minLength: 1, description: "App ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(ctx, account, "GET", `/app/{ws}/${encodeSeg(input.app_id, "app_id")}`),
    ),

    deployments_list: query(
      {
        description: "List deployments in this workspace.",
        input: object({
          limit: number({ description: "Optional pagination limit."  }).optional(),
          offset: number({ description: "Optional pagination offset."  }).optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/deployment/{ws}${buildQuery({ limit: input.limit, offset: input.offset })}`,
        ),
    ),

    deployment_get: query(
      {
        description: "Get a single deployment by ID.",
        input: object({ deployment_id: string({ minLength: 1, description: "Deployment ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/deployment/{ws}/${encodeSeg(input.deployment_id, "deployment_id")}`,
        ),
    ),

    deployment_url: query(
      {
        description: "Get the public/invocation URL for a deployment.",
        input: object({ deployment_id: string({ minLength: 1, description: "Deployment ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/deployment/${encodeSeg(input.deployment_id, "deployment_id")}/url`,
        ),
    ),

    deployment_start: mutation(
      {
        description: "Start a deployment.",
        input: object({ deployment_id: string({ minLength: 1, description: "Deployment ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "POST",
          `/deployment/{ws}/start/${encodeSeg(input.deployment_id, "deployment_id")}`,
          {},
        ),
    ),

    deployment_stop: mutation(
      {
        description: "Stop a deployment.",
        input: object({ deployment_id: string({ minLength: 1, description: "Deployment ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "POST",
          `/deployment/{ws}/stop/${encodeSeg(input.deployment_id, "deployment_id")}`,
          {},
        ),
    ),

    // ── Tasks & Containers ───────────────────────────────────────────────────
    tasks_list: query(
      {
        description: "List workspace tasks via the Workspace REST API.",
        input: object({
          limit: number().optional(),
          offset: number().optional(),
          status: string().optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/task/{ws}${buildQuery({ limit: input.limit, offset: input.offset, status: input.status })}`,
        ),
    ),

    task_get: query(
      {
        description: "Get a single task from the Workspace REST API.",
        input: object({ task_id: string({ minLength: 1, description: "Task ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(ctx, account, "GET", `/task/{ws}/${encodeSeg(input.task_id, "task_id")}`),
    ),

    containers_list: query(
      {
        description: "List active containers in this workspace.",
        input: object({}),
      },
      (ctx) => workspaceRequest(ctx, account, "GET", "/container/{ws}"),
    ),

    // ── Managed Databases ────────────────────────────────────────────────────
    databases_list: query(
      {
        description: "List managed databases (Postgres, Redis, MySQL, MongoDB) in this workspace.",
        input: object({}),
      },
      (ctx) => workspaceRequest(ctx, account, "GET", "/database/{ws}"),
    ),

    database_create: mutation(
      {
        description: "Create a managed database service in this workspace.",
        input: object({
          payload: record(json()),
        }),
      },
      (ctx, input) => workspaceRequest(ctx, account, "POST", "/database/{ws}", input.payload),
    ),

    database_delete: mutation(
      {
        description: "Permanently delete a managed database by ID. Requires user approval.",
        input: object({ database_id: string({ minLength: 1, description: "Database ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "DELETE",
          `/database/{ws}/${encodeSeg(input.database_id, "database_id")}`,
        ),
    ),

    // ── Observability: Logs, Metrics, Events, Webhooks ───────────────────────
    logs: query(
      {
        description: "Query historical workspace logs.",
        input: object({
          deployment_id: string().optional(),
          container_id: string().optional(),
          task_id: string().optional(),
          start: string({ description: "Start timestamp (ISO 8601 or epoch)."  }).optional(),
          end: string({ description: "End timestamp."  }).optional(),
          limit: number().optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/logs/{ws}${buildQuery({
            deployment_id: input.deployment_id,
            container_id: input.container_id,
            task_id: input.task_id,
            start: input.start,
            end: input.end,
            limit: input.limit,
          })}`,
        ),
    ),

    metrics_workspace: query(
      {
        description: "Query workspace timeseries resource & request metrics.",
        input: object({
          start: string().optional(),
          end: string().optional(),
          step: string().optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/metrics/{ws}/workspace-timeseries${buildQuery({
            start: input.start,
            end: input.end,
            step: input.step,
          })}`,
        ),
    ),

    metrics_stub: query(
      {
        description: "Query stub/deployment timeseries metrics.",
        input: object({
          stub_id: string().optional(),
          start: string().optional(),
          end: string().optional(),
          step: string().optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/metrics/{ws}/stub-timeseries${buildQuery({
            stub_id: input.stub_id,
            start: input.start,
            end: input.end,
            step: input.step,
          })}`,
        ),
    ),

    metrics_pool: query(
      {
        description: "Query compute pool timeseries metrics.",
        input: object({
          pool_id: string().optional(),
          start: string().optional(),
          end: string().optional(),
          step: string().optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/metrics/{ws}/pool-timeseries${buildQuery({
            pool_id: input.pool_id,
            start: input.start,
            end: input.end,
            step: input.step,
          })}`,
        ),
    ),

    events_history: query(
      {
        description: "Query workspace event history.",
        input: object({
          limit: number().optional(),
          offset: number().optional(),
        }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "GET",
          `/events/{ws}/history${buildQuery({ limit: input.limit, offset: input.offset })}`,
        ),
    ),

    webhooks_list: query(
      {
        description: "List workspace webhooks.",
        input: object({}),
      },
      (ctx) => workspaceRequest(ctx, account, "GET", "/webhook/{ws}"),
    ),

    webhook_create: mutation(
      {
        description: "Create a workspace webhook.",
        input: object({
          payload: record(json()),
        }),
      },
      (ctx, input) => workspaceRequest(ctx, account, "POST", "/webhook/{ws}", input.payload),
    ),

    webhook_delete: mutation(
      {
        description: "Delete a workspace webhook by ID. Requires user approval.",
        input: object({ webhook_id: string({ minLength: 1, description: "Webhook ID." }) }),
      },
      (ctx, input) =>
        workspaceRequest(
          ctx,
          account,
          "DELETE",
          `/webhook/{ws}/${encodeSeg(input.webhook_id, "webhook_id")}`,
        ),
    ),

    // ── Escape hatch (read-only & non-token writes) ──────────────────────────
    raw_get: query(
      {
        description:
          "Read-only escape hatch for any Workspace REST GET route under /api/v1 (substitutes {ws} automatically; API token routes are blocked).",
        input: object({
          path: string({ minLength: 1, description: "Path under /api/v1, e.g. '/database/{ws}'." }),
        }),
      },
      (ctx, input) => {
        assertNoApiTokenPath(input.path);
        return workspaceRequest(ctx, account, "GET", input.path);
      },
    ),

    raw_mutate: mutation(
      {
        description:
          "Escape hatch for POST/PATCH/PUT/DELETE under /api/v1 (substitutes {ws} automatically; API token routes are blocked; DELETE requires approval).",
        input: object({
          method: string({ minLength: 1, description: "POST, PATCH, PUT, or DELETE." }),
          path: string({ minLength: 1, description: "Path under /api/v1." }),
          body: json().optional(),
        }),
      },
      (ctx, input) => {
        const method = input.method.toUpperCase();
        if (method !== "POST" && method !== "PATCH" && method !== "PUT" && method !== "DELETE") {
          throw new Error("raw_mutate only accepts POST, PATCH, PUT, or DELETE.");
        }
        assertNoApiTokenPath(input.path);
        return workspaceRequest(
          ctx,
          account,
          method,
          input.path,
          stripUndefined({ body: input.body }).body,
        );
      },
    ),
  });
}
