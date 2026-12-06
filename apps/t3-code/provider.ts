import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";

export const DEFAULT_BRIDGE_URL = "https://t3-api.example.com";

export const t3Bridge = defineProvider({
  name: "T3 Code Bridge",
  hosts: ["*"],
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

export type T3BridgeAccount = AccountOf<typeof t3Bridge>;

export function bridgeBaseUrl(account: T3BridgeAccount): string {
  return (account.fields.bridgeUrl || DEFAULT_BRIDGE_URL).trim().replace(/\/+$/, "");
}

export function bridgeHeaders(account: T3BridgeAccount): Record<string, string> {
  return {
    Authorization: `Bearer ${account.fields.bridgeToken.trim()}`,
    Accept: "application/json",
  };
}
