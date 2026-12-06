import { fileSkill } from "apps/skills";

const SKILL_MD = `---
name: amp
description: "Operate Amp via both Amp MCP (Puck & Orbs via OAuth) and Amp External API v2 (threads, Amp-hosted project repos, workspace analytics/groups/entitlements, and Amp inference via PAT/Service Account)."
---

# Amp (Hybrid MCP + External API v2)

This unified app combines **two** Amp surfaces under one namespace (\`tools.amp.*\`):

1. **\`mcp.*\`** (OAuth account \`service\`) — Amp's hosted remote MCP server (\`https://ampcode.com/mcp\`) for **Puck** (\`mcp.puck\`) and **Orbs** (\`mcp.orbs\`).
2. **\`overview\`** — Read-only summary of your authenticated External API actor/scopes, recent threads, and accessible projects.
3. **\`threads.*\`** (PAT / Service Account \`amp\`) — \`list_workspace\`, \`list_user\`, \`create\`, \`metadata\`, \`messages_list\`, \`message_post\`, \`usage\`, \`delete_thread\`.
   - *Note:* Creating threads and posting messages requires a PAT with \`amp.api:threads:write\` (M2M OAuth2 apps cannot create threads).
4. **\`projects.*\`** — \`list_workspace\`, \`get\`, \`repo_search_commits\`, \`repo_search_content\`, \`repo_search_paths\`, \`repo_diff\`, \`repo_list_root\`, \`repo_get_contents\`.
5. **\`workspace.*\`** — \`actor\`, \`members_list\`, \`analytics_daily_usage\`, \`groups_list\`, \`group_create\`, \`group_delete\`, \`entitlements_list\`, \`entitlement_delete\`.
6. **\`inference.*\`** — \`models\`, \`complete\`, \`embeddings\`, \`decisions\`.

## Guardrails

- **Denied:** Workspace model-provider (BYOK) key management is omitted and denied by policy.
- **Gated (\`user-approval\`):** Deleting threads, groups, or entitlements, and modifying workspace groups/entitlements.
`;

export const ampExternalSkill = fileSkill([{ path: "SKILL.md", content: SKILL_MD }]);
