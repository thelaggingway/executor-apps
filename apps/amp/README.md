# Amp — Executor App

A unified hybrid Executor app for [Amp](https://ampcode.com) combining both **Amp MCP** (`mcp.puck`, `mcp.orbs` over OAuth2) and **Amp External API v2** (`overview`, `threads.*`, `projects.*`, `workspace.*`, `inference.*` over Personal Access Token or Service Account token).

With both surfaces wired into one app, any Executor-connected agent can talk to Puck and active Orbs while also programmatically spinning up new Amp threads, posting follow-up messages into existing threads, searching and diffing Amp-hosted project repositories, inspecting workspace daily usage/entitlements, and calling Amp's `/api/v2/inference` endpoints. Model-provider (BYOK) key management is denied upfront, and destructive deletes or admin group/entitlement writes are gated behind interactive `user-approval`.

### Deploy

```bash
executor apps create --name "Amp" --files ./apps/amp
```

Link your **Amp** OAuth account (for MCP) and/or **Amp External API** PAT (`amp.api:threads:write`, host-pinned to `ampcode.com` / `*.ampcode.app`) in Executor, then load the bundled `amp` skill.
