import {
  CAPY_API_BASE,
  DEFAULT_BRIDGE_URL,
  HOPLITE_API_BASE,
  normalizeAmpOrigin,
} from "./provider.js";

export type WakeDispatchInput = {
  taskId: string;
  targetHandle: string;
  eventKind: "assigned" | "completed" | "blocked" | "commented";
  title: string;
  summary: string;
  priority: string;
  targetThreadId?: string;
  agentDefaults?: Record<string, unknown>;
};

export type WakeDispatchResult = {
  deliveryState:
    | "event_emitted"
    | "webhook_fired"
    | "started"
    | "steered"
    | "nudged"
    | "dispatch_failed";
  externalThreadId?: string;
  detail: Record<string, string | number | boolean | null>;
};

export type LinkedWakeAccounts = {
  t3Bridge: readonly { fields: { label: string; bridgeUrl: string; bridgeToken: string } }[];
  amp: readonly { fields: { label: string; baseUrl?: string; token: string } }[];
  hoplite: readonly { fields: { workspace: string; apiKey: string } }[];
  capy: readonly { fields: { label: string; apiKey: string } }[];
  grokWebhooks: readonly { fields: { handle: string; webhookUrl: string; bearerToken: string } }[];
  slackWebhooks: readonly { fields: { handle: string; mention?: string; webhookPath: string } }[];
};

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

async function readSafeSnippet(res: Response): Promise<{ snippet: string; json: Record<string, unknown> | null }> {
  try {
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      const val = JSON.parse(text);
      if (val && typeof val === "object" && !Array.isArray(val)) {
        parsed = val as Record<string, unknown>;
      }
    } catch {
      // non-JSON response
    }
    return { snippet: text.slice(0, 400), json: parsed };
  } catch {
    return { snippet: "", json: null };
  }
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

