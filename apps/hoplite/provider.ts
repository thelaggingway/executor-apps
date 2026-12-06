import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";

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

    const label = String(account.fields.workspace ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export type HopliteAccount = AccountOf<typeof hoplite>;

export function hopliteHeaders(account: HopliteAccount): Record<string, string> {
  return {
    Authorization: `Bearer ${account.fields.apiKey.trim()}`,
    accept: "application/json",
  };
}
