#!/usr/bin/env node
// Merges the harness layer's UI copy into the built-in locale packages.
//
// The three UI tasks of a wave work in parallel, so they must not all edit
// lib/i18n/messages/{en,zh-CN,zh-TW}.ts. Each writes its strings to a fragment
// lib/harness/i18n-<module>.json shaped { "<key>": { "en", "zh-CN", "zh-TW" } },
// and this script (run by the main session at integration) inserts the missing
// keys after the `messages: {` line of each package. Existing keys are left
// alone, so re-running is safe. `--check` only reports what is missing (exit 1).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fragmentsDir = join(root, "lib", "harness");
const packages = {
  en: join(root, "lib", "i18n", "messages", "en.ts"),
  "zh-CN": join(root, "lib", "i18n", "messages", "zh-CN.ts"),
  "zh-TW": join(root, "lib", "i18n", "messages", "zh-TW.ts"),
};
const check = process.argv.includes("--check");

const fragments = readdirSync(fragmentsDir)
  .filter((name) => /^i18n-.*\.json$/.test(name))
  .sort();
if (fragments.length === 0) {
  console.error("no lib/harness/i18n-*.json fragments found");
  process.exit(check ? 1 : 0);
}

const keys = new Map(); // key -> { en, zh-CN, zh-TW }
for (const name of fragments) {
  const data = JSON.parse(readFileSync(join(fragmentsDir, name), "utf8"));
  for (const [key, value] of Object.entries(data)) {
    if (!/^harness\./.test(key)) throw new Error(`${name}: key "${key}" must start with "harness."`);
    for (const locale of Object.keys(packages)) {
      if (typeof value?.[locale] !== "string" || value[locale].length === 0) {
        throw new Error(`${name}: key "${key}" lacks a "${locale}" string`);
      }
    }
    if (keys.has(key)) throw new Error(`${name}: duplicate key "${key}"`);
    keys.set(key, value);
  }
}

let missing = 0;
for (const [locale, file] of Object.entries(packages)) {
  const source = readFileSync(file, "utf8");
  const existing = new Set(
    [...source.matchAll(/^ {4}"([^"]+)":/gm)].map((match) => match[1]),
  );
  const additions = [...keys.keys()].filter((key) => !existing.has(key)).sort();
  missing += additions.length;
  if (additions.length === 0) {
    console.log(`${locale}: nothing to add (${keys.size} fragment keys all present)`);
    continue;
  }
  if (check) {
    console.log(`${locale}: ${additions.length} missing: ${additions.join(", ")}`);
    continue;
  }
  const lines = additions.map((key) => `    ${JSON.stringify(key)}: ${JSON.stringify(keys.get(key)[locale])},`);
  const anchor = source.match(/^  messages: \{\n/m);
  if (!anchor || anchor.index === undefined) throw new Error(`${file}: no "  messages: {" line`);
  const at = anchor.index + anchor[0].length;
  const next = `${source.slice(0, at)}${lines.join("\n")}\n${source.slice(at)}`;
  writeFileSync(file, next);
  console.log(`${locale}: added ${additions.length} keys`);
}

if (check) {
  process.exit(missing === 0 ? 0 : 1);
}
