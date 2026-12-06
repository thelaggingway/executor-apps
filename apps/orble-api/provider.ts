import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";

/** Orble's native REST v1 origin. */
export const V1_ORIGIN = "https://orble.tech";

/** Orble's Daytona-compatible REST API base URL. */
export const DAYTONA_API_BASE = "https://api.orble.tech/daytona";

/** Orble's E2B-compatible REST API origin. */
export const E2B_API_ORIGIN = "https://api.orble.tech";

export const orbleApi = defineProvider({
  name: "Orble (API Key)",
  hosts: ["orble.tech", "api.orble.tech"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: `
        Create a project-scoped Orble API key in [Orble Settings → API](https://orble.tech/settings/api)
        (starts with \`orble_\`). This single key authenticates Orble's native \`/v1\` REST API
        (\`https://orble.tech/v1/...\`), Orble's Daytona-compatible API
        (\`https://api.orble.tech/daytona/...\`), and Orble's E2B-compatible API
        (\`https://api.orble.tech/...\`), strictly restricted to the projects granted to the key.
      `,
      fields: object({
        label: plain(
          string({
            title: "Account label",
            description:
              "A short label to identify this Orble API key (e.g. `personal` or `dev`).",
            minLength: 1,
          }),
        ),
        key: string({
          title: "Orble API key",
          description:
            "Project-scoped Orble API key from https://orble.tech/settings/api (starts with `orble_`).",
          minLength: 1,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const apiKey = account.fields.key.trim();
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      accept: "application/json",
    };

    // Probe project-agnostic endpoints first so keys scoped to non-default or
    // multiple projects pass without requiring a specific ?project= query param.
    // All of these return HTTP 401 for invalid/revoked API keys.
    const probes = [
      `${V1_ORIGIN}/v1/projects`,
      `${V1_ORIGIN}/v1/me`,
      `${V1_ORIGIN}/v1/boxes`,
      `${DAYTONA_API_BASE}/sandbox`,
    ];

    let lastStatus = 400;
    for (const probeUrl of probes) {
      const response = await fetch(probeUrl, { method: "GET", signal, headers });
      lastStatus = response.status;

      if (response.status === 401) {
        throw new ProviderError({ reason: "unauthorized", status: 401 });
      }
      if (response.status === 429) {
        throw new ProviderError({ reason: "rate_limited", status: 429 });
      }
      if (response.status >= 500) {
        throw new ProviderError({ reason: "unavailable", status: response.status });
      }
      if (response.ok) {
        const label = String(account.fields.label ?? "").trim();
        return label ? { accountInfo: { displayName: label } } : {};
      }
      // 400/403 on a project-scoped endpoint (e.g. /v1/boxes without ?project=)
      // falls through to the next probe; bad keys already failed with 401 above.
    }

    if (lastStatus === 403) {
      throw new ProviderError({ reason: "forbidden", status: 403 });
    }
    throw new ProviderError({ reason: "rejected", status: lastStatus });
  },
});

export type OrbleApiAccount = AccountOf<typeof orbleApi>;

export function bearerHeaders(account: OrbleApiAccount): Record<string, string> {
  return { Authorization: `Bearer ${account.fields.key.trim()}` };
}

export function e2bHeaders(account: OrbleApiAccount): Record<string, string> {
  return { "X-API-Key": account.fields.key.trim() };
}
