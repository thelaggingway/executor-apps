# Zero-Key CLI Toolbox Pattern (Orble / Beam / InstaBox)

Instead of maintaining a dozen separate API-key Executor apps for every CLI tool (GitHub, Hugging Face, search/scrape CLIs, GPU clouds, etc.), you can consolidate them onto a **single auto-suspending Linux VM** and expose that VM through one cloud-box Executor app (`orble-api`, `beam-cloud`, or `instabox`).

The key security property: **raw API keys never live inside the VM**. The VM only sees safe placeholder values, and the cloud provider's outbound HTTPS proxy swaps in the real credentials strictly on approved destination hosts.

---

## How It Works

1. **Provision one persistent, auto-suspending VM** (e.g., `toolbox` in project `my-tools`):
   * **Orble (`orble-api`):** Boxes auto-suspend after ~1 minute idle ($0 compute while suspended) and wake seamlessly on `v1.exec`.
   * **Beam (`beam-cloud`):** Create a VM with `idle_timeout: 300`, `idle_action: "pause"`, `auto_resume: true` so RAM and processes stay intact while paused.
   * **InstaBox (`instabox`):** Configure `autoSuspendAfterSeconds` via `rest.machines.patch`.
2. **Bind host-scoped intercepted / brokered secrets:**
   * **Orble Pro Secrets:** Add secrets with `--intercept` scoped to specific HTTPS hosts (e.g., `GH_TOKEN` → `api.github.com`, `TAVILY_API_KEY` → `api.tavily.com`). The guest sees placeholders (`orbph_...`).
   * **Beam Brokered Secrets:** Create secrets via `mcp.create_secret` with `hosts: ["api.openai.com"]` and bind them in `vm.create` (`secrets: ["OPENAI_API_KEY"]`).
3. **Install your CLIs once inside the VM** (`gh`, `hf`, search CLIs, etc.) and take a snapshot so you can restore or fork the toolbox cleanly.
4. **Call any CLI through one `exec` tool:**
   ```json
   // Example on Orble
   {
     "path": "tools[\"orble-api\"].v1.exec",
     "input": {
       "accountId": "<accountId>",
       "input": {
         "box": "toolbox",
         "project": "my-tools",
         "command": "gh repo list --limit 10"
       }
     }
   }
   ```
   ```json
   // Example on Beam Cloud
   {
     "path": "tools[\"beam-cloud\"].vm.exec",
     "input": {
       "accountId": "<accountId>",
       "input": {
         "vm": "toolbox",
         "command": "gh repo list --limit 10"
       }
     }
   }
   ```

---

## Benefits

* **Zero raw secrets in guest memory or disk** — even if a command prints `env`, only placeholders appear.
* **Host-pinned exfiltration protection** — a placeholder for `api.github.com` is never swapped on any other domain.
* **Lower maintenance** — upgrade CLIs inside one VM instead of rebuilding N separate Executor apps.
* **Optional private skill** — in your own private Executor app or org guide, write a short `SKILL.md` listing the exact CLIs installed on your toolbox VM so agents know which flags to run.
