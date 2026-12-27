# Bloodrunner (Executor App)

Self-contained Executor app that exposes a golden **InstaBox** snapshot (`bloodrunnerv2`) as a zero-secret, self-deleting headless browser appliance for AI agents and scheduled automations.

Every ephemeral VM combines:
- **[Blood Browser](https://github.com/context-dot-dev/blood-browser)** — ultra-low-memory native headless browser (CLI, HTTP API, CDP/WebDriver/BiDi, MCP)
- **[Bloodwright](https://github.com/raihankhan-rk/bloodwright)** — CDP-agnostic Playwright drop-in (Node + Python) and token-efficient ARIA `--interactive --diff` session CLI/daemon
- **Headless Chromium fallback** — Playwright Chrome for Testing symlinked to `/usr/local/bin/chromium` for pixel-accurate frontend design QA and automatic SPA/anti-bot fallback
- **Poppler `pdftotext` & `pdfinfo`** — automatic full-text extraction + scanned-PDF detection whenever a URL serves `application/pdf`
- **Version-controlled [`runner/blood-plan-runner.mjs`](./runner/blood-plan-runner.mjs) (`v2.0.0`)** — unified JSON stdin runner for `batch`, `qa`, `plan`, and `html2doc`

---

## Security & Isolation Model

- **Zero secrets inside guest VMs:** Every VM boots with `vault: false`, `secrets: []`, `envSecrets: []`, and a hard `deleteAfterSeconds` backstop (auto-raised above `timeoutSeconds + 180`).
- **Scoped Blast Radius:** Every Bloodrunner VM is tagged `metadata.app = "bloodrunner"`. All `exec`, file, and `delete` operations structurally refuse any machine missing that tag.
- **Network & Path Containment:** Public tools (`batch`, `qa`, `plan`, `jobs.start`) reject non-HTTP(S) protocols, loopback, RFC1918 private IPs, link-local metadata IPs, and `.ts.net` tailnet hosts. File uploads/downloads are restricted to `/tmp/` (and `/insta_volume/` for reads) with traversal checks.
- **Scoped InstaBox API Key:** Mint a dedicated key with **only** machine ops + snapshot read (never `images:write` or `images:delete`):
  ```bash
  instabox keys create --name bloodrunner \
    --scope machines:read machines:write machines:delete images:read
  ```

---

## Tools, Workflow & Bundled Skills

| Surface | Tools | Purpose |
| --- | --- | --- |
| **Discovery** | `capabilities`, `overview` | Contract version/limits, snapshot readiness, active Bloodrunner VMs |
| **One-Shot Ephemeral** | `batch`, `qa`, `plan`, `html2doc`, `runScript` | Create VM → run workload → pull inline artifacts / sync `/insta_volume` → delete VM |
| **Durable Jobs** | `jobs.start`, `jobs.status`, `jobs.list`, `jobs.cancel` | Async Executor workflow (`runJob`) for 40–150 URL sweeps with strict completion + teardown reporting |
| **Interactive Sessions** | `session.start`, `session.bloodwright`, `session.exec`, `session.writeFile`, `session.readFile`, `session.close` | Multi-turn exploratory browsing (`bloodwright snapshot --interactive --diff`) or isolated loopback preview testing |
| **Housekeeping** | `cleanup` | Sweep stale `metadata.app="bloodrunner"` VMs (supports `dryRun`) |

### Bundled Agent Skills (Built for Small/Cheap Automation Models)
1. **`bloodrunner`** — Main router, mandatory discovery preamble, conservative small-model defaults, `references/recipes.md`, and `references/scheduled-pr-gate.md`
2. **`bloodrunner-policy`** — Terms of Service, Privacy Policies, DPAs, giant PDFs (`extractHeadings`, `searchPatterns`, `chunkOffset`)
3. **`bloodrunner-pricing`** — Rate cards, HTML pricing tables, interactive multi-tab calculators
4. **`bloodrunner-catalog`** — Curated directories, JS-aware link audits, soft-404/redirect classification, primary research
5. **`bloodrunner-qa`** — Public frontend design QA, responsive dark/light checks, outside-in deployment verification
6. **`bloodrunner-preview`** — Private frontend testing via sanitized fixtures on VM loopback (`127.0.0.1`)
7. **`bloodrunner-documents`** — Bulk HTML → PDF / PNG rendering (~3–5 ms/doc) with `/insta_volume` sync

---

## Build the Golden Snapshot (`bloodrunnerv2`)

InstaBox snapshots are private per account, so recreate the zero-secret golden snapshot in your own InstaBox account before deploying:

```bash
./apps/bloodrunner/snapshot/build-snapshot.sh
```

See **[`SNAPSHOT_RECIPE.md`](./SNAPSHOT_RECIPE.md)** for the full pinned stack, manual step-by-step instructions, smoke tests, upgrade flow, and pitfalls/lessons learned.

---

## Deploy to Executor

```bash
executor apps create --name "Bloodrunner" --files ./apps/bloodrunner
# Subsequent updates:
executor apps deploy --app <app-id> --files ./apps/bloodrunner
```

Connect your scoped InstaBox API key in the Executor app's Accounts tab (`snapshot`: `bloodrunnerv2`).
