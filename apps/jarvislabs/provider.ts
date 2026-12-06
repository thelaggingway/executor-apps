import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";

export const REGION_URLS: Record<string, string> = {
  "india-noida-01": "https://backendn.jarvislabs.net",
  "india-chennai-01": "https://backendc.jarvislabs.net",
  "europe-01": "https://backendeu.jarvislabs.net",
};

export const SERVERLESS_REGION_URLS: Record<string, string> = {
  "india-noida-01": "https://serverlessn.jarvislabs.net",
  "india-chennai-01": "https://serverlessc.jarvislabs.net",
};

export const MODELS_API_BASE = "https://models.jarvislabs.net/v1";
export const DEFAULT_REGION = "india-noida-01";

export function normalizeRegion(input?: string): string {
  const val = (input ?? "").trim().toLowerCase();
  if (!val || val === "in2" || val === "india-noida-01" || val === "noida") return "india-noida-01";
  if (val === "in1" || val === "india-chennai-01" || val === "chennai") return "india-chennai-01";
  if (val === "eu1" || val === "europe-01" || val === "europe") return "europe-01";
  throw new Error(`Unknown JarvisLabs region '${input}'. Use IN2 (india-noida-01), IN1 (india-chennai-01), or EU1 (europe-01).`);
}

export function regionBaseUrl(region?: string): string {
  return REGION_URLS[normalizeRegion(region)];
}

export function serverlessBaseUrl(region?: string): string {
  const r = normalizeRegion(region);
  const url = SERVERLESS_REGION_URLS[r];
  if (!url) {
    throw new Error(`JarvisLabs Serverless is only available in IN2 (india-noida-01) and IN1 (india-chennai-01), not ${r}.`);
  }
  return url;
}

export const jarvislabs = defineProvider({
  name: "JarvisLabs",
  hosts: [
    "backendn.jarvislabs.net",
    "backendc.jarvislabs.net",
    "backendeu.jarvislabs.net",
    "serverlessn.jarvislabs.net",
    "serverlessc.jarvislabs.net",
    "models.jarvislabs.net",
  ],
  auth: {
    apiKey: secrets({
      label: "JarvisLabs API key",
      guide: `
        Create or copy your JarvisLabs API key from [JarvisLabs Settings → API Keys](https://cloud.jarvislabs.ai/settings/api-keys)
        (the same token used by \`JL_API_KEY\` and the \`jl\` CLI).
        This single key authenticates GPU/CPU instances (IN2/IN1/EU1), Serverless deployments (IN2/IN1),
        Token Factory (\`models.jarvislabs.net/v1\`), filesystems, VPCs, and SSH keys.
      `,
      fields: object({
        label: plain(
          string({
            title: "Account label",
            description: "A short label to identify this JarvisLabs account (e.g. `personal` or `team`).",
            minLength: 1,
          }),
        ),
        apiKey: string({
          title: "JarvisLabs API key",
          description: "API token from https://cloud.jarvislabs.ai/settings/api-keys.",
          minLength: 1,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(`${REGION_URLS[DEFAULT_REGION]}/users/balance`, {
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
    const label = String(account.fields.label ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export type JarvisLabsAccount = AccountOf<typeof jarvislabs>;

export function jlHeaders(account: JarvisLabsAccount): Record<string, string> {
  return {
    Authorization: `Bearer ${account.fields.apiKey.trim()}`,
    accept: "application/json",
  };
}
