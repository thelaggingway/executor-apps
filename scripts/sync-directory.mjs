#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

const rawJson = execFileSync("executor", ["apps", "catalog"], {
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
});

const all = JSON.parse(rawJson);

// Filter out default-scaffold test publishes and blank entries.
const curated = all
  .filter((item) => {
    const name = String(item.name ?? "");
    const desc = String(item.description ?? "").trim();
    const title = String(item.title ?? "").trim();
    if (!name || name.endsWith("/executor")) return false;
    if (!desc && !title) return false;
    if (/^(test|testing|my app|hello world)\.?$/i.test(desc)) return false;
    return true;
  })
  .sort((a, b) => {
    const da = a.publishedAt ?? "";
    const db = b.publishedAt ?? "";
    return db.localeCompare(da);
  });

const CATEGORIES = [
  {
    name: "Cloud, DevOps & Infrastructure",
    match: /linode|firebase|cloud|docker|k8s|kubernetes|vercel|aws|gcp|azure|dns|server|infra|grafana|monitoring|deploy|hosting|sandbox|vm\b/i,
  },
  {
    name: "AI, ML & Data",
    match: /kaggle|hugging|model|llm|ai\b|ml\b|dataset|benchmark|higgsfield|generative|embedding|vector|mcp\b|agent/i,
  },
  {
    name: "Developer Tools & Code",
    match: /github|git|code|rust|typescript|fallow|pull request|repo|ci\/cd|debug|lint|api\b|sdk|cli\b/i,
  },
  {
    name: "Design, Media & Audio",
    match: /figma|spotify|youtube|audio|video|music|image|ui\/ux|design|media|podcast|photo/i,
  },
  {
    name: "Productivity, CRM & Communications",
    match: /calendar|zoom|slack|mail|email|crm|highlevel|invoice|billing|authorize\.net|payment|chat|dm\b|meeting|task|note|notion|curation/i,
  },
  {
    name: "Web, Browser & SEO",
    match: /browser|seo|dataforseo|scrape|crawl|search|webassembly|serp|backlink/i,
  },
];

function categorize(item) {
  const hay = `${item.name ?? ""} ${item.title ?? ""} ${item.description ?? ""}`;
  for (const cat of CATEGORIES) {
    if (cat.match.test(hay)) return cat.name;
  }
  return "Other & Community Projects";
}

function displayTitle(item) {
  if (item.title && item.title.trim()) return item.title.trim();
  const slug = String(item.name).split("/").pop() ?? item.name;
  return slug
    .split("-")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

function escapeCell(text) {
  return String(text ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

const grouped = new Map();
for (const cat of [...CATEGORIES.map((c) => c.name), "Other & Community Projects"]) {
  grouped.set(cat, []);
}
for (const item of curated) {
  grouped.get(categorize(item)).push(item);
}

const today = new Date().toISOString().slice(0, 10);
const lines = [
  "# Executor Community Apps Directory",
  "",
  `> Auto-curated index of the live [Executor Community Registry](https://executor.sh/apps) (\`executor apps catalog\`), filtering out unnamed/default-scaffold test publishes and grouping real apps by category.`,
  `>`,
  `> **Last synced:** ${today} · **Curated listings:** ${curated.length} *(filtered from ${all.length} raw registry entries)*`,
  "",
  "Refresh this directory anytime with:",
  "```bash",
  "node scripts/sync-directory.mjs",
  "```",
  "",
  "Install any community listing pinned to its commit:",
  "```bash",
  'executor apps install --package "<package-name>" --commit "<commit-sha>" --name "<Display Name>"',
  "```",
  "",
  "---",
  "",
  "## Maintained in This Repo (`apps/`)",
  "",
  "| App | Path | Category | Summary |",
  "| :--- | :--- | :--- | :--- |",
  "| **Beam Cloud** | [`apps/beam-cloud`](./apps/beam-cloud) | Cloud & Compute | Persistent VMs, Desktop GUI automation, Snapshots/Fork, Workspace MCP & REST, Gateway/Pods, Tasks v2, Hosted Inference |",
  "| **Gemini Notebook** | [`apps/gemini-notebook`](./apps/gemini-notebook) | AI & Knowledge | Google NotebookLM v1 REST client (`notebook.googleapis.com/v1`) |",
  "| **Hugging Face** | [`apps/huggingface`](./apps/huggingface) | AI & ML | Official HF remote MCP + Hub REST tools |",
  "| **InstaBox** | [`apps/instabox`](./apps/instabox) | Cloud & Compute | Hybrid MCP + 43 extended REST v1 tools + React dashboard |",
  "| **Orble API** | [`apps/orble-api`](./apps/orble-api) | Cloud & Compute | Project-scoped Orble `/v1` + Daytona + E2B REST routers |",
  "| **Tinker** | [`apps/tinker`](./apps/tinker) | AI & ML | Thinking Machines Tinker REST + OpenAI-compatible endpoints |",
  "",
  "---",
  "",
  "## Live Community Registry (`executor.sh/apps`)",
  "",
];

for (const [cat, items] of grouped.entries()) {
  if (items.length === 0) continue;
  lines.push(`### ${cat} (${items.length})`);
  lines.push("");
  lines.push("| App | Package | Updated | Description |");
  lines.push("| :--- | :--- | :--- | :--- |");
  for (const item of items) {
    const title = escapeCell(displayTitle(item));
    const pkg = String(item.name);
    const url = `https://executor.sh/apps/${pkg}`;
    const updated = item.publishedAt ? String(item.publishedAt).slice(0, 10) : "—";
    const desc = escapeCell(item.description || "*(no description)*");
    lines.push(`| **${title}** | [\`${pkg}\`](${url}) | ${updated} | ${desc} |`);
  }
  lines.push("");
}

writeFileSync(resolve(root, "DIRECTORY.md"), `${lines.join("\n")}\n`);
console.log(`Wrote DIRECTORY.md (${curated.length} curated listings from ${all.length} total).`);
