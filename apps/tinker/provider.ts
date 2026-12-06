import { ProviderError, defineProvider, object, secrets, string, type JsonValue } from "apps";

export const TINKER_API_BASE = "https://tinker.thinkingmachines.dev/services/tinker-prod";
export const TINKER_OAI_BASE = `${TINKER_API_BASE}/oai/api/v1`;

interface TinkerErrorPayload {
  readonly detail?: unknown;
  readonly message?: unknown;
  readonly error?: unknown;
}

interface AuthTokenResponse {
  readonly jwt?: string;
}

export interface TinkerWhoami {
  readonly user_urn?: string;
  readonly org_urn?: string;
  readonly email?: string;
  readonly sub?: string;
  readonly claims: Record<string, unknown>;
}

export function decodeJwtPayload(jwt: string): Record<string, unknown> | undefined {
  const parts = jwt.split(".");
  if (parts.length < 2) return undefined;
  const normalized = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 1) return undefined;
  const padded = remainder === 0 ? normalized : normalized + "=".repeat(4 - remainder);
  try {
    const jsonText = atob(padded);
    const parsed = JSON.parse(jsonText);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function extractWhoamiFromJwt(jwt: string): TinkerWhoami | undefined {
  const claims = decodeJwtPayload(jwt);
  if (!claims) return undefined;
  const asString = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
  return {
    user_urn: asString(claims.user_urn) ?? asString(claims.userUrn) ?? asString(claims.sub),
    org_urn: asString(claims.org_urn) ?? asString(claims.orgUrn) ?? asString(claims.org_id),
    email: asString(claims.email),
    sub: asString(claims.sub),
    claims,
  };
}

function extractErrorMessage(rawText: string): string | undefined {
  const trimmed = rawText.trim();
  if (trimmed === "") return undefined;
  try {
    const parsed = JSON.parse(trimmed) as TinkerErrorPayload;
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.detail === "string" && parsed.detail.trim() !== "") {
        return parsed.detail.trim();
      }
      if (typeof parsed.message === "string" && parsed.message.trim() !== "") {
        return parsed.message.trim();
      }
      if (typeof parsed.error === "string" && parsed.error.trim() !== "") {
        return parsed.error.trim();
      }
      if (
        parsed.error &&
        typeof parsed.error === "object" &&
        "message" in parsed.error &&
        typeof (parsed.error as { message?: unknown }).message === "string"
      ) {
        return ((parsed.error as { message: string }).message).trim();
      }
    }
  } catch {
    // Fall back to plain text below.
  }
  return trimmed.length <= 400 ? trimmed : `${trimmed.slice(0, 400)}...`;
}

export async function classifyTinkerError(response: {
  readonly status: number;
  text(): Promise<string>;
}): Promise<Error> {
  const rawText = await response.text().catch(() => "");
  const message = extractErrorMessage(rawText);

  if (response.status === 401) {
    return new ProviderError({ reason: "unauthorized", status: 401 });
  }
  if (response.status === 402) {
    return new Error(
      `Tinker billing required (HTTP 402)${message ? `: ${message}` : ". Set up billing in the Tinker console."}`,
    );
  }
  if (response.status === 403) {
    return new ProviderError({ reason: "forbidden", status: 403 });
  }
  if (response.status === 429) {
    return new ProviderError({ reason: "rate_limited", status: 429 });
  }
  if (response.status >= 500) {
    return new ProviderError({ reason: "unavailable", status: response.status });
  }
  if (message) {
    return new Error(`Tinker API error (HTTP ${response.status}): ${message}`);
  }
  return new ProviderError({ reason: "rejected", status: response.status });
}

export async function parseTinkerJsonResponse(response: {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}): Promise<JsonValue> {
  if (!response.ok) {
    throw await classifyTinkerError(response);
  }
  const rawText = await response.text();
  if (rawText.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(rawText) as JsonValue;
  } catch {
    return { text: rawText };
  }
}

export const tinkerProvider = defineProvider({
  name: "Tinker",
  hosts: ["tinker.thinkingmachines.dev"],
  auth: {
    apiKey: secrets({
      label: "API key",
      guide: `
        Create a Tinker API key in the [Tinker Console](https://tinker-console.thinkingmachines.ai/)
        (starts with \`tml-\`). This key is sent as \`X-API-Key\` for Tinker REST endpoints and as
        \`Authorization: Bearer\` for Tinker's OpenAI-compatible inference endpoints.
      `,
      fields: object({
        apiKey: string({
          title: "Tinker API key",
          description:
            "Tinker API key from https://tinker-console.thinkingmachines.ai/ (starts with `tml-`).",
          minLength: 1,
        }),
      }),
    }),
  },
  async health({ account, fetch, signal }) {
    const apiKey = account.fields.apiKey.trim();

    const response = await fetch(`${TINKER_API_BASE}/api/v1/get_server_capabilities`, {
      method: "GET",
      signal,
      headers: {
        "X-API-Key": apiKey,
        accept: "application/json",
      },
    });

    if (!response.ok) {
      throw await classifyTinkerError(response);
    }

    // Best-effort identity lookup from /api/v1/auth/token JWT claims.
    try {
      const tokenResponse = await fetch(`${TINKER_API_BASE}/api/v1/auth/token`, {
        method: "POST",
        signal,
        headers: {
          "X-API-Key": apiKey,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: "{}",
      });
      if (tokenResponse.ok) {
        const tokenPayload = (await tokenResponse.json().catch(() => ({}))) as AuthTokenResponse;
        if (typeof tokenPayload.jwt === "string") {
          const whoami = extractWhoamiFromJwt(tokenPayload.jwt);
          if (whoami) {
            const clean = (v: string | undefined): string | undefined =>
              v && v.length <= 255 ? v : undefined;
            const externalId = clean(whoami.user_urn ?? whoami.email);
            const email = clean(whoami.email);
            const displayName = clean(whoami.email ?? whoami.user_urn);
            const accountInfo = {
              ...(externalId ? { externalId } : {}),
              ...(email ? { email } : {}),
              ...(displayName ? { displayName } : {}),
            };
            if (Object.keys(accountInfo).length > 0) {
              return { accountInfo };
            }
          }
        }
      }
    } catch {
      // Identity metadata is optional; capabilities check already passed.
    }

    return {};
  },
});
