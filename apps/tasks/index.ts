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
    deliveryState: row.delivery_state,
    deliveryDetail: parseJsonSafe(row.delivery_detail),
    contextRefs: parseJsonSafe(row.context_refs),
    resultSummary: row.result_summary,
    resultArtifacts: parseJsonSafe(row.result_artifacts),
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

async function verifyHmacSha256(
  secret: string,
  rawBuffer: ArrayBuffer,
  headerValue: string | null,
): Promise<boolean> {
  if (!headerValue) return false;
  const cleaned = headerValue.trim().replace(/^sha256=/i, "").toLowerCase();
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

// --- Internal/Workflow-callable mutation (single SQL transaction per workflows.md) ---

const recordDispatch = mutation(
  {
    description: "Record the outcome of an outbound wake dispatch attempt for a task (including captured external threadId).",
    input: object({
      taskId: string({ minLength: 1 }),
      deliveryState: string({ minLength: 1 }),
      deliveryDetail: json(),
      externalThreadId: string().optional(),
      eventBody: string({ minLength: 1 }),
    }),
  },
  async (ctx: AppMCtx, input) => {
    const now = Date.now();
    return ctx.sql.transaction(() => {
      const nextStatus =
        input.deliveryState === "started" ||
        input.deliveryState === "steered" ||
        input.deliveryState === "webhook_fired" ||
        input.deliveryState === "nudged"
          ? "dispatched"
          : null;

      ctx.sql.exec(
        `UPDATE tasks
         SET delivery_state = ?,
             delivery_detail = ?,
             target_thread_id = COALESCE(?, target_thread_id),
             status = CASE WHEN ? IS NOT NULL AND status = 'queued' THEN ? ELSE status END,
             updated_at = ?
         WHERE id = ?`,
        input.deliveryState,
        JSON.stringify(input.deliveryDetail),
        input.externalThreadId ?? null,
        nextStatus,
        nextStatus,
        now,
        input.taskId,
      );

      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, 'system', 'dispatched', ?, ?)",
        makeEventId(),
        input.taskId,
        input.eventBody,
        now,
      );

      return { ok: true, taskId: input.taskId, deliveryState: input.deliveryState };
    });
  },
);

// --- Durable Wake Dispatch Workflow ---

const DispatchWakeInput = object({
  taskId: string({ minLength: 1 }),
  targetHandle: string({ minLength: 1 }),
  eventKind: string({ minLength: 1 }),
  title: string({ minLength: 1 }),
  summary: string({ minLength: 1 }),
  priority: string().default("normal"),
  targetThreadId: string().optional(),
});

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
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  },
);

const dispatchWake = workflow(
  {
    description:
      "Durably dispatches an outbound wake call (T3 Bridge, Capy, Amp, Hoplite, Grok Bot Routine Webhook, or Slack nudge) using host-pinned zero-knowledge accounts.",
    input: DispatchWakeInput,
  },
  async (ctx: AppWfCtx, input) => {
    const agentDefaults = await ctx.step.runQuery("load-agent-defaults", getAgentDefaults, {
      handle: input.targetHandle,
    });

    const result: WakeDispatchResult = await ctx.step.do(
      "wake-target",
      {
        retries: { limit: 3, delay: "3 seconds", backoff: "exponential" },
        timeout: "30 seconds",
      },
      async (stepCtx) => {
        const eventKind =
          input.eventKind === "completed" ||
          input.eventKind === "blocked" ||
          input.eventKind === "commented"
            ? input.eventKind
            : "assigned";

        return dispatchToLinkedAccount(
          stepCtx.fetch,
          {
            t3Bridge: stepCtx.app.accounts.t3Bridge ?? [],
            amp: stepCtx.app.accounts.amp ?? [],
            hoplite: stepCtx.app.accounts.hoplite ?? [],
            capy: stepCtx.app.accounts.capy ?? [],
            grokWebhooks: stepCtx.app.accounts.grokWebhooks ?? [],
            slackWebhooks: stepCtx.app.accounts.slackWebhooks ?? [],
          },
          {
            taskId: input.taskId,
            targetHandle: input.targetHandle,
            eventKind,
            title: input.title,
            summary: input.summary,
            priority: input.priority,
            targetThreadId: input.targetThreadId,
            agentDefaults,
          },
          stepCtx.idempotencyKey,
        );
      },
    );

    await ctx.step.runMutation("record-dispatch", recordDispatch, {
      taskId: input.taskId,
      deliveryState: result.deliveryState,
      deliveryDetail: result.detail,
      ...(result.externalThreadId ? { externalThreadId: result.externalThreadId } : {}),
      eventBody: `Wake dispatch to ${input.targetHandle} (${input.eventKind}): ${result.deliveryState}${result.externalThreadId ? ` [thread ${result.externalThreadId}]` : ""}`,
    });

    return {
      taskId: input.taskId,
      targetHandle: input.targetHandle,
      deliveryState: result.deliveryState,
    };
  },
);

