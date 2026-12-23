import {
  ProviderError,
  accountRouter,
  array,
  boolean,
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
import { piRoamBaseUrl, piRoamHeaders, piRoamProvider, type PiRoamAccount } from "./provider.js";
import { piRoamApiDirectSkill, piRoamSkill } from "./skills.js";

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

async function apiRequest(
  ctx: FetchCtx,
  account: PiRoamAccount,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options?: {
    readonly params?: Record<string, string | number | boolean | undefined>;
    readonly body?: unknown;
  },
): Promise<JsonValue> {
  const base = piRoamBaseUrl(account);
  const clean = path.replace(/^\/+/, "");
  const qs = options?.params ? buildQuery(options.params) : "";
  const url = `${base}/${clean}${qs}`;

  const headers: Record<string, string> = { ...piRoamHeaders(account) };
  let body: string | undefined;
  if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await ctx.fetch(url, {
    method,
    signal: ctx.signal,
    redirect: "manual",
    headers,
    ...(body !== undefined ? { body } : {}),
  });

  if (response.status >= 300 && response.status < 400) {
    throw new Error(`Pi Roam API refused unexpected redirect (${response.status}) on ${method} /${clean}.`);
  }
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
      `Pi Roam ${method} /${clean} failed (${response.status}): ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`,
    );
  }
  return parsed;
}

