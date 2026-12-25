import { ProviderError, defineProvider, object, plain, secrets, string, type AccountOf } from "apps";
import {
  DEFAULT_BASE_URL,
  KnowledgeError,
  assertKnowledgeKey,
  normalizeKnowledgeBaseUrl,
  parseKnowledgeEnvelope,
} from "./core.js";

export { DEFAULT_BASE_URL };

export function knowledgeBaseUrl(rawUrl: string | undefined): string {
  try {
    return normalizeKnowledgeBaseUrl(rawUrl);
  } catch (err) {
    // Refuse path overrides, userinfo, query strings, non-HTTPS: generic reason only.
    throw new ProviderError({ reason: "rejected", status: 400 });
  }
}

export const knowledgeProvider = defineProvider({
  name: "Knowledge API (v1)",
  auth: {
    apiKey: secrets({
      label: "Knowledge API key",
      guide: `
        Enter the HTTPS origin of your Knowledge instance (for example \`https://knowledge.example.com\`;
        the dedicated \`/x/knowledge/v1\` prefix is appended automatically — no other path, query string,
        or userinfo is accepted) and a dedicated \`knw_<16 hex>_<43 base64url>\` Bearer key.
        The key is only ever sent in the Authorization header to that origin. Prefer a dedicated
        Knowledge key over any personal or owner credential.
      `,
      fields: object({
        label: plain(
          string({
            title: "Instance label",
            description: "Short label for this Knowledge instance (e.g. `knowledge-prod`).",
            minLength: 1,
          }),
        ),
        baseUrl: plain(
          string({
            title: "Knowledge URL",
            description:
              "HTTPS origin only (e.g. `https://knowledge.example.com`). `https://host/x/knowledge/v1` is also accepted; no other path, query, or userinfo.",
            minLength: 1,
          }),
        ),
        apiKey: string({
          title: "Knowledge API key",
          description: "Dedicated `knw_<16 hex>_<43 base64url>` Bearer key. Never paste personal credentials.",
          minLength: 20,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const base = knowledgeBaseUrl(account.fields.baseUrl);
    let key: string;
    try {
      key = assertKnowledgeKey(account.fields.apiKey);
    } catch (err) {
      throw new ProviderError({ reason: "rejected", status: 400 });
    }
    let response: Response;
    try {
      response = await fetch(`${base}/capabilities`, {
        method: "GET",
        signal,
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
        },
      });
    } catch {
      throw new ProviderError({ reason: "unavailable" });
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ProviderError({ reason: "rejected", status: response.status });
    }
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (response.status === 403) throw new ProviderError({ reason: "forbidden", status: 403 });
    if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
    if (!response.ok) throw new ProviderError({ reason: "rejected", status: response.status });
    const text = await response.text().catch(() => "");
    try {
      const caps = parseKnowledgeEnvelope<{version:string; collection:string; read:boolean}>(text, response.status);
      if (caps.version !== 'v1' || caps.collection !== 'shared' || !caps.read) throw Error('Invalid capabilities');
    } catch { throw new ProviderError({ reason: 'rejected', status: 400 }); }
    const label = String(account.fields.label ?? "").trim();
    return label ? { accountInfo: { displayName: label } } : {};
  },
});

export type KnowledgeAccount = AccountOf<typeof knowledgeProvider>;

export function knowledgeAccountBaseUrl(account: KnowledgeAccount): string {
  return knowledgeBaseUrl(account.fields.baseUrl);
}

export function knowledgeAccountKey(account: KnowledgeAccount): string {
  try {
    return assertKnowledgeKey(account.fields.apiKey);
  } catch (err) {
    if (err instanceof KnowledgeError) throw new ProviderError({ reason: "rejected", status: 400 });
    throw err;
  }
}
