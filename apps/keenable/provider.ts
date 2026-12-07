import {
  ProviderError,
  defineProvider,
  header,
  object,
  plain,
  secrets,
  string,
  type AccountOf,
} from "apps";

/** Keenable API origin (REST v1 + Streamable HTTP MCP). */
export const API_ORIGIN = "https://api.keenable.ai";

/** Keenable hosted MCP server (accepts X-API-Key). */
export const mcpUrl = `${API_ORIGIN}/mcp`;

export const keenable = defineProvider({
  name: "Keenable",
  hosts: ["api.keenable.ai"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: `
        Create an organization-scoped API key in your [Keenable dashboard](https://keenable.ai).
        One key authenticates both Keenable's hosted MCP server (\`/mcp\`) and the full REST v1 API
        (Search, Fetch, Time Machine, Monitors, Billing, and Usage). Keys start with \`keen_\`.
      `,
      fields: object({
        label: plain(
          string({
            title: "Account label",
            description:
              "A short name for this Keenable organization key, such as `personal` or `team`. Shown on the app page so you can tell accounts apart.",
            minLength: 1,
          }),
        ),
        key: string({
          title: "API key",
          description: "Organization API key from the Keenable dashboard (starts with `keen_`).",
          minLength: 1,
        }),
      }),
      request: ({ key }) => header("X-API-Key", key),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(`${API_ORIGIN}/v1/auth/user`, {
      method: "GET",
      signal,
      headers: {
        ...account.headers(),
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

export type KeenableAccount = AccountOf<typeof keenable>;
