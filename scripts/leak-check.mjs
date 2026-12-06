#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

const SKIP_DIRS = new Set([".git", "node_modules", "dist"]);
const SKIP_FILES = new Set(["scripts/leak-check.mjs"]);

const ALLOWED_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "users.noreply.github.com",
]);

/**
 * Generic leak & hygiene checks safe to ship in a public repository.
 * To also block private org/host/project names locally or in CI without
 * committing them, pass LEAK_CHECK_EXTRA_TERMS="term1,term2,...".
 */
const FORBIDDEN = [
  { label: "live Executor resource ID", regex: /\b(acc|app|dpl|prv|code|bld)_[0-9a-z-]{6,}\b/i },
  {
    label: "real secret or API token",
    regex:
      /\b(sk-ant-[a-zA-Z0-9_-]{16,}|sk-proj-[a-zA-Z0-9_-]{16,}|sk-[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|gh[pous]_[a-zA-Z0-9]{20,}|hf_[a-zA-Z0-9]{20,}|orble_[a-zA-Z0-9]{16,}|ibk_[a-zA-Z0-9]{16,}|ntn_[a-zA-Z0-9]{20,}|tml-[a-zA-Z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[abp]-[a-zA-Z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/,
  },
  { label: "private key block", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    label: "local filesystem home path",
    regex:
      /(\/home\/(?!agent\b|ubuntu\b|user\b|runner\b)[a-zA-Z0-9._-]+|\/Users\/(?!runner\b|user\b)[a-zA-Z0-9._-]+)/,
  },
];

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;

const extraTerms = (process.env.LEAK_CHECK_EXTRA_TERMS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

for (const term of extraTerms) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  FORBIDDEN.push({ label: `extra blocked term (${term})`, regex: new RegExp(`\\b${escaped}\\b`, "i") });
}

const findings = [];

function checkEmails(sourceLabel, text) {
  for (const match of text.matchAll(EMAIL_REGEX)) {
    const domain = match[1].toLowerCase();
    if (!ALLOWED_EMAIL_DOMAINS.has(domain)) {
      findings.push(`${sourceLabel} [non-placeholder email] ${match[0]}`);
    }
  }
}

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    const rel = relative(root, full).replaceAll("\\", "/");
    if (SKIP_FILES.has(rel)) continue;
    if (/\.(png|jpg|jpeg|gif|ico|woff2?|tgz|zip)$/i.test(entry.name)) continue;

    const lines = readFileSync(full, "utf8").split("\n");
    lines.forEach((line, idx) => {
      for (const rule of FORBIDDEN) {
        if (rule.regex.test(line)) {
          findings.push(`${rel}:${idx + 1} [${rule.label}] ${line.trim()}`);
        }
      }
      checkEmails(`${rel}:${idx + 1}`, line);
    });
  }
}

walk(root);

// Also check git commit author/committer emails when inside a git repo.
if (existsSync(join(root, ".git"))) {
  try {
    const logEmails = execFileSync("git", ["log", "--format=%H %ae %ce"], {
      cwd: root,
      encoding: "utf8",
    });
    for (const line of logEmails.split("\n")) {
      if (!line.trim()) continue;
      checkEmails(`git-log(${line.slice(0, 8)})`, line);
      for (const rule of FORBIDDEN) {
        if (rule.regex.test(line)) {
          findings.push(`git-log(${line.slice(0, 8)}) [${rule.label}] ${line.trim()}`);
        }
      }
    }
  } catch {
    // Repo may have no commits yet.
  }
}

if (findings.length > 0) {
  console.error("Leak check FAILED:\n");
  for (const f of findings) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `Leak check PASSED (0 findings; ${FORBIDDEN.length} rules + email/git-log check${extraTerms.length ? `, including ${extraTerms.length} extra terms` : ""}).`,
);