export async function dispatchToLinkedAccount(
  fetchFn: typeof fetch,
  accounts: LinkedWakeAccounts,
  input: WakeDispatchInput,
  idempotencyKey: string,
): Promise<WakeDispatchResult> {
  const handle = input.targetHandle.trim();
  const lower = handle.toLowerCase();
  const rawDefaults = input.agentDefaults ?? {};
  const defaultThreadId =
    typeof rawDefaults.defaultThreadId === "string" && rawDefaults.defaultThreadId.trim()
      ? rawDefaults.defaultThreadId.trim()
      : undefined;
  const { defaultThreadId: _omitDefaultThread, ...defaults } = rawDefaults;
  const effectiveThreadId = input.targetThreadId?.trim() || defaultThreadId;
  const promptText = `[Executor Task ${input.taskId} | ${input.eventKind}] ${input.title}\n\n${input.summary}\n\nUse Executor \`tasks.get({ taskId: "${input.taskId}" })\` for full details and \`tasks.complete\` / \`tasks.comment\` to report back.`;

  try {
    // 1. T3 Code fleet (handles like `t3:lucky-fox`, `t3:clever-otter`; `noble-meerkat` is ring-fenced & detached)
    if (lower.startsWith("t3:") || lower === "t3") {
      const bridge = accounts.t3Bridge[0];
      if (!bridge) {
        return {
          deliveryState: "event_emitted",
          detail: { note: "No T3 Code Bridge account linked; available via MCP Event & tasks.poll." },
        };
      }
      const env = lower.startsWith("t3:")
        ? handle.slice(3).trim()
        : typeof defaults.env === "string"
          ? defaults.env
          : "lucky-fox";
      const baseUrl = trimTrailingSlash((bridge.fields.bridgeUrl || DEFAULT_BRIDGE_URL).trim());
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bridge.fields.bridgeToken.trim()}`,
      };

      if (effectiveThreadId) {
        const res = await fetchFn(
          `${baseUrl}/v1/threads/${encodeURIComponent(effectiveThreadId)}/messages`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              ...defaults,
              env,
              message: promptText,
            }),
          },
        );
        const { snippet } = await readSafeSnippet(res);
        if (!res.ok) {
          return {
            deliveryState: "dispatch_failed",
            detail: { kind: "t3-bridge", env, mode: "send", httpStatus: res.status, snippet },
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
      const { snippet, json } = await readSafeSnippet(res);
      if (!res.ok) {
        return {
          deliveryState: "dispatch_failed",
          detail: { kind: "t3-bridge", env, mode: "start", httpStatus: res.status, snippet },
        };
      }
      const createdId = extractThreadId(json);
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "t3-bridge", env, mode: "start", threadId: createdId ?? null, httpStatus: res.status, snippet: snippet.slice(0, 220) },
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
        const res = await fetchFn(
          `${baseUrl}/api/v2/threads/${encodeURIComponent(effectiveThreadId)}/messages`,
          { method: "POST", headers, body: JSON.stringify({ content: promptText }) },
        );
        const { snippet } = await readSafeSnippet(res);
        if (!res.ok) {
          return {
            deliveryState: "dispatch_failed",
            detail: { kind: "amp", mode: "message", httpStatus: res.status, snippet },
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
      const { snippet, json } = await readSafeSnippet(res);
      if (!res.ok) {
        return {
          deliveryState: "dispatch_failed",
          detail: { kind: "amp", mode: "create", httpStatus: res.status, snippet },
        };
      }
      const createdId = extractThreadId(json);
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "amp", mode: "create", threadId: createdId ?? null, httpStatus: res.status, snippet: snippet.slice(0, 220) },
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
        const res = await fetchFn(
          `${HOPLITE_API_BASE}/api/threads/${encodeURIComponent(effectiveThreadId)}/messages`,
          { method: "POST", headers, body: JSON.stringify({ content: promptText }) },
        );
        const { snippet } = await readSafeSnippet(res);
        if (!res.ok) {
          return {
            deliveryState: "dispatch_failed",
            detail: { kind: "hoplite", mode: "message", httpStatus: res.status, snippet },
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
      const { snippet, json } = await readSafeSnippet(res);
      if (!res.ok) {
        return {
          deliveryState: "dispatch_failed",
          detail: { kind: "hoplite", mode: "create", httpStatus: res.status, snippet },
        };
      }
      const createdId = extractThreadId(json);
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "hoplite", mode: "create", threadId: createdId ?? null, httpStatus: res.status, snippet: snippet.slice(0, 220) },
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
        const res = await fetchFn(
          `${CAPY_API_BASE}/api/v1/threads/${encodeURIComponent(effectiveThreadId)}/message`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              text: promptText,
              delivery: input.priority === "urgent" ? "interrupt" : "queue",
              clientKey: idempotencyKey.slice(0, 64),
            }),
          },
        );
        const { snippet } = await readSafeSnippet(res);
        if (!res.ok) {
          return {
            deliveryState: "dispatch_failed",
            detail: { kind: "capy", mode: "message", httpStatus: res.status, snippet },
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
      const { snippet, json } = await readSafeSnippet(res);
      if (!res.ok) {
        return {
          deliveryState: "dispatch_failed",
          detail: { kind: "capy", mode: "create", httpStatus: res.status, snippet },
        };
      }
      const createdId = extractThreadId(json);
      return {
        deliveryState: "started",
        externalThreadId: createdId,
        detail: { kind: "capy", mode: "create", threadId: createdId ?? null, httpStatus: res.status, snippet: snippet.slice(0, 220) },
      };
    }

    // 5. Grok Bot Routine Webhook
    const grokMatch = accounts.grokWebhooks.find(
      (acct) => acct.fields.handle.trim().toLowerCase() === lower,
    );
    if (grokMatch) {
      const res = await fetchFn(grokMatch.fields.webhookUrl.trim(), {
        method: "POST",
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
      const { snippet } = await readSafeSnippet(res);
      if (!res.ok) {
        return {
          deliveryState: "dispatch_failed",
          detail: { kind: "grok-webhook", httpStatus: res.status, snippet },
        };
      }
      return {
        deliveryState: "webhook_fired",
        detail: { kind: "grok-webhook", httpStatus: res.status },
      };
    }

    // 6. Slack Incoming Webhook nudge (e.g. OpenAI dots)
    const slackMatch = accounts.slackWebhooks.find(
      (acct) => acct.fields.handle.trim().toLowerCase() === lower,
    );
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
      const { snippet } = await readSafeSnippet(res);
      if (!res.ok) {
        return {
          deliveryState: "dispatch_failed",
          detail: { kind: "slack-webhook", httpStatus: res.status, snippet },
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
      deliveryState: "dispatch_failed",
      detail: {
        targetHandle: handle,
        error: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
