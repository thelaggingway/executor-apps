import {
  defineApp,
  mutation,
  number,
  object,
  query,
  router,
  string,
  type JsonValue,
  type MutationContext,
  type QueryContext,
} from "apps";
import {
  NOTEBOOK_API_ORIGIN,
  googleNotebookProvider,
  parseJsonResponse,
} from "./provider.js";
import { geminiNotebookSkill } from "./skills.js";

const requirements = {
  user: {
    accounts: {
      google: googleNotebookProvider,
    },
  },
};

type QueryCtx = QueryContext<typeof requirements>;
type MutationCtx = MutationContext<typeof requirements>;
type AppCtx = QueryCtx | MutationCtx;

const NOTEBOOK_NAME_PATTERN = /^notebooks\/([^/\s?#]+)$/;
const SOURCE_NAME_PATTERN = /^notebooks\/([^/\s?#]+)\/sources\/([^/\s?#]+)$/;

function encodeNotebookResourcePath(name: string, fieldName: string): string {
  const trimmed = name.trim();
  const match = NOTEBOOK_NAME_PATTERN.exec(trimmed);
  if (!match || match[1] === "." || match[1] === "..") {
    throw new Error(`Invalid ${fieldName}: expected format "notebooks/{notebook}".`);
  }
  return `notebooks/${encodeURIComponent(match[1])}`;
}

function encodeSourceResourcePath(name: string): string {
  const trimmed = name.trim();
  const match = SOURCE_NAME_PATTERN.exec(trimmed);
  if (
    !match ||
    match[1] === "." ||
    match[1] === ".." ||
    match[2] === "." ||
    match[2] === ".."
  ) {
    throw new Error(
      'Invalid name: expected format "notebooks/{notebook}/sources/{source}".',
    );
  }
  return `notebooks/${encodeURIComponent(match[1])}/sources/${encodeURIComponent(match[2])}`;
}

function validatePageSize(pageSize: number | undefined): number | undefined {
  if (pageSize === undefined) return undefined;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new Error("pageSize must be an integer between 1 and 100.");
  }
  return pageSize;
}

function decodeBase64ToBytes(contentBase64: string): Uint8Array<ArrayBuffer> {
  const stripped = contentBase64.replace(/\s+/g, "");
  if (stripped.length === 0) {
    throw new Error("contentBase64 must not be empty.");
  }
  const normalized = stripped.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 1) {
    throw new Error("Invalid contentBase64: malformed base64 length.");
  }
  const padded = remainder === 0 ? normalized : normalized + "=".repeat(4 - remainder);

  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error("Invalid contentBase64: unable to decode base64 string.");
  }

  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function notebookJsonRequest(
  ctx: AppCtx,
  url: string,
  init: {
    readonly method: "GET" | "POST" | "PATCH";
    readonly body?: unknown;
  },
): Promise<JsonValue> {
  const headers: Record<string, string> = {
    ...ctx.user.accounts.google.headers(),
    accept: "application/json",
  };

  let serializedBody: string | undefined;
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    serializedBody = JSON.stringify(init.body);
  }

  const response = await ctx.fetch(url, {
    method: init.method,
    signal: ctx.signal,
    headers,
    ...(serializedBody !== undefined ? { body: serializedBody } : {}),
  });

  return parseJsonResponse(response);
}

const notebooksRouter = router<QueryCtx, MutationCtx>(
  {
    list: query(
      {
        description:
          "List Gemini Notebooks accessible to the signed-in Google Account.",
        input: object({
          pageSize: number({
            description: "Maximum number of notebooks to return (integer from 1 to 100).",
          }).optional(),
          pageToken: string({
            description: "Page token from a previous notebooks.list response.",
          }).optional(),
          filter: string({
            description:
              'Optional filter expression, e.g. "notebook.is_owner = true" or "notebook.is_owner = false".',
          }).optional(),
        }),
      },
      async (ctx, input) => {
        const pageSize = validatePageSize(input.pageSize);
        const params = new URLSearchParams();
        if (pageSize !== undefined) params.set("pageSize", String(pageSize));
        if (input.pageToken !== undefined && input.pageToken !== "") {
          params.set("pageToken", input.pageToken);
        }
        if (input.filter !== undefined && input.filter !== "") {
          params.set("filter", input.filter);
        }
        const qs = params.toString();
        const url = `${NOTEBOOK_API_ORIGIN}/v1/notebooks${qs ? `?${qs}` : ""}`;
        return notebookJsonRequest(ctx, url, { method: "GET" });
      },
    ),

    get: query(
      {
        description: "Get metadata for a single Gemini Notebook.",
        input: object({
          name: string({
            minLength: 1,
            description: 'Notebook resource name in format "notebooks/{notebook}".',
          }),
        }),
      },
      async (ctx, input) => {
        const resourcePath = encodeNotebookResourcePath(input.name, "name");
        return notebookJsonRequest(ctx, `${NOTEBOOK_API_ORIGIN}/v1/${resourcePath}`, {
          method: "GET",
        });
      },
    ),

    create: mutation(
      {
        description: "Create a new Gemini Notebook.",
        input: object({
          displayName: string({
            minLength: 1,
            description: "Display name for the new notebook.",
          }),
        }),
      },
      async (ctx, input) => {
        return notebookJsonRequest(ctx, `${NOTEBOOK_API_ORIGIN}/v1/notebooks`, {
          method: "POST",
          body: { displayName: input.displayName },
        });
      },
    ),

    update: mutation(
      {
        description: "Rename an existing Gemini Notebook (updates displayName).",
        input: object({
          name: string({
            minLength: 1,
            description: 'Notebook resource name in format "notebooks/{notebook}".',
          }),
          displayName: string({
            minLength: 1,
            description: "New display name for the notebook.",
          }),
        }),
      },
      async (ctx, input) => {
        const resourcePath = encodeNotebookResourcePath(input.name, "name");
        const url = `${NOTEBOOK_API_ORIGIN}/v1/${resourcePath}?updateMask=displayName`;
        return notebookJsonRequest(ctx, url, {
          method: "PATCH",
          body: { displayName: input.displayName },
        });
      },
    ),
  },
  {
    title: "Notebooks",
    description: "List, inspect, create, and rename Gemini Notebooks.",
  },
);

const sourcesRouter = router<QueryCtx, MutationCtx>(
  {
    list: query(
      {
        description: "List sources in a Gemini Notebook.",
        input: object({
          parent: string({
            minLength: 1,
            description: 'Parent notebook resource name in format "notebooks/{notebook}".',
          }),
          pageSize: number({
            description: "Maximum number of sources to return (integer from 1 to 100).",
          }).optional(),
          pageToken: string({
            description: "Page token from a previous sources.list response.",
          }).optional(),
        }),
      },
      async (ctx, input) => {
        const parentPath = encodeNotebookResourcePath(input.parent, "parent");
        const pageSize = validatePageSize(input.pageSize);
        const params = new URLSearchParams();
        if (pageSize !== undefined) params.set("pageSize", String(pageSize));
        if (input.pageToken !== undefined && input.pageToken !== "") {
          params.set("pageToken", input.pageToken);
        }
        const qs = params.toString();
        const url = `${NOTEBOOK_API_ORIGIN}/v1/${parentPath}/sources${qs ? `?${qs}` : ""}`;
        return notebookJsonRequest(ctx, url, { method: "GET" });
      },
    ),

    get: query(
      {
        description:
          "Get metadata and ingestion state (PROCESSING, ACTIVE, FAILED, DELETING) for a notebook source.",
        input: object({
          name: string({
            minLength: 1,
            description:
              'Source resource name in format "notebooks/{notebook}/sources/{source}".',
          }),
        }),
      },
      async (ctx, input) => {
        const resourcePath = encodeSourceResourcePath(input.name);
        return notebookJsonRequest(ctx, `${NOTEBOOK_API_ORIGIN}/v1/${resourcePath}`, {
          method: "GET",
        });
      },
    ),

    createWeb: mutation(
      {
        description:
          "Add a public web page or YouTube URL as a source in a Gemini Notebook.",
        input: object({
          parent: string({
            minLength: 1,
            description: 'Parent notebook resource name in format "notebooks/{notebook}".',
          }),
          url: string({
            minLength: 1,
            description: "Public web page or YouTube URL to add as a source.",
          }),
          displayName: string({
            minLength: 1,
            description: "Optional display name for the source.",
          }).optional(),
        }),
      },
      async (ctx, input) => {
        const parentPath = encodeNotebookResourcePath(input.parent, "parent");
        const body: Record<string, unknown> = {
          webContent: { url: input.url },
        };
        if (input.displayName !== undefined) {
          body.displayName = input.displayName;
        }
        return notebookJsonRequest(
          ctx,
          `${NOTEBOOK_API_ORIGIN}/v1/${parentPath}/sources`,
          {
            method: "POST",
            body,
          },
        );
      },
    ),

    createText: mutation(
      {
        description: "Add plain text or Markdown content as a source in a Gemini Notebook.",
        input: object({
          parent: string({
            minLength: 1,
            description: 'Parent notebook resource name in format "notebooks/{notebook}".',
          }),
          content: string({
            minLength: 1,
            description: "Text or Markdown content to add as a source.",
          }),
          displayName: string({
            minLength: 1,
            description: "Optional display name for the source.",
          }).optional(),
          mimeType: string({
            description: 'Optional MIME type: "text/plain" or "text/markdown".',
          }).optional(),
        }),
      },
      async (ctx, input) => {
        if (
          input.mimeType !== undefined &&
          input.mimeType !== "text/plain" &&
          input.mimeType !== "text/markdown"
        ) {
          throw new Error(
            'Invalid mimeType: expected "text/plain" or "text/markdown".',
          );
        }

        const parentPath = encodeNotebookResourcePath(input.parent, "parent");
        const body: Record<string, unknown> = {
          textContent: { content: input.content },
        };
        if (input.displayName !== undefined) {
          body.displayName = input.displayName;
        }
        if (input.mimeType !== undefined) {
          body.mimeType = input.mimeType;
        }

        return notebookJsonRequest(
          ctx,
          `${NOTEBOOK_API_ORIGIN}/v1/${parentPath}/sources`,
          {
            method: "POST",
            body,
          },
        );
      },
    ),

    uploadFile: mutation(
      {
        description:
          "Upload a binary or text file (e.g. PDF, Markdown, CSV, PNG, MP3, DOCX, PPTX) to a Gemini Notebook via media upload.",
        input: object({
          parent: string({
            minLength: 1,
            description: 'Parent notebook resource name in format "notebooks/{notebook}".',
          }),
          mimeType: string({
            minLength: 1,
            description:
              'File MIME type (e.g. "application/pdf", "text/markdown", "text/csv", "image/png", "audio/mpeg", "application/vnd.openxmlformats-officedocument.wordprocessingml.document").',
          }),
          contentBase64: string({
            minLength: 1,
            description: "Base64-encoded file bytes.",
          }),
          displayName: string({
            minLength: 1,
            description: "Optional display name for the uploaded source.",
          }).optional(),
        }),
      },
      async (ctx, input) => {
        const parentPath = encodeNotebookResourcePath(input.parent, "parent");
        const bytes = decodeBase64ToBytes(input.contentBase64);

        const params = new URLSearchParams({ uploadType: "media" });
        if (input.displayName !== undefined) {
          params.set("source.displayName", input.displayName);
        }

        const url = `${NOTEBOOK_API_ORIGIN}/upload/v1/${parentPath}/sources:upload?${params.toString()}`;
        const response = await ctx.fetch(url, {
          method: "POST",
          signal: ctx.signal,
          headers: {
            ...ctx.user.accounts.google.headers(),
            accept: "application/json",
            "content-type": input.mimeType,
          },
          body: bytes,
        });

        return parseJsonResponse(response);
      },
    ),
  },
  {
    title: "Sources",
    description:
      "List, inspect, add web or text sources, and upload files to Gemini Notebooks.",
  },
);

export default defineApp(requirements, async () => ({
  skills: [await geminiNotebookSkill],
  tools: router(
    {
      notebooks: notebooksRouter,
      sources: sourcesRouter,
    },
    {
      title: "Gemini Notebook",
      description:
        "Manage Gemini Notebooks and their sources (web URLs, text, and uploaded files) via the Gemini Notebook REST API.",
    },
  ),
}));
