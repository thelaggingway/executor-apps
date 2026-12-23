import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";

export const DEFAULT_BASE_URL = "https://piroam.example.com";

export function normalizeApiBase(rawUrl: string | undefined): string {
  const trimmed = (rawUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(trimmed)) {
    throw new ProviderError({ reason: "rejected", status: 400 });
  }
  if (trimmed.endsWith("/x/roam-api/v1")) return trimmed;
  return `${trimmed}/x/roam-api/v1`;
}

export const piRoamProvider = defineProvider({
  name: "Pi Roam API (v1)",
  auth: {
    apiKey: secrets({
      label: "Pi Roam API Key",
      guide: `
        Enter the HTTPS URL of your Pi Roam instance (for example \`https://piroam.example.com\`)
        and a scoped \`piroam_...\` API key minted in **Global Settings → API (v1)** (or **Views → API (v1)**).
        Keys are SHA-256 hashed on Pi Roam, never expose sign-in/OAuth, secrets vault, or thread/VM deletion,
        and can be scoped as \`read-only\` or \`orchestrator\`.
      `,
      fields: object({
        label: plain(
          string({
            title: "Instance label",
            description: "Short label for this Pi Roam instance (e.g. `piroam-prod`).",
            minLength: 1,
          }),
        ),
        baseUrl: plain(
          string({
            title: "Pi Roam URL",
            description:
              "HTTPS origin of your Pi Roam instance (e.g. `https://piroam.example.com`; `/x/roam-api/v1` is appended automatically).",
            minLength: 1,
          }),
        ),
        apiKey: string({
          title: "API Key",
          description: "Scoped `piroam_<id>_<secret>` key minted inside Pi Roam Settings → API (v1).",
          minLength: 20,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const base = normalizeApiBase(account.fields.baseUrl);
    const response = await fetch(`${base}/capabilities`, {
      method: "GET",
      signal,
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${account.fields.apiKey.trim()}`,
        Accept: "application/json",
      },
    });
    if (response.status >= 300 && response.status < 400) {
      throw new ProviderError({ reason: "rejected", status: response.status });
    }
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
    if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
    if (!response.ok) throw new ProviderError({ reason: "rejected", status: response.status });
    const label = String(account.fields.label ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export type PiRoamAccount = AccountOf<typeof piRoamProvider>;

export function piRoamBaseUrl(account: PiRoamAccount): string {
  return normalizeApiBase(account.fields.baseUrl);
}

export function piRoamHeaders(account: PiRoamAccount): Record<string, string> {
  return {
    Authorization: `Bearer ${account.fields.apiKey.trim()}`,
    Accept: "application/json",
  };
}
