#!/usr/bin/env node
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const version = process.argv[2]?.trim();
if (!version) {
  console.error("Usage: node scripts/bump-framework.mjs <apps-version>");
  console.error("Example: node scripts/bump-framework.mjs 0.0.1-beta.151");
  process.exit(1);
}

const appsDir = resolve(import.meta.dirname, "..", "apps");
const slugs = readdirSync(appsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

for (const slug of slugs) {
  const pkgPath = join(appsDir, slug, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const prev = pkg.dependencies?.apps ?? "(unset)";
  pkg.dependencies = pkg.dependencies ?? {};
  pkg.dependencies.apps = version;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`${slug}: apps ${prev} -> ${version}`);
}
