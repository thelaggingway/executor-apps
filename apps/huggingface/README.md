# Hugging Face — Executor App

A hybrid Executor app for [Hugging Face](https://huggingface.co) combining the official Hugging Face remote MCP server (`mcp.*`) with the Hub REST API (`hub.*`) under a single Hugging Face Access Token.

Agents can use `mcp.*` for semantic discovery across models, datasets, Spaces, papers, documentation, Jobs, and enabled Gradio Spaces, while dropping down to `hub.*` for full programmatic Hub operations — creating and managing repos, reading/committing files, branches, tags, collections, discussions/PRs, and webhooks.

### Deploy

```bash
executor apps create --name "Hugging Face" --files ./apps/huggingface
```

Link your Hugging Face Access Token in Executor and load the bundled `huggingface` skill.
