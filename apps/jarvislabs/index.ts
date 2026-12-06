import {
  ProviderError,
  accountRouter,
  array,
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
import {
  DEFAULT_REGION,
  MODELS_API_BASE,
  REGION_URLS,
  SERVERLESS_REGION_URLS,
  jarvislabs,
  jlHeaders,
  normalizeRegion,
  regionBaseUrl,
  serverlessBaseUrl,
  type JarvisLabsAccount,
} from "./provider.js";
import { jarvislabsSkill } from "./skills.js";

interface FetchCtx {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

async function jlRequest(
  ctx: FetchCtx,
  account: JarvisLabsAccount,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options?: {
    readonly baseUrl?: string;
    readonly params?: Record<string, string | number | boolean | undefined>;
    readonly body?: unknown;
  },
): Promise<JsonValue> {
  const base = (options?.baseUrl ?? REGION_URLS[DEFAULT_REGION]).replace(/\/+$/, "");
  const clean = path.replace(/^\/+/, "");
  const qs = options?.params ? buildQuery(options.params) : "";
  const url = `${base}/${clean}${qs}`;

  const headers: Record<string, string> = { ...jlHeaders(account) };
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
      `JarvisLabs ${method} ${url} failed (${response.status}): ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`,
    );
  }
  return parsed;
}

async function fetchInstanceMeta(
  ctx: FetchCtx,
  account: JarvisLabsAccount,
  machineId: number,
): Promise<Record<string, unknown>> {
  const resp = (await jlRequest(ctx, account, "GET", `users/fetch/${machineId}`)) as Record<
    string,
    unknown
  >;
  const inst = resp?.instance;
  if (!inst || typeof inst !== "object" || Array.isArray(inst)) {
    throw new Error(`JarvisLabs instance ${machineId} not found.`);
  }
  return inst as Record<string, unknown>;
}

function lifecycleEndpoint(inst: Record<string, unknown>, action: "pause" | "destroy"): string {
  const tmpl = String(inst.template ?? "");
  const gpu = String(inst.gpu_type ?? "");
  if (tmpl === "vm" && gpu === "CPU") return `templates/vm/cpu/${action}`;
  if (tmpl === "vm") return `templates/vm/${action}`;
  return `misc/${action}`;
}

