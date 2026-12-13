import {
  appInterval,
  array,
  boolean,
  defineApp,
  json,
  mutation,
  number,
  object,
  query,
  router,
  string,
  withApprovals,
  workflow,
  type MutationContext,
  type QueryContext,
  type Webhook,
  type WebhookContext,
  type WorkflowContext,
} from "apps";
import { dispatchToLinkedAccount, type WakeDispatchResult } from "./dispatch.js";
import { requirements } from "./provider.js";
import { tasksSkill } from "./skills.js";
import { compareRoutes, type RouteReading } from "./compare.js";
import { persistentRoutes, resolveRoute, type RequestedRoute } from "./routes.js";
import { approvals, hasPendingApproval } from "./approvals.js";
import { policy } from "./policy.js";

type QCtx = QueryContext<typeof requirements>;
type AppQCtx = QueryContext<typeof requirements, "app">;
type MCtx = MutationContext<typeof requirements>;
type AppMCtx = MutationContext<typeof requirements, "app">;
type AppWCtx = WebhookContext<typeof requirements, "app">;
type AppWfCtx = WorkflowContext<typeof requirements, "app">;

type AgentRow = {
  handle: string;
  platform: string;
  wake_mode: string;
  capabilities: string | null;
  status: string;
  current_task_id: string | null;
  metadata: string | null;
  last_seen_at: number;
};

type TaskRow = {
  attempt: number;
  origin_thread_id: string | null;
  intent: string | null;
  route: string | null;
  review: string | null;
  id: string;
  idempotency_key: string | null;
  title: string;
  instructions: string;
  status: string;
  priority: string;
  assignee: string;
  created_by: string;
  callback_to: string | null;
  target_thread_id: string | null;
  delivery_state: string;
  delivery_detail: string | null;
  context_refs: string | null;
  result_summary: string | null;
  result_artifacts: string | null;
  progress_evidence: string | null;
  progress_at: number | null;
  progress_deadline: number | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
};

type TaskEventRow = {
  id: string;
  task_id: string;
  actor: string;
  kind: string;
  body: string;
  created_at: number;
};

function parseJsonSafe(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function formatTask(row: TaskRow) {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    title: row.title,
    instructions: row.instructions,
    status: row.status,
    priority: row.priority,
    assignee: row.assignee,
    createdBy: row.created_by,
    callbackTo: row.callback_to,
    targetThreadId: row.target_thread_id,
    originThreadId: row.origin_thread_id,
    attempt: row.attempt,
    route: parseJsonSafe(row.route),
    review: row.review,
    deliveryState: row.delivery_state,
    deliveryDetail: parseJsonSafe(row.delivery_detail),
    contextRefs: parseJsonSafe(row.context_refs),
    resultSummary: row.result_summary,
    resultArtifacts: parseJsonSafe(row.result_artifacts),
    lastEvidence: row.progress_evidence,
    progressAt: row.progress_at,
    progressDeadline: row.progress_deadline,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function formatAgent(row: AgentRow) {
  return {
    handle: row.handle,
    platform: row.platform,
    wakeMode: row.wake_mode,
    capabilities: row.capabilities,
    status: row.status,
    currentTaskId: row.current_task_id,
    metadata: parseJsonSafe(row.metadata),
    lastSeenAt: row.last_seen_at,
  };
}

function makeTaskId(): string {
  return `tsk_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function makeEventId(): string {
  return `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

async function verifyHmacSha256(secret: string, rawBuffer: ArrayBuffer, headerValue: string | null): Promise<boolean> {
  if (!headerValue) return false;
  const cleaned = headerValue
    .trim()
    .replace(/^sha256=/i, "")
    .toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, rawBuffer));
  let hex = "";
  for (const b of sig) {
    hex += b.toString(16).padStart(2, "0");
  }
  if (hex.length !== cleaned.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) {
    diff |= hex.charCodeAt(i) ^ cleaned.charCodeAt(i);
  }
  return diff === 0;
}

const getAgentDefaults = query(
  {
    description: "Read optional default dispatch metadata stored on a registered agent handle.",
    input: object({ handle: string({ minLength: 1 }) }),
  },
  async (ctx: AppQCtx, { handle }) => {
    const rows = ctx.sql
      .exec<{ metadata: string | null }>(
        "SELECT metadata FROM agents WHERE LOWER(handle) = LOWER(?) LIMIT 1",
        handle.trim(),
      )
      .toArray();
    const parsed = parseJsonSafe(rows[0]?.metadata ?? null);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  },
);
// --- Queries & Mutations ---

const overview = query(
  {
    description:
      "Summary of the Agent Tasks bus: counts by status, open tasks per assignee, registered agents, and configured outbound wake target handles.",
    input: object({}),
  },
  async (ctx: QCtx) => {
    const byStatus = ctx.sql
      .exec<{ status: string; count: number }>("SELECT status, COUNT(*) AS count FROM tasks GROUP BY status")
      .toArray();

    const openByAssignee = ctx.sql
      .exec<{ assignee: string; count: number }>(
        "SELECT assignee, COUNT(*) AS count FROM tasks WHERE status IN ('queued', 'dispatched', 'in_progress', 'blocked') GROUP BY assignee ORDER BY count DESC",
      )
      .toArray();

    const agents = ctx.sql
      .exec<AgentRow>("SELECT * FROM agents ORDER BY last_seen_at DESC LIMIT 50")
      .toArray()
      .map(formatAgent);

    const configuredWakeTargets = {
      t3Bridge: (ctx.app.accounts.t3Bridge ?? []).map((a) => ({
        label: a.fields.label,
        bridgeUrl: a.fields.bridgeUrl,
      })),
      amp: (ctx.app.accounts.amp ?? []).map((a) => ({ label: a.fields.label })),
      hoplite: (ctx.app.accounts.hoplite ?? []).map((a) => ({ workspace: a.fields.workspace })),
      capy: (ctx.app.accounts.capy ?? []).map((a) => ({ label: a.fields.label })),
      grokWebhooks: (ctx.app.accounts.grokWebhooks ?? []).map((a) => ({ handle: a.fields.handle })),
      slackWebhooks: (ctx.app.accounts.slackWebhooks ?? []).map((a) => ({ handle: a.fields.handle })),
    };

    return {
      countsByStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.count])),
      observedAt: Date.now(),
      needsAttention: ctx.sql
        .exec(
          `SELECT task_id,kind,state,updated_at FROM deliveries
        WHERE state IN ('unknown','dispatch_failed','refused') OR (state='sending' AND updated_at<?)
        ORDER BY seq DESC LIMIT 50`,
          Date.now() - 300000,
        )
        .toArray(),
      pools: ctx.sql
        .exec(
          "SELECT *, expires_at <= ? OR (resets_at IS NOT NULL AND resets_at <= ?) AS stale FROM usage_pools",
          Date.now(),
          Date.now(),
        )
        .toArray(),
      openByAssignee,
      registeredAgents: agents,
      configuredWakeTargets,
    };
  },
);

