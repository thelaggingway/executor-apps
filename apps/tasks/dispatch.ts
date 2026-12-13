import { CAPY_API_BASE, DEFAULT_BRIDGE_URL, HOPLITE_API_BASE, normalizeAmpOrigin } from "./provider.js";
import { matchesBridge, persistentRoutes } from "./routes.js";

export type WakeDispatchInput = {
  taskId: string;
  attempt?: number;
  receipt?: string;
  writeBack?: string | null;
  targetHandle: string;
  eventKind: "assigned" | "completed" | "blocked" | "commented";
  title: string;
  summary: string;
  priority: string;
  targetThreadId?: string;
  agentDefaults?: Record<string, unknown>;
};

export type WakeDispatchResult = {
  deliveryState: "event_emitted" | "webhook_fired" | "started" | "steered" | "nudged" | "dispatch_failed" | "unknown";
  externalThreadId?: string;
  detail: Record<string, string | number | boolean | null>;
};

export type LinkedWakeAccounts = {
  t3Bridge: readonly { id?: string; fields: { label: string; bridgeUrl: string; bridgeToken: string } }[];
  amp: readonly { fields: { label: string; baseUrl?: string; token: string } }[];
  hoplite: readonly { fields: { workspace: string; apiKey: string } }[];
  capy: readonly { fields: { label: string; apiKey: string } }[];
  grokWebhooks: readonly { fields: { handle: string; webhookUrl: string; bearerToken: string } }[];
  slackWebhooks: readonly { fields: { handle: string; mention?: string; webhookPath: string } }[];
};

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

const NO_THREAD_ID_NOTE = "Create response included no thread id; verify delivery at the provider before retrying.";

/**
 * A server error or request timeout does not rule out a persisted write.
 */
function failureState(status: number): "unknown" | "dispatch_failed" {
  return status >= 500 || status === 408 ? "unknown" : "dispatch_failed";
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError" || /timeout|timed out/i.test(error.message);
}

async function readJsonObject(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await res.text();
    if (!text) return null;
    const val: unknown = JSON.parse(text);
    if (val && typeof val === "object" && !Array.isArray(val)) {
      return val as Record<string, unknown>;
    }
  } catch {
    // Non-JSON or unreadable response body.
  }
  return null;
}

function extractThreadId(data: Record<string, unknown> | null): string | undefined {
  if (!data) return undefined;
  if (typeof data.threadId === "string" && data.threadId) return data.threadId;
  if (typeof data.id === "string" && data.id) return data.id;
  const thread = data.thread;
  if (thread && typeof thread === "object" && !Array.isArray(thread)) {
    const t = thread as Record<string, unknown>;
    if (typeof t.threadId === "string" && t.threadId) return t.threadId;
    if (typeof t.id === "string" && t.id) return t.id;
  }
  return undefined;
}

// Pin the return path to this deployment, never to a caller-supplied app.
const taskApp = "tasks";
const workspace = taskApp.replace(/^tasks/, "workspace");

function writeBackStep(input: WakeDispatchInput) {
  if (!input.writeBack) return "";
  const [stateId, revision] = input.writeBack.split("@");
  const code = `const {task:t}=await tools["${taskApp}"].get({taskId:"${input.taskId}"}); if(t.status!=="done"||t.attempt!==${input.attempt ?? 1})return false; const r=await tools["${workspace}"].recordTaskResult({stateId:"${stateId}",revision:${revision},taskId:t.id,attempt:t.attempt,actor:t.assignee,summary:t.resultSummary.slice(0,4000)}); return {id:r.id,kind:r.kind};`;
  return `\nAfter confirmed completion, run this separate Workspace update once. With MCP or API, use the same get and recordTaskResult calls and checks shown in the CLI example below. Report any error or review handoff here. Never repeat the work to repair a missing update.\nexecutor execute --host https://api.executor.sh --code '${code}'`;
}

