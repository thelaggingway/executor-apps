#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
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
  FORBIDDEN.push({ label: "extra blocked term", regex: new RegExp(escaped, "i") });
}

const findings = [];

function checkEmails(sourceLabel, text) {
  for (const match of text.matchAll(EMAIL_REGEX)) {
    const domain = match[1].toLowerCase();
    if (!ALLOWED_EMAIL_DOMAINS.has(domain)) {
      findings.push(`${sourceLabel} [non-placeholder email]`);
    }
  }
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
      continue;
    }
    yield relative(root, full).replaceAll("\\", "/");
  }
}

function check(source, text) {
  for (const rule of FORBIDDEN) {
    if (rule.regex.test(text)) findings.push(`${source} [${rule.label}]`);
  }
  checkEmails(source, text);
}

// Include untracked candidates and force-added files, never ignored local backups.
const files = existsSync(join(root, ".git"))
  ? execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean)
  : walk(root);
for (const rel of files) {
  const full = join(root, rel);
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) continue;
  check("file name", rel);
  if (stat.isSymbolicLink()) {
    check("link target", readlinkSync(full));
    continue;
  }
  if (SKIP_FILES.has(rel) || /\.(png|jpg|jpeg|gif|ico|woff2?|tgz|zip)$/i.test(rel)) continue;
  readFileSync(full, "utf8").split("\n").forEach((line, idx) => check(`${rel}:${idx + 1}`, line));
}

// Also check git commit author/committer emails when inside a git repo.
if (existsSync(join(root, ".git"))) {
  try {
    const logEmails = execFileSync("git", ["log", "--format=%H %ae %ce"], {
      cwd: root,
      encoding: "utf8",
    });
    for (const line of logEmails.split("\n")) {
      if (!line.trim()) continue;
      check(`git-log(${line.slice(0, 8)})`, line);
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