// --- Helper to start wake workflow safely outside SQL transactions ---

async function triggerWakeWorkflow(
  ctx: { workflows: MCtx["workflows"] },
  params: {
    taskId: string;
    targetHandle: string;
    eventKind: "assigned" | "completed" | "blocked" | "commented";
    title: string;
    summary: string;
    priority: string;
    targetThreadId?: string;
    dedupeSuffix: string;
  },
): Promise<{ workflowRunId: string | null; workflowError: string | null }> {
  try {
    const started = await ctx.workflows.start({
      workflow: "dispatchWake",
      key: `${params.taskId}-${params.eventKind}-${params.dedupeSuffix}`.slice(0, 120),
      input: {
        taskId: params.taskId,
        targetHandle: params.targetHandle,
        eventKind: params.eventKind,
        title: params.title,
        summary: params.summary,
        priority: params.priority,
        ...(params.targetThreadId ? { targetThreadId: params.targetThreadId } : {}),
      },
    });
    return { workflowRunId: started.id, workflowError: null };
  } catch (error) {
    return {
      workflowRunId: null,
      workflowError: error instanceof Error ? error.message : String(error),
    };
  }
}

// --- Queries & Mutations ---

const overview = query(
  {
    description:
      "Summary of the Agent Tasks bus: counts by status, open tasks per assignee, registered agents, and configured outbound wake target handles.",
    input: object({}),
  },
  async (ctx: QCtx) => {
    const byStatus = ctx.sql
      .exec<{ status: string; count: number }>(
        "SELECT status, COUNT(*) AS count FROM tasks GROUP BY status",
      )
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
      t3Bridge: (ctx.app.accounts.t3Bridge ?? []).map((a) => ({ label: a.fields.label, bridgeUrl: a.fields.bridgeUrl })),
      amp: (ctx.app.accounts.amp ?? []).map((a) => ({ label: a.fields.label })),
      hoplite: (ctx.app.accounts.hoplite ?? []).map((a) => ({ workspace: a.fields.workspace })),
      capy: (ctx.app.accounts.capy ?? []).map((a) => ({ label: a.fields.label })),
      grokWebhooks: (ctx.app.accounts.grokWebhooks ?? []).map((a) => ({ handle: a.fields.handle })),
      slackWebhooks: (ctx.app.accounts.slackWebhooks ?? []).map((a) => ({ handle: a.fields.handle })),
    };

    return {
      countsByStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.count])),
      openByAssignee,
      registeredAgents: agents,
      configuredWakeTargets,
    };
  },
);