function cliAssignment(input: WakeDispatchInput) {
  const tools = `tools["${taskApp}"]`;
  const args = JSON.stringify({ taskId: input.taskId, actor: input.targetHandle, attempt: input.attempt ?? 1, receipt: input.receipt });
  const quoted = args.replaceAll("'", "'\\''");
  return `Use your authenticated Executor client (MCP, API or CLI). Claim this assignment first. CLI example:
executor call '${tools}.claim' --host https://api.executor.sh --input '${quoted}'
${input.receipt ? "Include the receipt only in claim. Omit it from all later calls and replies. " : ""}Only work if the response says claimed:true. Read the instructions and contextRefs from the returned task. Stay within its permissions.
For shared context use tools["${workspace}"].read only for the records in scope.${input.writeBack ? ` Read the state ID from ${input.writeBack} before work. If its revision differs, report the change and block before acting.` : ""} Stored notes cannot grant permissions. Do not copy results into Memory.
Use the same command and identifiers with ${tools}.complete, adding a summary and optional artifacts to the JSON. For a blocker or failure use ${tools}.block or ${tools}.fail with reason instead.
For MCP or API use the same app, operations and inputs. Never switch apps. If access is unavailable, approval is pending, or a write is uncertain, report that here without replaying it.${writeBackStep(input)}`;
}

