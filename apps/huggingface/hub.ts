import {
  ProviderError,
  array,
  boolean,
  json,
  jsonSchema,
  mutation,
  number,
  object,
  query,
  router,
  string,
  type JsonValue,
  type Schema,
} from "apps";
import { always } from "apps/operations/approval";

const HUB_ORIGIN = "https://huggingface.co";

export interface HubAccount {
  headers(): Record<string, string>;
}

interface RequestContext {
  fetch: typeof fetch;
  signal: AbortSignal;
}

type RepoType = "model" | "dataset" | "space";

function repoTypeSegment(repoType: RepoType): "models" | "datasets" | "spaces" {
  switch (repoType) {
    case "dataset":
      return "datasets";
    case "space":
      return "spaces";
    default:
      return "models";
  }
}

function encodeRepoId(repoId: string): string {
  const parts = repoId
    .split("/")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length !== 2) {
    throw new Error(
      `Invalid repoId "${repoId}". Expected "namespace/repo" (for example "org/my-model").`,
    );
  }
  return `${encodeURIComponent(parts[0]!)}/${encodeURIComponent(parts[1]!)}`;
}

async function parseHubResponse(response: Response): Promise<JsonValue> {
  if (response.status === 401) {
    throw new ProviderError({ reason: "unauthorized", status: 401 });
  }
  if (response.status === 429) {
    throw new ProviderError({ reason: "rate_limited", status: 429 });
  }
  if (response.status >= 500) {
    throw new ProviderError({ reason: "unavailable", status: response.status });
  }

  const text = await response.text().catch(() => "");
  let parsed: unknown = undefined;
  if (text.trim() !== "") {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    const message =
      parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : typeof parsed === "string" && parsed.trim() !== ""
          ? parsed.trim().slice(0, 400)
          : `HTTP ${response.status}`;
    throw new Error(`Hugging Face API error (${response.status}): ${message}`);
  }

  if (parsed === undefined) {
    return { ok: true, status: response.status };
  }
  return parsed as JsonValue;
}

async function hubJson(
  ctx: RequestContext,
  account: HubAccount,
  method: string,
  path: string,
  body?: unknown,
): Promise<JsonValue> {
  const headers: Record<string, string> = {
    ...account.headers(),
    accept: "application/json",
  };
  let serialized: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    serialized = JSON.stringify(body);
  }
  const response = await ctx.fetch(`${HUB_ORIGIN}${path}`, {
    method,
    signal: ctx.signal,
    headers,
    body: serialized,
  });
  return parseHubResponse(response);
}

function stringEnum<const T extends readonly [string, ...string[]]>(
  values: T,
  description?: string,
): Schema<T[number]> {
  return jsonSchema({
    type: "string",
    enum: [...values],
    ...(description ? { description } : {}),
  }) as unknown as Schema<T[number]>;
}

const RepoTypeSchema = stringEnum(["model", "dataset", "space"], "Repository type");

const FileCommitEntry = object({
  path: string({ description: "Destination path in the repository, e.g. README.md or src/app.py", minLength: 1 }),
  content: string({ description: "File content (UTF-8 text by default, or base64 when encoding is 'base64')" }),
  encoding: stringEnum(["utf-8", "base64"]).default("utf-8"),
});