function createCatalogRouter(account: PiRoamAccount) {
  return router({
    capabilities: query(
      {
        description: "Inspect key scopes, API version, base path, and endpoints available to the connected API key.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/capabilities"),
    ),

    workspaces: query(
      {
        description: "List Pi root and project workspaces.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/workspaces"),
    ),

    projects: query(
      {
        description: "List Coding project workspaces.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/projects"),
    ),

    machines: query(
      {
        description: "List accessible execution machines (This device, SSH hosts, InstaBox Fleet VMs).",
        input: object({
          workspace: string({ description: "Optional workspace ID (defaults to Pi root)." }).optional(),
        }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", "/machines", { params: { workspace: input.workspace } }),
    ),

    models: query(
      {
        description: "List available providers, chat models, reasoning/thinking levels, context windows, and pricing.",
        input: object({
          workspace: string({ description: "Optional workspace ID." }).optional(),
          provider: string({ description: "Optional provider ID or name filter." }).optional(),
          query: string({ description: "Optional model search query." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", "/models", {
          params: { workspace: input.workspace, provider: input.provider, query: input.query },
        }),
    ),

    presets: query(
      {
        description: "List saved Composer @presets (alias, provider, model, thinking level, optional compactAt).",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/presets"),
    ),

    guardrailPresets: query(
      {
        description: "List built-in and custom pre-tool guardrail presets.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/guardrails/presets"),
    ),
  });
}

function createThreadsRouter(account: PiRoamAccount) {
  return router({
    list: query(
      {
        description: "List Pi Roam threads with Ascend filters (status, project, group, label, parent, search).",
        input: object({
          status: string({ description: "Optional state filter: working, needs, idle, settled." }).optional(),
          project: string({ description: "Optional project workspace ID." }).optional(),
          group: string({ description: "Optional group ID or group name." }).optional(),
          label: string({ description: "Optional label filter." }).optional(),
          parent: string({ description: "Optional parent thread ID." }).optional(),
          search: string({ description: "Optional search substring." }).optional(),
          limit: number({ description: "Max threads to return (1-200, default 50)." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", "/threads", {
          params: {
            status: input.status,
            project: input.project,
            group: input.group,
            label: input.label,
            parent: input.parent,
            search: input.search,
            limit: input.limit,
          },
        }),
    ),

    create: mutation(
      {
        description:
          "Create a Pi Roam thread with explicit provider/model/thinking (or @preset), machine/folder, optional initial prompt, Ascend group/labels/parent, guardrails, and auto-continue.",
        input: object({
          name: string({ description: "Thread title." }).optional(),
          workspace: string({ description: "Target project or Pi root workspace ID." }).optional(),
          provider: string({ description: "Provider ID (from catalog.models)." }).optional(),
          model: string({ description: "Model ID (from catalog.models)." }).optional(),
          thinking: string({
            description: "Reasoning/thinking level: off, minimal, low, medium, high, xhigh, max.",
          }).optional(),
          preset: string({ description: "Composer @preset alias (alternative to provider+model+thinking)." }).optional(),
          machine: string({ description: "Target machine ID (from catalog.machines)." }).optional(),
          folder: string({ description: "Working directory path on the target machine." }).optional(),
          prompt: string({ description: "Optional initial prompt to submit immediately." }).optional(),
          requestId: string({ description: "Optional idempotency key for the initial prompt." }).optional(),
          group: string({ description: "Optional Ascend group ID." }).optional(),
          labels: array(string()).optional(),
          parent: string({ description: "Optional parent thread ID for 1-level nesting." }).optional(),
          guardrails: record(json()).optional(),
          autoContinue: record(json()).optional(),
        }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", "/threads", { body: input }),
    ),

    get: query(
      {
        description: "Inspect a Pi thread's name, active model/thinking, location, main conversation, and conversations.",
        input: object({ threadId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}`),
    ),

    rename: mutation(
      {
        description: "Rename a Pi thread.",
        input: object({
          threadId: string({ minLength: 1 }),
          name: string({ minLength: 1 }),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PATCH", `/threads/${encodeURIComponent(input.threadId)}`, {
          body: { name: input.name },
        }),
    ),

    status: query(
      {
        description: "Get live run/idle/waiting state for a Pi thread.",
        input: object({ threadId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/status`),
    ),

    waitEvent: query(
      {
        description: "Bounded long-poll waiting for a Pi thread's run status to change (up to 25,000ms).",
        input: object({
          threadId: string({ minLength: 1 }),
          cursor: string({ description: "Previous cursor from waitEvent to detect changes." }).optional(),
          waitMs: number({ description: "Max wait duration in ms (0-25000)." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/events`, {
          params: { cursor: input.cursor, waitMs: input.waitMs },
        }),
    ),

    transcript: query(
      {
        description: "Read paginated conversation transcript entries (up to 100 per call).",
        input: object({
          threadId: string({ minLength: 1 }),
          conversation: string({ description: "Optional conversation key (defaults to main)." }).optional(),
          order: string({ description: "`descending` (default) or `ascending`." }).optional(),
          limit: number({ description: "Entries to fetch (1-100, default 50)." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/transcript`, {
          params: { conversation: input.conversation, order: input.order, limit: input.limit },
        }),
    ),

    export: query(
      {
        description: "Export a Pi thread's transcript as Markdown (`md`) or standalone HTML (`html`).",
        input: object({
          threadId: string({ minLength: 1 }),
          format: string({ description: "`md` (default) or `html`." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/export`, {
          params: { format: input.format ?? "md" },
        }),
    ),

    send: mutation(
      {
        description: "Send, steer, or queue a follow-up prompt on a Pi thread (idempotent via requestId).",
        input: object({
          threadId: string({ minLength: 1 }),
          prompt: string({ description: "Message text to submit.", minLength: 1 }),
          whenBusy: string({ description: "`followUp` (default) or `steer`." }).optional(),
          conversation: string({ description: "Optional conversation key." }).optional(),
          requestId: string({ description: "Optional idempotency key." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/threads/${encodeURIComponent(input.threadId)}/prompts`, {
          body: {
            prompt: input.prompt,
            whenBusy: input.whenBusy,
            conversation: input.conversation,
            requestId: input.requestId,
          },
        }),
    ),

    stop: mutation(
      {
        description: "Abort the active run on a Pi thread.",
        input: object({
          threadId: string({ minLength: 1 }),
          conversation: string({ description: "Optional conversation key." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/threads/${encodeURIComponent(input.threadId)}/stop`, {
          params: { conversation: input.conversation },
          body: {},
        }),
    ),

    setModel: mutation(
      {
        description: "Change a Pi thread's provider, model, and reasoning/thinking level.",
        input: object({
          threadId: string({ minLength: 1 }),
          provider: string({ minLength: 1 }),
          model: string({ minLength: 1 }),
          thinking: string({ description: "off, minimal, low, medium, high, xhigh, max." }).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/model`, {
          body: { provider: input.provider, model: input.model, thinking: input.thinking },
        }),
    ),

    setLocation: mutation(
      {
        description: "Move a Pi thread's execution machine and folder.",
        input: object({
          threadId: string({ minLength: 1 }),
          machine: string({ minLength: 1 }),
          folder: string({ minLength: 1 }),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/location`, {
          body: { machine: input.machine, folder: input.folder },
        }),
    ),

    setCompaction: mutation(
      {
        description: "Configure or disable per-thread auto-compaction settings.",
        input: object({
          threadId: string({ minLength: 1 }),
          enabled: boolean().optional(),
          reserveTokens: number().optional(),
          conversation: string().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/compaction`, {
          body: {
            enabled: input.enabled,
            reserveTokens: input.reserveTokens,
            conversation: input.conversation,
          },
        }),
    ),

    compact: mutation(
      {
        description: "Trigger manual context compaction on a Pi thread.",
        input: object({
          threadId: string({ minLength: 1 }),
          instructions: string({ description: "Optional compaction focus instructions." }).optional(),
          conversation: string().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/threads/${encodeURIComponent(input.threadId)}/compact`, {
          body: { instructions: input.instructions, conversation: input.conversation },
        }),
    ),

    getAutoContinue: query(
      {
        description: "Read a thread's per-thread transient-drop auto-continue policy.",
        input: object({ threadId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/auto-continue`),
    ),

    setAutoContinue: mutation(
      {
        description: "Enable or configure a thread's opt-in transient-drop auto-continue policy.",
        input: object({
          threadId: string({ minLength: 1 }),
          enabled: boolean(),
          maxRetries: number().optional(),
          baseDelaySeconds: number().optional(),
          continueOnLength: boolean().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/auto-continue`, {
          body: {
            enabled: input.enabled,
            maxRetries: input.maxRetries,
            baseDelaySeconds: input.baseDelaySeconds,
            continueOnLength: input.continueOnLength,
          },
        }),
    ),

    getGuardrails: query(
      {
        description: "Read a thread's pre-tool guardrail policy and effective rules.",
        input: object({ threadId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/guardrails`),
    ),

    setGuardrails: mutation(
      {
        description: "Attach, update, or lock a per-thread pre-tool guardrail policy.",
        input: object({
          threadId: string({ minLength: 1 }),
          enabled: boolean(),
          presetId: string().optional(),
          locked: boolean().optional(),
          rules: array(record(json())).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/guardrails`, {
          body: {
            enabled: input.enabled,
            presetId: input.presetId,
            locked: input.locked,
            rules: input.rules,
          },
        }),
    ),

    checkpoints: query(
      {
        description: "List per-turn git-object workspace checkpoints for a thread.",
        input: object({ threadId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/checkpoints`),
    ),

    stats: query(
      {
        description: "Read token usage, cost, mean TTFT, and TPS totals for a thread.",
        input: object({ threadId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/stats`),
    ),

    pulls: query(
      {
        description: "Read detected GitHub PR status pills for a thread.",
        input: object({ threadId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/threads/${encodeURIComponent(input.threadId)}/pulls`),
    ),
  });
}

function createAcpRouter(account: PiRoamAccount) {
  return router({
    providers: query(
      {
        description: "List configured ACP providers (Antigravity, Mistral Vibe), cached models, modes, and reasoning options (secret-free).",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/acp/providers"),
    ),

    list: query(
      {
        description: "List ACP sessions across Pi and projects with status, model, thoughtLevel, mode, and usage.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/acp/threads"),
    ),

    create: mutation(
      {
        description: "Start a new ACP session (Antigravity or Mistral Vibe) with optional model, thoughtLevel (reasoning), mode, and initial prompt.",
        input: object({
          providerId: string({ description: "ACP provider ID from acp.providers.", minLength: 1 }),
          folder: string({ description: "Absolute working directory on the Pi Roam host.", minLength: 1 }),
          name: string({ description: "Optional session title." }).optional(),
          workspace: string({ description: "Optional project workspace ID." }).optional(),
          model: string({ description: "Optional model ID." }).optional(),
          thoughtLevel: string({ description: "Optional reasoning/thought level." }).optional(),
          mode: string({ description: "Optional agent mode." }).optional(),
          prompt: string({ description: "Optional initial prompt." }).optional(),
        }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", "/acp/threads", { body: input }),
    ),

    get: query(
      {
        description: "Inspect an ACP session including full state, transcript, and usage.",
        input: object({
          threadId: string({ minLength: 1 }),
          workspace: string().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", `/acp/threads/${encodeURIComponent(input.threadId)}`, {
          params: { workspace: input.workspace },
        }),
    ),

    export: query(
      {
        description: "Export an ACP session transcript as Markdown (`md`) or standalone HTML (`html`).",
        input: object({
          threadId: string({ minLength: 1 }),
          format: string({ description: "`md` (default) or `html`." }).optional(),
          workspace: string().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", `/acp/threads/${encodeURIComponent(input.threadId)}/export`, {
          params: { format: input.format ?? "md", workspace: input.workspace },
        }),
    ),

    prompt: mutation(
      {
        description: "Send a prompt turn to an ACP session.",
        input: object({
          threadId: string({ minLength: 1 }),
          prompt: string({ minLength: 1 }),
          workspace: string().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/acp/threads/${encodeURIComponent(input.threadId)}/prompts`, {
          params: { workspace: input.workspace },
          body: { prompt: input.prompt },
        }),
    ),

    stop: mutation(
      {
        description: "Cancel an active ACP turn.",
        input: object({ threadId: string({ minLength: 1 }), workspace: string().optional() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/acp/threads/${encodeURIComponent(input.threadId)}/stop`, {
          params: { workspace: input.workspace },
          body: {},
        }),
    ),

    resume: mutation(
      {
        description: "Reconnect/resume an ACP session.",
        input: object({ threadId: string({ minLength: 1 }), workspace: string().optional() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/acp/threads/${encodeURIComponent(input.threadId)}/resume`, {
          params: { workspace: input.workspace },
          body: {},
        }),
    ),

    fork: mutation(
      {
        description: "Fork an ACP session.",
        input: object({ threadId: string({ minLength: 1 }), workspace: string().optional() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/acp/threads/${encodeURIComponent(input.threadId)}/fork`, {
          params: { workspace: input.workspace },
          body: {},
        }),
    ),

    configure: mutation(
      {
        description: "Switch an ACP session's model, thoughtLevel (reasoning), mode, or raw configId/value.",
        input: object({
          threadId: string({ minLength: 1 }),
          workspace: string().optional(),
          model: string().optional(),
          thoughtLevel: string().optional(),
          mode: string().optional(),
          configId: string().optional(),
          value: string().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/acp/threads/${encodeURIComponent(input.threadId)}/config`, {
          params: { workspace: input.workspace },
          body: {
            model: input.model,
            thoughtLevel: input.thoughtLevel,
            mode: input.mode,
            configId: input.configId,
            value: input.value,
          },
        }),
    ),
  });
}

function createTriageRouter(account: PiRoamAccount) {
  return router({
    listGroups: query(
      {
        description: "List all Ascend groups.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/triage/groups"),
    ),

    createGroup: mutation(
      {
        description: "Create an Ascend group (name + optional color).",
        input: object({
          name: string({ minLength: 1 }),
          color: string({ description: "Color name (e.g. blue, green, purple, amber, rose, slate)." }).optional(),
        }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", "/triage/groups", { body: input }),
    ),

    updateGroup: mutation(
      {
        description: "Rename or recolor an Ascend group.",
        input: object({
          groupId: string({ minLength: 1 }),
          name: string().optional(),
          color: string().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PATCH", `/triage/groups/${encodeURIComponent(input.groupId)}`, {
          body: { name: input.name, color: input.color },
        }),
    ),

    deleteGroup: mutation(
      {
        description: "Delete an Ascend group (threads inside remain intact).",
        input: object({ groupId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "DELETE", `/triage/groups/${encodeURIComponent(input.groupId)}`),
    ),

    listLabels: query(
      {
        description: "List all labels currently in use across threads with usage counts.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/triage/labels"),
    ),

    setGroup: mutation(
      {
        description: "Assign or remove a thread's Ascend group (works for both Pi and ACP threads).",
        input: object({
          threadId: string({ minLength: 1 }),
          group: string({ description: "Group ID, or empty string to ungroup." }),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/triage/group`, {
          body: { group: input.group },
        }),
    ),

    patchLabels: mutation(
      {
        description: "Add, remove, or replace labels on any Pi or ACP thread.",
        input: object({
          threadId: string({ minLength: 1 }),
          add: array(string()).optional(),
          remove: array(string()).optional(),
          set: array(string()).optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PATCH", `/threads/${encodeURIComponent(input.threadId)}/triage/labels`, {
          body: { add: input.add, remove: input.remove, set: input.set },
        }),
    ),

    setSettled: mutation(
      {
        description: "Settle or unsettle a thread.",
        input: object({ threadId: string({ minLength: 1 }), settled: boolean() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/triage/settled`, {
          body: { settled: input.settled },
        }),
    ),

    setSnooze: mutation(
      {
        description: "Snooze a thread until epoch ms (`until`), or wake (`until: 0`).",
        input: object({ threadId: string({ minLength: 1 }), until: number() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/triage/snooze`, {
          body: { until: input.until },
        }),
    ),

    setPinned: mutation(
      {
        description: "Pin or unpin a thread.",
        input: object({ threadId: string({ minLength: 1 }), pinned: boolean() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/triage/pinned`, {
          body: { pinned: input.pinned },
        }),
    ),

    setUnread: mutation(
      {
        description: "Mark a thread unread or read.",
        input: object({ threadId: string({ minLength: 1 }), unread: boolean() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/triage/unread`, {
          body: { unread: input.unread },
        }),
    ),

    setParent: mutation(
      {
        description: "Nest a thread under a parent thread (1 level) or unnest (`parent: \"\"`).",
        input: object({ threadId: string({ minLength: 1 }), parent: string() }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PUT", `/threads/${encodeURIComponent(input.threadId)}/triage/parent`, {
          body: { parent: input.parent },
        }),
    ),
  });
}

function createAutomationsRouter(account: PiRoamAccount) {
  return router({
    list: query(
      {
        description: "List all 24/7 host-scheduled automations with primary (e.g. Sydney) and secondary (e.g. IST) next-run previews.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/automations"),
    ),

    create: mutation(
      {
        description: "Create a 24/7 scheduled automation (fixed_time, interval, or once) targeting a folder or fresh InstaBox VM.",
        input: object({
          name: string({ minLength: 1 }),
          prompt: string({ minLength: 1 }),
          timezone: string({ description: "Primary IANA timezone (e.g. Australia/Sydney)." }).optional(),
          secondaryTimezone: string({ description: "Secondary IANA timezone (e.g. Asia/Kolkata)." }).optional(),
          schedule: record(json()),
          provider: string().optional(),
          model: string().optional(),
          thinking: string().optional(),
          workspace: string().optional(),
          target: record(json()).optional(),
          enabled: boolean().optional(),
        }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", "/automations", { body: input }),
    ),

    get: query(
      {
        description: "Inspect a single automation and its recent run history.",
        input: object({ automationId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", `/automations/${encodeURIComponent(input.automationId)}`),
    ),

    update: mutation(
      {
        description: "Update an automation's name, prompt, schedule, model, or target.",
        input: object({
          automationId: string({ minLength: 1 }),
          patch: record(json()),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "PATCH", `/automations/${encodeURIComponent(input.automationId)}`, {
          body: input.patch,
        }),
    ),

    deleteAutomation: mutation(
      {
        description: "Delete a scheduled automation.",
        input: object({ automationId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "DELETE", `/automations/${encodeURIComponent(input.automationId)}`),
    ),

    toggle: mutation(
      {
        description: "Pause or resume a scheduled automation.",
        input: object({
          automationId: string({ minLength: 1 }),
          enabled: boolean().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "POST", `/automations/${encodeURIComponent(input.automationId)}/toggle`, {
          body: input.enabled !== undefined ? { enabled: input.enabled } : {},
        }),
    ),

    run: mutation(
      {
        description: "Trigger an automation immediately (spawns its target session and submits its prompt).",
        input: object({ automationId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", `/automations/${encodeURIComponent(input.automationId)}/run`, { body: {} }),
    ),

    runs: query(
      {
        description: "List recent automation run records.",
        input: object({
          automationId: string().optional(),
          limit: number().optional(),
        }),
      },
      (ctx, input) =>
        apiRequest(ctx, account, "GET", "/automations/runs", {
          params: { automationId: input.automationId, limit: input.limit },
        }),
    ),
  });
}

function createFleetRouter(account: PiRoamAccount) {
  return router({
    list: query(
      {
        description: "List managed InstaBox Fleet VMs with cloudState, template, workspaceDir, and boundSessionId.",
        input: object({}),
      },
      (ctx) => apiRequest(ctx, account, "GET", "/fleet/boxes"),
    ),

    create: mutation(
      {
        description: "Provision a fresh dedicated or shared InstaBox Fleet VM.",
        input: object({
          name: string({ description: "Display/machine name." }).optional(),
          snapshotId: string().optional(),
          template: string({ description: "InstaBox template (e.g. universal, agent-browser, minimal)." }).optional(),
          vcpus: number().optional(),
          memMiB: number().optional(),
          workspaceDir: string().optional(),
          shared: boolean({ description: "Set true to allow multiple threads to share this VM." }).optional(),
        }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", "/fleet/boxes", { body: input }),
    ),

    wake: mutation(
      {
        description: "Wake a paused/stopped InstaBox Fleet VM.",
        input: object({ boxId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", `/fleet/boxes/${encodeURIComponent(input.boxId)}/wake`, { body: {} }),
    ),

    pause: mutation(
      {
        description: "Suspend a running InstaBox Fleet VM.",
        input: object({ boxId: string({ minLength: 1 }) }),
      },
      (ctx, input) => apiRequest(ctx, account, "POST", `/fleet/boxes/${encodeURIComponent(input.boxId)}/pause`, { body: {} }),
    ),
  });
}

function createStatsRouter(account: PiRoamAccount) {
  return router({
    summary: query(
      {
        description: "Aggregated token usage, spend, TTFT, and TPS across sessions (`24h`, `7d`, `30d`, `90d`).",
        input: object({
          range: string({ description: "`24h`, `7d` (default), `30d`, or `90d`." }).optional(),
        }),
      },
      (ctx, input) => apiRequest(ctx, account, "GET", "/stats/summary", { params: { range: input.range ?? "7d" } }),
    ),
  });
}

const requirements = {
  user: {
    accounts: {
      piRoam: piRoamProvider.many(),
    },
  },
  icons: [
    {
      src:
        "data:image/svg+xml;base64," +
        btoa(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f172a"/><text x="32" y="42" text-anchor="middle" font-family="monospace" font-weight="700" font-size="26" fill="#2dd4bf">&#960;R</text></svg>',
        ),
      mimeType: "image/svg+xml",
    },
  ],
} as const;

const overview = query(
  {
    description:
      "One-shot status snapshot across connected Pi Roam instances: key scopes, workspaces, recent threads, automations, InstaBox Fleet VMs, and 7d stats.",
    input: object({
      threadLimit: number({ description: "Max recent threads to include (default 15)." }).optional(),
    }),
  },
  async (ctx: QueryContext<typeof requirements>, input) => {
    const accounts = ctx.user?.accounts.piRoam ?? [];
    const instances = await Promise.all(
      accounts.map(async (account) => {
        const safe = async (path: string, params?: Record<string, string | number | boolean | undefined>) => {
          try {
            return await apiRequest(ctx, account, "GET", path, { params });
          } catch (err) {
            return { error: err instanceof Error ? err.message : String(err) };
          }
        };
        const [capabilities, workspaces, threads, automations, fleet, stats7d] = await Promise.all([
          safe("/capabilities"),
          safe("/workspaces"),
          safe("/threads", { limit: input.threadLimit ?? 15 }),
          safe("/automations"),
          safe("/fleet/boxes"),
          safe("/stats/summary", { range: "7d" }),
        ]);
        return {
          accountId: account.id,
          label: String(account.fields.label ?? "Pi Roam"),
          capabilities,
          workspaces,
          threads,
          automations,
          fleet,
          stats7d,
        };
      }),
    );
    return { instances };
  },
);

export default defineApp(requirements, async (ctx) => {
  const accounts = ctx.user?.accounts.piRoam ?? [];
  return {
    skills: [await piRoamSkill, await piRoamApiDirectSkill],
    tools: router({
      overview,
      catalog: router(
        await accountRouter(accounts, async (a) => withApprovals(createCatalogRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Pi Roam Catalog", description: "Capabilities, workspaces, projects, machines, models, presets & guardrail presets." },
      ),
      threads: router(
        await accountRouter(accounts, async (a) => withApprovals(createThreadsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Pi Roam Threads", description: "Create, inspect, prompt, steer, stop, configure, export & monitor Pi threads." },
      ),
      acp: router(
        await accountRouter(accounts, async (a) => withApprovals(createAcpRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Pi Roam ACP", description: "Operate Antigravity & Mistral Vibe ACP sessions with model/reasoning/mode switching." },
      ),
      triage: router(
        await accountRouter(accounts, async (a) => withApprovals(createTriageRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Pi Roam Triage", description: "Manage Ascend groups, labels, settle, snooze, pin, unread & parent nesting." },
      ),
      automations: router(
        await accountRouter(accounts, async (a) => withApprovals(createAutomationsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Pi Roam Automations", description: "Schedule, toggle, run & inspect 24/7 host automations (Sydney & IST)." },
      ),
      fleet: router(
        await accountRouter(accounts, async (a) => withApprovals(createFleetRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Pi Roam InstaBox Fleet", description: "List, provision, wake & pause InstaBox Fleet VMs." },
      ),
      stats: router(
        await accountRouter(accounts, async (a) => withApprovals(createStatsRouter(a), policy), {
          signal: ctx.signal,
        }),
        { title: "Pi Roam Stats", description: "Aggregated token usage, cost, TTFT & TPS across sessions." },
      ),
    }),
  };
});
