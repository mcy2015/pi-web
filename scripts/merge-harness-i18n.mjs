#!/usr/bin/env node
// Merges the fork's UI copy fragments into the built-in locale packages.
//
// The three UI tasks of a wave work in parallel, so they must not all edit
// lib/i18n/messages/{en,zh-CN,zh-TW,ko,ru,ar,fr}.ts. Each writes its strings to a fragment
// shaped { "<key>": { "en", "zh-CN", "zh-TW" } }, and this script (run by the main
// session at integration) inserts the missing keys at the top of each package's
// message object. Existing keys are left alone, so re-running is safe. `--check`
// only reports what is missing (exit 1).
//
// Two fragment directories, each with the prefix its keys must carry: the harness
// layer's lib/harness/i18n-<module>.json (keys `harness.*`), and the fork's other
// features' lib/i18n/fragments/<feature>.json, whose prefix is the file name in
// camelCase followed by a dot (mcp-form.json → `mcpForm.*`), so a new feature
// is a new file and no edit here.
//
// Package shapes (upstream v0.21.0, #1902): en.ts names its object
// (`export const enMessages = {`, the keys are `MessageKey`'s and a missing
// key fails tsc); the other locales inline it after `messages: {`. A fragment
// may carry a "ko", "ru", "ar" or "fr" string; without one that package gets the English
// text (the type needs every key), so translate it there by hand.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Where fragments live, which of a directory's files are fragments, and the prefix every key in a file must start with (by the file's base name). */
const fragmentSources = [
  { dir: join(root, "lib", "harness"), filePattern: /^i18n-.*\.json$/, prefix: () => "harness." },
  { dir: join(root, "lib", "i18n", "fragments"), filePattern: /^[^.].*\.json$/, prefix: (file) => `${file.replace(/\.json$/, "").replace(/-([a-z0-9])/g, (_, char) => char.toUpperCase())}.` },
];
const packages = {
  en: join(root, "lib", "i18n", "messages", "en.ts"),
  "zh-CN": join(root, "lib", "i18n", "messages", "zh-CN.ts"),
  "zh-TW": join(root, "lib", "i18n", "messages", "zh-TW.ts"),
  ko: join(root, "lib", "i18n", "messages", "ko.ts"),
  ru: join(root, "lib", "i18n", "messages", "ru.ts"),
  ar: join(root, "lib", "i18n", "messages", "ar.ts"),
  fr: join(root, "lib", "i18n", "messages", "fr.ts"),
};
/** The line after which a package's keys start, by package shape. */
const anchors = [
  /^  messages: \{\n/m,            // a locale that inlines its messages
  /^export const enMessages = \{\n/m, // the English pack: its keys are MessageKey
];
/** A fragment must give these; any other package falls back to English. */
const required = ["en", "zh-CN", "zh-TW"];
const check = process.argv.includes("--check");

/** Every fragment, as its file name relative to the repo root and the prefix its keys must carry. */
const fragments = fragmentSources
  .flatMap(({ dir, filePattern, prefix }) => readdirSync(dir)
    .filter((name) => filePattern.test(name))
    .sort()
    .map((name) => ({ file: join(dir, name), name: join(dir, name).slice(root.length + 1), prefix: prefix(name) })));
if (fragments.length === 0) {
  console.error("no fragments found: lib/harness/i18n-*.json or lib/i18n/fragments/*.json");
  process.exit(check ? 1 : 0);
}

const keys = new Map(); // key -> { en, zh-CN, zh-TW }
for (const { file, name, prefix } of fragments) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(data)) {
    if (!key.startsWith(prefix)) throw new Error(`${name}: key "${key}" must start with "${prefix}"`);
    for (const locale of required) {
      if (typeof value?.[locale] !== "string" || value[locale].length === 0) {
        throw new Error(`${name}: key "${key}" lacks a "${locale}" string`);
      }
    }
    if (typeof value.ko !== "string" || value.ko.length === 0) {
      value.ko = value.en; // Korean gets the English text until it is translated in ko.ts
    }
    if (typeof value.ru !== "string" || value.ru.length === 0) {
      value.ru = value.en; // Russian likewise, until it is translated in ru.ts
    }
    if (typeof value.ar !== "string" || value.ar.length === 0) {
      value.ar = value.en; // Arabic likewise (upstream #2201's locale), until it is translated in ar.ts
    }
    if (typeof value.fr !== "string" || value.fr.length === 0) {
      value.fr = value.en; // French likewise (upstream's newer locale), until it is translated in fr.ts
    }
    if (keys.has(key)) throw new Error(`${name}: duplicate key "${key}"`);
    keys.set(key, value);
  }
}

let missing = 0;
for (const [locale, file] of Object.entries(packages)) {
  const source = readFileSync(file, "utf8");
  const existing = new Set(
    [...source.matchAll(/^ +"([^"]+)":/gm)].map((match) => match[1]),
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
  const anchor = anchors.map((pattern) => source.match(pattern)).find(Boolean);
  if (!anchor || anchor.index === undefined) throw new Error(`${file}: neither a "  messages: {" line nor "export const enMessages = {"`);
  // A key's indentation is the package's own: two spaces in enMessages, four in an inlined object.
  const indent = anchor[0].startsWith("export") ? "  " : "    ";
  const lines = additions.map((key) => `${indent}${JSON.stringify(key)}: ${JSON.stringify(keys.get(key)[locale])},`);
  const at = anchor.index + anchor[0].length;
  const next = `${source.slice(0, at)}${lines.join("\n")}\n${source.slice(at)}`;
  writeFileSync(file, next);
  console.log(`${locale}: added ${additions.length} keys`);
}

if (check) {
  process.exit(missing === 0 ? 0 : 1);
}