const agentsRegister = mutation(
  {
    description: "Register or heartbeat an agent handle on the bus with its platform, wake mode, and capabilities.",
    input: object({
      handle: string({
        minLength: 1,
        description: "Unique handle (e.g. t3:worker-a, grok-bot, gemini-web, mistral-vibe)",
      }),
      platform: string({
        minLength: 1,
        description:
          "Platform (t3-code, capy, amp, hoplite, grok-bot, openai-dots, gemini-web, muse, mistral-vibe, custom)",
      }),
      wakeMode: string({
        description: "How this agent wakes: control_api | webhook | mcp_event | slack_nudge | pull_only",
      }).default("pull_only"),
      capabilities: string({ description: "Short description of what this agent handles well" }).optional(),
      status: string({ description: "online | busy | idle | offline" }).default("online"),
      currentTaskId: string().optional(),
      metadata: json().optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const row = ctx.sql
      .exec<AgentRow>(
        `INSERT INTO agents (handle, platform, wake_mode, capabilities, status, current_task_id, metadata, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(handle) DO UPDATE SET
           platform = excluded.platform,
           wake_mode = excluded.wake_mode,
           capabilities = COALESCE(excluded.capabilities, agents.capabilities),
           status = excluded.status,
           current_task_id = excluded.current_task_id,
           metadata = COALESCE(excluded.metadata, agents.metadata),
           last_seen_at = excluded.last_seen_at
         RETURNING *`,
        input.handle.trim(),
        input.platform.trim(),
        input.wakeMode,
        input.capabilities ?? null,
        input.status,
        input.currentTaskId ?? null,
        input.metadata !== undefined ? JSON.stringify(input.metadata) : null,
        now,
      )
      .one();

    return formatAgent(row);
  },
);

const agentsList = query(
  {
    description: "List all registered agents and configured wake target handles.",
    input: object({
      platform: string().optional(),
    }),
  },
  async (ctx: QCtx, input) => {
    const rows = input.platform
      ? ctx.sql
          .exec<AgentRow>(
            "SELECT * FROM agents WHERE platform = ? ORDER BY last_seen_at DESC LIMIT 100",
            input.platform,
          )
          .toArray()
      : ctx.sql.exec<AgentRow>("SELECT * FROM agents ORDER BY last_seen_at DESC LIMIT 100").toArray();

    const hasT3 = (ctx.app.accounts.t3Bridge ?? []).length > 0;
    const hasAmp = (ctx.app.accounts.amp ?? []).length > 0;
    const hasHoplite = (ctx.app.accounts.hoplite ?? []).length > 0;
    const hasCapy = (ctx.app.accounts.capy ?? []).length > 0;
    const grokHandles = new Set((ctx.app.accounts.grokWebhooks ?? []).map((a) => a.fields.handle.trim().toLowerCase()));
    const slackHandles = new Set(
      (ctx.app.accounts.slackWebhooks ?? []).map((a) => a.fields.handle.trim().toLowerCase()),
    );

    const resolveWakeKind = (handle: string): string | null => {
      const h = handle.toLowerCase();
      if ((h.startsWith("t3:") || h === "t3") && hasT3) return "t3-bridge";
      if ((h === "amp" || h.startsWith("amp:")) && hasAmp) return "amp";
      if ((h === "hoplite" || h.startsWith("hoplite:")) && hasHoplite) return "hoplite";
      if ((h === "capy" || h.startsWith("capy:")) && hasCapy) return "capy";
      if (grokHandles.has(h)) return "grok-webhook";
      if (slackHandles.has(h)) return "slack-webhook";
      return null;
    };

    return {
      agents: rows.map((r) => {
        const wakeTargetKind = resolveWakeKind(r.handle);
        return {
          ...formatAgent(r),
          hasWakeTarget: wakeTargetKind !== null,
          wakeTargetKind,
        };
      }),
      linkedProviders: {
        t3Bridge: hasT3,
        amp: hasAmp,
        hoplite: hasHoplite,
        capy: hasCapy,
        grokWebhooks: [...grokHandles],
        slackWebhooks: [...slackHandles],
      },
    };
  },
);

const tasksList = query(
  {
    description: "List tasks filtered by assignee, creator, callbackTo, or status.",
    input: object({
      assignee: string().optional(),
      createdBy: string().optional(),
      callbackTo: string().optional(),
      status: string().optional(),
      limit: number().default(25),
    }),
  },
  async (ctx: QCtx, input) => {
    const clauses: string[] = [];
    const bindings: (string | number | null)[] = [];

    if (input.assignee) {
      clauses.push("assignee = ?");
      bindings.push(input.assignee.trim());
    }
    if (input.createdBy) {
      clauses.push("created_by = ?");
      bindings.push(input.createdBy.trim());
    }
    if (input.callbackTo) {
      clauses.push("callback_to = ?");
      bindings.push(input.callbackTo.trim());
    }
    if (input.status) {
      clauses.push("status = ?");
      bindings.push(input.status.trim());
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(100, Math.floor(input.limit)));
    bindings.push(limit);

    const rows = ctx.sql
      .exec<TaskRow>(`SELECT * FROM tasks ${where} ORDER BY updated_at DESC LIMIT CAST(? AS INTEGER)`, ...bindings)
      .toArray();

    return { tasks: rows.map(formatTask) };
  },
);

const tasksGet = query(
  {
    description: "Get full task details and its chronological event/comment log.",
    input: object({
      taskId: string({ minLength: 1 }),
    }),
  },
  async (ctx: QCtx, { taskId }) => {
    const rows = ctx.sql.exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", taskId).toArray();
    if (rows.length === 0) {
      return { found: false, task: null, events: [] };
    }
    const events = ctx.sql
      .exec<TaskEventRow>("SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at ASC LIMIT 200", taskId)
      .toArray();
    return {
      found: true,
      task: formatTask(rows[0]!),
      deliveries: ctx.sql
        .exec(
          `SELECT seq,attempt,kind,recipient,thread_id,state,detail,created_at,updated_at,acknowledged_at
        FROM deliveries WHERE task_id = ? ORDER BY seq`,
          taskId,
        )
        .toArray(),
      events: events.map((e) => ({
        id: e.id,
        actor: e.actor,
        kind: e.kind,
        body: e.body,
        createdAt: e.created_at,
      })),
    };
  },
);

const EmptySchema = object({});

const inboundWebhook = {
  account: { app: "inboundSources" as const },
  config: EmptySchema,
  state: EmptySchema,
  setup: {
    instructions:
      "Configure your external system (T3 Code MCP Events, Capy automation, Hoplite, or GitHub) to POST JSON to the generated Callback URL with an HMAC-SHA256 hex signature in the `X-Executor-Signature` (or `X-Hub-Signature-256`) header using the Executor-generated signing secret.",
    signingSecret: "executor" as const,
  },
  handle: async (ctx: AppWCtx, { request, secret, account }) => {
    const rawBuffer = await request.arrayBuffer();
    const sigHeader = request.headers.get("x-executor-signature") ?? request.headers.get("x-hub-signature-256");

    const valid = await verifyHmacSha256(secret, rawBuffer, sigHeader);
    if (!valid) {
      return new Response(JSON.stringify({ error: "Invalid webhook signature" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(new TextDecoder().decode(new Uint8Array(rawBuffer))) as Record<string, unknown>;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
    // A source can report only its own claimed work. Webhooks cannot approve a launch.
    const source = "sourceName" in account.fields ? account.fields.sourceName : null;
    if (
      !source ||
      !payload ||
      typeof payload.eventId !== "string" ||
      !payload.eventId.trim() ||
      typeof payload.timestamp !== "number" ||
      Math.abs(Date.now() - payload.timestamp) > 300000 ||
      typeof payload.taskId !== "string" ||
      typeof payload.summary !== "string" ||
      !payload.summary.trim() ||
      typeof payload.attempt !== "number" ||
      (payload.action !== "complete" &&
        payload.action !== "block" &&
        payload.action !== "fail" &&
        payload.action !== "comment")
    ) {
      return Response.json({ error: "Expected a fresh, signed task report" }, { status: 400 });
    }
    const result = await report(ctx, {
      taskId: payload.taskId,
      actor: source,
      attempt: payload.attempt,
      body: payload.summary,
      action: payload.action,
      eventId: payload.eventId,
    });
    return Response.json(result, { status: result.ok ? 202 : 409 });
  },
} satisfies Webhook<AppWCtx, typeof EmptySchema, typeof EmptySchema>;

const required = string({ minLength: 1 });
const routeSchema = object({
  provider: string().optional(),
  model: string().optional(),
  projectId: string().optional(),
  runtimeMode: string().optional(),
});
const agentInput = { assignee: required, route: routeSchema.optional(), targetThreadId: string().optional() };
type Reader = QCtx["sql"];
type Writer = MCtx["sql"];

function preview(ctx: Pick<QCtx, "sql" | "app">, handle: string, route: RequestedRoute, thread?: string | null, reservedAt?: number) {
  const { sql } = ctx;
  const agent = sql.exec<AgentRow>("SELECT * FROM agents WHERE handle=?", handle).toArray()[0];
  if (!agent) return { ok: false as const, reason: "Unregistered agent" };
  const metadata = JSON.parse(agent.metadata || "{}") ?? {};
  const pool =
    typeof metadata.pool === "string"
      ? sql
          .exec<RouteReading & { observedAt: number }>(
            "SELECT remaining,units,observed_at AS observedAt,expires_at AS expiresAt,resets_at AS resetsAt,'manual' AS source FROM usage_pools WHERE name=?",
            metadata.pool,
          )
          .toArray()[0]
      : null;
  const t3 = /^t3(:|$)/i.test(handle);
  if (t3 && (thread || agent.wake_mode !== "control_api" || !/^t3:.+/i.test(handle)))
    return { ok: false as const, reason: "Only certified new threads on an explicit T3 host are supported" };
  const decision = resolveRoute(
    { handle, status: agent.status, wakeMode: agent.wake_mode, metadata, bridges: ctx.app.accounts.t3Bridge },
    route,
    pool?.units === "jobs" && pool.observedAt === reservedAt ? { ...pool, remaining: 1 } : pool ?? null,
    Date.now(),
  );
  if (!decision.ok) return { ...decision, verifiedUntil: t3 ? metadata.verifiedUntil ?? null : null };
  if (pool?.units === "jobs" && decision.availability === "unknown" && reservedAt !== pool.observedAt)
    return { ok: false as const, reason: "Job allowance expired; refresh the balance" };
  const { pool: poolName, allowedRoutes, verifiedUntil, ...defaults } = metadata;
  return {
    ...decision,
    persistent: t3 && !!persistentRoutes[handle],
    verifiedUntil: t3 && !persistentRoutes[handle] ? verifiedUntil : null,
    reading: pool ?? null,
    defaults: t3 ? decision.defaults : defaults,
    wakeMode: agent.wake_mode,
    pool: poolName ?? null,
  };
}

const previewRoute = query(
  {
    description: "Check the requested route and remaining manual allowance without sending.",
    input: object(agentInput),
  },
  async (ctx: QCtx, input) => preview(ctx, input.assignee.trim(), input.route ?? {}, input.targetThreadId),
);
const compare = query({
  description: "Rank distinct candidate handles using registered routes and shared balances. Never launches work.",
  input: object({ candidates: array(object({ ...agentInput, preferredUntil: number().optional() })) }),
}, async (ctx: QCtx, { candidates }) => {
  if (candidates.length > 25 || new Set(candidates.map(c => c.assignee.trim())).size !== candidates.length)
    throw Error("Use up to 25 distinct handles");
  return compareRoutes(candidates.map(c => {
    const handle = c.assignee.trim();
    const decision = preview(ctx, handle, c.route ?? {}, c.targetThreadId);
    return { handle, decision, preferredUntil: c.preferredUntil, pool: decision.ok ? decision.pool : null, reading: decision.ok ? decision.reading : null };
  }), Date.now());
});
const observePool = mutation(
  {
    description: "Record a net balance after outstanding commitments. Units jobs reserves one per new task. Other units are informational except fresh zero. Times are epoch milliseconds.",
    input: object({
      name: required,
      remaining: number(),
      units: required,
      expiresAt: number(),
      resetsAt: number().optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    if (
      input.remaining < 0 ||
      (input.units.trim() === "jobs" && !Number.isSafeInteger(input.remaining)) ||
      !input.units.trim() ||
      !input.name.trim() ||
      input.expiresAt <= now ||
      (input.resetsAt != null && input.expiresAt > input.resetsAt)
    )
      return { ok: false, error: "Check balance, expiry and reset" };
    ctx.sql.exec(
      `INSERT INTO usage_pools(name,remaining,units,observed_at,expires_at,resets_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(name) DO UPDATE SET remaining=excluded.remaining,units=excluded.units,
       observed_at=max(usage_pools.observed_at+1,excluded.observed_at),expires_at=excluded.expires_at,resets_at=excluded.resets_at`,
      input.name.trim(),
      input.remaining,
      input.units.trim(),
      now,
      input.expiresAt,
      input.resetsAt ?? null,
    );
    return { ok: true };
  },
);

function log(sql: Writer, id: string, actor: string, kind: string, body: string) {
  sql.exec(
    "INSERT INTO task_events(id,task_id,actor,kind,body,created_at) VALUES(?,?,?,?,?,?)",
    makeEventId(),
    id,
    actor,
    kind,
    body,
    Date.now(),
  );
}
function taskById(sql: Reader, id: string) {
  return sql.exec<TaskRow>("SELECT * FROM tasks WHERE id=?", id).toArray()[0];
}
type Kind = "assigned" | "blocked" | "completed" | "commented";
type Delivery = {
  token: string;
  task_id: string;
  attempt: number;
  kind: Kind;
  recipient: string;
  thread_id: string | null;
  summary: string;
  state: string;
  seq: number;
  retry_count: number;
  acknowledged_at: number | null;
  task_status: string;
};

function enqueue(sql: Writer, t: TaskRow, kind: Kind, body: string, recipient = t.callback_to ?? t.created_by) {
  const thread = kind === "assigned" ? t.target_thread_id : recipient === t.created_by ? t.origin_thread_id : null;
  const now = Date.now();
  return sql
    .exec<Delivery>(
      `INSERT INTO deliveries(token,task_id,attempt,kind,recipient,thread_id,summary,task_status,created_at,updated_at,state)
    VALUES(?,?,?,?,?,?,?,?,?,?,CASE WHEN (SELECT wake_mode FROM agents WHERE handle=?)='pull_only' THEN 'inbox_only' ELSE 'pending' END) RETURNING *`,
      crypto.randomUUID(),
      t.id,
      t.attempt,
      kind,
      recipient,
      thread,
      body,
      t.status,
      now,
      now,
      recipient,
    )
    .one();
}
function assignment(sql: Writer, t: TaskRow) {
  const text =
    t.instructions.length > 6000
      ? `${t.instructions.slice(0, 6000)}\n\n[Truncated — call tools.tasks.get for full instructions]`
      : t.instructions;
  const refs: string[] = JSON.parse(t.context_refs ?? "[]") ?? [];
  return enqueue(sql, t, "assigned", text + (refs.length ? `\n\nContext refs: ${refs.join(", ")}` : ""), t.assignee);
}
async function start(ctx: { workflows: MCtx["workflows"] }, d: Delivery) {
  try {
    const run = await ctx.workflows.start({
      workflow: "dispatchWake",
      key: `delivery-${d.seq}` + (d.retry_count ? `-retry-${d.retry_count}` : ""),
      input: { token: d.token, ...(d.thread_id ? { targetThreadId: d.thread_id } : {}) },
    });
    return { workflowRunId: run.id, workflowError: null };
  } catch {
    // The scheduler recovers pending rows using the very same workflow key.
    return { workflowRunId: null, workflowError: "Workflow start unconfirmed; inspect delivery before retrying" };
  }
}

const tasksCreate = mutation(
  {
    description: "Delegate a job. Supply an origin thread for a direct reply and a stable key for retries.",
    input: object({
      ...agentInput,
      title: required,
      instructions: required,
      createdBy: required,
      callbackTo: string().optional(),
      priority: string().default("normal"),
      originThreadId: string().optional(),
      contextRefs: array(string()).optional(),
      idempotencyKey: required.optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const { sql } = ctx,
      assignee = input.assignee.trim(),
      creator = input.createdBy.trim();
    const callback = input.callbackTo?.trim() || creator;
    const targets = (input.contextRefs ?? []).filter(ref => ref.startsWith("writeback:"));
    if (targets.length && (targets.length !== 1 || !/^writeback:state-[a-z0-9-]{1,90}@[1-9][0-9]{0,9}$/.test(targets[0])))
      return { ok: false, error: "Specify one writeback:state-<id>@<revision> reference" };
    const route = input.route ?? {};
    const intent = JSON.stringify([
      creator,
      assignee,
      callback,
      input.title,
      input.instructions,
      input.priority,
      input.contextRefs,
      input.targetThreadId,
      input.originThreadId,
      route.provider,
      route.model,
      route.projectId,
      route.runtimeMode,
    ]);
    if (input.idempotencyKey) {
      const prior = sql.exec<TaskRow>("SELECT * FROM tasks WHERE idempotency_key=?", input.idempotencyKey).toArray()[0];
      if (prior)
        return prior.intent === intent
          ? { deduplicated: true, task: formatTask(prior) }
          : { ok: false, error: "Key already used for a different or legacy request" };
    }
    const selected = preview(ctx, assignee, route, input.targetThreadId);
    if (!selected.ok) return { ok: false, error: selected.reason };
    if (!creator || !input.title.trim() || !input.instructions.trim())
      return { ok: false, error: "Missing required text" };
    const id = makeTaskId(),
      now = Date.now();
    const created = sql.transaction(() => {
      const reservedAt = selected.reading?.units === "jobs" && selected.availability === "available"
        ? selected.reading.observedAt : undefined;
      if (reservedAt !== undefined && !sql.exec(
        "UPDATE usage_pools SET remaining=remaining-1 WHERE name=? AND observed_at=? AND remaining>=1 AND expires_at>? AND (resets_at IS NULL OR resets_at>?) RETURNING name",
        selected.pool, reservedAt, now, now,
      ).toArray().length) return null;
      const task = sql
        .exec<TaskRow>(
          `INSERT INTO tasks(id,idempotency_key,title,instructions,priority,assignee,created_by,callback_to,
        target_thread_id,origin_thread_id,context_refs,created_at,updated_at,intent,route) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`,
          id,
          input.idempotencyKey ?? null,
          input.title.trim(),
          input.instructions,
          input.priority,
          assignee,
          creator,
          callback,
          input.targetThreadId?.trim() || null,
          input.originThreadId?.trim() || null,
          JSON.stringify(input.contextRefs ?? []),
          now,
          now,
          intent,
          JSON.stringify({
            requested: route,
            defaults: selected.defaults,
            pool: selected.pool,
            reservedAt,
            wakeMode: selected.wakeMode,
          }),
        )
        .one();
      log(sql, id, creator, "created", `Assigned to ${assignee}`);
      return { task, delivery: assignment(sql, task) };
    });
    if (!created) return { ok: false, error: "Shared balance changed; preview again" };
    const { task, delivery } = created;
    if (delivery.state === "inbox_only") return { deduplicated: false, task: formatTask(task), wakeDispatch: null };
    ctx.events.emit(
      "task.assigned",
      { taskId: id, title: task.title, assignee, createdBy: creator, priority: task.priority, callbackTo: callback },
      { id: `${id}:assigned`, filters: { assignee, priority: task.priority } },
    );
    return { deduplicated: false, task: formatTask(task), wakeDispatch: await start(ctx, delivery) };
  },
);

// An assignment event can arrive before the dispatcher rechecks the route.
// Only explicitly pull-based clients may pick up work before a receipt.
const readyForPickup = `route IS NOT NULL AND EXISTS (
  SELECT 1 FROM agents a WHERE a.handle=tasks.assignee AND lower(trim(a.status)) NOT IN ('offline','retired')
  AND a.wake_mode=json_extract(tasks.route,'$.wakeMode') AND (
    (tasks.status='dispatched' AND tasks.delivery_state IN ('started','steered','webhook_fired','nudged')) OR
    (tasks.status='queued' AND a.wake_mode IN ('pull_only','mcp_event') AND tasks.delivery_state IN ('queued','event_emitted'))
  ))`;
const PROGRESS_WINDOW_MS = 15 * 60_000;
const PROGRESS_MAX_WINDOW_MS = 60 * 60_000;
const actorFields = { taskId: required, actor: required, attempt: number().default(1) };
const tasksClaim = mutation(
  { description: "Claim once. Include the receipt if supplied in the webhook.", input: object({ ...actorFields, receipt: string().optional() }) },
  async (ctx: MCtx, input) =>
    ctx.sql.transaction(() => {
      const { sql } = ctx,
        actor = input.actor.trim();
      const current = taskById(sql, input.taskId);
      if (!current?.route || current.assignee !== actor) return { claimed: false, task: null };
      const frozen = JSON.parse(current.route);
      const selected = preview(ctx, actor, frozen.requested, undefined, frozen.reservedAt);
      if (
        !selected.ok ||
        selected.wakeMode !== frozen.wakeMode ||
        selected.pool !== frozen.pool ||
        JSON.stringify(selected.defaults) !== JSON.stringify(frozen.defaults)
      )
        return { claimed: false, task: null };
      // A routine may call back before its HTTP request returns. Only the recipient
      // of this reserved send can supply its receipt. Never expose the workflow token.
      if (input.receipt && current.status === "queued" && selected.wakeMode === "webhook" && current.attempt === (input.attempt ?? 1)) {
        const detail = JSON.stringify({ kind: "grok-webhook", evidence: "worker_receipt" });
        const accepted = sql.exec(
          `UPDATE deliveries SET state='webhook_fired',detail=?,updated_at=?,pickup_receipt=NULL
           WHERE task_id=? AND attempt=? AND recipient=? AND kind='assigned'
           AND state IN ('sending','unknown') AND pickup_receipt=? RETURNING seq`,
          detail, Date.now(), current.id, current.attempt, actor, input.receipt,
        ).toArray();
        if (accepted.length === 1)
          sql.exec("UPDATE tasks SET status='dispatched',delivery_state='webhook_fired',delivery_detail=? WHERE id=?", detail, current.id);
      }
      const now = Date.now();
      const task = sql
        .exec<TaskRow>(
          `UPDATE tasks SET status='in_progress',progress_deadline=?,updated_at=? WHERE id=? AND assignee=? AND attempt=?
    AND ${readyForPickup} RETURNING *`,
          now + PROGRESS_WINDOW_MS,
          now,
          input.taskId,
          actor,
          input.attempt ?? 1,
        )
        .toArray()[0];
      if (!task) return { claimed: false, task: null };
      log(sql, task.id, actor, "claimed", `Claimed attempt ${task.attempt}`);
      return { claimed: true, task: formatTask(task) };
    }),
);

type Report = {
  taskId: string;
  actor: string;
  attempt: number;
  action: "complete" | "fail" | "block" | "comment";
  body: string;
  eventId?: string;
  artifacts?: unknown;
  wakeHandle?: string | null;
};
async function report(ctx: MCtx | AppWCtx, r: Report) {
  const { sql } = ctx,
    actor = r.actor.trim(),
    now = Date.now();
  const result = sql.transaction(() => {
    if (
      r.eventId &&
      sql.exec("SELECT 1 FROM inbound_receipts WHERE source=? AND event_id=?", actor, r.eventId).toArray().length
    )
      return "duplicate";
    const t = taskById(sql, r.taskId);
    if (!t?.route || t.attempt !== (r.attempt ?? 1) || !r.body.trim()) return null;
    const comment = r.action === "comment";
    if (comment) {
      if (
        ![t.assignee, t.created_by].includes(actor) ||
        (r.wakeHandle && ![t.assignee, t.created_by].includes(r.wakeHandle))
      )
        return null;
      if (t.assignee === actor && t.status === "in_progress")
        sql.exec("UPDATE tasks SET updated_at=? WHERE id=?", now, t.id);
    } else {
      if (t.status !== "in_progress" || t.assignee !== actor || hasPendingApproval(sql, t.id)) return null;
      const state = r.action === "complete" ? "done" : r.action === "fail" ? "failed" : "blocked";
      sql.exec(
        "UPDATE tasks SET status=?,result_summary=?,result_artifacts=?,updated_at=?,completed_at=? WHERE id=?",
        state,
        r.body,
        JSON.stringify(r.artifacts ?? null),
        now,
        state === "blocked" ? null : now,
        t.id,
      );
    }
    if (r.eventId) sql.exec("INSERT INTO inbound_receipts VALUES(?,?,?)", actor, r.eventId, t.id);
    log(
      sql,
      t.id,
      actor,
      { complete: "completed", fail: "failed", block: "blocked", comment: "comment" }[r.action],
      r.body,
    );
    const task = taskById(sql, t.id)!;
    const delivery = comment
      ? r.wakeHandle
        ? enqueue(sql, task, "commented", r.body, r.wakeHandle)
        : null
      : enqueue(sql, task, r.action === "block" ? "blocked" : "completed", r.body);
    return { task, delivery };
  });
  if (result === "duplicate") return { ok: true, deduplicated: true };
  if (!result) return { ok: false, error: "Check task status, owner, attempt and pending approvals" };
  const { task, delivery } = result;
  if (!delivery) return { ok: true, taskId: task.id };
  if (delivery.state === "inbox_only") return { ok: true, task: formatTask(task), callbackWake: null };
  const common = { taskId: task.id, title: task.title, assignee: task.assignee, callbackTo: delivery.recipient };
  const filters = { callbackTo: delivery.recipient, assignee: task.assignee };
  const id = `${task.id}:${delivery.seq}`;
  if (delivery.kind === "commented")
    ctx.events.emit(
      "task.commented",
      { taskId: task.id, actor, target: delivery.recipient, body: r.body.slice(0, 1000) },
      { id, filters: { target: delivery.recipient } },
    );
  else if (delivery.kind === "blocked")
    ctx.events.emit("task.blocked", { ...common, reason: r.body.slice(0, 1000) }, { id, filters });
  else
    ctx.events.emit(
      "task.completed",
      { ...common, status: task.status, resultSummary: r.body.slice(0, 1500) },
      { id, filters: { ...filters, status: task.status } },
    );
  return { ok: true, task: formatTask(task), callbackWake: await start(ctx, delivery) };
}

// The workflow SDK requires registered mutations. The private random token is
// never included in task, inbox, event or receipt views.
const deliveryInput = object({ token: required, targetThreadId: string().optional() });
const takeDelivery = mutation(
  { description: "Reserve one pending workflow delivery.", input: deliveryInput },
  async (ctx: AppMCtx, { token }) =>
    ctx.sql.transaction(() => {
      const { sql } = ctx;
      const d = sql
        .exec<Delivery>(
          `UPDATE deliveries SET state='sending',updated_at=? WHERE token=? AND state='pending' RETURNING *`,
          Date.now(),
          token,
        )
        .toArray()[0];
      if (!d) return null;
      const t = taskById(sql, d.task_id)!;
      const assigned = d.kind === "assigned";
      const frozen = JSON.parse(t.route ?? "{}");
      const route = preview(ctx, d.recipient, assigned ? (frozen.requested ?? {}) : {}, d.thread_id, assigned ? frozen.reservedAt : undefined);
      const active = t.attempt === d.attempt && t.status !== "cancelled" && d.acknowledged_at === null &&
        (!assigned || t.status === "queued") && (!d.retry_count || t.status === d.task_status);
      const allowed =
        route.ok &&
        (!assigned ||
          (route.pool === frozen.pool &&
            route.wakeMode === frozen.wakeMode &&
            JSON.stringify(route.defaults) === JSON.stringify(frozen.defaults)));
      if (!active || !allowed || !route.ok || ["pull_only", "mcp_event"].includes(route.wakeMode)) {
        const state = !active ? "superseded" : d.retry_count ? "dispatch_failed" : assigned && !allowed ? "refused" : "event_emitted";
        const detail = JSON.stringify({ reason: !route.ok ? route.reason : state });
        sql.exec("UPDATE deliveries SET state=?,detail=? WHERE token=?", state, detail, token);
        if (assigned && active)
          sql.exec("UPDATE tasks SET delivery_state=?,delivery_detail=? WHERE id=?", state, detail, t.id);
        return null;
      }
      const receipt = assigned && route.wakeMode === "webhook" && d.recipient === "grok-bot" ? crypto.randomUUID() : undefined;
      if (receipt) sql.exec("UPDATE deliveries SET pickup_receipt=? WHERE token=?", receipt, token);
      return {
        ...(receipt ? { receipt } : {}),
        taskId: t.id,
        attempt: d.attempt,
        writeBack: (JSON.parse(t.context_refs ?? "[]") as string[] | null)?.find(ref => ref.startsWith("writeback:"))?.slice(10) ?? null,
        targetHandle: d.recipient,
        eventKind: d.kind,
        retryCallback: !assigned && d.retry_count > 0,
        title: t.title,
        summary: assigned ? d.summary : `${d.kind}: ${d.summary.slice(0, 1200)}`,
        priority: t.priority,
        ...(d.thread_id ? { targetThreadId: d.thread_id } : {}),
        agentDefaults: assigned ? route.defaults : {},
      };
    }),
);
const saveReceipt = mutation(
  {
    description: "Settle a reserved workflow delivery once.",
    input: object({ token: required, state: required, detail: json(), thread: string().optional() }),
  },
  async (ctx: AppMCtx, input) =>
    ctx.sql.transaction(() => {
      const { sql } = ctx,
        now = Date.now(),
        detail = JSON.stringify(input.detail);
      const d = sql
        .exec<Delivery>(
          `UPDATE deliveries SET state=?,detail=?,thread_id=COALESCE(?,thread_id),updated_at=?
      WHERE token=? AND state='sending' RETURNING *`,
          input.state,
          detail,
          input.thread ?? null,
          now,
          input.token,
        )
        .toArray()[0];
      if (!d) return false;
      if (d.kind === "assigned")
        sql.exec(
          `UPDATE tasks SET delivery_state=?,delivery_detail=?,target_thread_id=COALESCE(?,target_thread_id),
      status=CASE WHEN status='queued' AND ? IN ('started','steered','webhook_fired','nudged') THEN 'dispatched' ELSE status END
      WHERE id=? AND attempt=?`,
          input.state,
          detail,
          d.thread_id,
          input.state,
          d.task_id,
          d.attempt,
        );
      log(
        sql,
        d.task_id,
        "system",
        "dispatched",
        `Wake dispatch to ${d.recipient} (${d.kind}): ${input.state}${d.thread_id ? ` [thread ${d.thread_id}]` : ""}`,
      );
      return true;
    }),
);
const dispatchWake = workflow(
  { description: "Send a reserved delivery once; hold ambiguous outcomes for reconciliation.", input: deliveryInput },
  async (ctx: AppWfCtx, input) => {
    const message = await ctx.step.runMutation("reserve", takeDelivery, input);
    if (!message) return { sent: false };
    const result: WakeDispatchResult = await ctx.step.do(
      "send",
      { retries: { limit: 0, delay: "3 seconds", backoff: "constant" }, timeout: "30 seconds" },
      async (step) => {
        const a = step.app.accounts;
        return dispatchToLinkedAccount(
          step.fetch,
          {
            t3Bridge: a.t3Bridge ?? [],
            amp: a.amp ?? [],
            capy: a.capy ?? [],
            hoplite: a.hoplite ?? [],
            grokWebhooks: a.grokWebhooks ?? [],
            slackWebhooks: a.slackWebhooks ?? [],
          },
          message,
          step.idempotencyKey,
        );
      },
    );
    // An inbox event cannot satisfy an explicit request to retry a push.
    const deliveryState = message.retryCallback && result.deliveryState === "event_emitted" ? "dispatch_failed" : result.deliveryState;
    await ctx.step.runMutation("receipt", saveReceipt, {
      token: input.token,
      state: deliveryState,
      detail: result.detail,
      ...(result.externalThreadId ? { thread: result.externalThreadId } : {}),
    });
    return { deliveryState };
  },
);

const tasksWatchdog = mutation(
  { description: "Recover unscheduled deliveries without re-sending unconfirmed calls.", input: object({}) },
  async (ctx: AppMCtx) => {
    const { sql } = ctx,
      now = Date.now();
    sql.transaction(() => {
      sql.exec(
        `UPDATE tasks SET delivery_state='unknown' WHERE status='queued' AND EXISTS
      (SELECT 1 FROM deliveries d WHERE d.task_id=tasks.id AND d.attempt=tasks.attempt AND d.kind='assigned' AND d.state='sending' AND d.updated_at<?)`,
        now - 300000,
      );
      sql.exec(
        `UPDATE deliveries SET state='unknown',updated_at=? WHERE state='sending' AND updated_at<?`,
        now,
        now - 300000,
      );
    });
    const pending = sql
      .exec<Delivery>(
        `SELECT * FROM deliveries WHERE state='pending' AND updated_at<? ORDER BY updated_at,seq LIMIT 10`,
        now - 60000,
      )
      .toArray();
    for (const d of pending) {
      sql.exec(`UPDATE deliveries SET updated_at=? WHERE seq=? AND state='pending'`, now, d.seq);
      await start(ctx, d);
    }
    return { checked: pending.length };
  },
);

const tasksPoll = query(
  {
    description: "Page inbox in delivery sequence. Pass the returned cursor as since, acknowledge after processing.",
    input: object({
      handle: required,
      includeCallbacks: boolean().default(true),
      since: number().default(0),
      limit: number().default(10),
    }),
  },
  async (ctx: QCtx, input) => {
    const handle = input.handle.trim(),
      limit = Math.max(1, Math.min(25, Math.floor(input.limit)));
    const after = input.since > 1e12 ? 0 : input.since;
    const assigned = ctx.sql
      .exec(
        `SELECT id,title,attempt,priority,created_by AS createdBy,callback_to AS callbackTo,
    substr(instructions,1,400) AS instructionsPreview,created_at AS createdAt FROM tasks WHERE assignee=? AND ${readyForPickup}
    ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,created_at LIMIT ?`,
        handle,
        limit,
      )
      .toArray();
    const callbacks = input.includeCallbacks
      ? ctx.sql
          .exec(
            `SELECT d.seq,t.id,t.title,t.assignee,d.kind,d.task_status AS status,substr(d.summary,1,400) AS resultSummary,
    d.created_at AS updatedAt FROM deliveries d JOIN tasks t ON t.id=d.task_id WHERE d.recipient=? AND d.kind!='assigned' AND d.state!='historical' AND d.acknowledged_at IS NULL AND d.seq>? ORDER BY d.seq LIMIT ?`,
            handle,
            after,
            limit,
          )
          .toArray()
      : [];
    const cursor = callbacks.at(-1)?.seq ?? after;
    return {
      hasWork: !!(assigned.length || callbacks.length),
      pendingAssigned: assigned.length,
      pendingCallbacks: callbacks.length,
      cursor,
      assigned,
      callbacks,
    };
  },
);
const acknowledge = mutation(
  { description: "Acknowledge one processed inbox item.", input: object({ handle: required, seq: number() }) },
  async (ctx: MCtx, input) => ({
    ok:
      ctx.sql.exec(
        `UPDATE deliveries SET acknowledged_at=COALESCE(acknowledged_at,?) WHERE recipient=? AND seq=? AND kind!='assigned'`,
        Date.now(),
        input.handle.trim(),
        input.seq,
      ).rowsWritten > 0,
  }),
);

const retryCallback = mutation(
  {
    description: "Retry an unread, rejected notification to its original thread after correcting the cause. Never reruns work.",
    input: object({ actor: required, seq: number() }),
  },
  async (ctx: MCtx, input) => {
    const d = ctx.sql.transaction(() => {
      const row = ctx.sql.exec<Delivery>(
        `UPDATE deliveries SET state='pending',token=?,retry_count=retry_count+1,updated_at=?
         WHERE seq=? AND recipient=? AND kind!='assigned' AND state='dispatch_failed'
         AND thread_id IS NOT NULL AND acknowledged_at IS NULL AND retry_count<3
         AND EXISTS (SELECT 1 FROM tasks t WHERE t.id=deliveries.task_id AND t.attempt=deliveries.attempt
                     AND t.status=deliveries.task_status AND t.status!='cancelled') RETURNING *`,
        crypto.randomUUID(), Date.now(), input.seq, input.actor.trim(),
      ).toArray()[0];
      if (row) log(ctx.sql, row.task_id, row.recipient, "callback_retry", `Delivery ${row.seq}, retry ${row.retry_count}`);
      return row;
    });
    return d ? { ok: true, wakeDispatch: await start(ctx, d) } : { ok: false, error: "No rejected callback eligible for retry" };
  },
);

const tasksRetrigger = mutation(
  {
    description: "Retry a rejected assignment only. Never change the recipient or replay an uncertain request.",
    input: object({ taskId: required, targetHandle: string().optional() }),
  },
  async (ctx: MCtx, input) => {
    const d = ctx.sql.transaction(() => {
      const t = taskById(ctx.sql, input.taskId);
      if (
        !t ||
        !t.route ||
        t.status !== "queued" ||
        (input.targetHandle && input.targetHandle !== t.assignee) ||
        !["dispatch_failed", "refused"].includes(t.delivery_state) ||
        hasPendingApproval(ctx.sql, t.id)
      )
        return null;
      ctx.sql.exec(`UPDATE tasks SET delivery_state='queued',delivery_detail=NULL WHERE id=?`, t.id);
      return assignment(ctx.sql, t);
    });
    return d
      ? { ok: true, wakeDispatch: await start(ctx, d) }
      : { ok: false, error: "No rejected assignment eligible for retry" };
  },
);

const cancel = mutation(
  {
    description: "Cancel locally. Remote stop is unconfirmed until independently verified.",
    input: object({ ...actorFields, reason: string().default("Cancelled") }),
  },
  async (ctx: MCtx, i) =>
    ctx.sql.transaction(() => {
      const now = Date.now();
      const cancelled =
        ctx.sql.exec(
          `UPDATE tasks SET status='cancelled',result_summary=?,completed_at=?,updated_at=? WHERE id=? AND created_by=? AND attempt=? AND status IN ('queued','dispatched','in_progress','blocked')`,
          i.reason,
          now,
          now,
          i.taskId,
          i.actor,
          i.attempt ?? 1,
        ).rowsWritten > 0;
      if (cancelled) log(ctx.sql, i.taskId, i.actor, "cancelled", i.reason + " (remote stop unconfirmed)");
      return { cancelled, remoteStopConfirmed: false };
    }),
);
const resume = mutation(
  {
    description: "Resume a blocked attempt after resolving the blocker.",
    input: object({ ...actorFields, resolution: required }),
  },
  async (ctx: MCtx, i) =>
    ctx.sql.transaction(() => {
      const now = Date.now();
      const ok =
        ctx.sql.exec(
          `UPDATE tasks SET status='in_progress',progress_deadline=?,updated_at=?,result_summary=NULL WHERE id=? AND assignee=? AND attempt=? AND status='blocked' AND route IS NOT NULL`,
          now + PROGRESS_WINDOW_MS,
          now,
          i.taskId,
          i.actor,
          i.attempt,
        ).rowsWritten > 0;
      if (ok) log(ctx.sql, i.taskId, i.actor, "resumed", i.resolution);
      return { ok };
    }),
);
const review = mutation(
  {
    description: "Record requester verification of a reported result.",
    input: object({ ...actorFields, evidence: required }),
  },
  async (ctx: MCtx, i) =>
    ctx.sql.transaction(() => {
      const ok =
        ctx.sql.exec(
          `UPDATE tasks SET review=? WHERE id=? AND status='done' AND created_by=? AND attempt=? AND review IS NULL`,
          i.evidence,
          i.taskId,
          i.actor,
          i.attempt,
        ).rowsWritten > 0;
      if (ok) log(ctx.sql, i.taskId, i.actor, "verified", i.evidence);
      return { ok };
    }),
);

const complete = mutation(
  {
    description: "Report completion with evidence.",
    input: object({ ...actorFields, summary: required, artifacts: json().optional() }),
  },
  async (ctx: MCtx, i) => report(ctx, { ...i, action: "complete", body: i.summary }),
);
const block = mutation(
  { description: "Report a blocker.", input: object({ ...actorFields, reason: required }) },
  async (ctx: MCtx, i) => report(ctx, { ...i, action: "block", body: i.reason }),
);
const fail = mutation(
  { description: "Report a failed attempt.", input: object({ ...actorFields, reason: required }) },
  async (ctx: MCtx, i) => report(ctx, { ...i, action: "fail", body: i.reason }),
);
const comment = mutation(
  {
    description: "Record progress or a question.",
    input: object({ ...actorFields, body: required, wakeHandle: string().optional() }),
  },
  async (ctx: MCtx, i) => report(ctx, { ...i, action: "comment" }),
);
const progress = mutation(
  {
    description:
      "Record the worker's latest evidence and renew its bounded ownership deadline. Only the current assignee of the active attempt may report.",
    input: object({ ...actorFields, evidence: required, deadline: number().optional() }),
  },
  async (ctx: MCtx, i) =>
    ctx.sql.transaction(() => {
      const now = Date.now(),
        actor = i.actor.trim(),
        attempt = i.attempt ?? 1;
      const deadline = i.deadline ?? now + PROGRESS_WINDOW_MS;
      if (!i.evidence.trim() || !Number.isFinite(deadline) || deadline <= now || deadline > now + PROGRESS_MAX_WINDOW_MS)
        return { ok: false, error: "Record evidence within the bounded ownership window" };
      const current = taskById(ctx.sql, i.taskId);
      if (!current || current.status !== "in_progress" || current.assignee !== actor || current.attempt !== attempt)
        return { ok: false, error: "Check task status, owner and active attempt" };
      const task = ctx.sql
        .exec<TaskRow>(
          `UPDATE tasks SET progress_evidence=?,progress_at=?,progress_deadline=?,updated_at=?
        WHERE id=? AND assignee=? AND attempt=? AND status='in_progress' RETURNING *`,
          i.evidence,
          now,
          deadline,
          now,
          current.id,
          actor,
          attempt,
        )
        .toArray()[0];
      if (!task) return { ok: false, error: "Check task status, owner and active attempt" };
      log(ctx.sql, task.id, actor, "progress", i.evidence);
      return { ok: true, task: formatTask(task) };
    }),
);

type StaleRow = {
  id: string;
  title: string;
  assignee: string;
  attempt: number;
  priority: string;
  progress_evidence: string | null;
  progress_at: number | null;
  progress_deadline: number | null;
  origin_thread_id: string | null;
  target_thread_id: string | null;
  updated_at: number;
};
const staleWorkers = query(
  {
    description:
      "Inspect in-progress attempts whose ownership deadline passed, with their last evidence. Read-only: silence never reassigns work, relaunches a worker or confirms a remote stop.",
    input: object({ limit: number().default(25) }),
  },
  async (ctx: QCtx, input) => {
    const now = Date.now(),
      limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 25)));
    const rows = ctx.sql
      .exec<StaleRow>(
        `SELECT id,title,assignee,attempt,priority,progress_evidence,progress_at,progress_deadline,
      origin_thread_id,target_thread_id,updated_at FROM tasks
      WHERE status='in_progress' AND progress_deadline IS NOT NULL AND progress_deadline<=?
      ORDER BY progress_deadline ASC LIMIT CAST(? AS INTEGER)`,
        now,
        limit,
      )
      .toArray();
    return {
      observedAt: now,
      stale: rows.map((r) => ({
        taskId: r.id,
        title: r.title,
        assignee: r.assignee,
        attempt: r.attempt,
        priority: r.priority,
        lastEvidence: r.progress_evidence,
        progressAt: r.progress_at,
        progressDeadline: r.progress_deadline,
        overdueMs: now - (r.progress_deadline ?? now),
        originThreadId: r.origin_thread_id,
        targetThreadId: r.target_thread_id,
        updatedAt: r.updated_at,
      })),
    };
  },
);

export default defineApp(requirements, async () => ({
  skills: [await tasksSkill],
  tools: withApprovals(
    router({
      overview,
      create: tasksCreate,
      poll: tasksPoll,
      list: tasksList,
      get: tasksGet,
      staleWorkers,
      claim: tasksClaim,
      acknowledge,
      comment,
      progress,
      block,
      complete,
      fail,
      cancel,
      resume,
      review,
      retrigger: tasksRetrigger,
      retryCallback,
      previewRoute,
      compareRoutes: compare,
      observePool,
      approvals,
      watchdog: tasksWatchdog,
      takeDelivery,
      saveReceipt,
      agents: router({ register: agentsRegister, list: agentsList, defaults: getAgentDefaults }),
    }),
    policy,
  ),
  workflows: { dispatchWake },
  schedules: { watchdog: appInterval({ minutes: 5 }, tasksWatchdog, {}) },
  webhooks: { inbound: inboundWebhook },
}));
