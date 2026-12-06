import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: huggingface
description: "Operate Hugging Face via both the official remote MCP server (mcp.*: search models/datasets/Spaces/papers/docs, hf_whoami, Jobs, enabled Gradio Spaces) and the Hub REST API (hub.*: repos, files/commits, branches, tags, collections, discussions/PRs, webhooks)."
---

# Hugging Face (Hybrid MCP + Hub REST)

This app combines two complementary surfaces under one Hugging Face access token:

## 1. \`mcp.*\` — Official Hugging Face Remote MCP
Best for **discovery, search, docs, papers, and Gradio Spaces**:
- \`mcp.hf_whoami\` — verify authenticated HF account and scopes.
- \`mcp.hub_repo_search\` / \`mcp.hub_repo_details\` — search and inspect models, datasets, and Spaces.
- \`mcp.paper_search\` — search ML papers on Hugging Face Daily Papers / arXiv.
- \`mcp.hf_doc_search\` / \`mcp.hf_doc_fetch\` — search and read official Hugging Face library docs (\`transformers\`, \`datasets\`, \`diffusers\`, \`peft\`, \`trl\`, etc.).
- Any Gradio Spaces or Jobs tools enabled in your HF MCP settings.

## 2. \`hub.*\` — Hugging Face Hub REST API
Best for **programmatic repo & metadata mutations**:
- \`hub.repos.*\` — create, update settings, move, and delete model/dataset/Space repos.
- \`hub.files.*\` — list files, commit text/JSON/README updates, and delete files.
- \`hub.refs.*\` — create/delete branches and tags.
- \`hub.collections.*\` — list, create, add items, and delete Hub collections.
- \`hub.discussions.*\` — list, read, create, comment on, and open/close discussions & PRs.
- \`hub.webhooks.*\` — manage Hub webhooks.

## Guardrails & Practical Tips

- **Approvals:** Destructive MCP tools (\`destructiveHint: true\`) and destructive Hub operations require \`user-approval\`.
- **Large binary uploads / multi-GB downloads:** Use \`hub.files.commit\` for READMEs, model cards, configs, and small files; for multi-GB weights or datasets, prefer the \`hf\` CLI on a cloud VM or local workstation with LFS/Xet support.
`;

export const huggingfaceSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
