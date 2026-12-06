import { accountRouter, defineApp, router, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { createHubRouter } from "./hub.js";
import { huggingface, url } from "./provider.js";
import { huggingfaceSkill } from "./skills.js";

const icons = [
  {
    src:
      "data:image/svg+xml;base64," +
      btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#FFD21E"/><circle cx="24" cy="26" r="4" fill="#1F2937"/><circle cx="40" cy="26" r="4" fill="#1F2937"/><path d="M22 38c3 5 17 5 20 0" fill="none" stroke="#1F2937" stroke-width="4" stroke-linecap="round"/><path d="M12 42c0-4 3-7 7-7M52 42c0-4-3-7-7-7" fill="none" stroke="#1F2937" stroke-width="4" stroke-linecap="round"/></svg>',
      ),
    mimeType: "image/svg+xml",
  },
] as const;

const requirements = {
  user: { accounts: { huggingface: huggingface.many() } },
  icons,
} as const;

/** Confirmed read-only tools on the official Hugging Face MCP server. */
const kinds = {
  hf_whoami: "query",
  hub_repo_search: "query",
  hub_repo_details: "query",
  hf_doc_search: "query",
  hf_doc_fetch: "query",
  paper_search: "query",
} as const;

export default defineApp(requirements, async ({ user, cache, signal }) => {
  const accounts = user?.accounts.huggingface ?? [];
  return {
    skills: [await huggingfaceSkill],
    tools: router(
      {
        mcp: router(
          await accountRouter(
            accounts,
            async (account) =>
              withApprovals(
                await mcpRouter(
                  {
                    url,
                    account,
                    headers: account.headers(),
                    cache,
                    signal,
                  },
                  kinds,
                ),
                (tool) => (toolAnnotations(tool)?.destructiveHint === true ? always() : undefined),
              ),
            { signal },
          ),
          {
            title: "Hugging Face (MCP)",
            description:
              "Official Hugging Face remote MCP server: models, datasets, Spaces, papers, docs, Jobs, and any Gradio Spaces enabled in https://huggingface.co/settings/mcp.",
          },
        ),
        hub: router(
          await accountRouter(accounts, (account) => createHubRouter(account), { signal }),
          {
            title: "Hugging Face Hub (REST)",
            description:
              "Full read/write Hugging Face Hub REST API: create/update/move/delete repos, commit/upload/delete files, branches, tags, collections, discussions/PRs, and webhooks.",
          },
        ),
      },
      {
        title: "Hugging Face",
        description:
          "Hugging Face MCP (discovery, Hub search, enabled Spaces/Docs/Jobs) + Hub REST API (repo creation, file commits/uploads, branches, tags, collections, discussions, webhooks).",
        icons,
      },
    ),
  };
});
