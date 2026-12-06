import { ProviderError, defineProvider, oauth2, object, plain, secrets, string, type AccountOf } from "apps";
import { mcpHealth } from "apps/mcp";

/** Amp hosted remote MCP server (Puck & Orbs via OAuth2). */
export const mcpUrl = "https://ampcode.com/mcp";

export const mcpHeaders = (account: { fields: { access_token: string } }) => ({
  Authorization: "Bearer " + account.fields.access_token,
});

/** Preserves the existing `service` OAuth provider for Amp MCP (Puck & Orbs). */
export const provider = defineProvider({
  name: "Amp",
  hosts: ["ampcode.com"],
  auth: {
    oauth: oauth2({
      discover: "https://ampcode.com/mcp",
    }),
  },
  health: (check) => mcpHealth(check, { url: mcpUrl, headers: mcpHeaders(check.account) }),
});

/** Amp External API v2 (PAT or Service Account token). */
export const DEFAULT_AMP_ORIGIN = "https://ampcode.com";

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
    const origin = normalizeOrigin(account.fields.baseUrl);
    const response = await fetch(`${origin}/api/v2/actor`, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${account.fields.token.trim()}`,
        accept: "application/json",
      },
    });

    if (response.status === 401) {
      throw new ProviderError({ reason: "unauthorized", status: 401 });
    }
    if (response.status === 403) {
      throw new ProviderError({ reason: "forbidden", status: 403 });
    }
    if (response.status === 429) {
      throw new ProviderError({ reason: "rate_limited", status: 429 });
    }
    if (response.status >= 500) {
      throw new ProviderError({ reason: "unavailable", status: response.status });
    }
    if (!response.ok) {
      throw new ProviderError({ reason: "rejected", status: response.status });
    }

    const label = String(account.fields.label ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export type AmpExternalAccount = AccountOf<typeof ampExternal>;

export function normalizeOrigin(raw?: string): string {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  return trimmed === "" ? DEFAULT_AMP_ORIGIN : trimmed;
}

export function ampHeaders(account: AmpExternalAccount): Record<string, string> {
  return {
    Authorization: `Bearer ${account.fields.token.trim()}`,
    accept: "application/json",
  };
}
