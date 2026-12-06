import {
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
} from "apps";
import {
  buildQuery,
  decodeBase64Utf8,
  encodeSeg,
  encodeUtf8Base64,
  gatewayRequest,
  stripUndefined,
} from "./http.js";
import type { BeamAccount } from "./provider.js";

/**
 * Beam Gateway & Pods/Sandboxes HTTP API (/api/v1/gateway).
 * Intentionally omits all /tokens endpoints (out of scope and denied by policy).
 */
export function createGatewayRouter(account: BeamAccount) {
  return router({
    // ── Pods / Sandboxes ─────────────────────────────────────────────────────
    pod_create: mutation(
      {
        description: "Create a new pod/sandbox (provide stubId or checkpointId in payload).",
        input: object({
          payload: record(json()),
        }),
      },
      (ctx, input) => gatewayRequest(ctx, account, "POST", "/pods", input.payload),
    ),

    pod_connect: mutation(
      {
        description: "Connect to a pod/sandbox container by ID.",
        input: object({ container_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(input.container_id, "container_id")}/connect`, {}),
    ),

    pod_exec: mutation(
      {
        description: "Execute a shell command inside a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          command: string({ minLength: 1 }),
          cwd: string().optional(),
          env: record(string()).optional(),
          wait: boolean().optional(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "POST",
          `/pods/${encodeSeg(input.container_id, "container_id")}/exec`,
          stripUndefined({
            command: input.command,
            cwd: input.cwd,
            env: input.env,
            wait: input.wait ?? true,
          }),
        ),
    ),

    pod_processes: query(
      {
        description: "List processes in a pod/sandbox.",
        input: object({ container_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "GET", `/pods/${encodeSeg(input.container_id, "container_id")}/processes`),
    ),

    pod_process_status: query(
      {
        description: "Check exit code and status of a process PID in a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          pid: number(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(input.container_id, "container_id")}/status${buildQuery({ pid: input.pid })}`,
        ),
    ),

    pod_process_stdout: query(
      {
        description: "Read stdout of a process PID in a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          pid: number(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(input.container_id, "container_id")}/stdout${buildQuery({ pid: input.pid })}`,
        ),
    ),

    pod_process_stderr: query(
      {
        description: "Read stderr of a process PID in a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          pid: number(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(input.container_id, "container_id")}/stderr${buildQuery({ pid: input.pid })}`,
        ),
    ),

    pod_process_kill: mutation(
      {
        description: "Kill a process PID inside a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          pid: number(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(input.container_id, "container_id")}/kill`, {
          pid: input.pid,
        }),
    ),

    pod_expose_port: mutation(
      {
        description: "Expose a port on a pod/sandbox and get its preview URL.",
        input: object({
          container_id: string({ minLength: 1 }),
          port: number(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "POST",
          `/pods/${encodeSeg(input.container_id, "container_id")}/ports/expose`,
          { port: input.port },
        ),
    ),

    pod_urls: query(
      {
        description: "List exposed URLs for a pod/sandbox.",
        input: object({ container_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "GET", `/pods/${encodeSeg(input.container_id, "container_id")}/urls`),
    ),

    pod_update_ttl: mutation(
      {
        description: "Update the TTL (lifetime in seconds) of a running pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          ttl: number({ description: "New TTL in seconds." }),
        }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(input.container_id, "container_id")}/ttl`, {
          ttl: input.ttl,
        }),
    ),

    pod_update_network: mutation(
      {
        description: "Update egress network permissions on a running pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          block_network: boolean().optional(),
          allow_list: array(string()).optional(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "POST",
          `/pods/${encodeSeg(input.container_id, "container_id")}/network/update`,
          stripUndefined({
            blockNetwork: input.block_network,
            allowList: input.allow_list,
          }),
        ),
    ),

    pod_snapshot_memory: mutation(
      {
        description: "Snapshot the live memory & state of a running sandbox/pod.",
        input: object({ container_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "POST",
          `/pods/${encodeSeg(input.container_id, "container_id")}/snapshot-memory`,
          {},
        ),
    ),

    pod_create_image: mutation(
      {
        description: "Create a container image from a sandbox/pod's current filesystem.",
        input: object({ container_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "POST",
          `/pods/${encodeSeg(input.container_id, "container_id")}/create-image-from-filesystem`,
          {},
        ),
    ),

    // ── Pod / Sandbox Filesystem ─────────────────────────────────────────────
    pod_fs_list: query(
      {
        description: "List files in a directory inside a pod/sandbox.",
        input: object({ container_id: string({ minLength: 1 }), path: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(input.container_id, "container_id")}/files${buildQuery({ containerPath: input.path })}`,
        ),
    ),

    pod_fs_stat: query(
      {
        description: "Stat a file inside a pod/sandbox.",
        input: object({ container_id: string({ minLength: 1 }), path: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(input.container_id, "container_id")}/files/stat${buildQuery({ containerPath: input.path })}`,
        ),
    ),

    pod_fs_read: query(
      {
        description: "Read a file from a pod/sandbox (utf8 by default, or base64).",
        input: object({
          container_id: string({ minLength: 1 }),
          path: string({ minLength: 1 }),
          encoding: string().optional(),
        }),
      },
      async (ctx, input) => {
        const resp = (await gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(input.container_id, "container_id")}/files/download/${encodeURIComponent(input.path)}`,
        )) as Record<string, unknown>;
        const b64 = String(resp.data ?? "");
        return input.encoding === "base64"
          ? { path: input.path, encoding: "base64", data: b64 }
          : { path: input.path, encoding: "utf8", content: decodeBase64Utf8(b64) };
      },
    ),

    pod_fs_write: mutation(
      {
        description: "Write UTF-8 text or base64 bytes to a file inside a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          path: string({ minLength: 1 }),
          content: string(),
          is_base64: boolean().optional(),
          mode: number().optional(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(input.container_id, "container_id")}/files/upload`, {
          containerPath: input.path,
          mode: input.mode ?? 0o644,
          data: input.is_base64 ? input.content : encodeUtf8Base64(input.content),
        }),
    ),

    pod_fs_mkdir: mutation(
      {
        description: "Create a directory inside a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          path: string({ minLength: 1 }),
          mode: number().optional(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(input.container_id, "container_id")}/directories`, {
          containerPath: input.path,
          mode: input.mode ?? 0o755,
        }),
    ),

    pod_fs_find: query(
      {
        description: "Find a pattern in files inside a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          path: string({ minLength: 1 }),
          pattern: string({ minLength: 1 }),
        }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(input.container_id, "container_id")}/files/find`, {
          containerPath: input.path,
          pattern: input.pattern,
        }),
    ),

    pod_fs_replace: mutation(
      {
        description: "Replace text in files inside a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          path: string({ minLength: 1 }),
          pattern: string({ minLength: 1 }),
          new_string: string(),
        }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(input.container_id, "container_id")}/files/replace`, {
          containerPath: input.path,
          pattern: input.pattern,
          newString: input.new_string,
        }),
    ),

    pod_fs_rm: mutation(
      {
        description: "Remove a file or directory inside a pod/sandbox.",
        input: object({
          container_id: string({ minLength: 1 }),
          path: string({ minLength: 1 }),
          is_dir: boolean().optional(),
        }),
      },
      (ctx, input) => {
        const kind = input.is_dir ? "directories" : "files";
        return gatewayRequest(
          ctx,
          account,
          "DELETE",
          `/pods/${encodeSeg(input.container_id, "container_id")}/${kind}/${encodeURIComponent(input.path)}`,
        );
      },
    ),

    // ── Containers, Deployments, Machines, Pools, Stubs, Tasks, Workers ──────
    containers_list: query(
      {
        description: "List containers/pods/sandboxes via the Gateway API.",
        input: object({}),
      },
      (ctx) => gatewayRequest(ctx, account, "GET", "/containers"),
    ),

    container_stop: mutation(
      {
        description: "Stop a running container/pod/sandbox by its ID.",
        input: object({ container_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/containers/${encodeSeg(input.container_id, "container_id")}/stop`, {}),
    ),

    deployments_list: query(
      {
        description: "List deployments via the Gateway API.",
        input: object({}),
      },
      (ctx) => gatewayRequest(ctx, account, "GET", "/deployments"),
    ),

    deployment_start: mutation(
      {
        description: "Start a deployment via the Gateway API.",
        input: object({ id: string({ minLength: 1 }) }),
      },
      (ctx, input) => gatewayRequest(ctx, account, "POST", `/deployments/${encodeSeg(input.id, "id")}/start`, {}),
    ),

    deployment_stop: mutation(
      {
        description: "Stop a deployment via the Gateway API.",
        input: object({ id: string({ minLength: 1 }) }),
      },
      (ctx, input) => gatewayRequest(ctx, account, "POST", `/deployments/${encodeSeg(input.id, "id")}/stop`, {}),
    ),

    deployment_scale: mutation(
      {
        description: "Scale a deployment via the Gateway API.",
        input: object({
          id: string({ minLength: 1 }),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/deployments/${encodeSeg(input.id, "id")}/scale`, input.payload),
    ),

    deployment_delete: mutation(
      {
        description: "Permanently delete a deployment via the Gateway API. Requires user approval.",
        input: object({ id: string({ minLength: 1 }) }),
      },
      (ctx, input) => gatewayRequest(ctx, account, "DELETE", `/deployments/${encodeSeg(input.id, "id")}`),
    ),

    machines_list: query(
      {
        description: "List gateway machines.",
        input: object({}),
      },
      (ctx) => gatewayRequest(ctx, account, "GET", "/machines"),
    ),

    machine_create: mutation(
      {
        description: "Create a gateway machine.",
        input: object({ payload: record(json()) }),
      },
      (ctx, input) => gatewayRequest(ctx, account, "POST", "/machines", input.payload),
    ),

    machine_delete: mutation(
      {
        description: "Delete a gateway machine by ID. Requires user approval.",
        input: object({ machine_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "DELETE", `/machines/${encodeSeg(input.machine_id, "machine_id")}`),
    ),

    pools_list: query(
      {
        description: "List compute pools available to this workspace.",
        input: object({}),
      },
      (ctx) => gatewayRequest(ctx, account, "GET", "/pools"),
    ),

    stub_url: query(
      {
        description: "Get the invocation URL for a stub ID.",
        input: object({ stub_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "GET", `/stubs/${encodeSeg(input.stub_id, "stub_id")}/url`),
    ),

    tasks_list: query(
      {
        description: "List tasks via the Gateway API.",
        input: object({}),
      },
      (ctx) => gatewayRequest(ctx, account, "GET", "/tasks"),
    ),

    tasks_stop: mutation(
      {
        description: "Stop tasks via the Gateway API.",
        input: object({ payload: record(json()) }),
      },
      (ctx, input) => gatewayRequest(ctx, account, "POST", "/tasks/stop", input.payload),
    ),

    workers_list: query(
      {
        description: "List compute workers.",
        input: object({}),
      },
      (ctx) => gatewayRequest(ctx, account, "GET", "/workers"),
    ),

    worker_cordon: mutation(
      {
        description: "Cordon a worker so it stops accepting new workloads. Requires user approval.",
        input: object({ worker_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/workers/${encodeSeg(input.worker_id, "worker_id")}/cordon`, {}),
    ),

    worker_drain: mutation(
      {
        description: "Drain a worker, evicting running workloads. Requires user approval.",
        input: object({ worker_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/workers/${encodeSeg(input.worker_id, "worker_id")}/drain`, {}),
    ),

    worker_uncordon: mutation(
      {
        description: "Uncordon a worker so it accepts workloads again.",
        input: object({ worker_id: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        gatewayRequest(ctx, account, "POST", `/workers/${encodeSeg(input.worker_id, "worker_id")}/uncordon`, {}),
    ),

    workspace_config: query(
      {
        description: "Get gateway workspace configuration.",
        input: object({}),
      },
      (ctx) => gatewayRequest(ctx, account, "GET", "/workspace/config"),
    ),
  });
}
