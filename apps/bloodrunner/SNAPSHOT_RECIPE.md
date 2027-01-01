# Bloodrunner Snapshot Recipe (`bloodrunnerv3`)

InstaBox snapshots are private to the account that created them, so you cannot share a snapshot ID directly across accounts. This document — paired with [`snapshot/build-snapshot.sh`](./snapshot/build-snapshot.sh) and [`runner/blood-plan-runner.mjs`](./runner/blood-plan-runner.mjs) — lets anyone recreate an identical, zero-secret **`bloodrunnerv3`** snapshot in ~3 minutes and avoid the pitfalls discovered while building and stress-testing it.

---

## 1. Quickstart (One Command)

Prerequisites:
- [InstaBox CLI](https://instabox.sh) authenticated to an account with `machines:*` and `images:write` (your normal signed-in session works).
- Clone this repo and run from the repository root (or inside `apps/bloodrunner/`):

```bash
chmod +x ./apps/bloodrunner/snapshot/build-snapshot.sh
./apps/bloodrunner/snapshot/build-snapshot.sh
```

By default this builds and saves **`bloodrunnerv3`** (`2 vCPU / 4 GiB`, `minimal` template, zero secrets), verifies every binary and runs a `html2doc` smoke test inside the builder VM, then deletes the builder VM automatically (even on failure).

Environment overrides if you want a custom name, CLI wrapper, or version pin:

```bash
SNAPSHOT_NAME=bloodrunnerv3 \
INSTABOX_BIN=instabox \
BLOOD_BROWSER_VERSION=v0.1.14 \
BLOODWRIGHT_COMMIT=v0.7.1 \
VCPUS=2 MEM_MIB=4096 \
./apps/bloodrunner/snapshot/build-snapshot.sh
```

Then mint a **scoped runtime key** (deliberately omitting `images:write` and `images:delete`) and connect it to the Bloodrunner Executor app:

```bash
instabox keys create --name bloodrunner-runtime \
  --scope machines:read machines:write machines:delete images:read
```

---

## 2. What's Inside the Snapshot

| Component | Location in VM | Pinned Version / Purpose |
| --- | --- | --- |
| Base image | InstaBox `minimal` template (`2 vCPU / 4 GiB`) | Lightweight Debian/Ubuntu root (`sizeLocked: true` on save) |
| **Blood Browser** | `/usr/local/bin/blood-browser` | `v0.1.14` (SHA-256 verified from official release) — ultra-low-RAM primary engine, HTTP API, CLI, `html2doc` (~3–5 ms/doc) |
| **Bloodwright (Node + CLI)** | `/opt/blood-runner/src/bloodwright` + `/usr/local/bin/bloodwright` | `raihankhan-rk/bloodwright` pinned at `v0.7.1` — `bloodwright-core/compat` Playwright drop-in + warm pool daemon + ARIA `--interactive --diff` CLI |
| **Bloodwright (Python venv)** | `/opt/blood-runner/venv` | `bloodwright[playwright]` for `tools.bloodrunner.runScript` (`runtime: "python"`) |
| **Playwright Chromium** | `/opt/blood-runner/pw-browsers` → `/usr/local/bin/chromium` & `/usr/local/bin/google-chrome` | Pixel-accurate frontend QA (`qa`, `plan`) and automatic SPA/anti-bot fallback |
| **Poppler PDF tools** | `/usr/bin/pdftotext`, `/usr/bin/pdfinfo` | Automatic full-text extraction & scanned-PDF detection for `application/pdf` URLs |
| **Unified Plan Runner** | `/opt/blood-runner/runner/blood-plan-runner.mjs` → `/usr/local/bin/blood-plan-runner` | `v2.1.0` (copied directly from [`runner/blood-plan-runner.mjs`](./runner/blood-plan-runner.mjs)) |
| **Shell Environment** | `/etc/profile.d/blood-runner.sh` | Sets `PLAYWRIGHT_BROWSERS_PATH`, `NODE_PATH`, and `PATH` for non-interactive shells |

---

## 3. Manual Step-by-Step Build (Reference)

If you prefer to build or customize the snapshot interactively instead of running [`snapshot/build-snapshot.sh`](./snapshot/build-snapshot.sh):

1. **Boot a clean, zero-secret builder VM** (never include Vault or org secrets):
   ```bash
   instabox create --name bloodrunner-builder \
     --template minimal --vcpus 2 --mem-mib 4096 \
     --no-vault --secrets none --delete-after 30m
   ```
2. **Install system packages + `blood-browser` `v0.1.14`:**
   - Install `curl`, `git`, `ca-certificates`, `python3`, `python3-venv`, `poppler-utils`, `gzip`.
   - Download `blood-browser-linux-x64.gz` (or `arm64`) + `SHA256SUMS` from `context-dot-dev/blood-browser` releases, verify checksum, unpack to `/usr/local/bin/blood-browser` (`chmod 0755`).
3. **Install `bloodwright` (Node + Python) at `v0.7.1`:**
   - Clone `https://github.com/raihankhan-rk/bloodwright.git` into `/opt/blood-runner/src/bloodwright` and checkout `v0.7.1`.
   - Install Node deps in `/opt/blood-runner/src/bloodwright/packages/bloodwright` and symlink `/usr/local/bin/bloodwright` to `cli.js`.
   - Create `/opt/blood-runner/venv`, install `/opt/blood-runner/src/bloodwright/python` with `[playwright]` extras.
4. **Install Playwright Chromium + system libraries into `/opt/blood-runner/pw-browsers`:**
   - Run `PLAYWRIGHT_BROWSERS_PATH=/opt/blood-runner/pw-browsers /opt/blood-runner/venv/bin/playwright install chromium --with-deps`.
   - Symlink the installed `chrome` binary to `/usr/local/bin/chromium` and `/usr/local/bin/google-chrome`.
5. **Install `blood-plan-runner` (`v2.1.0`) + `/etc/profile.d/blood-runner.sh`:**
   - Copy [`runner/blood-plan-runner.mjs`](./runner/blood-plan-runner.mjs) to `/opt/blood-runner/runner/blood-plan-runner.mjs` (`chmod 0755`), create `package.json` with `"type": "module"`, `"bloodwright-core": "file:/opt/blood-runner/src/bloodwright/packages/bloodwright"`, and `"playwright": "^1.66.1"`, run `npm install --omit=dev`, and symlink `/usr/local/bin/blood-plan-runner`.
   - Write `/etc/profile.d/blood-runner.sh`:
     ```sh
     export PLAYWRIGHT_BROWSERS_PATH=/opt/blood-runner/pw-browsers
     export NODE_PATH=/opt/blood-runner/src/bloodwright/packages/bloodwright/node_modules:/opt/blood-runner/src/bloodwright/packages
     export PATH=/opt/blood-runner/venv/bin:/usr/local/bin:$PATH
     ```
6. **Verify, clean `/tmp`, save, and delete the builder VM:**
   ```bash
   instabox snapshot save bloodrunner-builder --name bloodrunnerv3 \
     --description "Bloodrunner v2.1.0: blood-browser v0.1.14 + bloodwright v0.7.1 + Chromium + poppler pdftotext + blood-plan-runner v2.1.0"
   instabox rm --yes bloodrunner-builder
   ```

---

## 4. Smoke-Testing a Fresh Snapshot

Boot a throwaway test VM from your new snapshot and run a quick 4-way check (HTML, PDF, Chromium QA, `html2doc`):

```bash
instabox create --name br-smoke --snapshot bloodrunnerv3 \
  --no-vault --secrets none --delete-after 10m

# 1. Batch HTML + tables
instabox exec br-smoke -- bash -lc 'blood-plan-runner batch <<JSON
{"urls":["https://example.com"],"mainOnly":"auto","tables":true,"maxChars":2000}
JSON'

# 2. Synthetic HTML -> PDF rendering (~3-5 ms/doc)
instabox exec br-smoke -- bash -lc 'blood-plan-runner html2doc <<JSON
{"format":"pdf","outDir":"/tmp/smoke-pdf","items":[{"name":"hello","html":"<h1>Bloodrunner OK</h1>"}]}
JSON'

# 3. Tear down
instabox rm --yes br-smoke
```

You should see `"qualityState": "verified"` on `batch`, a non-empty PDF in `/tmp/smoke-pdf/000_hello.pdf`, and `0` leftover VMs after `rm`.

---

## 5. Pitfalls & Lessons Learned (Read Before Customizing)

Every one of these came from real failures caught during live multi-site stress tests:

1. **Never build a snapshot with secrets attached.**
   InstaBox snapshots capture the entire root and `/data` disks. Always pass `--no-vault --secrets none` when creating both builder VMs and runtime VMs. Never pass personal session cookies, API tokens, or Tailscale keys into `blood-browser`.
2. **`blood-browser` `/v1/render` nests its payload under `data.data.*`.**
   Markdown, text, and screenshots come back under `response.data.data.{markdown,text,screenshot}`, while `/v1/links` sits under `response.data`. If you call `blood-browser`'s HTTP API directly in custom scripts, do not expect top-level `markdown`/`text` fields.
3. **`main_only: true` silently strips up to 98% of JS-heavy pricing/cookie-banner pages.**
   Readability extraction can mistake a cookie modal or header shell for the main article and drop the actual pricing grid. Keep `mainOnly: "auto"` (or `"false"` for authoritative compliance/pricing sweeps); `blood-plan-runner` v2 automatically retries full-page extraction when `<500` chars or a cookie stub is detected.
4. **HTTP `200` / `403` does not mean you got real content.**
   Cloudflare `"Just a moment"` interstitials, CAPTCHAs, and YouTube/bot walls frequently return `200` or `403` with non-empty HTML. Always gate downstream automation edits strictly on `qualityState === "verified"` (and check `truncated` / `mustContain` anchors) — never let an unattended PR bot edit data from `challenge`, `sparse`, `soft404`, or `error` outputs.
5. **Direct legal/pricing PDFs break HTML-only scrapers.**
   Many vendors serve Terms of Service or rate sheets directly as `application/pdf` (even at extensionless URLs like `/terms-of-service`). Baking `poppler-utils` (`pdftotext` + `pdfinfo`) into the snapshot lets `blood-plan-runner` detect PDFs by `Content-Type` / magic bytes, extract full text in ~300 ms, and flag image-only scanned PDFs cleanly instead of hashing raw `%PDF-1.4` binary noise.
6. **Giant legal documents need search-before-truncation.**
   A 60,000-character Terms of Service truncated at `maxChars: 4000` hides training/retention clauses buried at byte offset 45,000. Use `extractHeadings: true` + `searchPatterns: [...]` so full-text search runs **before** truncation, then fetch exact sections via `chunkOffset` and verify `contentHash` matches.
7. **Match the browser engine to the job.**
   - Use **`blood-browser` (`renderer: "auto"`)** for fast parallel text/table extraction, link audits, and `html2doc` PDF/PNG generation (tens of MB of RAM, milliseconds per doc).
   - Use **Chromium (`engine: "chromium"`)** for pixel-accurate CSS layout QA, dark/light responsive checks, and SPAs/anti-bot pages that fail under Blood.
8. **Scope the runtime API key and keep snapshot hygiene tight.**
   - Give the Executor app only `machines:read machines:write machines:delete images:read` — never `images:write` or `images:delete`.
   - On InstaBox's REST API, machine deletion requires the `X-Confirm-Delete: <machineId>` header and async operations expose `state` (not just `status`). `instabox-client.ts` already handles both.
   - Delete intermediate builder snapshots once a new golden version is verified; each snapshot counts toward storage footprint, and `sizeLocked: true` keeps every boot predictably pinned to `2 vCPU / 4 GiB`.
9. **Small/cheap automation models need bounded defaults.**
   Unattended agents (e.g. DeepSeek Flash / Mistral) can overflow context if fed 100 full pages at once. For large sweeps (50–200 URLs), use a two-stage flow: a cheap `jobs.start` sweep with `searchPatterns` + small `maxChars`, followed by a deep `batch` read only on changed or flagged URLs.

---

## 6. Upgrading the Snapshot Later (`bloodrunnerv3` → `bloodrunnerv4`)

You do **not** need to rebuild from scratch just to bump `blood-plan-runner.mjs` or a package:

1. Boot a zero-secret VM from the current snapshot:
   ```bash
   instabox create --name br-upgrade --snapshot bloodrunnerv3 \
     --no-vault --secrets none --delete-after 30m
   ```
2. Apply your change (e.g., upload updated `runner/blood-plan-runner.mjs` or bump `blood-browser`), run the smoke tests in §4, and clear `/tmp`.
3. Save as a new versioned snapshot (`instabox snapshot save br-upgrade --name bloodrunnerv4`) and delete `br-upgrade`.
4. Update the `snapshot` field in your Bloodrunner Executor account to `bloodrunnerv4`, verify `tools.bloodrunner.overview` reports `ready`, then delete the superseded `bloodrunnerv3` snapshot from your dashboard.

---

## 7. Optional Alternative: Sharing via OCI / GHCR

If you want teammates to skip the 3-minute build script completely, InstaBox also supports importing a public `linux/amd64` container image directly into a snapshot:

```bash
instabox snapshot import ghcr.io/<your-org>/bloodrunner:v2 --name bloodrunnerv2
```

For most teams, [`snapshot/build-snapshot.sh`](./snapshot/build-snapshot.sh) is simpler because it needs no container registry and always stays pinned to the exact [`runner/blood-plan-runner.mjs`](./runner/blood-plan-runner.mjs) in this repo.
