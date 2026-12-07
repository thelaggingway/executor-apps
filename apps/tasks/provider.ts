import { ProviderError, defineProvider, event, object, plain, secrets, string } from "apps";

/**
 * Zero-knowledge, host-pinned providers for outbound agent wakes.
 * Every provider declares `hosts`, so Executor passes opaque secret handles
 * instead of raw tokens — app code never sees any secret value.
 *
 * `t3Bridge`, `ampExternal`, and `hoplite` match the exact normalized provider
 * definitions used by `apps/t3-code`, `apps/amp`, and `apps/hoplite`, so you
 * can click "Link existing account" in Executor without re-pasting keys.
 */

export const DEFAULT_BRIDGE_URL = "https://t3-api.example.com";

export const t3Bridge = defineProvider({
  name: "T3 Code Bridge",
  auth: {
    bridgeToken: secrets({
      label: "T3 Bridge token",
      guide: `
        Enter the HTTPS base URL of your self-hosted T3 Bridge (for example \`https://t3-api.example.com\`)
        and your 256-bit \`T3_BRIDGE_TOKEN\`.
        The bridge holds only least-privilege \`orchestration:read\` + \`orchestration:operate\`
        scoped T3 bearer tokens and never exposes \`t3 auth\`, \`t3 pair\`, terminal, or filesystem endpoints.
      `,
      fields: object({
        label: plain(
          string({
            title: "Bridge label",
            description: "Short label for this T3 fleet bridge (e.g. `vps-fleet`).",
            minLength: 1,
          }),
        ),
        bridgeUrl: plain(
          string({
            title: "Bridge base URL",
            description: "HTTPS base URL of your self-hosted T3 Bridge (e.g. `https://t3-api.example.com`).",
            minLength: 1,
          }),
        ),
        bridgeToken: string({
          title: "Bridge bearer token",
          description: "The 256-bit `T3_BRIDGE_TOKEN` configured on your bridge service.",
          minLength: 32,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const base = (account.fields.bridgeUrl || DEFAULT_BRIDGE_URL).trim().replace(/\/+$/, "");
    const response = await fetch(`${base}/v1/environments`, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${account.fields.bridgeToken.trim()}`,
        Accept: "application/json",
      },
    });
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
    if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
    if (!response.ok) throw new ProviderError({ reason: "rejected", status: response.status });
    const label = String(account.fields.label ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export const DEFAULT_AMP_ORIGIN = "https://ampcode.com";

export function normalizeAmpOrigin(raw?: string): string {
  const trimmed = raw?.trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_AMP_ORIGIN;
}

export const ampExternal = defineProvider({
  name: "Amp External API",
  hosts: ["ampcode.com", "*.ampcode.app"],
  auth: {
    apiKey: secrets({
      label: "Personal Access Token / Service Account Token",
      guide: `
        Create a Personal Access Token in [Amp Settings → Access Tokens](https://ampcode.com/settings/access-tokens)
        (recommended if you want to create threads and post messages with \`amp.api:threads:write\`),
        or a workspace Service Account token in [Workspace Settings → Service Accounts](https://ampcode.com/workspace/service-accounts).
        If your workspace uses a custom domain (e.g. \`https://your-workspace.ampcode.app\`), enter it below;
        otherwise leave it blank for \`https://ampcode.com\`.
      `,
      fields: object({
        label: plain(
          string({
            title: "Account label",
            description: "A short label for this Amp token (e.g. `personal` or `team`).",
            minLength: 1,
          }),
        ),
        baseUrl: plain(
          string({
            title: "Amp origin URL (optional)",
            description:
              "Defaults to `https://ampcode.com`. Set only if your workspace has a custom domain.",
          }).optional(),
        ),
        token: string({
          title: "Amp Bearer token",
          description: "Personal Access Token or Service Account token from ampcode.com.",
          minLength: 1,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const origin = normalizeAmpOrigin(account.fields.baseUrl);
    const response = await fetch(`${origin}/api/v2/actor`, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${account.fields.token.trim()}`,
        accept: "application/json",
      },
    });
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
    if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
    if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
    if (!response.ok) throw new ProviderError({ reason: "rejected", status: response.status });
    const label = String(account.fields.label ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export const HOPLITE_API_BASE = "https://api.hoplite.sh";

export const hoplite = defineProvider({
  name: "Hoplite",
  hosts: ["api.hoplite.sh"],
  auth: {
    apiKey: secrets({
      label: "Hoplite API key (hop_...)",
      guide: `
        Use either a Personal API Key from Hoplite (**Settings → Workspace → API keys**) or
        a least-privilege Service Account credential created by an org owner/admin
        (recommended scopes: \`project:read\`, \`repo:read\`, \`modelKey:read\`, \`thread:create/read/update\`,
        \`usage:read\`, plus \`automation:*\` if managing automations).
        Keys start with \`hop_\` and are sent via \`Authorization: Bearer <key>\`.
      `,
      fields: object({
        workspace: plain(
          string({
            title: "Workspace label",
            description: "A short label to identify this Hoplite workspace (e.g. `personal` or `team`).",
            minLength: 1,
          }),
        ),
        apiKey: string({
          title: "Hoplite API key",
          description: "Organization-scoped Hoplite API key starting with `hop_`.",
          minLength: 1,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(`${HOPLITE_API_BASE}/api/capabilities`, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${account.fields.apiKey.trim()}`,
        accept: "application/json",
      },
    });
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
    if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
    if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
    if (!response.ok) throw new ProviderError({ reason: "rejected", status: response.status });
    const label = String(account.fields.workspace ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export const CAPY_API_BASE = "https://api.capy.ai";

export const capy = defineProvider({
  name: "Capy",
  hosts: ["api.capy.ai"],
  auth: {
    apiKey: secrets({
      label: "Capy API key",
      guide: "Create an API key in Capy (**Settings → API Keys**). Sent only to `api.capy.ai`.",
      fields: object({
        label: plain(
          string({
            title: "Account label",
            description: "Short label for this Capy account (e.g. `personal`).",
            minLength: 1,
          }),
        ),
        apiKey: string({
          title: "Capy API key",
          description: "Bearer API key from Capy Settings → API Keys.",
          minLength: 1,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(`${CAPY_API_BASE}/api/v1/models`, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${account.fields.apiKey.trim()}`,
        Accept: "application/json",
      },
    });
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
    if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
    if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
    if (!response.ok) throw new ProviderError({ reason: "rejected", status: response.status });
    const label = String(account.fields.label ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export const grokWebhook = defineProvider({
  name: "Grok Bot Routine Webhook",
  hosts: ["api.x.ai", "grok.com", "*.grok.com", "*.x.ai", "api2.cursor.sh"],
  auth: {
    webhook: secrets({
      label: "Grok Routine Webhook",
      guide:
        "Create a Routine in Grok Bot with a **Webhook** trigger and paste its Webhook URL and Bearer key below.",
      fields: object({
        handle: plain(
          string({
            title: "Agent handle",
            description: "Handle routed to this routine (default: `grok-bot`).",
            minLength: 1,
          }).default("grok-bot"),
        ),
        webhookUrl: plain(
          string({
            title: "Routine Webhook URL",
            description: "HTTPS webhook URL generated by Grok Bot.",
            minLength: 1,
          }),
        ),
        bearerToken: string({
          title: "Routine Bearer key",
          description: "Bearer token for the Grok Bot Routine Webhook.",
          minLength: 1,
        }),
      }),
    }),
  },
});

export const slackWebhook = defineProvider({
  name: "Slack Incoming Webhook",
  hosts: ["hooks.slack.com"],
  auth: {
    webhook: secrets({
      label: "Slack Webhook",
      guide:
        "Create a Slack Incoming Webhook for a private channel where your agent (e.g. OpenAI dot) listens. Paste only the path after `https://hooks.slack.com/services/` (e.g. `T000/B000/XXXX`).",
      fields: object({
        handle: plain(
          string({
            title: "Agent handle",
            description: "Handle nudged via this Slack channel (e.g. `openai-dot`).",
            minLength: 1,
          }).default("openai-dot"),
        ),
        mention: plain(
          string({
            title: "Optional mention prefix",
            description: "Prefix to wake the bot in the channel (e.g. `@dot`).",
          }).optional(),
        ),
        webhookPath: string({
          title: "Webhook path (after /services/)",
          description: "The secret path segment `T.../B.../...` after `https://hooks.slack.com/services/`.",
          minLength: 1,
        }),
      }),
    }),
  },
});

export const inboundSourceProvider = defineProvider({
  name: "Inbound Task Webhook Source",
  hosts: ["api.executor.sh"],
  auth: {
    source: secrets({
      label: "Webhook Source",
      fields: object({
        sourceName: plain(
          string({
            minLength: 1,
            description: "Source identifier (e.g. t3-events, capy, hoplite, github)",
          }),
        ),
      }),
    }),
  },
});

// --- Native Executor MCP Events ---

export const taskAssignedEvent = event({
  description: "A new task was assigned to an agent handle.",
  filters: {
    assignee: string(),
    priority: string(),
  },
  payload: object({
    taskId: string(),
    title: string(),
    assignee: string(),
    createdBy: string(),
    priority: string(),
    callbackTo: string(),
  }),
});

export const taskCompletedEvent = event({
  description: "A delegated task reached a terminal state (done or failed).",
  filters: {
    callbackTo: string(),
    assignee: string(),
    status: string(),
  },
  payload: object({
    taskId: string(),
    title: string(),
    assignee: string(),
    callbackTo: string(),
    status: string(),
    resultSummary: string(),
  }),
});

export const taskBlockedEvent = event({
  description: "An agent marked a task as blocked and needs input or unblocking.",
  filters: {
    callbackTo: string(),
    assignee: string(),
  },
  payload: object({
    taskId: string(),
    title: string(),
    assignee: string(),
    callbackTo: string(),
    reason: string(),
  }),
});

export const taskCommentedEvent = event({
  description: "A new comment or wake-nudge was posted on a task.",
  filters: {
    target: string(),
  },
  payload: object({
    taskId: string(),
    actor: string(),
    target: string(),
    body: string(),
  }),
});

export const requirements = {
  app: {
    accounts: {
      t3Bridge: t3Bridge.many(),
      amp: ampExternal.many(),
      hoplite: hoplite.many(),
      capy: capy.many(),
      grokWebhooks: grokWebhook.many(),
      slackWebhooks: slackWebhook.many(),
      inboundSources: inboundSourceProvider.many(),
    },
  },
  events: {
    "task.assigned": taskAssignedEvent,
    "task.completed": taskCompletedEvent,
    "task.blocked": taskBlockedEvent,
    "task.commented": taskCommentedEvent,
  },
};
