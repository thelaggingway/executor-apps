import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";

/** Beam Cloud application & REST/MCP/inference origin. */
export const BEAM_APP_ORIGIN = "https://app.beam.cloud";

/** Beam Cloud Workspace REST base URL. */
export const BEAM_WORKSPACE_API_BASE = `${BEAM_APP_ORIGIN}/api/v1`;

/** Beam Cloud Gateway & Pods/Sandboxes base URL. */
export const BEAM_GATEWAY_API_BASE = `${BEAM_APP_ORIGIN}/api/v1/gateway`;

/** Beam Cloud Hosted Remote MCP endpoint (Streamable HTTP). */
export const BEAM_MCP_URL = `${BEAM_APP_ORIGIN}/api/v1/mcp`;

/** Beam Cloud Hosted Inference OpenAI-compatible base URL. */
export const BEAM_INFERENCE_BASE = `${BEAM_APP_ORIGIN}/v1`;

/** Beam Cloud Task v2 API base URL. */
export const BEAM_TASKS_V2_BASE = "https://api.beam.cloud/v2";

export const beam = defineProvider({
  name: "Beam Cloud",
  hosts: ["app.beam.cloud", "api.beam.cloud"],
  auth: {
    apiKey: secrets({
      label: "Workspace API token",
      guide: `
        Create a Beam Cloud workspace API token in [Beam Settings → API Keys](https://platform.beam.cloud/settings/api-keys).
        Link one account per Beam workspace you want to use. This single token authenticates
        Beam's Workspace MCP, Workspace REST API, Persistent VMs & Desktop controls, Gateway/Pods/Sandboxes API,
        Tasks v2 API, and Hosted Model Inference API.
      `,
      fields: object({
        workspace: plain(
          string({
            title: "Workspace label",
            description:
              "A short label to identify this Beam workspace (e.g. `personal` or `team`).",
            minLength: 1,
          }),
        ),
        token: string({
          title: "Beam API token",
          description:
            "Workspace API token from https://platform.beam.cloud/settings/api-keys.",
          minLength: 1,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const token = account.fields.token.trim();
    const response = await fetch(`${BEAM_WORKSPACE_API_BASE}/workspace/current`, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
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

export type BeamAccount = AccountOf<typeof beam>;

export function bearerHeaders(account: BeamAccount): Record<string, string> {
  return { Authorization: `Bearer ${account.fields.token.trim()}` };
}
