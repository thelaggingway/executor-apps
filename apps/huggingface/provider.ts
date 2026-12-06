import { ProviderError, bearer, defineProvider, object, secrets, string } from "apps";

/** Hugging Face's official hosted MCP server (Streamable HTTP). */
export const url = "https://huggingface.co/mcp";

const WHOAMI_URL = "https://huggingface.co/api/whoami-v2";

interface WhoamiPayload {
  readonly id?: string;
  readonly name?: string;
  readonly fullname?: string;
  readonly email?: string;
  readonly avatarUrl?: string;
}

export const huggingface = defineProvider({
  name: "Hugging Face",
  hosts: ["huggingface.co"],
  auth: {
    apiKey: secrets({
      label: "Access token",
      guide: `
        Create a User Access Token on your [Hugging Face Tokens page](https://huggingface.co/settings/tokens)
        (starts with \`hf_\`). You can choose which built-in tools and Gradio Spaces are exposed at
        [Hugging Face MCP Settings](https://huggingface.co/settings/mcp).
      `,
      fields: object({
        token: string({
          title: "Access token",
          description:
            "Hugging Face User Access Token from https://huggingface.co/settings/tokens (starts with `hf_`).",
          minLength: 1,
        }),
      }),
      request: ({ token }) => bearer(token),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(WHOAMI_URL, {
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

    const payload = (await response.json().catch(() => ({}))) as WhoamiPayload;

    const cleanString = (value: unknown): string | undefined => {
      if (typeof value !== "string") return undefined;
      const trimmed = value.trim();
      return trimmed.length > 0 && trimmed.length <= 255 ? trimmed : undefined;
    };

    const cleanHttpUrl = (value: unknown): string | undefined => {
      const str = cleanString(value);
      if (!str) return undefined;
      const resolved = str.startsWith("/") ? `https://huggingface.co${str}` : str;
      if (resolved.length > 255) return undefined;
      return /^https?:\/\/.+/.test(resolved) ? resolved : undefined;
    };

    const username = cleanString(payload.name);
    const displayName = cleanString(payload.fullname) ?? username;
    const email = cleanString(payload.email);
    const avatarUrl = cleanHttpUrl(payload.avatarUrl);
    const externalId = cleanString(payload.id) ?? username;
    const profileUrl = username
      ? cleanHttpUrl(`https://huggingface.co/${encodeURIComponent(username)}`)
      : undefined;

    const accountInfo = {
      ...(externalId ? { externalId } : {}),
      ...(username ? { username } : {}),
      ...(displayName ? { displayName } : {}),
      ...(email ? { email } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      ...(profileUrl ? { profileUrl } : {}),
    };

    return Object.keys(accountInfo).length > 0 ? { accountInfo } : {};
  },
});
