import { ProviderError, bearer, defineProvider, oauth2, type JsonValue } from "apps";

export const NOTEBOOK_API_ORIGIN = "https://notebook.googleapis.com";

interface GoogleErrorDetail {
  readonly reason?: string;
  readonly [key: string]: unknown;
}

interface GoogleErrorPayload {
  readonly error?: {
    readonly code?: number;
    readonly message?: string;
    readonly status?: string;
    readonly details?: readonly GoogleErrorDetail[];
  };
}

export interface ParsedGoogleError {
  readonly status: number;
  readonly apiStatus?: string;
  readonly message?: string;
  readonly reasons: readonly string[];
}

export async function parseGoogleError(response: {
  readonly status: number;
  text(): Promise<string>;
}): Promise<ParsedGoogleError> {
  const rawText = await response.text().catch(() => "");
  if (rawText.trim() !== "") {
    try {
      const parsed = JSON.parse(rawText) as GoogleErrorPayload;
      if (parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object") {
        const reasons = Array.isArray(parsed.error.details)
          ? parsed.error.details
              .map((detail) => (typeof detail?.reason === "string" ? detail.reason : undefined))
              .filter((reason): reason is string => reason !== undefined)
          : [];
        return {
          status: response.status,
          apiStatus: typeof parsed.error.status === "string" ? parsed.error.status : undefined,
          message: typeof parsed.error.message === "string" ? parsed.error.message : undefined,
          reasons,
        };
      }
    } catch {
      // Ignore non-JSON error bodies.
    }
  }
  return { status: response.status, reasons: [] };
}

export function classifyGoogleError(error: ParsedGoogleError): Error {
  if (error.status === 401) {
    return new ProviderError({ reason: "unauthorized", status: 401 });
  }
  if (error.status === 429) {
    return new ProviderError({ reason: "rate_limited", status: 429 });
  }
  if (error.status >= 500) {
    return new ProviderError({ reason: "unavailable", status: error.status });
  }

  const message = error.message ?? "";
  const hasWorkspaceError =
    error.reasons.includes("WORKSPACE_ACCOUNT_NOT_SUPPORTED") ||
    message.includes("WORKSPACE_ACCOUNT_NOT_SUPPORTED");
  if (hasWorkspaceError) {
    return new Error(
      "Google Workspace accounts are not supported by the Gemini Notebook API. Sign in with a personal Google Account instead.",
    );
  }

  if (message.includes("Account not found for user.")) {
    return new Error(
      "No Gemini Notebook account was found for this Google user. Sign in to https://notebook.google.com once with this account, then try again.",
    );
  }

  const hasInsufficientScope =
    error.reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") ||
    error.reasons.includes("insufficient_scope") ||
    message.includes("insufficient authentication scopes");
  if (error.status === 403 && hasInsufficientScope) {
    return new ProviderError({ reason: "forbidden", status: 403 });
  }

  if (message !== "") {
    const prefix = error.apiStatus ? `${error.apiStatus} (${error.status})` : `HTTP ${error.status}`;
    return new Error(`Gemini Notebook API error (${prefix}): ${message}`);
  }

  return new ProviderError({ reason: "rejected", status: error.status });
}

export async function parseJsonResponse(response: {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}): Promise<JsonValue> {
  if (!response.ok) {
    const error = await parseGoogleError(response);
    throw classifyGoogleError(error);
  }
  const rawText = await response.text();
  if (rawText.trim() === "") {
    return {};
  }
  return JSON.parse(rawText) as JsonValue;
}

export const googleNotebookProvider = defineProvider({
  name: "Gemini Notebook",
  hosts: ["notebook.googleapis.com"],
  auth: {
    oauth: oauth2({
      discover: "https://accounts.google.com",
      scopes: ["https://www.googleapis.com/auth/notebook"],
      authorizationParams: {
        access_type: "offline",
        prompt: "consent",
      },
      request: ({ access_token }) => bearer(access_token),
      clientGuide: `
        1. Enable the **Gemini Notebook API** (\`notebook.googleapis.com\`) in [Google Cloud Console](https://console.cloud.google.com/apis/library/notebook.googleapis.com).
        2. Configure the [Google Auth Platform](https://console.cloud.google.com/auth/overview) consent screen, add the \`https://www.googleapis.com/auth/notebook\` scope, and add your personal Gmail address under **Test users** if the app is in Testing mode.
        3. Under [Clients](https://console.cloud.google.com/auth/clients), create an OAuth 2.0 Client ID with application type **Web application** and add the redirect URI shown above under **Authorized redirect URIs**.
        4. Paste the Client ID and Client Secret below, then sign in with a **personal Google Account** (Google Workspace accounts are not supported; sign in once at [Gemini Notebook](https://notebook.google.com) first).
      `,
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(`${NOTEBOOK_API_ORIGIN}/v1/notebooks?pageSize=1`, {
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
    if (response.status === 429) {
      throw new ProviderError({ reason: "rate_limited", status: 429 });
    }
    if (response.status >= 500) {
      throw new ProviderError({ reason: "unavailable", status: response.status });
    }

    if (!response.ok) {
      const error = await parseGoogleError(response);
      const message = error.message ?? "";

      if (
        error.reasons.includes("WORKSPACE_ACCOUNT_NOT_SUPPORTED") ||
        message.includes("WORKSPACE_ACCOUNT_NOT_SUPPORTED")
      ) {
        throw new Error(
          "Google Workspace accounts are not supported by the Gemini Notebook API. Connect a personal Google Account instead.",
        );
      }

      if (message.includes("Account not found for user.")) {
        throw new Error(
          "No Gemini Notebook account found for this user. Sign in to https://notebook.google.com once with this Google Account, then reconnect.",
        );
      }

      if (
        response.status === 403 &&
        (error.reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") ||
          error.reasons.includes("insufficient_scope") ||
          message.includes("insufficient authentication scopes"))
      ) {
        throw new ProviderError({ reason: "forbidden", status: 403 });
      }

      throw new ProviderError({ reason: "rejected", status: response.status });
    }

    return {};
  },
});
