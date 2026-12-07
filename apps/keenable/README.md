# Keenable — Executor App

A hybrid Executor app for Keenable combining an `overview` summary, authenticated remote MCP tools (`mcp.*`), and the full REST v1 API (`rest.*`) behind a single Keenable API key (`keen_...`).

Agents get live semantic web search, batch clean-markdown page fetching, **Time Machine** point-in-time historical web search/fetch/versions, standing **Monitors** (CRUD, trigger, runs, results, versions, webhook deliveries), and org billing/usage. Reads, searches, fetches, and single monitor creates/updates/triggers are auto-approved, while deleting monitors, bulk mutations, and destructive MCP tools require `user-approval`.

### Deploy

```bash
executor apps create --name "Keenable" --files ./apps/keenable
```

Link your Keenable API key in Executor and load the bundled `keenable` skill.