function createAccountRouter(account: JarvisLabsAccount) {
  return router({
    balance: query(
      { description: "Get JarvisLabs account balance.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "users/balance"),
    ),
    user_info: query(
      { description: "Get JarvisLabs user profile & account info.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "users/user_info"),
    ),
    resource_metrics: query(
      { description: "Get account resource usage metrics.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "misc/resource_metrics"),
    ),
    templates: query(
      { description: "List available JarvisLabs frameworks/templates.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "misc/frameworks"),
    ),
    gpu_availability: query(
      { description: "List live GPU availability, specs, regions, and hourly pricing (misc/server_meta).", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "misc/server_meta"),
    ),
    currency: query(
      { description: "Check account billing currency (INR or USD).", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "misc/"),
    ),
  });
}

function createInstancesRouter(account: JarvisLabsAccount) {
  return router({
    list: query(
      { description: "List all JarvisLabs GPU and CPU VM instances.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "users/fetch"),
    ),
    get: query(
      { description: "Get details for one JarvisLabs instance by machine_id.", input: object({ machine_id: number() }) },
      (ctx, input) => jlRequest(ctx, account, "GET", `users/fetch/${input.machine_id}`),
    ),
    status: query(
      {
        description: "Check provisioning/runtime status for a machine_id.",
        input: object({ machine_id: number(), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "GET", "misc/status", {
          baseUrl: regionBaseUrl(input.region),
          params: { machine_id: input.machine_id },
        }),
    ),
    create: mutation(
      {
        description: "Create a GPU instance in a region (IN2, IN1, or EU1).",
        input: object({
          template: string({ description: "Template slug (e.g. 'pytorch', 'vm')." }).optional(),
          region: string({ description: "IN2 (default), IN1, or EU1." }).optional(),
          payload: record(json()),
        }),
      },
      (ctx, input) => {
        const tmpl = (input.template ?? "pytorch").trim();
        return jlRequest(ctx, account, "POST", `templates/${encodeURIComponent(tmpl)}/create`, {
          baseUrl: regionBaseUrl(input.region),
          body: input.payload,
        });
      },
    ),
    create_cpu_vm: mutation(
      {
        description: "Create a CPU-only VM instance in IN2, IN1, or EU1.",
        input: object({
          region: string().optional(),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "POST", "templates/vm/cpu/create", {
          baseUrl: regionBaseUrl(input.region),
          body: input.payload,
        }),
    ),
    pause: mutation(
      {
        description: "Pause a running instance (stops compute billing while preserving storage).",
        input: object({ machine_id: number() }),
      },
      async (ctx, input) => {
        const inst = await fetchInstanceMeta(ctx, account, input.machine_id);
        const region = typeof inst.region === "string" ? inst.region : DEFAULT_REGION;
        return jlRequest(ctx, account, "POST", lifecycleEndpoint(inst, "pause"), {
          baseUrl: regionBaseUrl(region),
          params: { machine_id: input.machine_id },
        });
      },
    ),
    resume: mutation(
      {
        description: "Resume a paused instance (optionally with updated GPU/storage payload).",
        input: object({
          machine_id: number(),
          payload: record(json()).optional(),
        }),
      },
      async (ctx, input) => {
        const inst = await fetchInstanceMeta(ctx, account, input.machine_id);
        const region = typeof inst.region === "string" ? inst.region : DEFAULT_REGION;
        const tmpl = String(inst.template ?? "pytorch");
        const gpu = String(inst.gpu_type ?? "");
        const endpoint =
          tmpl === "vm" && gpu === "CPU"
            ? "templates/vm/cpu/resume"
            : `templates/${encodeURIComponent(tmpl)}/resume`;
        return jlRequest(ctx, account, "POST", endpoint, {
          baseUrl: regionBaseUrl(region),
          body: { machine_id: input.machine_id, ...(input.payload ?? {}) },
        });
      },
    ),
    rename: mutation(
      {
        description: "Rename an instance.",
        input: object({ machine_id: number(), name: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "PUT", "machines/machine_name", {
          params: { machine_id: input.machine_id, machine_name: input.name },
        }),
    ),
    destroy: mutation(
      {
        description: "Permanently destroy a JarvisLabs instance and its local disk. Requires user approval.",
        input: object({ machine_id: number() }),
      },
      async (ctx, input) => {
        const inst = await fetchInstanceMeta(ctx, account, input.machine_id);
        const region = typeof inst.region === "string" ? inst.region : DEFAULT_REGION;
        return jlRequest(ctx, account, "POST", lifecycleEndpoint(inst, "destroy"), {
          baseUrl: regionBaseUrl(region),
          params: { machine_id: input.machine_id },
        });
      },
    ),
  });
}

function createDeploymentsRouter(account: JarvisLabsAccount) {
  return router({
    list: query(
      { description: "List serverless deployments across both IN2 and IN1.", input: object({}) },
      async (ctx) => {
        const results = await Promise.all(
          Object.entries(SERVERLESS_REGION_URLS).map(async ([region, baseUrl]) => {
            try {
              const data = await jlRequest(ctx, account, "GET", "management/list", { baseUrl });
              return { region, data, error: null };
            } catch (e) {
              return { region, data: null, error: e instanceof Error ? e.message : String(e) };
            }
          }),
        );
        return { regions: results };
      },
    ),
    get: query(
      {
        description: "Get a serverless deployment by ID and region (IN2 or IN1).",
        input: object({ deployment_id: string({ minLength: 1 }), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "GET", `management/${encodeURIComponent(input.deployment_id)}`, {
          baseUrl: serverlessBaseUrl(input.region),
        }),
    ),
    status: query(
      {
        description: "Check status of a serverless deployment.",
        input: object({ deployment_id: string({ minLength: 1 }), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "GET", `management/${encodeURIComponent(input.deployment_id)}/status`, {
          baseUrl: serverlessBaseUrl(input.region),
        }),
    ),
    managed_models_list: query(
      {
        description: "List JarvisLabs Managed Serverless catalog models (IN2 or IN1).",
        input: object({ region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "GET", "management/managed-models", {
          baseUrl: serverlessBaseUrl(input.region),
        }),
    ),
    create_managed: mutation(
      {
        description: "Deploy a Managed Serverless model by slug in IN2 or IN1.",
        input: object({
          model_slug: string({ minLength: 1 }),
          region: string().optional(),
          payload: record(json()).optional(),
        }),
      },
      (ctx, input) =>
        jlRequest(
          ctx,
          account,
          "POST",
          `management/managed-models/${encodeURIComponent(input.model_slug)}/create`,
          {
            baseUrl: serverlessBaseUrl(input.region),
            body: input.payload ?? {},
          },
        ),
    ),
    create_custom: mutation(
      {
        description: "Create a custom serverless deployment in IN2 or IN1.",
        input: object({
          region: string().optional(),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "POST", "management/create", {
          baseUrl: serverlessBaseUrl(input.region),
          body: input.payload,
        }),
    ),
    update: mutation(
      {
        description: "Update a running serverless deployment (min_workers, max_workers, idle_timeout, etc.).",
        input: object({
          deployment_id: string({ minLength: 1 }),
          region: string().optional(),
          payload: record(json()),
        }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "PATCH", `management/${encodeURIComponent(input.deployment_id)}`, {
          baseUrl: serverlessBaseUrl(input.region),
          body: input.payload,
        }),
    ),
    delete_deployment: mutation(
      {
        description: "Delete a serverless deployment. Requires user approval.",
        input: object({ deployment_id: string({ minLength: 1 }), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "DELETE", `management/${encodeURIComponent(input.deployment_id)}`, {
          baseUrl: serverlessBaseUrl(input.region),
        }),
    ),
  });
}

function createModelsRouter(account: JarvisLabsAccount) {
  return router({
    list: query(
      { description: "List JarvisLabs Token Factory models (https://models.jarvislabs.net/v1/models).", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "models", { baseUrl: MODELS_API_BASE }),
    ),
    get: query(
      { description: "Get metadata for one Token Factory model.", input: object({ model_id: string({ minLength: 1 }) }) },
      (ctx, input) =>
        jlRequest(ctx, account, "GET", `models/${encodeURIComponent(input.model_id)}`, {
          baseUrl: MODELS_API_BASE,
        }),
    ),
    chat_completions: mutation(
      {
        description: "Call an OpenAI-compatible Token Factory chat model (https://models.jarvislabs.net/v1/chat/completions).",
        input: object({
          model: string({ minLength: 1 }),
          messages: array(object({ role: string({ minLength: 1 }), content: string() })),
          max_tokens: number().optional(),
          temperature: number().optional(),
          extra: record(json()).optional(),
        }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "POST", "chat/completions", {
          baseUrl: MODELS_API_BASE,
          body: {
            ...(input.extra ?? {}),
            ...stripUndefined({
              model: input.model,
              messages: input.messages,
              max_tokens: input.max_tokens ?? 4096,
              temperature: input.temperature,
            }),
          },
        }),
    ),
  });
}

function createFilesystemsRouter(account: JarvisLabsAccount) {
  return router({
    list: query(
      { description: "List persistent JarvisLabs filesystems.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "filesystem/list"),
    ),
    create: mutation(
      {
        description: "Create a persistent filesystem (50-2048 GB) in a region.",
        input: object({
          fs_name: string({ minLength: 1 }),
          storage: number(),
          region: string().optional(),
          deployment_id: string().optional(),
        }),
      },
      (ctx, input) => {
        const region = normalizeRegion(input.region);
        return jlRequest(ctx, account, "POST", "filesystem/create", {
          baseUrl: regionBaseUrl(region),
          body: stripUndefined({
            fs_name: input.fs_name,
            storage: input.storage,
            region,
            deployment_id: input.deployment_id,
          }),
        });
      },
    ),
    edit: mutation(
      {
        description: "Resize an existing persistent filesystem.",
        input: object({ fs_id: number(), storage: number(), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "POST", "filesystem/edit", {
          baseUrl: regionBaseUrl(input.region),
          body: { fs_id: input.fs_id, storage: input.storage },
        }),
    ),
    delete_filesystem: mutation(
      {
        description: "Permanently delete a persistent filesystem. Requires user approval.",
        input: object({ fs_id: number(), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "POST", "filesystem/delete", {
          baseUrl: regionBaseUrl(input.region),
          params: { fs_id: input.fs_id },
        }),
    ),
  });
}

function createVpcsRouter(account: JarvisLabsAccount) {
  return router({
    list: query(
      { description: "List JarvisLabs VPCs across all regions.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "vpc/list"),
    ),
    create: mutation(
      {
        description: "Create a private VPC in a region (IN1, IN2, EU1).",
        input: object({ name: string({ minLength: 1 }), cidr: string({ minLength: 1 }), region: string({ minLength: 1 }) }),
      },
      (ctx, input) => {
        const region = normalizeRegion(input.region);
        return jlRequest(ctx, account, "POST", "vpc/create", {
          baseUrl: regionBaseUrl(region),
          body: { name: input.name, cidr: input.cidr, region },
        });
      },
    ),
    ips: query(
      {
        description: "List private IPs allocated in a VPC.",
        input: object({ vpc_id: string({ minLength: 1 }), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "GET", `vpc/${encodeURIComponent(input.vpc_id)}/ports`, {
          baseUrl: regionBaseUrl(input.region),
        }),
    ),
    delete_vpc: mutation(
      {
        description: "Delete an empty VPC. Requires user approval.",
        input: object({ vpc_id: string({ minLength: 1 }), region: string().optional() }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "DELETE", `vpc/${encodeURIComponent(input.vpc_id)}`, {
          baseUrl: regionBaseUrl(input.region),
        }),
    ),
  });
}

function createSshKeysRouter(account: JarvisLabsAccount) {
  return router({
    list: query(
      { description: "List SSH keys registered on JarvisLabs.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "ssh/"),
    ),
    ssh_add: mutation(
      {
        description: "Add an SSH public key to JarvisLabs. Requires user approval.",
        input: object({ key_name: string({ minLength: 1 }), ssh_key: string({ minLength: 1 }) }),
      },
      (ctx, input) =>
        jlRequest(ctx, account, "POST", "ssh/", {
          body: { key_name: input.key_name, ssh_key: input.ssh_key },
        }),
    ),
    delete_ssh_key: mutation(
      {
        description: "Remove an SSH key by ID. Requires user approval.",
        input: object({ key_id: string({ minLength: 1 }) }),
      },
      (ctx, input) => jlRequest(ctx, account, "DELETE", `ssh/${encodeURIComponent(input.key_id)}`),
    ),
  });
}

function createScriptsRouter(account: JarvisLabsAccount) {
  return router({
    list: query(
      { description: "List startup scripts.", input: object({}) },
      (ctx) => jlRequest(ctx, account, "GET", "scripts/"),
    ),
    delete_script: mutation(
      {
        description: "Delete a startup script by ID. Requires user approval.",
        input: object({ script_id: number() }),
      },
      (ctx, input) => jlRequest(ctx, account, "DELETE", "scripts/", { params: { script_id: input.script_id } }),
    ),
  });
}

const requirements = {
  user: { accounts: { jarvislabs: jarvislabs.many() } },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0b1120"/><path d="M22 18h20v6H36v16a10 10 0 0 1-14 9v-6a4 4 0 0 0 6-3V24h-6v-6Z" fill="#22d3ee"/></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

type Context = QueryContext<typeof requirements>;

export const overview = query(
  {
    description:
      "Summarize every linked JarvisLabs account: balance, active GPU/CPU instances, serverless deployments (IN2 & IN1), and filesystems.",
    input: object({}),
  },
  async (ctx: Context) => {
    const accounts = ctx.user?.accounts.jarvislabs ?? [];
    const workspaces = await Promise.all(
      accounts.map(async (account) => {
        const errors: string[] = [];
        const safe = <T,>(label: string, fn: () => Promise<T>) =>
          fn().catch((e) => {
            errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
          });
        const [balance, instances, filesystems, in2Deployments, in1Deployments] = await Promise.all([
          safe("balance", () => jlRequest(ctx, account, "GET", "users/balance")),
          safe("instances", () => jlRequest(ctx, account, "GET", "users/fetch")),
          safe("filesystems", () => jlRequest(ctx, account, "GET", "filesystem/list")),
          safe("deployments_in2", () =>
            jlRequest(ctx, account, "GET", "management/list", {
              baseUrl: SERVERLESS_REGION_URLS["india-noida-01"],
            }),
          ),
          safe("deployments_in1", () =>
            jlRequest(ctx, account, "GET", "management/list", {
              baseUrl: SERVERLESS_REGION_URLS["india-chennai-01"],
            }),
          ),
        ]);
        return {
          accountId: account.id,
          label: String(account.fields.label),
          balance,
          instances,
          filesystems,
          deployments: { IN2: in2Deployments, IN1: in1Deployments },
          errors,
        };
      }),
    );
    return { workspaces };
  },
);

export default defineApp(requirements, async (ctx) => {
  const accounts = ctx.user?.accounts.jarvislabs ?? [];
  return {
    skills: [await jarvislabsSkill],
    tools: router({
      overview,
      account: router(
        await accountRouter(accounts, async (a) => withApprovals(createAccountRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs Account & GPUs", description: "Balance, user info, resource metrics, templates, and live GPU availability/pricing." },
      ),
      instances: router(
        await accountRouter(accounts, async (a) => withApprovals(createInstancesRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs Instances", description: "GPU & CPU VM instances across IN2, IN1, and EU1 (create, pause, resume, rename, destroy)." },
      ),
      deployments: router(
        await accountRouter(accounts, async (a) => withApprovals(createDeploymentsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs Serverless", description: "Managed & custom serverless deployments across IN2 and IN1." },
      ),
      models: router(
        await accountRouter(accounts, async (a) => withApprovals(createModelsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs Token Factory", description: "OpenAI-compatible Token Factory inference (models.jarvislabs.net/v1)." },
      ),
      filesystems: router(
        await accountRouter(accounts, async (a) => withApprovals(createFilesystemsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs Filesystems", description: "Persistent storage volumes (50-2048 GB)." },
      ),
      vpcs: router(
        await accountRouter(accounts, async (a) => withApprovals(createVpcsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs VPCs", description: "Private VPC networks and allocated IPs." },
      ),
      ssh_keys: router(
        await accountRouter(accounts, async (a) => withApprovals(createSshKeysRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs SSH Keys", description: "List, add, and remove SSH keys." },
      ),
      scripts: router(
        await accountRouter(accounts, async (a) => withApprovals(createScriptsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "JarvisLabs Startup Scripts", description: "List and delete startup scripts." },
      ),
    }),
  };
});
