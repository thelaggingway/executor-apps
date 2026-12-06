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
  type JsonValue,
} from "apps";
import {
  buildQuery,
  decodeBase64Utf8,
  encodeSeg,
  encodeUtf8Base64,
  gatewayRequest,
  shellQuote,
  stripUndefined,
  vmRequest,
  type FetchCtx,
} from "./http.js";
import type { BeamAccount } from "./provider.js";

function extractContainerId(vmInfo: JsonValue): string | undefined {
  if (!vmInfo || typeof vmInfo !== "object" || Array.isArray(vmInfo)) return undefined;
  const obj = vmInfo as Record<string, unknown>;
  const cid = obj.container_id ?? obj.containerId;
  return typeof cid === "string" && cid.trim() !== "" ? cid.trim() : undefined;
}

async function resolveVmContainerId(
  ctx: FetchCtx,
  account: BeamAccount,
  vmNameOrId: string,
  wake = true,
): Promise<string> {
  const seg = encodeSeg(vmNameOrId, "vm");
  let info = await vmRequest(ctx, account, "GET", `/${seg}`);
  let cid = extractContainerId(info);
  if (!cid && wake) {
    info = await vmRequest(ctx, account, "POST", `/${seg}/wake?wait=exec`, {});
    cid = extractContainerId(info);
  }
  if (!cid) {
    throw new Error(
      `VM '${vmNameOrId}' has no active container_id (it may be stopped or still booting). Call vm.start or vm.wake first.`,
    );
  }
  return cid;
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error("Operation aborted");
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Operation aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function runPodExec(
  ctx: FetchCtx,
  account: BeamAccount,
  containerId: string,
  command: string,
  opts?: {
    readonly cwd?: string;
    readonly env?: Record<string, string>;
    readonly wait?: boolean;
    readonly timeoutMs?: number;
  },
): Promise<{
  pid: number;
  exitCode: number;
  status: string;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}> {
  const start = (await gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(containerId, "containerId")}/exec`, {
    command,
    ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    ...(opts?.env ? { env: opts.env } : {}),
    wait: opts?.wait ?? true,
  })) as Record<string, unknown>;

  const pid = Number(start.pid ?? -1);
  if (!Number.isFinite(pid) || pid <= 0) {
    throw new Error(`Failed to start process in container ${containerId}: ${JSON.stringify(start)}`);
  }

  let exitCode = typeof start.exitCode === "number" ? start.exitCode : -1;
  let status = typeof start.status === "string" ? start.status : "";
  let timedOut = false;
  const shouldWait = opts?.wait ?? true;

  if (shouldWait && exitCode < 0) {
    const deadline = Date.now() + (opts?.timeoutMs ?? 30000);
    while (Date.now() < deadline) {
      const st = (await gatewayRequest(
        ctx,
        account,
        "GET",
        `/pods/${encodeSeg(containerId, "containerId")}/status${buildQuery({ pid })}`,
      )) as Record<string, unknown>;
      exitCode = typeof st.exitCode === "number" ? st.exitCode : -1;
      status = typeof st.status === "string" ? st.status : "";
      if (exitCode >= 0) break;
      await sleep(Math.min(200, Math.max(50, deadline - Date.now())), ctx.signal);
    }
    if (exitCode < 0) {
      timedOut = true;
    }
  }

  const [outResp, errResp] = await Promise.all([
    gatewayRequest(
      ctx,
      account,
      "GET",
      `/pods/${encodeSeg(containerId, "containerId")}/stdout${buildQuery({ pid })}`,
    ) as Promise<Record<string, unknown>>,
    gatewayRequest(
      ctx,
      account,
      "GET",
      `/pods/${encodeSeg(containerId, "containerId")}/stderr${buildQuery({ pid })}`,
    ) as Promise<Record<string, unknown>>,
  ]);

  return {
    pid,
    exitCode,
    status,
    timedOut,
    stdout: String(outResp.stdout ?? ""),
    stderr: String(errResp.stderr ?? ""),
  };
}

const DESKTOP_ENV: Record<string, string> = { DISPLAY: ":1" };

async function runDesktopCmd(
  ctx: FetchCtx,
  account: BeamAccount,
  vmNameOrId: string,
  argv: string[],
  timeoutMs = 30000,
  wake = true,
): Promise<string> {
  const cid = await resolveVmContainerId(ctx, account, vmNameOrId, wake);
  const cmd = argv.map((a) => shellQuote(a)).join(" ");
  const res = await runPodExec(ctx, account, cid, cmd, {
    cwd: "/",
    env: DESKTOP_ENV,
    wait: true,
    timeoutMs,
  });
  if (res.timedOut) {
    throw new Error(`Desktop command timed out after ${timeoutMs}ms: ${argv[0]}`);
  }
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.trim() || `Desktop command failed (${res.exitCode}): ${argv[0]}`);
  }
  return res.stdout.trim();
}

export function createVmRouter(account: BeamAccount) {
  return router({
    // ── Lifecycle ────────────────────────────────────────────────────────────
    list: query(
      {
        description: "List persistent VMs in this Beam workspace.",
        input: object({
          all: boolean({ description: "Include deleted/stopped VMs if supported."  }).optional(),
          status: string({ description: "Optional status filter."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(
          ctx,
          account,
          "GET",
          buildQuery({ all: input.all, status: input.status }),
        ),
    ),

    get: query(
      {
        description: "Get persistent VM metadata, URLs, ports, and state without starting compute.",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      (ctx, input) => vmRequest(ctx, account, "GET", `/${encodeSeg(input.vm, "vm")}`),
    ),

    create: mutation(
      {
        description:
          "Create a persistent VM (from an image_id, template, or snapshot). Defaults to pause-on-idle if idle_timeout & idle_action are set.",
        input: object({
          name: string({ description: "Optional VM name (auto-generated if omitted)."  }).optional(),
          template: string({ description: "Template name or ID to create from."  }).optional(),
          snapshot: string({ description: "Snapshot ID to restore from."  }).optional(),
          image_id: string({ description: "Beam image ID (when not using template/snapshot)."  }).optional(),
          cpu_millicores: number({ description: "CPU in millicores (e.g. 4000 = 4 CPUs)."  }).optional(),
          memory_mib: number({ description: "Memory in MiB (minimum 256, e.g. 8192 = 8 GiB)."  }).optional(),
          disk_size: number({ description: "Root disk size in GiB (e.g. 50)."  }).optional(),
          gpu: string({ description: "Optional GPU type (e.g. RTX4090, A10G, A100, H100)."  }).optional(),
          desktop: boolean({ description: "Enable browser Linux desktop (port 8080)."  }).optional(),
          docker_enabled: boolean({ description: "Enable Docker daemon inside the VM."  }).optional(),
          ssh: boolean({ description: "Enable SSH access (requires ssh_public_key)."  }).optional(),
          ssh_public_key: string({ description: "SSH public key when ssh=true."  }).optional(),
          idle_timeout: number({ description: "Idle timeout in seconds (0 disables idle sleep)."  }).optional(),
          idle_action: string({ description: "Idle action: 'pause' or 'stop'."  }).optional(),
          auto_resume: boolean({ description: "Automatically resume VM on incoming traffic."  }).optional(),
          ports: array(number()).optional(),
          protected_ports: array(number()).optional(),
          private_ports: array(number()).optional(),
          secrets: array(string()).optional(),
          env: record(string()).optional(),
          block_network: boolean({ description: "Block all egress except bound credential hosts."  }).optional(),
          allow_list: array(string()).optional(),
          pool: string({ description: "Optional compute pool."  }).optional(),
          metadata: record(json()).optional(),
          wait: boolean({ description: "Wait for exec readiness before returning (default true)."  }).optional(),
        }),
      },
      (ctx, input) => {
        const spec = stripUndefined({
          image_id: input.image_id,
          cpu: input.cpu_millicores,
          memory: input.memory_mib,
          disk_size: input.disk_size,
          gpu: input.gpu,
          desktop: input.desktop,
          docker_enabled: input.docker_enabled,
          ssh: input.ssh,
          ssh_public_key: input.ssh_public_key,
          idle_timeout: input.idle_timeout,
          idle_action: input.idle_action,
          auto_resume: input.auto_resume,
          ports: input.ports,
          protected_ports: input.protected_ports,
          private_ports: input.private_ports,
          secrets: input.secrets,
          env: input.env,
          block_network: input.block_network,
          allow_list: input.allow_list,
          pool: input.pool,
        });
        const body = stripUndefined({
          name: input.name ?? "",
          spec,
          template: input.template ?? "",
          snapshot: input.snapshot,
          metadata: input.metadata,
        });
        const qs = input.wait === false ? "" : "?wait=exec";
        return vmRequest(ctx, account, "POST", qs, body);
      },
    ),

    update: mutation(
      {
        description: "Update VM idle policy, auto-resume, egress allowlist, or metadata.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          idle_timeout: number({ description: "Idle timeout in seconds (0 disables)."  }).optional(),
          idle_action: string({ description: "'pause' or 'stop'."  }).optional(),
          auto_resume: boolean({ description: "Auto-resume on access."  }).optional(),
          block_network: boolean({ description: "Block egress except bound credential hosts."  }).optional(),
          allow_list: array(string()).optional(),
          metadata: record(json()).optional(),
        }),
      },
      (ctx, input) => {
        const body = stripUndefined({
          idle_timeout: input.idle_timeout,
          idle_action: input.idle_action,
          auto_resume: input.auto_resume,
          block_network: input.block_network,
          allow_list: input.allow_list,
          metadata: input.metadata,
        });
        return vmRequest(ctx, account, "PATCH", `/${encodeSeg(input.vm, "vm")}`, body);
      },
    ),

    start: mutation(
      {
        description: "Start or resume a stopped/paused VM.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          cold: boolean({ description: "Force cold boot instead of memory resume."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(
          ctx,
          account,
          "POST",
          `/${encodeSeg(input.vm, "vm")}/start`,
          input.cold ? { cold: true } : {},
        ),
    ),

    wake: mutation(
      {
        description: "Wake a VM and wait for exec readiness.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          wait_exec: boolean({ description: "Wait until exec is ready (default true)."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(
          ctx,
          account,
          "POST",
          `/${encodeSeg(input.vm, "vm")}/wake${input.wait_exec === false ? "" : "?wait=exec"}`,
          {},
        ),
    ),

    pause: mutation(
      {
        description: "Pause a running VM, preserving RAM and running processes.",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      (ctx, input) => vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/pause`, {}),
    ),

    stop: mutation(
      {
        description: "Stop a VM (keeps durable root disk, discards RAM and running processes).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          no_snapshot: boolean({ description: "Skip creating a visible stop snapshot."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/stop`, {
          no_snapshot: input.no_snapshot ?? false,
        }),
    ),

    touch: mutation(
      {
        description: "Reset a VM's idle timer to keep it awake.",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      (ctx, input) => vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/touch`, {}),
    ),

    delete_vm: mutation(
      {
        description: "Permanently delete a persistent VM and its root disk. Requires user approval.",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      async (ctx, input) => {
        await vmRequest(ctx, account, "DELETE", `/${encodeSeg(input.vm, "vm")}`);
        return { deleted: true, vm: input.vm };
      },
    ),

    // ── Fork, Snapshots, Templates ───────────────────────────────────────────
    fork: mutation(
      {
        description: "Fork an existing VM into a new independent VM (optionally with memory/running processes).",
        input: object({
          vm: string({ minLength: 1, description: "Source VM name or ID." }),
          name: string({ description: "Name for the new forked VM."  }).optional(),
          memory: boolean({ description: "Copy live RAM and running processes if supported."  }).optional(),
          metadata: record(json()).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(
          ctx,
          account,
          "POST",
          `/${encodeSeg(input.vm, "vm")}/fork`,
          stripUndefined({
            name: input.name ?? "",
            memory: input.memory,
            metadata: input.metadata,
          }),
        ),
    ),

    snapshot_create: mutation(
      {
        description: "Create an immutable snapshot of a persistent VM.",
        input: object({
          vm: string({ minLength: 1, description: "Source VM name or ID." }),
          name: string({ description: "Snapshot name."  }).optional(),
          description: string({ description: "Optional snapshot description."  }).optional(),
          memory: boolean({ description: "Capture RAM + running processes if supported."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(
          ctx,
          account,
          "POST",
          `/${encodeSeg(input.vm, "vm")}/snapshot`,
          stripUndefined({
            name: input.name ?? "",
            description: input.description ?? "",
            memory: input.memory,
          }),
        ),
    ),

    snapshot_list: query(
      {
        description: "List VM snapshots across the workspace (optionally filtered by vm_id).",
        input: object({
          vm_id: string({ description: "Optional VM ID filter."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const list = (await vmRequest(ctx, account, "GET", "/artifacts/snapshot")) as JsonValue;
        if (!input.vm_id || !Array.isArray(list)) return list;
        return list.filter(
          (item) =>
            item &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            ((item as Record<string, unknown>).vm_id === input.vm_id ||
              (item as Record<string, unknown>).vmId === input.vm_id),
        );
      },
    ),

    snapshot_fork: mutation(
      {
        description: "Create a new independent VM forked from a snapshot ID.",
        input: object({
          snapshot_id: string({ minLength: 1, description: "Snapshot ID." }),
          name: string({ description: "Optional name for the new VM."  }).optional(),
          idle_timeout: number({ description: "Optional idle timeout override (seconds)."  }).optional(),
          idle_action: string({ description: "'pause' or 'stop'."  }).optional(),
          auto_resume: boolean({ description: "Auto-resume on access."  }).optional(),
          wait: boolean({ description: "Wait for exec readiness (default true)."  }).optional(),
        }),
      },
      (ctx, input) => {
        const spec = stripUndefined({
          idle_timeout: input.idle_timeout,
          idle_action: input.idle_action,
          auto_resume: input.auto_resume,
        });
        const body = stripUndefined({
          name: input.name ?? "",
          snapshot: input.snapshot_id,
          spec,
        });
        return vmRequest(ctx, account, "POST", input.wait === false ? "" : "?wait=exec", body);
      },
    ),

    snapshot_delete: mutation(
      {
        description: "Permanently delete a VM snapshot. Requires user approval.",
        input: object({
          snapshot_id: string({ minLength: 1, description: "Snapshot ID." }),
        }),
      },
      async (ctx, input) => {
        await vmRequest(
          ctx,
          account,
          "DELETE",
          `/artifacts/snapshot/${encodeSeg(input.snapshot_id, "snapshot_id")}`,
        );
        return { deleted: true, snapshot_id: input.snapshot_id };
      },
    ),

    template_create: mutation(
      {
        description: "Create a reusable private VM template from an existing VM.",
        input: object({
          vm: string({ minLength: 1, description: "Source VM name or ID." }),
          name: string({ description: "Template name."  }).optional(),
          description: string({ description: "Optional template description."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/template`, {
          name: input.name ?? input.vm,
          description: input.description ?? "",
        }),
    ),

    template_list: query(
      {
        description: "List private VM templates in this workspace.",
        input: object({}),
      },
      (ctx) => vmRequest(ctx, account, "GET", "/artifacts/template"),
    ),

    template_delete: mutation(
      {
        description: "Permanently delete a VM template. Requires user approval.",
        input: object({
          template_id: string({ minLength: 1, description: "Template ID." }),
        }),
      },
      async (ctx, input) => {
        await vmRequest(
          ctx,
          account,
          "DELETE",
          `/artifacts/template/${encodeSeg(input.template_id, "template_id")}`,
        );
        return { deleted: true, template_id: input.template_id };
      },
    ),

    // ── Ports & Traffic Access ───────────────────────────────────────────────
    port_expose: mutation(
      {
        description: "Expose a VM port over HTTPS (pass protected=true to require VM traffic authentication).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          port: number({ description: "Port number to expose." }),
          protected: boolean({ description: "Require VM traffic auth (recommended: true)."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(
          ctx,
          account,
          "POST",
          `/${encodeSeg(input.vm, "vm")}/expose`,
          stripUndefined({ port: input.port, protected: input.protected }),
        ),
    ),

    port_unexpose: mutation(
      {
        description: "Unexpose a previously published VM port.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          port: number({ description: "Port number to unexpose." }),
        }),
      },
      (ctx, input) =>
        vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/unexpose`, {
          port: input.port,
        }),
    ),

    port_bind: mutation(
      {
        description: "Bind a private authenticated TCP port on a VM without publishing a public URL.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          port: number({ description: "Port number to bind." }),
        }),
      },
      (ctx, input) =>
        vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/bind`, {
          port: input.port,
        }),
    ),

    port_access_url: mutation(
      {
        description:
          "Mint a short-lived signed browser entry URL for a protected VM port (e.g. 7681 terminal or 8080 desktop).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          port: number({ description: "Protected port number (e.g. 7681 or 8080)." }),
          ttl: number({ description: "URL lifetime in seconds (1-3600, default 600)."  }).optional(),
        }),
      },
      (ctx, input) =>
        vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/access-session`, {
          port: input.port,
          ttl: input.ttl ?? 600,
        }),
    ),

    port_traffic_token: mutation(
      {
        description:
          "Fetch the VM's X-Beam-VM-Token used for non-browser HTTP requests to protected VM ports (NOT a workspace API key).",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      (ctx, input) => vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/access-token`, {}),
    ),

    port_traffic_token_rotate: mutation(
      {
        description:
          "Rotate a VM's traffic access token, revoking existing browser sessions on its protected ports.",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      (ctx, input) =>
        vmRequest(ctx, account, "POST", `/${encodeSeg(input.vm, "vm")}/rotate-access-token`, {}),
    ),

    // ── Processes & Execution ────────────────────────────────────────────────
    exec: mutation(
      {
        description:
          "Execute a shell command inside a persistent VM (auto-wakes the VM if paused) and return exitCode, stdout, stderr, and pid.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          command: string({ minLength: 1, description: "Shell command to execute." }),
          cwd: string({ description: "Working directory inside the VM."  }).optional(),
          env: record(string()).optional(),
          wait: boolean({ description: "Wait for completion (default true)."  }).optional(),
          timeout_ms: number({ description: "Wait timeout in ms (default 30000)."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        return runPodExec(ctx, account, cid, input.command, {
          cwd: input.cwd,
          env: input.env,
          wait: input.wait ?? true,
          timeoutMs: input.timeout_ms ?? 30000,
        });
      },
    ),

    processes: query(
      {
        description: "List running/recent processes inside a VM.",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, false);
        return gatewayRequest(ctx, account, "GET", `/pods/${encodeSeg(cid, "containerId")}/processes`);
      },
    ),

    process_kill: mutation(
      {
        description: "Kill a running process by PID inside a VM.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          pid: number({ description: "Process ID to kill." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, false);
        return gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(cid, "containerId")}/kill`, {
          pid: input.pid,
        });
      },
    ),

    // ── Filesystem ───────────────────────────────────────────────────────────
    fs_list: query(
      {
        description: "List files in a directory inside a running VM (does not wake a paused VM).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Absolute directory path inside the VM." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, false);
        return gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(cid, "containerId")}/files${buildQuery({ containerPath: input.path })}`,
        );
      },
    ),

    fs_stat: query(
      {
        description: "Get file metadata (size, mode, owner, mtime) inside a running VM (does not wake a paused VM).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Absolute file path inside the VM." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, false);
        return gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(cid, "containerId")}/files/stat${buildQuery({ containerPath: input.path })}`,
        );
      },
    ),

    fs_read: query(
      {
        description:
          "Read a file inside a running VM (returns UTF-8 text by default, or base64 when encoding='base64'; does not wake a paused VM).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Absolute file path inside the VM." }),
          encoding: string({ description: "'utf8' (default) or 'base64'." }).optional(),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, false);
        const resp = (await gatewayRequest(
          ctx,
          account,
          "GET",
          `/pods/${encodeSeg(cid, "containerId")}/files/download/${encodeURIComponent(input.path)}`,
        )) as Record<string, unknown>;
        const b64 = String(resp.data ?? "");
        if (input.encoding === "base64") {
          return { path: input.path, encoding: "base64", data: b64 };
        }
        return { path: input.path, encoding: "utf8", content: decodeBase64Utf8(b64) };
      },
    ),

    fs_write: mutation(
      {
        description: "Write UTF-8 text or base64 binary data to a file inside a VM.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Absolute file path inside the VM." }),
          content: string({ description: "File content (UTF-8 text, or base64 when is_base64=true)." }),
          is_base64: boolean({ description: "Set true if content is already base64-encoded."  }).optional(),
          mode: number({ description: "POSIX file mode integer (default 420 = 0o644)."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        return gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(cid, "containerId")}/files/upload`, {
          containerPath: input.path,
          mode: input.mode ?? 0o644,
          data: input.is_base64 ? input.content : encodeUtf8Base64(input.content),
        });
      },
    ),

    fs_mkdir: mutation(
      {
        description: "Create a directory inside a VM.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Absolute directory path." }),
          mode: number({ description: "POSIX mode integer (default 493 = 0o755)."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        return gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(cid, "containerId")}/directories`, {
          containerPath: input.path,
          mode: input.mode ?? 0o755,
        });
      },
    ),

    fs_find: query(
      {
        description: "Search for a text pattern in files under a running VM directory (does not wake a paused VM).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Directory path inside the VM." }),
          pattern: string({ minLength: 1, description: "Search pattern." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, false);
        return gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(cid, "containerId")}/files/find`, {
          containerPath: input.path,
          pattern: input.pattern,
        });
      },
    ),

    fs_replace: mutation(
      {
        description: "Replace occurrences of a string in files under a VM directory.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Directory path inside the VM." }),
          pattern: string({ minLength: 1, description: "Old string/pattern." }),
          new_string: string({ description: "Replacement string." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        return gatewayRequest(ctx, account, "POST", `/pods/${encodeSeg(cid, "containerId")}/files/replace`, {
          containerPath: input.path,
          pattern: input.pattern,
          newString: input.new_string,
        });
      },
    ),

    fs_rm: mutation(
      {
        description: "Remove a file or directory inside a VM.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Absolute path inside the VM." }),
          is_dir: boolean({ description: "Set true to delete a directory."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        const kind = input.is_dir ? "directories" : "files";
        return gatewayRequest(
          ctx,
          account,
          "DELETE",
          `/pods/${encodeSeg(cid, "containerId")}/${kind}/${encodeURIComponent(input.path)}`,
        );
      },
    ),

    // ── Docker inside VM ─────────────────────────────────────────────────────
    docker_exec: mutation(
      {
        description: "Run a `docker <args...>` command inside a Docker-enabled VM (e.g. ['ps'], ['compose', 'up', '-d']).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          args: array(string()),
          cwd: string({ description: "Working directory inside the VM."  }).optional(),
          wait: boolean({ description: "Wait for completion (default true)."  }).optional(),
          timeout_ms: number({ description: "Wait timeout in ms (default 60000)."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        const cmd = ["docker", ...input.args].map((a) => shellQuote(a)).join(" ");
        return runPodExec(ctx, account, cid, cmd, {
          cwd: input.cwd,
          wait: input.wait ?? true,
          timeoutMs: input.timeout_ms ?? 60000,
        });
      },
    ),

    // ── Desktop GUI Automation (pure HTTP via scrot/xdotool/xrandr/xclip/ffmpeg) ──
    desktop_screenshot: mutation(
      {
        description:
          "Capture the VM desktop screen as a base64 PNG (requires desktop=true on the VM; wakes paused VMs).",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        const remote = `/run/beam-desktop/screenshot-${Date.now()}-${Math.floor(Math.random() * 1e6)}.png`;
        try {
          const cap = await runPodExec(
            ctx,
            account,
            cid,
            ["scrot", "--overwrite", remote].map((a) => shellQuote(a)).join(" "),
            { cwd: "/", env: DESKTOP_ENV, wait: true, timeoutMs: 30000 },
          );
          if (cap.timedOut) {
            throw new Error("scrot timed out while capturing desktop screenshot");
          }
          if (cap.exitCode !== 0) {
            throw new Error(cap.stderr.trim() || "scrot failed (is desktop=true enabled on this VM?)");
          }
          const dl = (await gatewayRequest(
            ctx,
            account,
            "GET",
            `/pods/${encodeSeg(cid, "containerId")}/files/download/${encodeURIComponent(remote)}`,
          )) as Record<string, unknown>;
          return { mimeType: "image/png", data_base64: String(dl.data ?? "") };
        } finally {
          await gatewayRequest(
            ctx,
            account,
            "DELETE",
            `/pods/${encodeSeg(cid, "containerId")}/files/${encodeURIComponent(remote)}`,
          ).catch(() => {});
        }
      },
    ),

    desktop_screen_size: query(
      {
        description: "Get the current VM desktop resolution (width x height; does not wake a paused VM).",
        input: object({ vm: string({ minLength: 1, description: "VM name or ID." }) }),
      },
      async (ctx, input) => {
        const out = await runDesktopCmd(ctx, account, input.vm, ["xdotool", "getdisplaygeometry"], 30000, false);
        const [width, height] = out.split(/\s+/).map(Number);
        return { width, height };
      },
    ),

    desktop_resize: mutation(
      {
        description: "Resize the VM desktop resolution (width 320-4096, height 200-2160).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          width: number({ description: "Width in pixels (320-4096)." }),
          height: number({ description: "Height in pixels (200-2160)." }),
        }),
      },
      async (ctx, input) => {
        const { width, height } = input;
        if (
          !Number.isInteger(width) ||
          !Number.isInteger(height) ||
          width < 320 ||
          width > 4096 ||
          height < 200 ||
          height > 2160
        ) {
          throw new Error("Desktop resolution must be integers: 320-4096 by 200-2160.");
        }
        const mode = `${width}x${height}`;
        const queried = await runDesktopCmd(ctx, account, input.vm, ["xrandr", "--query"]);
        if (!queried.split(/\s+/).includes(mode)) {
          await runDesktopCmd(ctx, account, input.vm, [
            "xrandr",
            "--newmode",
            mode,
            String((width * height * 60) / 1000000),
            String(width),
            "0",
            "0",
            String(width),
            String(height),
            "0",
            "0",
            String(height),
          ]);
          await runDesktopCmd(ctx, account, input.vm, ["xrandr", "--addmode", "VNC-0", mode]);
        }
        await runDesktopCmd(ctx, account, input.vm, ["xrandr", "--output", "VNC-0", "--mode", mode]);
        return { resized: true, width, height };
      },
    ),

    desktop_move_mouse: mutation(
      {
        description: "Move the mouse cursor to (x, y) on the VM desktop.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          x: number({ description: "X coordinate." }),
          y: number({ description: "Y coordinate." }),
        }),
      },
      async (ctx, input) => {
        await runDesktopCmd(ctx, account, input.vm, [
          "xdotool",
          "mousemove",
          String(Math.trunc(input.x)),
          String(Math.trunc(input.y)),
        ]);
        return { ok: true, x: Math.trunc(input.x), y: Math.trunc(input.y) };
      },
    ),

    desktop_click: mutation(
      {
        description: "Click the mouse on the VM desktop (optional x/y, button left|middle|right, count 1-3).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          x: number({ description: "Optional X coordinate."  }).optional(),
          y: number({ description: "Optional Y coordinate."  }).optional(),
          button: string({ description: "'left' (default), 'middle', or 'right'."  }).optional(),
          count: number({ description: "Click count 1-3 (default 1)."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const buttons: Record<string, number> = { left: 1, middle: 2, right: 3 };
        const btn = buttons[input.button ?? "left"];
        const count = input.count ?? 1;
        if (!btn || !Number.isInteger(count) || count < 1 || count > 3) {
          throw new Error("Use button left/middle/right and count 1-3.");
        }
        const moveArgs =
          input.x !== undefined && input.y !== undefined
            ? ["mousemove", String(Math.trunc(input.x)), String(Math.trunc(input.y))]
            : [];
        await runDesktopCmd(ctx, account, input.vm, [
          "xdotool",
          ...moveArgs,
          "click",
          "--repeat",
          String(count),
          "--delay",
          "100",
          String(btn),
        ]);
        return { ok: true };
      },
    ),

    desktop_scroll: mutation(
      {
        description: "Scroll on the VM desktop (direction up|down|left|right, amount 1-100).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          direction: string({ description: "'up', 'down' (default), 'left', or 'right'."  }).optional(),
          amount: number({ description: "Scroll steps 1-100 (default 3)."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const buttons: Record<string, number> = { up: 4, down: 5, left: 6, right: 7 };
        const btn = buttons[input.direction ?? "down"];
        const amount = input.amount ?? 3;
        if (!btn || !Number.isInteger(amount) || amount < 1 || amount > 100) {
          throw new Error("Use direction up/down/left/right and amount 1-100.");
        }
        await runDesktopCmd(ctx, account, input.vm, [
          "xdotool",
          "click",
          "--repeat",
          String(amount),
          String(btn),
        ]);
        return { ok: true };
      },
    ),

    desktop_drag: mutation(
      {
        description: "Click-and-drag from (start_x, start_y) to (end_x, end_y) on the VM desktop.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          start_x: number({ description: "Start X." }),
          start_y: number({ description: "Start Y." }),
          end_x: number({ description: "End X." }),
          end_y: number({ description: "End Y." }),
        }),
      },
      async (ctx, input) => {
        await runDesktopCmd(ctx, account, input.vm, [
          "xdotool",
          "mousemove",
          String(Math.trunc(input.start_x)),
          String(Math.trunc(input.start_y)),
          "mousedown",
          "1",
          "mousemove",
          String(Math.trunc(input.end_x)),
          String(Math.trunc(input.end_y)),
          "mouseup",
          "1",
        ]);
        return { ok: true };
      },
    ),

    desktop_press: mutation(
      {
        description: "Press X11 key names or combos on the VM desktop (e.g. ['ctrl+l'], ['Return']).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          keys: array(string()),
        }),
      },
      async (ctx, input) => {
        if (input.keys.length === 0 || input.keys.some((k) => !k || k.startsWith("-"))) {
          throw new Error("Provide non-empty X11 key names not starting with '-'.");
        }
        await runDesktopCmd(ctx, account, input.vm, ["xdotool", "key", "--clearmodifiers", ...input.keys]);
        return { ok: true };
      },
    ),

    desktop_write: mutation(
      {
        description: "Paste literal UTF-8 text (including Unicode/newlines) into the focused VM desktop window.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          text: string({ description: "Text to paste." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        const b64 = encodeUtf8Base64(input.text);
        const pasteCmd = `printf '%s' ${shellQuote(b64)} | base64 -d | xclip -selection clipboard -in >/dev/null 2>&1 && xdotool key --clearmodifiers ctrl+v`;
        const res = await runPodExec(ctx, account, cid, pasteCmd, {
          cwd: "/",
          env: DESKTOP_ENV,
          wait: true,
          timeoutMs: 15000,
        });
        if (res.timedOut) {
          throw new Error("desktop_write timed out");
        }
        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || `desktop_write failed (${res.exitCode})`);
        }
        return { ok: true };
      },
    ),

    desktop_launch: mutation(
      {
        description: "Launch a GUI application or command on the VM desktop without waiting for it to exit.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          command: string({ minLength: 1, description: "Command to launch (e.g. 'chromium https://example.com')." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        return runPodExec(ctx, account, cid, input.command, { cwd: "/", wait: false });
      },
    ),

    desktop_record_start: mutation(
      {
        description: "Start recording the VM desktop to an MP4 file inside the VM (returns pid to pass to desktop_record_stop).",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          path: string({ minLength: 1, description: "Absolute guest MP4 path (e.g. /workspace/screen.mp4)." }),
          fps: number({ description: "Frames per second 1-60 (default 30)."  }).optional(),
        }),
      },
      async (ctx, input) => {
        const fps = input.fps ?? 30;
        if (!input.path.startsWith("/") || !Number.isInteger(fps) || fps < 1 || fps > 60) {
          throw new Error("Recording requires an absolute guest path and integer fps 1-60.");
        }
        const sizeOut = await runDesktopCmd(ctx, account, input.vm, ["xdotool", "getdisplaygeometry"]);
        const [width, height] = sizeOut.split(/\s+/).map(Number);
        const cid = await resolveVmContainerId(ctx, account, input.vm, true);
        const argv = [
          "ffmpeg",
          "-nostdin",
          "-n",
          "-f",
          "x11grab",
          "-video_size",
          `${width}x${height}`,
          "-framerate",
          String(fps),
          "-i",
          ":1",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-g",
          String(fps),
          "-vf",
          "pad=ceil(iw/2)*2:ceil(ih/2)*2",
          "-movflags",
          "frag_keyframe+empty_moov+default_base_moof",
          "-f",
          "mp4",
          input.path,
        ];
        const started = await runPodExec(
          ctx,
          account,
          cid,
          argv.map((a) => shellQuote(a)).join(" "),
          { cwd: "/", wait: false },
        );
        return { pid: started.pid, container_id: cid, path: input.path, fps, width, height };
      },
    ),

    desktop_record_stop: mutation(
      {
        description: "Stop an active desktop ffmpeg recording cleanly with SIGINT so the MP4 is finalized.",
        input: object({
          vm: string({ minLength: 1, description: "VM name or ID." }),
          pid: number({ description: "PID returned by desktop_record_start." }),
        }),
      },
      async (ctx, input) => {
        const cid = await resolveVmContainerId(ctx, account, input.vm, false);
        const sig = await runPodExec(ctx, account, cid, `kill -INT ${Math.trunc(input.pid)}`, {
          cwd: "/",
          wait: true,
          timeoutMs: 15000,
        });
        if (sig.exitCode !== 0) {
          throw new Error(sig.stderr.trim() || `Unable to send SIGINT to recording PID ${input.pid}`);
        }
        return { stopped: true, pid: input.pid };
      },
    ),
  });
}