const agentsRegister = mutation(
  {
    description:
      "Register or heartbeat an agent handle on the bus with its platform, wake mode, and capabilities.",
    input: object({
      handle: string({ minLength: 1, description: "Unique handle (e.g. t3:lucky-fox, grok-bot, gemini-web, mistral-vibe)" }),
      platform: string({ minLength: 1, description: "Platform (t3-code, capy, amp, hoplite, grok-bot, openai-dots, gemini-web, muse, mistral-vibe, custom)" }),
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
      : ctx.sql
          .exec<AgentRow>("SELECT * FROM agents ORDER BY last_seen_at DESC LIMIT 100")
          .toArray();

    const hasT3 = (ctx.app.accounts.t3Bridge ?? []).length > 0;
    const hasAmp = (ctx.app.accounts.amp ?? []).length > 0;
    const hasHoplite = (ctx.app.accounts.hoplite ?? []).length > 0;
    const hasCapy = (ctx.app.accounts.capy ?? []).length > 0;
    const grokHandles = new Set(
      (ctx.app.accounts.grokWebhooks ?? []).map((a) => a.fields.handle.trim().toLowerCase()),
    );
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

const tasksCreate = mutation(
  {
    description:
      "Create and delegate a task to an agent handle. Emits a native MCP Event (`task.assigned`) and triggers durable outbound wake dispatch if a Wake Target is linked.",
    input: object({
      title: string({ minLength: 1, description: "Short task title" }),
      instructions: string({ minLength: 1, description: "Full actionable prompt/instructions for the assignee" }),
      assignee: string({ minLength: 1, description: "Target agent handle (e.g. t3:lucky-fox, capy, amp, hoplite, grok-bot, openai-dot, gemini-web, mistral-vibe)" }),
      createdBy: string({ minLength: 1, description: "Calling agent handle" }),
      callbackTo: string({ description: "Optional handle to wake when the task completes, blocks, or fails" }).optional(),
      priority: string({ description: "low | normal | high | urgent" }).default("normal"),
      targetThreadId: string({ description: "Optional existing external thread ID to steer instead of cold-starting" }).optional(),
      contextRefs: array(string()).optional(),
      idempotencyKey: string({ description: "Optional caller-provided idempotency key to prevent duplicate tasks on retries" }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const assignee = input.assignee.trim();
    const createdBy = input.createdBy.trim();
    const callbackTo = input.callbackTo?.trim() || null;

    if (input.idempotencyKey) {
      const existing = ctx.sql
        .exec<TaskRow>(
          "SELECT * FROM tasks WHERE idempotency_key = ? LIMIT 1",
          input.idempotencyKey,
        )
        .toArray();
      if (existing.length > 0) {
        return {
          deduplicated: true,
          task: formatTask(existing[0]!),
        };
      }
    }

    const id = makeTaskId();
    const created = ctx.sql.transaction(() => {
      const row = ctx.sql
        .exec<TaskRow>(
          `INSERT INTO tasks (
             id, idempotency_key, title, instructions, status, priority,
             assignee, created_by, callback_to, target_thread_id,
             delivery_state, context_refs, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, 'event_emitted', ?, ?, ?)
           RETURNING *`,
          id,
          input.idempotencyKey ?? null,
          input.title.trim(),
          input.instructions,
          input.priority,
          assignee,
          createdBy,
          callbackTo,
          input.targetThreadId?.trim() || null,
          input.contextRefs ? JSON.stringify(input.contextRefs) : null,
          now,
          now,
        )
        .one();

      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'created', ?, ?)",
        makeEventId(),
        id,
        createdBy,
        `Assigned to ${assignee} (priority: ${input.priority})`,
        now,
      );

      return row;
    });

    ctx.events.emit(
      "task.assigned",
      {
        taskId: id,
        title: created.title,
        assignee,
        createdBy,
        priority: created.priority,
        callbackTo: callbackTo ?? "",
      },
      {
        id: `${id}:assigned`,
        filters: { assignee, priority: created.priority },
      },
    );

    const wake = await triggerWakeWorkflow(ctx, {
      taskId: id,
      targetHandle: assignee,
      eventKind: "assigned",
      title: created.title,
      summary: input.instructions.slice(0, 1200),
      priority: created.priority,
      targetThreadId: created.target_thread_id ?? undefined,
      dedupeSuffix: "init",
    });

    return {
      deduplicated: false,
      task: formatTask(created),
      wakeDispatch: wake,
    };
  },
);

const tasksPoll = query(
  {
    description:
      "Ultra-compact inbox poll for scheduled/pull agents (Mistral Vibe, Gemini Web, Muse, etc.). Returns `{ hasWork: false }` when idle so empty polls burn minimal tokens.",
    input: object({
      handle: string({ minLength: 1, description: "Your agent handle" }),
      includeCallbacks: boolean().default(true),
      since: number({ description: "Optional epoch ms cursor from previous poll to avoid re-reading old completed callbacks" }).default(0),
      limit: number({ description: "Max items per bucket (1-25)" }).default(10),
    }),
  },
  async (ctx: QCtx, input) => {
    const handle = input.handle.trim();
    const limit = Math.max(1, Math.min(25, Math.floor(input.limit)));
    const cursor = Date.now();

    const assigned = ctx.sql
      .exec<TaskRow>(
        `SELECT * FROM tasks
         WHERE assignee = ? AND status IN ('queued', 'dispatched')
         ORDER BY
           CASE priority
             WHEN 'urgent' THEN 0
             WHEN 'high' THEN 1
             WHEN 'normal' THEN 2
             ELSE 3
           END ASC,
           created_at ASC
         LIMIT CAST(? AS INTEGER)`,
        handle,
        limit,
      )
      .toArray();

    const callbacks = input.includeCallbacks
      ? ctx.sql
          .exec<TaskRow>(
            `SELECT * FROM tasks
             WHERE callback_to = ?
               AND status IN ('done', 'failed', 'blocked')
               AND updated_at > CAST(? AS INTEGER)
             ORDER BY updated_at DESC
             LIMIT CAST(? AS INTEGER)`,
            handle,
            Math.floor(input.since),
            limit,
          )
          .toArray()
      : [];

    if (assigned.length === 0 && callbacks.length === 0) {
      return {
        hasWork: false,
        pendingAssigned: 0,
        pendingCallbacks: 0,
        cursor,
      };
    }

    return {
      hasWork: true,
      pendingAssigned: assigned.length,
      pendingCallbacks: callbacks.length,
      cursor,
      assigned: assigned.map((r) => ({
        id: r.id,
        title: r.title,
        priority: r.priority,
        createdBy: r.created_by,
        callbackTo: r.callback_to,
        instructionsPreview: r.instructions.slice(0, 400),
        createdAt: r.created_at,
      })),
      callbacks: callbacks.map((r) => ({
        id: r.id,
        title: r.title,
        assignee: r.assignee,
        status: r.status,
        resultSummary: r.result_summary?.slice(0, 400) ?? null,
        updatedAt: r.updated_at,
      })),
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
      .exec<TaskRow>(
        `SELECT * FROM tasks ${where} ORDER BY updated_at DESC LIMIT CAST(? AS INTEGER)`,
        ...bindings,
      )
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
    const rows = ctx.sql
      .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", taskId)
      .toArray();
    if (rows.length === 0) {
      return { found: false, task: null, events: [] };
    }
    const events = ctx.sql
      .exec<TaskEventRow>(
        "SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at ASC LIMIT 200",
        taskId,
      )
      .toArray();
    return {
      found: true,
      task: formatTask(rows[0]!),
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

const tasksClaim = mutation(
  {
    description: "Atomically claim a queued or dispatched task and move it to in_progress.",
    input: object({
      taskId: string({ minLength: 1 }),
      actor: string({ minLength: 1, description: "Handle of the agent claiming the task" }),
    }),
  },
  async (ctx: MCtx, { taskId, actor }) => {
    const now = Date.now();
    return ctx.sql.transaction(() => {
      const won =
        ctx.sql.exec(
          "UPDATE tasks SET status = 'in_progress', updated_at = ? WHERE id = ? AND status IN ('queued', 'dispatched')",
          now,
          taskId,
        ).rowsWritten > 0;

      if (!won) {
        const current = ctx.sql
          .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", taskId)
          .toArray();
        return {
          claimed: false,
          task: current[0] ? formatTask(current[0]) : null,
        };
      }

      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'claimed', ?, ?)",
        makeEventId(),
        taskId,
        actor.trim(),
        `Claimed by ${actor.trim()}`,
        now,
      );

      const updated = ctx.sql
        .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", taskId)
        .one();
      return {
        claimed: true,
        task: formatTask(updated),
      };
    });
  },
);

const tasksComment = mutation(
  {
    description: "Add a progress note or question to a task. Optionally emits a comment event and wakes a target handle.",
    input: object({
      taskId: string({ minLength: 1 }),
      actor: string({ minLength: 1 }),
      body: string({ minLength: 1 }),
      wakeHandle: string({ description: "Optional handle to notify/wake with this comment" }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const task = ctx.sql.transaction(() => {
      const existing = ctx.sql
        .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", input.taskId)
        .toArray();
      if (existing.length === 0) return null;

      ctx.sql.exec("UPDATE tasks SET updated_at = ? WHERE id = ?", now, input.taskId);
      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'comment', ?, ?)",
        makeEventId(),
        input.taskId,
        input.actor.trim(),
        input.body,
        now,
      );
      return existing[0]!;
    });

    if (!task) {
      return { ok: false, error: `Task not found: ${input.taskId}` };
    }

    const target = input.wakeHandle?.trim() || "";
    if (target) {
      ctx.events.emit(
        "task.commented",
        {
          taskId: task.id,
          actor: input.actor.trim(),
          target,
          body: input.body.slice(0, 1000),
        },
        { filters: { target } },
      );

      await triggerWakeWorkflow(ctx, {
        taskId: task.id,
        targetHandle: target,
        eventKind: "commented",
        title: task.title,
        summary: `${input.actor.trim()}: ${input.body.slice(0, 1000)}`,
        priority: task.priority,
        dedupeSuffix: String(now),
      });
    }

    return { ok: true, taskId: task.id };
  },
);

const tasksBlock = mutation(
  {
    description: "Mark a task as blocked, emit `task.blocked`, and wake `callbackTo` if configured.",
    input: object({
      taskId: string({ minLength: 1 }),
      actor: string({ minLength: 1 }),
      reason: string({ minLength: 1 }),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const task = ctx.sql.transaction(() => {
      const existing = ctx.sql
        .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", input.taskId)
        .toArray();
      if (existing.length === 0) return null;

      const updated = ctx.sql
        .exec<TaskRow>(
          "UPDATE tasks SET status = 'blocked', result_summary = ?, updated_at = ? WHERE id = ? RETURNING *",
          input.reason,
          now,
          input.taskId,
        )
        .one();

      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'blocked', ?, ?)",
        makeEventId(),
        input.taskId,
        input.actor.trim(),
        input.reason,
        now,
      );
      return updated;
    });

    if (!task) return { ok: false, error: `Task not found: ${input.taskId}` };

    const callbackTo = task.callback_to ?? task.created_by;
    ctx.events.emit(
      "task.blocked",
      {
        taskId: task.id,
        title: task.title,
        assignee: task.assignee,
        callbackTo,
        reason: input.reason.slice(0, 1000),
      },
      {
        id: `${task.id}:blocked:${now}`,
        filters: { callbackTo, assignee: task.assignee },
      },
    );

    const wake = await triggerWakeWorkflow(ctx, {
      taskId: task.id,
      targetHandle: callbackTo,
      eventKind: "blocked",
      title: task.title,
      summary: `Blocked by ${input.actor.trim()}: ${input.reason}`,
      priority: task.priority,
      dedupeSuffix: String(now),
    });

    return { ok: true, task: formatTask(task), callbackWake: wake };
  },
);

const tasksComplete = mutation(
  {
    description:
      "Mark a task done with summary and optional artifacts. Emits `task.completed` and wakes `callbackTo`.",
    input: object({
      taskId: string({ minLength: 1 }),
      actor: string({ minLength: 1 }),
      summary: string({ minLength: 1 }),
      artifacts: json().optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const task = ctx.sql.transaction(() => {
      const existing = ctx.sql
        .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", input.taskId)
        .toArray();
      if (existing.length === 0) return null;

      const updated = ctx.sql
        .exec<TaskRow>(
          `UPDATE tasks
           SET status = 'done', result_summary = ?, result_artifacts = ?, updated_at = ?, completed_at = ?
           WHERE id = ? RETURNING *`,
          input.summary,
          input.artifacts !== undefined ? JSON.stringify(input.artifacts) : null,
          now,
          now,
          input.taskId,
        )
        .one();

      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'completed', ?, ?)",
        makeEventId(),
        input.taskId,
        input.actor.trim(),
        input.summary,
        now,
      );
      return updated;
    });

    if (!task) return { ok: false, error: `Task not found: ${input.taskId}` };

    const callbackTo = task.callback_to ?? task.created_by;
    ctx.events.emit(
      "task.completed",
      {
        taskId: task.id,
        title: task.title,
        assignee: task.assignee,
        callbackTo,
        status: "done",
        resultSummary: input.summary.slice(0, 1500),
      },
      {
        id: `${task.id}:done`,
        filters: { callbackTo, assignee: task.assignee, status: "done" },
      },
    );

    const wake = await triggerWakeWorkflow(ctx, {
      taskId: task.id,
      targetHandle: callbackTo,
      eventKind: "completed",
      title: task.title,
      summary: input.summary.slice(0, 1200),
      priority: task.priority,
      dedupeSuffix: "done",
    });

    return { ok: true, task: formatTask(task), callbackWake: wake };
  },
);

const tasksFail = mutation(
  {
    description: "Mark a task failed with a reason. Emits `task.completed` (status `failed`) and wakes `callbackTo`.",
    input: object({
      taskId: string({ minLength: 1 }),
      actor: string({ minLength: 1 }),
      reason: string({ minLength: 1 }),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    const task = ctx.sql.transaction(() => {
      const existing = ctx.sql
        .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", input.taskId)
        .toArray();
      if (existing.length === 0) return null;

      const updated = ctx.sql
        .exec<TaskRow>(
          `UPDATE tasks
           SET status = 'failed', result_summary = ?, updated_at = ?, completed_at = ?
           WHERE id = ? RETURNING *`,
          input.reason,
          now,
          now,
          input.taskId,
        )
        .one();

      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'failed', ?, ?)",
        makeEventId(),
        input.taskId,
        input.actor.trim(),
        input.reason,
        now,
      );
      return updated;
    });

    if (!task) return { ok: false, error: `Task not found: ${input.taskId}` };

    const callbackTo = task.callback_to ?? task.created_by;
    ctx.events.emit(
      "task.completed",
      {
        taskId: task.id,
        title: task.title,
        assignee: task.assignee,
        callbackTo,
        status: "failed",
        resultSummary: input.reason.slice(0, 1500),
      },
      {
        id: `${task.id}:failed`,
        filters: { callbackTo, assignee: task.assignee, status: "failed" },
      },
    );

    const wake = await triggerWakeWorkflow(ctx, {
      taskId: task.id,
      targetHandle: callbackTo,
      eventKind: "completed",
      title: task.title,
      summary: `FAILED (${input.actor.trim()}): ${input.reason.slice(0, 1000)}`,
      priority: task.priority,
      dedupeSuffix: "failed",
    });

    return { ok: true, task: formatTask(task), callbackWake: wake };
  },
);

const tasksCancel = mutation(
  {
    description: "Cancel a non-terminal task.",
    input: object({
      taskId: string({ minLength: 1 }),
      actor: string({ minLength: 1 }),
      reason: string().default("Cancelled"),
    }),
  },
  async (ctx: MCtx, input) => {
    const now = Date.now();
    return ctx.sql.transaction(() => {
      const won =
        ctx.sql.exec(
          "UPDATE tasks SET status = 'cancelled', result_summary = ?, updated_at = ?, completed_at = ? WHERE id = ? AND status NOT IN ('done', 'failed', 'cancelled')",
          input.reason,
          now,
          now,
          input.taskId,
        ).rowsWritten > 0;

      if (!won) {
        return { cancelled: false, taskId: input.taskId };
      }

      ctx.sql.exec(
        "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'cancelled', ?, ?)",
        makeEventId(),
        input.taskId,
        input.actor.trim(),
        input.reason,
        now,
      );
      return { cancelled: true, taskId: input.taskId };
    });
  },
);

const tasksRetrigger = mutation(
  {
    description: "Re-run outbound wake dispatch for an existing task.",
    input: object({
      taskId: string({ minLength: 1 }),
      targetHandle: string({ description: "Optional override handle; defaults to task assignee" }).optional(),
    }),
  },
  async (ctx: MCtx, input) => {
    const rows = ctx.sql
      .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", input.taskId)
      .toArray();
    if (rows.length === 0) {
      return { ok: false, error: `Task not found: ${input.taskId}` };
    }
    const task = rows[0]!;
    const targetHandle = input.targetHandle?.trim() || task.assignee;
    const wake = await triggerWakeWorkflow(ctx, {
      taskId: task.id,
      targetHandle,
      eventKind: "assigned",
      title: task.title,
      summary: task.instructions.slice(0, 1200),
      priority: task.priority,
      targetThreadId: task.target_thread_id ?? undefined,
      dedupeSuffix: `retry-${Date.now()}`,
    });
    return { ok: true, taskId: task.id, targetHandle, wakeDispatch: wake };
  },
);

const tasksWatchdog = mutation(
  {
    description:
      "Scheduled 5-minute watchdog: follows up on stale queued/dispatched tasks (>10m without progress) and retries dispatch_failed tasks (max 2 automatic nudges per task, zero LLM tokens).",
    input: object({
      staleMinutes: number().default(10),
      maxNudges: number().default(2),
    }),
  },
  async (ctx: AppMCtx, input) => {
    const now = Date.now();
    const staleCutoff = now - Math.max(3, Math.floor(input.staleMinutes)) * 60_000;
    const failedCutoff = now - 3 * 60_000;
    const maxNudges = Math.max(1, Math.min(5, Math.floor(input.maxNudges)));

    const candidates = ctx.sql
      .exec<TaskRow & { nudge_count: number }>(
        `SELECT t.*,
                (SELECT COUNT(*) FROM task_events e WHERE e.task_id = t.id AND e.kind = 'watchdog_nudge') AS nudge_count
         FROM tasks t
         WHERE t.status IN ('queued', 'dispatched')
           AND (
             (t.delivery_state = 'dispatch_failed' AND t.updated_at < CAST(? AS INTEGER))
             OR (t.updated_at < CAST(? AS INTEGER))
           )
         ORDER BY t.updated_at ASC
         LIMIT 10`,
        failedCutoff,
        staleCutoff,
      )
      .toArray()
      .filter((row) => row.nudge_count < maxNudges);

    const nudged: { taskId: string; assignee: string; attempt: number; reason: string }[] = [];

    for (const task of candidates) {
      const attempt = task.nudge_count + 1;
      const reason =
        task.delivery_state === "dispatch_failed"
          ? `Auto-retry failed wake dispatch (attempt ${attempt}/${maxNudges})`
          : `Follow-up nudge: no reply after ${Math.floor(input.staleMinutes)}m (attempt ${attempt}/${maxNudges})`;

      ctx.sql.transaction(() => {
        ctx.sql.exec("UPDATE tasks SET updated_at = ? WHERE id = ?", now, task.id);
        ctx.sql.exec(
          "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, 'watchdog', 'watchdog_nudge', ?, ?)",
          makeEventId(),
          task.id,
          reason,
          now,
        );
      });

      ctx.events.emit(
        "task.assigned",
        {
          taskId: task.id,
          title: task.title,
          assignee: task.assignee,
          createdBy: task.created_by,
          priority: task.priority,
          callbackTo: task.callback_to ?? "",
        },
        {
          id: `${task.id}:nudge:${attempt}`,
          filters: { assignee: task.assignee, priority: task.priority },
        },
      );

      await triggerWakeWorkflow(ctx, {
        taskId: task.id,
        targetHandle: task.assignee,
        eventKind: "assigned",
        title: `[Follow-up #${attempt}] ${task.title}`,
        summary: `${reason}\n\n${task.instructions.slice(0, 1000)}`,
        priority: task.priority,
        targetThreadId: task.target_thread_id ?? undefined,
        dedupeSuffix: `wd-${attempt}-${now}`,
      });

      nudged.push({ taskId: task.id, assignee: task.assignee, attempt, reason });
    }

    return { checkedAt: now, nudgedCount: nudged.length, nudged };
  },
);

// --- Inbound Webhook (T3 MCP Events, Capy, Hoplite, GitHub -> Agent Tasks) ---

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
    const sigHeader =
      request.headers.get("x-executor-signature") ??
      request.headers.get("x-hub-signature-256");

    const valid = await verifyHmacSha256(secret, rawBuffer, sigHeader);
    if (!valid) {
      return new Response(JSON.stringify({ error: "Invalid webhook signature" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(new TextDecoder().decode(new Uint8Array(rawBuffer))) as Record<
        string,
        unknown
      >;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const now = Date.now();
    const sourceName =
      "sourceName" in account.fields ? account.fields.sourceName : "inbound";
    const action = typeof payload.action === "string" ? payload.action : "comment";
    const taskId = typeof payload.taskId === "string" ? payload.taskId : null;

    if (action === "create") {
      const title = typeof payload.title === "string" ? payload.title : `Inbound event from ${sourceName}`;
      const instructions =
        typeof payload.instructions === "string"
          ? payload.instructions
          : JSON.stringify(payload).slice(0, 4000);
      const assignee = typeof payload.assignee === "string" ? payload.assignee : "t3:lucky-fox";
      const callbackTo = typeof payload.callbackTo === "string" ? payload.callbackTo : null;
      const priority = typeof payload.priority === "string" ? payload.priority : "normal";
      const newId = makeTaskId();

      ctx.sql.transaction(() => {
        ctx.sql.exec(
          `INSERT INTO tasks (
             id, title, instructions, status, priority, assignee, created_by,
             callback_to, delivery_state, created_at, updated_at
           ) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, 'event_emitted', ?, ?)`,
          newId,
          title,
          instructions,
          priority,
          assignee,
          `webhook:${sourceName}`,
          callbackTo,
          now,
          now,
        );
        ctx.sql.exec(
          "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'webhook', ?, ?)",
          makeEventId(),
          newId,
          `webhook:${sourceName}`,
          `Created via inbound webhook (${sourceName})`,
          now,
        );
      });

      ctx.events.emit(
        "task.assigned",
        {
          taskId: newId,
          title,
          assignee,
          createdBy: `webhook:${sourceName}`,
          priority,
          callbackTo: callbackTo ?? "",
        },
        { id: `${newId}:assigned`, filters: { assignee, priority } },
      );

      await ctx.workflows.start({
        workflow: "dispatchWake",
        key: `${newId}-assigned-wh`,
        input: {
          taskId: newId,
          targetHandle: assignee,
          eventKind: "assigned",
          title,
          summary: instructions.slice(0, 1200),
          priority,
        },
      });

      return new Response(JSON.stringify({ ok: true, taskId: newId }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (taskId) {
      const summary =
        typeof payload.summary === "string"
          ? payload.summary
          : typeof payload.body === "string"
            ? payload.body
            : JSON.stringify(payload).slice(0, 1000);

      const updated = ctx.sql.transaction(() => {
        const existing = ctx.sql
          .exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", taskId)
          .toArray();
        if (existing.length === 0) return null;

        if (action === "complete" || action === "fail" || action === "block") {
          const nextStatus = action === "complete" ? "done" : action === "fail" ? "failed" : "blocked";
          ctx.sql.exec(
            "UPDATE tasks SET status = ?, result_summary = ?, updated_at = ?, completed_at = CASE WHEN ? IN ('done','failed') THEN ? ELSE completed_at END WHERE id = ?",
            nextStatus,
            summary,
            now,
            nextStatus,
            now,
            taskId,
          );
        } else {
          ctx.sql.exec("UPDATE tasks SET updated_at = ? WHERE id = ?", now, taskId);
        }

        ctx.sql.exec(
          "INSERT INTO task_events (id, task_id, actor, kind, body, created_at) VALUES (?, ?, ?, 'webhook', ?, ?)",
          makeEventId(),
          taskId,
          `webhook:${sourceName}`,
          summary,
          now,
        );

        return ctx.sql.exec<TaskRow>("SELECT * FROM tasks WHERE id = ? LIMIT 1", taskId).one();
      });

      if (updated && (action === "complete" || action === "fail")) {
        const callbackTo = updated.callback_to ?? updated.created_by;
        const status = action === "complete" ? "done" : "failed";
        ctx.events.emit(
          "task.completed",
          {
            taskId: updated.id,
            title: updated.title,
            assignee: updated.assignee,
            callbackTo,
            status,
            resultSummary: summary.slice(0, 1500),
          },
          {
            id: `${updated.id}:${status}:wh`,
            filters: { callbackTo, assignee: updated.assignee, status },
          },
        );
      }

      return new Response(JSON.stringify({ ok: Boolean(updated), taskId }), {
        status: updated ? 202 : 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ ok: true, ignored: true }), {
      status: 202,
      headers: { "Content-Type": "application/json" },
    });
  },
} satisfies Webhook<AppWCtx, typeof EmptySchema, typeof EmptySchema>;

// --- App Definition ---

export default defineApp(requirements, async () => ({
  skills: [await tasksSkill],
  tools: router(
    {
      overview,
      create: tasksCreate,
      poll: tasksPoll,
      list: tasksList,
      get: tasksGet,
      claim: tasksClaim,
      comment: tasksComment,
      block: tasksBlock,
      complete: tasksComplete,
      fail: tasksFail,
      cancel: tasksCancel,
      retrigger: tasksRetrigger,
      watchdog: tasksWatchdog,
      recordDispatch,
      agents: router(
        {
          register: agentsRegister,
          list: agentsList,
          defaults: getAgentDefaults,
        },
        {
          title: "Agents",
          description: "Register agent handles and inspect live reachability and wake capabilities.",
        },
      ),
    },
    {
      title: "Tasks",
      description:
        "Unified cross-platform agent task bus with SQLite persistence, native MCP Events, inbound webhooks, and durable outbound wake dispatch.",
      instructions:
        "Use poll for scheduled pull agents (returns { hasWork: false } when idle). Use create to delegate work and complete / block / fail to report back.",
    },
  ),
  workflows: {
    dispatchWake,
  },
  schedules: {
    watchdog: appInterval({ minutes: 5 }, tasksWatchdog, {
      staleMinutes: 10,
      maxNudges: 2,
    }),
  },
  webhooks: {
    inbound: inboundWebhook,
  },
}));