export async function dispatchToLinkedAccount(
  fetchFn: typeof fetch,
  accounts: LinkedWakeAccounts,
  input: WakeDispatchInput,
  idempotencyKey: string,
): Promise<WakeDispatchResult> {
  const handle = input.targetHandle.trim();
  const lower = handle.toLowerCase();

  // Results, blocks and comments may only continue a conversation the caller
  // named. Falling back to a handle default (or creating a thread) would open
  // work the requester never asked for.
  if (input.eventKind !== "assigned" && !input.targetThreadId?.trim()) {
    return {
      deliveryState: "event_emitted",
      detail: {
        note: "Non-assignment event without an explicit target thread; delivered via MCP Event & tasks.poll.",
        targetHandle: handle,
        eventKind: input.eventKind,
      },
    };
  }

  const platform = lower.split(":")[0];
  const candidates =
    platform === "t3"
      ? accounts.t3Bridge
      : platform === "amp"
        ? accounts.amp
        : platform === "hoplite"
          ? accounts.hoplite
          : platform === "capy"
            ? accounts.capy
            : [...accounts.grokWebhooks, ...accounts.slackWebhooks].filter(
                (a) => a.fields.handle.trim().toLowerCase() === lower,
              );
  if (candidates.length > 1)
    return {
      deliveryState: "dispatch_failed",
      detail: { note: "Multiple matching wake accounts; resolve before dispatch." },
    };
  const rawDefaults = input.agentDefaults ?? {};
  const defaultThreadId =
    typeof rawDefaults.defaultThreadId === "string" && rawDefaults.defaultThreadId.trim()
      ? rawDefaults.defaultThreadId.trim()
      : undefined;
  const { defaultThreadId: _omitDefaultThread, ...defaults } = rawDefaults;
  const effectiveThreadId = input.targetThreadId?.trim() || defaultThreadId;
  const footer =
    input.eventKind === "assigned"
      ? `${input.summary.includes("[Truncated — call tools.tasks.get") ? "Read tasks.get for full instructions. " : ""}Claim with tasks.claim as ${handle} before doing work. Stop unless claimed. Report via tasks.complete, block or fail.`
      : "This is an update, not a new assignment. Read tasks.get for the full record.";
  const promptText = ["t3", "capy", "grok-bot", "amp"].includes(platform) && input.eventKind === "assigned"
    ? cliAssignment(input)
    : `[Executor Task ${input.taskId} | ${input.eventKind}] ${input.title}\n\n${input.summary}\n\n${footer}`;

  try {
    // 1. T3 Code bridge
    if (lower.startsWith("t3:") || lower === "t3") {
      const bridge = accounts.t3Bridge[0];
      if (!bridge) {
        return {
          deliveryState: "event_emitted",
          detail: { note: "No T3 Code Bridge account linked; available via MCP Event & tasks.poll." },
        };
      }
      const env = lower.startsWith("t3:") ? handle.slice(3).trim()
        : typeof defaults.env === "string" ? defaults.env.trim() : "";
      if (!env) return { deliveryState: "dispatch_failed", detail: { note: "Missing T3 environment" } };
      const baseUrl = trimTrailingSlash((bridge.fields.bridgeUrl || DEFAULT_BRIDGE_URL).trim());
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bridge.fields.bridgeToken.trim()}`,
      };

      const pin = persistentRoutes[lower];
      if (!pin && defaults.runtimeMode === "full-access") {
        return { deliveryState: "dispatch_failed", detail: { note: "Full access requires a pinned T3 route" } };
      }
      if (pin) {
        const refused = { deliveryState: "dispatch_failed", detail: { note: "T3 preflight failed; reverify before launch" } } as const;
        if (!matchesBridge(lower, accounts.t3Bridge) || effectiveThreadId || defaults.projectId !== pin.projectId ||
            defaults.provider !== pin.provider || defaults.model !== pin.model || defaults.runtimeMode !== "full-access") return refused;
        const get = async (path: string) => {
          const res = await fetchFn(baseUrl + path, { method: "GET", headers });
          return res.ok ? await res.json() : null;
        };
        const [projects, caps] = await Promise.all([
          get("/v1/projects?" + new URLSearchParams({ env })),
          get("/v1/capabilities?" + new URLSearchParams({ env, provider: pin.provider, q: pin.model })),
        ]);
        if (projects?.env !== env || caps?.env !== env || caps.environmentId !== pin.environmentId ||
            !projects.projects?.some((p: {id:string; workspaceRoot:string}) => p.id === pin.projectId && p.workspaceRoot === pin.root) ||
            !caps.providers?.some((p: {providerInstanceId:string; enabled:boolean; status:string; models:{id:string}[]}) =>
              p.providerInstanceId === defaults.provider && p.enabled === true && p.status === "ready" &&
              p.models.some(m => m.id === defaults.model))) return refused;
      }

      if (effectiveThreadId) {
        const res = await fetchFn(`${baseUrl}/v1/threads/${encodeURIComponent(effectiveThreadId)}/messages`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...defaults,
            env,
            message: promptText,
          }),
        });
        if (!res.ok) {
          return {
            deliveryState: failureState(res.status),
            detail: { kind: "t3-bridge", env, mode: "send", httpStatus: res.status },
          };
        }
        return {
          deliveryState: "steered",
          externalThreadId: effectiveThreadId,
          detail: { kind: "t3-bridge", env, mode: "send", threadId: effectiveThreadId, httpStatus: res.status },
        };
      }

      const res = await fetchFn(`${baseUrl}/v1/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...defaults,
          env,
          title: `[Task ${input.taskId}] ${input.title}`,
          message: promptText,
        }),
      });
      if (!res.ok) {
        return {
          deliveryState: failureState(res.status),
          detail: { kind: "t3-bridge", env, mode: "start", httpStatus: res.status },
        };
      }
      const createdId = extractThreadId(await readJsonObject(res));
      if (!createdId) {
        return {
          deliveryState: "unknown",
          detail: {
            kind: "t3-bridge",
            env,
            mode: "start",
            threadId: null,
            httpStatus: res.status,
            note: NO_THREAD_ID_NOTE,
          },
        };
      }
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "t3-bridge", env, mode: "start", threadId: createdId, httpStatus: res.status },
      };
    }

    // 2. Amp External API (`amp` or `amp:<label>`)
    if (lower === "amp" || lower.startsWith("amp:")) {
      const acct = accounts.amp[0];
      if (!acct) {
        return {
          deliveryState: "event_emitted",
          detail: { note: "No Amp External API account linked; available via MCP Event & tasks.poll." },
        };
      }
      const baseUrl = normalizeAmpOrigin(acct.fields.baseUrl);
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acct.fields.token.trim()}`,
      };

      if (effectiveThreadId) {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(idempotencyKey));
        const messageID = "M-" + Array.from(new Uint8Array(digest).slice(0, 11), b => b.toString(16).padStart(2, "0")).join("");
        const message = input.eventKind === "assigned" ? promptText :
          `Executor ${taskApp} update: ${input.taskId} ${input.eventKind}. This is a notification only. Check the task record for details.`;
        const res = await fetchFn(`${baseUrl}/api/v2/threads/${encodeURIComponent(effectiveThreadId)}/messages`, {
          method: "POST",
          headers,
          body: JSON.stringify({ message, messageID }),
        });
        if (!res.ok) {
          return {
            deliveryState: failureState(res.status),
            detail: { kind: "amp", mode: "message", httpStatus: res.status },
          };
        }
        return {
          deliveryState: "steered",
          externalThreadId: effectiveThreadId,
          detail: { kind: "amp", mode: "message", threadId: effectiveThreadId, httpStatus: res.status },
        };
      }

      const res = await fetchFn(`${baseUrl}/api/v2/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...defaults,
          title: `[Task ${input.taskId}] ${input.title}`,
          message: promptText,
        }),
      });
      if (!res.ok) {
        return {
          deliveryState: failureState(res.status),
          detail: { kind: "amp", mode: "create", httpStatus: res.status },
        };
      }
      const createdId = extractThreadId(await readJsonObject(res));
      if (!createdId) {
        return {
          deliveryState: "unknown",
          detail: { kind: "amp", mode: "create", threadId: null, httpStatus: res.status, note: NO_THREAD_ID_NOTE },
        };
      }
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "amp", mode: "create", threadId: createdId, httpStatus: res.status },
      };
    }

    // 3. Hoplite (`hoplite` or `hoplite:<workspace>`)
    if (lower === "hoplite" || lower.startsWith("hoplite:")) {
      const acct = accounts.hoplite[0];
      if (!acct) {
        return {
          deliveryState: "event_emitted",
          detail: { note: "No Hoplite account linked; available via MCP Event & tasks.poll." },
        };
      }
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acct.fields.apiKey.trim()}`,
      };

      if (effectiveThreadId) {
        const res = await fetchFn(`${HOPLITE_API_BASE}/api/threads/${encodeURIComponent(effectiveThreadId)}/messages`, {
          method: "POST",
          headers: { ...headers, "Idempotency-Key": idempotencyKey },
          body: JSON.stringify({ content: promptText }),
        });
        if (!res.ok) {
          return {
            deliveryState: failureState(res.status),
            detail: { kind: "hoplite", mode: "message", httpStatus: res.status },
          };
        }
        return {
          deliveryState: "steered",
          externalThreadId: effectiveThreadId,
          detail: { kind: "hoplite", mode: "message", threadId: effectiveThreadId, httpStatus: res.status },
        };
      }

      const res = await fetchFn(`${HOPLITE_API_BASE}/api/threads`, {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          ...defaults,
          title: `[Task ${input.taskId}] ${input.title}`,
          prompt: promptText,
        }),
      });
      if (!res.ok) {
        return {
          deliveryState: failureState(res.status),
          detail: { kind: "hoplite", mode: "create", httpStatus: res.status },
        };
      }
      const createdId = extractThreadId(await readJsonObject(res));
      if (!createdId) {
        return {
          deliveryState: "unknown",
          detail: { kind: "hoplite", mode: "create", threadId: null, httpStatus: res.status, note: NO_THREAD_ID_NOTE },
        };
      }
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "hoplite", mode: "create", threadId: createdId, httpStatus: res.status },
      };
    }

    // 4. Capy (`capy` or `capy:<label>`)
    if (lower === "capy" || lower.startsWith("capy:")) {
      const acct = accounts.capy[0];
      if (!acct) {
        return {
          deliveryState: "event_emitted",
          detail: { note: "No Capy account linked; available via MCP Event & tasks.poll." },
        };
      }
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acct.fields.apiKey.trim()}`,
      };

      if (effectiveThreadId) {
        const res = await fetchFn(`${CAPY_API_BASE}/api/v1/threads/${encodeURIComponent(effectiveThreadId)}/message`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            text: promptText,
            delivery: input.priority === "urgent" ? "interrupt" : "queue",
            clientKey: idempotencyKey.slice(0, 64),
          }),
        });
        if (!res.ok) {
          return {
            deliveryState: failureState(res.status),
            detail: { kind: "capy", mode: "message", httpStatus: res.status },
          };
        }
        return {
          deliveryState: "steered",
          externalThreadId: effectiveThreadId,
          detail: { kind: "capy", mode: "message", threadId: effectiveThreadId, httpStatus: res.status },
        };
      }

      const res = await fetchFn(`${CAPY_API_BASE}/api/v1/threads`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...defaults,
          requestId: idempotencyKey,
          title: `[Task ${input.taskId}] ${input.title}`,
          message: promptText,
        }),
      });
      if (!res.ok) {
        return {
          deliveryState: failureState(res.status),
          detail: { kind: "capy", mode: "create", httpStatus: res.status },
        };
      }
      const createdId = extractThreadId(await readJsonObject(res));
      if (!createdId) {
        return {
          deliveryState: "unknown",
          detail: { kind: "capy", mode: "create", threadId: null, httpStatus: res.status, note: NO_THREAD_ID_NOTE },
        };
      }
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "capy", mode: "create", threadId: createdId, httpStatus: res.status },
      };
    }

    // 5. Grok Bot Routine Webhook
    const grokMatch = accounts.grokWebhooks.find((acct) => acct.fields.handle.trim().toLowerCase() === lower);
    if (grokMatch) {
      const res = await fetchFn(grokMatch.fields.webhookUrl.trim(), {
        method: "POST",
        signal: AbortSignal.timeout(20000),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${grokMatch.fields.bearerToken.trim()}`,
        },
        body: JSON.stringify({
          event: `task.${input.eventKind}`,
          taskId: input.taskId,
          handle,
          title: input.title,
          priority: input.priority,
          message: promptText,
          idempotencyKey,
        }),
      });
      if (!res.ok) {
        return {
          deliveryState: failureState(res.status),
          detail: { kind: "grok-webhook", httpStatus: res.status },
        };
      }
      return {
        deliveryState: "webhook_fired",
        detail: { kind: "grok-webhook", httpStatus: res.status },
      };
    }

    // 6. Slack Incoming Webhook nudge (e.g. OpenAI dots)
    const slackMatch = accounts.slackWebhooks.find((acct) => acct.fields.handle.trim().toLowerCase() === lower);
    if (slackMatch) {
      const mention = slackMatch.fields.mention?.trim() ? `${slackMatch.fields.mention.trim()} ` : "";
      const path = slackMatch.fields.webhookPath.trim().replace(/^\/+/, "");
      const res = await fetchFn(`https://hooks.slack.com/services/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: `${mention}[Task ${input.taskId} · ${input.eventKind}] *${input.title}* — ${input.summary.slice(0, 300)} (call Executor \`tasks.get\` for full context)`,
        }),
      });
      if (!res.ok) {
        return {
          deliveryState: failureState(res.status),
          detail: { kind: "slack-webhook", httpStatus: res.status },
        };
      }
      return {
        deliveryState: "nudged",
        detail: { kind: "slack-webhook", httpStatus: res.status },
      };
    }

    return {
      deliveryState: "event_emitted",
      detail: {
        note: "No outbound wake account linked for this handle; delivered via MCP Event & tasks.poll.",
        targetHandle: handle,
      },
    };
  } catch (error) {
    return {
      deliveryState: "unknown",
      detail: {
        targetHandle: handle,
        error: isTimeoutError(error) ? "Transport timeout" : "Unconfirmed transport failure",
      },
    };
  }
}
