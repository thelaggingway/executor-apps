#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const appsDir = resolve(import.meta.dirname, "..", "apps");
const slugs = readdirSync(appsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

let failed = 0;
const versions = new Set();

for (const slug of slugs) {
  const dir = join(appsDir, slug);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  versions.add(pkg.dependencies?.apps ?? "missing");

  if (!existsSync(join(dir, "index.ts"))) {
    console.error(`FAIL ${slug}: missing root index.ts`);
    failed++;
    continue;
  }

  console.log(`\n==> Checking ${slug} (apps@${pkg.dependencies?.apps ?? "missing"})`);
  try {
    if (!existsSync(join(dir, "node_modules"))) {
      execFileSync("npm", ["install", "--no-audit", "--no-fund"], {
        cwd: dir,
        stdio: "inherit",
      });
    }
    execFileSync("npx", ["-y", "-p", "typescript", "tsc", "--noEmit"], {
      cwd: dir,
      stdio: "inherit",
    });
    console.log(`PASS ${slug}`);
  } catch {
    console.error(`FAIL ${slug}: TypeScript typecheck failed`);
    failed++;
  }
}

if (versions.size > 1) {
  console.error(`\nFAIL: apps framework version drift detected: ${[...versions].join(", ")}`);
  failed++;
}

if (failed > 0) {
  process.exit(1);
}
console.log(`\nAll ${slugs.length} apps passed typecheck on apps@${[...versions][0]}.`);