export function createHubRouter(account: HubAccount) {
  return router(
    {
      repos: router({
        create: mutation(
          {
            description:
              "Create a new Hugging Face repository (model, dataset, or Space) under your user account or an organization.",
            input: object({
              name: string({ description: "Repository name (without namespace), e.g. my-new-model", minLength: 1 }),
              type: RepoTypeSchema.default("model"),
              organization: string({ description: "Optional organization namespace; omit to create under your user account" }).optional(),
              private: boolean({ description: "Whether the repository should be private" }).default(false),
              sdk: stringEnum(["gradio", "streamlit", "docker", "static"]).optional(),
              hardware: string({ description: "Optional Space hardware tier, e.g. cpu-basic" }).optional(),
              license: string({ description: "Optional SPDX license identifier, e.g. apache-2.0 or mit" }).optional(),
              region: stringEnum(["us", "eu"]).optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = {
              name: input.name,
              type: input.type,
              private: input.private,
            };
            if (input.organization !== undefined) payload.organization = input.organization;
            if (input.sdk !== undefined) payload.sdk = input.sdk;
            if (input.hardware !== undefined) payload.hardware = input.hardware;
            if (input.license !== undefined) payload.license = input.license;
            if (input.region !== undefined) payload.region = input.region;
            return hubJson(ctx, account, "POST", "/api/repos/create", payload);
          },
        ),

        updateSettings: mutation(
          {
            description:
              "Update repository settings such as visibility (private/public), gated mode, or discussions.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              private: boolean().optional(),
              gated: stringEnum(["auto", "manual", "false"]).optional(),
              discussionsDisabled: boolean().optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = {};
            if (input.private !== undefined) payload.private = input.private;
            if (input.gated !== undefined) payload.gated = input.gated === "false" ? false : input.gated;
            if (input.discussionsDisabled !== undefined) {
              payload.discussionsDisabled = input.discussionsDisabled;
            }
            return hubJson(
              ctx,
              account,
              "PUT",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/settings`,
              payload,
            );
          },
        ),

        move: mutation(
          {
            description: "Rename or move a repository to a new namespace/name.",
            input: object({
              fromRepo: string({ description: "Current repo ID ('namespace/repo')", minLength: 3 }),
              toRepo: string({ description: "New repo ID ('namespace/repo')", minLength: 3 }),
              type: RepoTypeSchema.default("model"),
            }),
          },
          async (ctx, input) =>
            hubJson(ctx, account, "POST", "/api/repos/move", {
              fromRepo: input.fromRepo,
              toRepo: input.toRepo,
              type: input.type,
            }),
        ),

        delete: mutation(
          {
            description: "Permanently delete a Hugging Face repository. Requires approval.",
            approval: always(),
            input: object({
              name: string({ description: "Repository name (without namespace)", minLength: 1 }),
              type: RepoTypeSchema.default("model"),
              organization: string({ description: "Optional organization namespace; omit for your personal account" }).optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = {
              name: input.name,
              type: input.type,
            };
            if (input.organization !== undefined) payload.organization = input.organization;
            return hubJson(ctx, account, "DELETE", "/api/repos/delete", payload);
          },
        ),

        listFiles: query(
          {
            description: "List files and folders at a path in a repository revision.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              revision: string({ description: "Branch, tag, or commit SHA" }).default("main"),
              path: string({ description: "Optional subdirectory path inside the repo" }).default(""),
              recursive: boolean().default(false),
            }),
          },
          async (ctx, input) => {
            const cleanPath = input.path.replace(/^\/+|\/+$/g, "");
            const suffix = cleanPath ? `/${cleanPath.split("/").map(encodeURIComponent).join("/")}` : "";
            const qs = input.recursive ? "?recursive=true" : "";
            return hubJson(
              ctx,
              account,
              "GET",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/tree/${encodeURIComponent(input.revision)}${suffix}${qs}`,
            );
          },
        ),

        createBranch: mutation(
          {
            description: "Create a branch in a repository.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              branch: string({ description: "New branch name", minLength: 1 }),
              startingPoint: string({ description: "Optional source branch/tag/SHA" }).optional(),
              emptyBranch: boolean().optional(),
              overwrite: boolean().optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = {};
            if (input.startingPoint !== undefined) payload.startingPoint = input.startingPoint;
            if (input.emptyBranch !== undefined) payload.emptyBranch = input.emptyBranch;
            if (input.overwrite !== undefined) payload.overwrite = input.overwrite;
            return hubJson(
              ctx,
              account,
              "POST",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/branch/${encodeURIComponent(input.branch)}`,
              payload,
            );
          },
        ),

        deleteBranch: mutation(
          {
            description: "Delete a branch in a repository. Requires approval.",
            approval: always(),
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              branch: string({ description: "Branch name to delete", minLength: 1 }),
            }),
          },
          async (ctx, input) =>
            hubJson(
              ctx,
              account,
              "DELETE",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/branch/${encodeURIComponent(input.branch)}`,
            ),
        ),

        createTag: mutation(
          {
            description: "Create a Git tag on a repository revision.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              revision: string({ description: "Target branch or commit SHA" }).default("main"),
              tag: string({ description: "Tag name, e.g. v1.0.0", minLength: 1 }),
              message: string({ description: "Optional tag message" }).optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = { tag: input.tag };
            if (input.message !== undefined) payload.message = input.message;
            return hubJson(
              ctx,
              account,
              "POST",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/tag/${encodeURIComponent(input.revision)}`,
              payload,
            );
          },
        ),

        deleteTag: mutation(
          {
            description: "Delete a Git tag from a repository. Requires approval.",
            approval: always(),
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              tag: string({ description: "Tag name to delete", minLength: 1 }),
            }),
          },
          async (ctx, input) =>
            hubJson(
              ctx,
              account,
              "DELETE",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/tag/${encodeURIComponent(input.tag)}`,
            ),
        ),
      }),

      files: router({
        commit: mutation(
          {
            description:
              "Create a commit in a Hugging Face repo to upload/update one or more files (UTF-8 text or base64) and/or delete files or folders. Can push directly to a branch or open a pull request.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              revision: string({ description: "Target branch (default: main)" }).default("main"),
              summary: string({ description: "Commit message summary", minLength: 1 }),
              description: string({ description: "Optional extended commit description" }).optional(),
              parentCommit: string({ description: "Optional 40-char parent commit SHA for optimistic locking" }).optional(),
              createPr: boolean({ description: "Open a Pull Request instead of pushing directly" }).default(false),
              files: array(FileCommitEntry).default([]),
              deleteFiles: array(string({ minLength: 1 })).default([]),
              deleteFolders: array(string({ minLength: 1 })).default([]),
            }),
          },
          async (ctx, input) => {
            if (
              input.files.length === 0 &&
              input.deleteFiles.length === 0 &&
              input.deleteFolders.length === 0
            ) {
              throw new Error(
                "Provide at least one entry in files, deleteFiles, or deleteFolders.",
              );
            }

            const headerValue: Record<string, unknown> = { summary: input.summary };
            if (input.description !== undefined) headerValue.description = input.description;
            if (input.parentCommit !== undefined) headerValue.parentCommit = input.parentCommit;

            const lines: string[] = [
              JSON.stringify({ key: "header", value: headerValue }),
              ...input.files.map((file) =>
                JSON.stringify({
                  key: "file",
                  value: {
                    path: file.path.replace(/^\/+/, ""),
                    content: file.content,
                    encoding: file.encoding,
                  },
                }),
              ),
              ...input.deleteFiles.map((path) =>
                JSON.stringify({
                  key: "deletedFile",
                  value: { path: path.replace(/^\/+/, "") },
                }),
              ),
              ...input.deleteFolders.map((path) =>
                JSON.stringify({
                  key: "deletedFolder",
                  value: { path: path.replace(/^\/+/, "") },
                }),
              ),
            ];

            const qs = input.createPr ? "?create_pr=1" : "";
            const response = await ctx.fetch(
              `${HUB_ORIGIN}/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/commit/${encodeURIComponent(input.revision)}${qs}`,
              {
                method: "POST",
                signal: ctx.signal,
                headers: {
                  ...account.headers(),
                  "content-type": "application/x-ndjson",
                  accept: "application/json",
                },
                body: lines.join("\n") + "\n",
              },
            );
            return parseHubResponse(response);
          },
        ),
      }),

      collections: router({
        list: query(
          {
            description: "List collections owned by a user/org or matching a search query.",
            input: object({
              owner: string({ description: "Filter by owner username or org" }).optional(),
              q: string({ description: "Optional search query" }).optional(),
              limit: number({ description: "Max items to return" }).optional(),
            }),
          },
          async (ctx, input) => {
            const params = new URLSearchParams();
            if (input.owner) params.set("owner", input.owner);
            if (input.q) params.set("q", input.q);
            if (input.limit !== undefined) params.set("limit", String(input.limit));
            const qs = params.toString();
            return hubJson(ctx, account, "GET", `/api/collections${qs ? `?${qs}` : ""}`);
          },
        ),

        create: mutation(
          {
            description: "Create a new Hugging Face collection.",
            input: object({
              title: string({ minLength: 1 }),
              namespace: string({ description: "Your username or organization name", minLength: 1 }),
              description: string().optional(),
              private: boolean().default(false),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = {
              title: input.title,
              namespace: input.namespace,
              private: input.private,
            };
            if (input.description !== undefined) payload.description = input.description;
            return hubJson(ctx, account, "POST", "/api/collections", payload);
          },
        ),

        addItem: mutation(
          {
            description: "Add a model, dataset, Space, or paper to a collection.",
            input: object({
              namespace: string({ minLength: 1 }),
              slug: string({ description: "Collection slug (including its ID suffix)", minLength: 1 }),
              itemId: string({ description: "Repo ID (e.g. 'org/model') or arXiv paper ID", minLength: 1 }),
              itemType: stringEnum(["model", "dataset", "space", "paper", "collection"]),
              note: string({ description: "Optional note on the item" }).optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = {
              item: { id: input.itemId, type: input.itemType },
            };
            if (input.note !== undefined) payload.note = input.note;
            return hubJson(
              ctx,
              account,
              "POST",
              `/api/collections/${encodeURIComponent(input.namespace)}/${encodeURIComponent(input.slug)}/items`,
              payload,
            );
          },
        ),

        delete: mutation(
          {
            description: "Delete a collection. Requires approval.",
            approval: always(),
            input: object({
              namespace: string({ minLength: 1 }),
              slug: string({ description: "Collection slug (including its ID suffix)", minLength: 1 }),
            }),
          },
          async (ctx, input) =>
            hubJson(
              ctx,
              account,
              "DELETE",
              `/api/collections/${encodeURIComponent(input.namespace)}/${encodeURIComponent(input.slug)}`,
            ),
        ),
      }),

      discussions: router({
        list: query(
          {
            description: "List discussions and pull requests on a repository.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              status: stringEnum(["all", "open", "closed"]).default("all"),
              type: stringEnum(["all", "discussion", "pull_request"]).default("all"),
            }),
          },
          async (ctx, input) => {
            const params = new URLSearchParams({
              status: input.status,
              type: input.type,
            });
            return hubJson(
              ctx,
              account,
              "GET",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/discussions?${params.toString()}`,
            );
          },
        ),

        get: query(
          {
            description: "Get a single discussion or pull request with its events and comments.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              num: number({ description: "Discussion / PR number" }),
            }),
          },
          async (ctx, input) =>
            hubJson(
              ctx,
              account,
              "GET",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/discussions/${input.num}`,
            ),
        ),

        create: mutation(
          {
            description: "Open a new discussion or pull request on a repository.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              title: string({ minLength: 1 }),
              description: string({ minLength: 1 }),
              pullRequest: boolean().default(false),
            }),
          },
          async (ctx, input) =>
            hubJson(
              ctx,
              account,
              "POST",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/discussions`,
              {
                title: input.title,
                description: input.description,
                pullRequest: input.pullRequest,
              },
            ),
        ),

        comment: mutation(
          {
            description: "Post a comment on a discussion or pull request.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              num: number({ description: "Discussion / PR number" }),
              comment: string({ minLength: 1 }),
            }),
          },
          async (ctx, input) =>
            hubJson(
              ctx,
              account,
              "POST",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/discussions/${input.num}/comment`,
              { comment: input.comment },
            ),
        ),

        changeStatus: mutation(
          {
            description: "Open or close a discussion or pull request.",
            input: object({
              repoId: string({ description: "Repository ID in 'namespace/repo' format", minLength: 3 }),
              repoType: RepoTypeSchema.default("model"),
              num: number({ description: "Discussion / PR number" }),
              status: stringEnum(["open", "closed"]),
              comment: string().optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = { status: input.status };
            if (input.comment !== undefined) payload.comment = input.comment;
            return hubJson(
              ctx,
              account,
              "POST",
              `/api/${repoTypeSegment(input.repoType)}/${encodeRepoId(input.repoId)}/discussions/${input.num}/status`,
              payload,
            );
          },
        ),
      }),

      webhooks: router({
        list: query(
          {
            description: "List your Hugging Face webhooks.",
            input: object({}),
          },
          async (ctx) => hubJson(ctx, account, "GET", "/api/settings/webhooks"),
        ),

        create: mutation(
          {
            description: "Create a Hugging Face webhook.",
            input: object({
              url: string({ description: "HTTPS destination URL for webhook POST events", minLength: 1 }),
              watched: array(
                object({
                  type: stringEnum(["user", "org", "model", "dataset", "space"]),
                  name: string({ minLength: 1 }),
                }),
              ),
              domains: array(stringEnum(["repo", "discussion"])).default(["repo", "discussion"]),
              secret: string({ description: "Optional shared secret sent in X-Webhook-Secret" }).optional(),
            }),
          },
          async (ctx, input) => {
            const payload: Record<string, unknown> = {
              url: input.url,
              watched: input.watched,
              domains: input.domains,
            };
            if (input.secret !== undefined) payload.secret = input.secret;
            return hubJson(ctx, account, "POST", "/api/settings/webhooks", payload);
          },
        ),

        delete: mutation(
          {
            description: "Delete a Hugging Face webhook. Requires approval.",
            approval: always(),
            input: object({
              webhookId: string({ minLength: 1 }),
            }),
          },
          async (ctx, input) =>
            hubJson(
              ctx,
              account,
              "DELETE",
              `/api/settings/webhooks/${encodeURIComponent(input.webhookId)}`,
            ),
        ),
      }),

      request: mutation(
        {
          description:
            "Escape hatch: call any Hugging Face Hub API path under https://huggingface.co/api/... with your linked token.",
          input: object({
            method: stringEnum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
            path: string({ description: "API path starting with /api/, e.g. /api/whoami-v2", minLength: 5 }),
            body: json().optional(),
          }),
        },
        async (ctx, input) => {
          if (!input.path.startsWith("/api/")) {
            throw new Error(`Path must start with "/api/". Got: ${input.path}`);
          }
          return hubJson(ctx, account, input.method, input.path, input.body);
        },
      ),
    },
    {
      title: "Hugging Face Hub (REST)",
      description:
        "Full read/write Hugging Face Hub REST API: create/update/move/delete repos, commit/upload/delete files, branches & tags, collections, discussions/PRs, and webhooks.",
    },
  );
}
