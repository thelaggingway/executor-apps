import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";

export const CAPY_API_BASE = "https://api.capy.ai";
export const CAPY_OPENAPI_URL = "https://docs.capy.ai/openapi.json";

/**
 * Matches the exact `capy` provider definition in `apps/tasks/provider.ts`
 * so a single linked Capy account works across both `Capy` and `Tasks`
 * with zero re-entry of API keys and strict host-pinning (`api.capy.ai`).
 */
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

export type CapyAccount = AccountOf<typeof capy>;

export function capyHeaders(account: CapyAccount): Record<string, string> {
  return {
    Authorization: `Bearer ${account.fields.apiKey.trim()}`,
    Accept: "application/json",
  };
}
