import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: gemini-notebook
description: Manage Google Gemini Notebooks and sources (web URLs, YouTube, plain text/Markdown, and binary file uploads) via notebook.googleapis.com/v1. Read first to see exact tools and v1 API limitations.
---

# Gemini Notebook (\`notebook.googleapis.com/v1\`)

Pure REST app authenticated with the linked personal Google Account (OAuth2 scope \`https://www.googleapis.com/auth/notebook\`). Pass \`accountId\` from \`executor search --namespace gemini-notebook\`.

## Available Tools (9 total)

- **Notebooks:**
  - \`tools["gemini-notebook"].notebooks.list\` — list accessible notebooks
  - \`tools["gemini-notebook"].notebooks.get\` — get one notebook's metadata
  - \`tools["gemini-notebook"].notebooks.create\` — create a new notebook
  - \`tools["gemini-notebook"].notebooks.update\` — rename a notebook (\`displayName\`)
- **Sources:**
  - \`tools["gemini-notebook"].sources.list\` — list sources in a notebook
  - \`tools["gemini-notebook"].sources.get\` — inspect source metadata & ingestion state (\`PROCESSING\`, \`ACTIVE\`, \`FAILED\`, \`DELETING\`)
  - \`tools["gemini-notebook"].sources.createWeb\` — add a public web page or YouTube URL
  - \`tools["gemini-notebook"].sources.createText\` — add plain text or Markdown content
  - \`tools["gemini-notebook"].sources.uploadFile\` — upload a file (PDF, Markdown, CSV, PNG, MP3, DOCX, PPTX) via raw media upload

## Copy-Paste Call Examples

\`\`\`json
// List notebooks
{"path": "tools[\\"gemini-notebook\\"].notebooks.list", "input": {"accountId": "<accountId>"}}

// Add a web URL source
{"path": "tools[\\"gemini-notebook\\"].sources.createWeb", "input": {"accountId": "<accountId>", "notebookId": "<id>", "url": "https://example.com"}}
\`\`\`

## Important Google v1 API Limitations

- **No delete endpoints** (cannot delete notebooks or sources via API).
- **No chat / query / Audio Overview / Studio endpoints** in Google's \`v1\` API — this app is strictly for managing notebooks and ingesting/inspecting sources.
- After adding a source, poll \`sources.get\` until its state reaches \`ACTIVE\` (or \`FAILED\`).
`;

export const geminiNotebookSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
