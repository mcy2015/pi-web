import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { isMcpFormWriteError, replaceMcpServerEntry, restoreMcpServerEntry } = await jiti.import("./mcp-form-write.ts");
const { mcpEntryConfigKey } = await jiti.import("./mcp-config-key.ts");
const { readMcpServerEntry } = await jiti.import("./mcp-config-read.ts");
const { loadPiSdkInternals } = await jiti.import("./pi-sdk-internals.ts");
const { heldEditedCount, holdEditedEntry, takeEditedEntry } = await jiti.import("./mcp-form-undo.ts");

const internals = await loadPiSdkInternals();
assert.equal(internals.ok, true, internals.reason);

const api = { url: "https://api.example.com/mcp", headers: { Authorization: "Bearer old" } };
const docs = { url: "https://docs.example.com/mcp" };
const lint = { command: "npx", args: ["-y", "lint-mcp"] };
const document = { mcpServers: { docs, api, lint } };
const text = (value) => `${JSON.stringify(value, null, 2)}\n`;

async function fixture(t) {
  // Real paths, so the paths reported compare equal on macOS, whose temp folder is a link.
  const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-mcp-form-write-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "mcp.json");
  await writeFile(path, text(document));
  const target = { scope: "global", agentDir: root };
  const keyOf = (name) => {
    const read = readMcpServerEntry({ agentDir: root, scope: "global", name });
    assert.equal(read.ok, true, read.error);
    return mcpEntryConfigKey(read.value, internals.validateMcpServerConfig(name, read.value));
  };
  return { root, path, target, keyOf, read: async () => readFile(path, "utf8") };
}

const build = (patch) => (current) => ({ ...current, ...patch });

test("an entry is replaced in place: its position, the other entries and the file's shape stay", async (t) => {
  const { target, path, keyOf, read } = await fixture(t);
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "api", build: build({ description: "edited" }), internals });
  assert.equal(outcome.written, true);
  assert.equal(outcome.path, path);
  assert.deepEqual(outcome.value.previous, { name: "api", entry: api, index: 1 }, "the entry as it was, and where it stood");
  assert.deepEqual(outcome.value.entry, { ...api, description: "edited" });
  const after = JSON.parse(await read());
  assert.deepEqual(Object.keys(after.mcpServers), ["docs", "api", "lint"], "the same order");
  assert.deepEqual(after.mcpServers.api, { ...api, description: "edited" });
  assert.deepEqual([after.mcpServers.docs, after.mcpServers.lint], [docs, lint]);
  assert.equal(await read(), text({ mcpServers: { docs, api: { ...api, description: "edited" }, lint } }), "the SDK editor's bytes");
});

test("a replacement that comes to the same JSON changes nothing and leaves the file alone", async (t) => {
  const { target, keyOf, read } = await fixture(t);
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "api", build: build({}), internals });
  assert.equal(outcome.written, false);
  assert.deepEqual(outcome.value.previous, { name: "api", entry: api, index: 1 });
  assert.deepEqual(outcome.value.entry, api);
  assert.equal(await read(), text(document));
});

test("an entry that no longer hashes to the expected key is refused as changed, the file untouched", async (t) => {
  const { target, path, keyOf, read } = await fixture(t);
  // The file changed under the reader: someone edited the entry after the page loaded it.
  const stale = keyOf("api");
  await replaceMcpServerEntry(target, "api", { expectedKey: stale, newName: "api", build: build({ description: "meanwhile" }), internals });
  const refused = await replaceMcpServerEntry(target, "api", { expectedKey: stale, newName: "api", build: build({ description: "late" }), internals }).catch((error) => error);
  assert.ok(isMcpFormWriteError(refused), `a McpFormWriteError, got ${refused}`);
  assert.equal(refused.reason, "entry-changed");
  assert.equal(refused.path, path);
  assert.equal(refused.serverName, "api");
  assert.match(refused.message, /MCP server "api" changed/);
  assert.equal((JSON.parse(await read())).mcpServers.api.description, "meanwhile");
  assert.equal(isMcpFormWriteError(new Error("not it")), false);
});

test("an entry that is not an object cannot hash to the key of one: changed, not a crash", async (t) => {
  const { target, path, keyOf } = await fixture(t);
  const stale = keyOf("api");
  await writeFile(path, text({ mcpServers: { docs, api: "a string now", lint } }));
  const refused = await replaceMcpServerEntry(target, "api", { expectedKey: stale, newName: "api", build: build({}), internals }).catch((error) => error);
  assert.equal(isMcpFormWriteError(refused) && refused.reason, "entry-changed");
});

test("an entry the file no longer defines is server-missing", async (t) => {
  const { target, path, keyOf } = await fixture(t);
  const stale = keyOf("api");
  await writeFile(path, text({ mcpServers: { docs, lint } }));
  const refused = await replaceMcpServerEntry(target, "api", { expectedKey: stale, newName: "api", build: build({}), internals }).catch((error) => error);
  assert.equal(isMcpFormWriteError(refused) && refused.reason, "server-missing");
  assert.equal(refused.serverName, "api");
  assert.match(refused.message, /does not define MCP server "api"/);
});

test("a rename is refused when the new name is taken, and otherwise removes and inserts in one write at the same index", async (t) => {
  const { target, keyOf, read } = await fixture(t);
  const refused = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "docs", build: build({}), internals }).catch((error) => error);
  assert.equal(isMcpFormWriteError(refused) && refused.reason, "name-taken");
  assert.equal(refused.serverName, "docs");
  assert.equal(await read(), text(document), "nothing was written");

  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "remote", build: build({ description: "renamed" }), internals });
  assert.equal(outcome.written, true);
  assert.equal(outcome.value.previous.name, "api");
  assert.equal(outcome.value.previous.index, 1);
  const after = JSON.parse(await read());
  assert.deepEqual(Object.keys(after.mcpServers), ["docs", "remote", "lint"], "the new key where the old one stood");
  assert.deepEqual(after.mcpServers.remote, { ...api, description: "renamed" });
  assert.equal("api" in after.mcpServers, false);
});

test("a rename whose replacement is JSON-identical changes only the key", async (t) => {
  const { target, keyOf, read } = await fixture(t);
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "remote", build: (current) => ({ ...current }), internals });
  assert.equal(outcome.written, true, "the key changed, so the file did");
  assert.deepEqual(Object.keys(JSON.parse(await read()).mcpServers), ["docs", "remote", "lint"]);
});

test("restore: the entry an edit replaced goes back where it stood, byte for byte when nothing else changed", async (t) => {
  const { target, keyOf, read } = await fixture(t);
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "api", build: build({ description: "edited", headers: { Authorization: "Bearer new" } }), internals });
  const { token } = holdEditedEntry({ scope: "global", name: "api", path: outcome.path, entry: outcome.value.previous.entry, index: outcome.value.previous.index, newName: "api" }, { ttlMs: 60_000 });
  const held = takeEditedEntry(token);
  assert.ok(held);
  const restored = await restoreMcpServerEntry(target, held, internals);
  assert.equal(restored.written, true);
  assert.equal(restored.value, undefined);
  assert.equal(await read(), text(document), "the original bytes");
});

test("restore of a rename removes the new key and puts the entry back under its old name at its old index", async (t) => {
  const { target, keyOf, read } = await fixture(t);
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "remote", build: build({ description: "renamed" }), internals });
  const { token } = holdEditedEntry({ scope: "global", name: "api", path: outcome.path, entry: outcome.value.previous.entry, index: outcome.value.previous.index, newName: "remote" });
  const held = takeEditedEntry(token);
  assert.equal(held.newName, "remote");
  await restoreMcpServerEntry(target, held, internals);
  assert.equal(await read(), text(document), "the original bytes, the old key at its old index");
  // The new name, written by the edit, is gone.
  assert.equal("remote" in JSON.parse(await read()).mcpServers, false);
});

test("restore puts the entry at its index when the name is free again, past the end when the file shrank", async (t) => {
  const { target, path, keyOf, read } = await fixture(t);
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "remote", build: build({}), internals });
  const { token } = holdEditedEntry({ scope: "global", name: "api", path, entry: outcome.value.previous.entry, index: outcome.value.previous.index, newName: "remote" });
  const held = takeEditedEntry(token);
  // Someone removed the renamed entry and the last one since.
  await writeFile(path, text({ mcpServers: { docs, other: { url: "https://other.example.com/mcp" } } }));
  await restoreMcpServerEntry(target, held, internals);
  assert.deepEqual(Object.keys(JSON.parse(await read()).mcpServers), ["docs", "api", "other"], "api back at index 1");
  // Only one entry left: index 1 is past the end, so it goes last.
  await writeFile(path, text({ mcpServers: { docs } }));
  await restoreMcpServerEntry(target, held, internals);
  assert.deepEqual(Object.keys(JSON.parse(await read()).mcpServers), ["docs", "api"]);
});

test("restore replaces the entry that took the old name again, where that one now stands", async (t) => {
  const { target, path, keyOf, read } = await fixture(t);
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName: "remote", build: build({}), internals });
  const { token } = holdEditedEntry({ scope: "global", name: "api", path, entry: outcome.value.previous.entry, index: outcome.value.previous.index, newName: "remote" });
  const held = takeEditedEntry(token);
  // A new server was added under the old name, last in the file, and the renamed one was removed.
  await writeFile(path, text({ mcpServers: { docs, lint, api: { command: "new-one" } } }));
  await restoreMcpServerEntry(target, held, internals);
  const after = JSON.parse(await read());
  assert.deepEqual(Object.keys(after.mcpServers), ["docs", "lint", "api"], "where the name stands now, not at the old index");
  assert.deepEqual(after.mcpServers.api, api, "the held entry, replacing the one that took the name");
  assert.equal(heldEditedCount(), 0);
});

/** An edit of `api` as the save makes it: replaced, then held with the `writtenKey` of what was written. */
async function heldEdit(target, keyOf, { newName = "api", patch = { description: "edited" } } = {}) {
  const outcome = await replaceMcpServerEntry(target, "api", { expectedKey: keyOf("api"), newName, build: build(patch), internals });
  const { token } = holdEditedEntry({
    scope: "global",
    name: "api",
    path: outcome.path,
    entry: outcome.value.previous.entry,
    index: outcome.value.previous.index,
    newName,
    writtenKey: mcpEntryConfigKey(outcome.value.entry, internals.validateMcpServerConfig(newName, outcome.value.entry)),
  });
  return takeEditedEntry(token);
}

test("restore with the edit's writtenKey: the entry is still the one the edit wrote, so it goes back byte for byte", async (t) => {
  const { target, keyOf, read } = await fixture(t);
  const held = await heldEdit(target, keyOf);
  assert.equal(typeof held.writtenKey, "string");
  const restored = await restoreMcpServerEntry(target, held, internals);
  assert.equal(restored.written, true);
  assert.equal(await read(), text(document), "the original bytes");

  // A rename's too: the key is the renamed entry's, and the old name comes back at its index.
  const renamed = await heldEdit(target, keyOf, { newName: "remote" });
  await restoreMcpServerEntry(target, renamed, internals);
  assert.equal(await read(), text(document));
});

test("restore with writtenKey refuses an entry changed again since the edit: entry-changed, the newer edit stays", async (t) => {
  const { target, path, keyOf, read } = await fixture(t);
  const held = await heldEdit(target, keyOf);
  const editedAgain = text({ mcpServers: { docs, api: { ...api, description: "edited again" }, lint } });
  await writeFile(path, editedAgain);
  const refused = await restoreMcpServerEntry(target, held, internals).catch((error) => error);
  assert.ok(isMcpFormWriteError(refused), `a McpFormWriteError, got ${refused}`);
  assert.equal(refused.reason, "entry-changed");
  assert.equal(refused.path, path);
  assert.equal(refused.serverName, "api");
  assert.match(refused.message, /changed again since the edit/);
  assert.equal(await read(), editedAgain, "the file is left as it is");
  // The key is of the entry's content alone: the same entry written back, compact instead of indented, is still the edit's.
  await writeFile(path, `${JSON.stringify({ mcpServers: { docs, api: { ...api, description: "edited" }, lint } })}\n`);
  await restoreMcpServerEntry(target, held, internals);
  assert.equal(await read(), text(document), "the original bytes, the writer's indentation");
});

test("restore with writtenKey: an entry that is no longer an object is entry-changed, a removed one server-missing; nothing is written", async (t) => {
  const { target, path, keyOf, read } = await fixture(t);
  const held = await heldEdit(target, keyOf);
  await writeFile(path, text({ mcpServers: { docs, api: "a string now", lint } }));
  const notAnObject = await restoreMcpServerEntry(target, held, internals).catch((error) => error);
  assert.equal(isMcpFormWriteError(notAnObject) && notAnObject.reason, "entry-changed");
  assert.equal(await read(), text({ mcpServers: { docs, api: "a string now", lint } }));

  // A rename's new name removed since: the edit's entry is gone, so there is nothing to take back.
  await writeFile(path, text(document));
  const renamed = await heldEdit(target, keyOf, { newName: "remote" });
  await writeFile(path, text({ mcpServers: { docs, lint } }));
  const gone = await restoreMcpServerEntry(target, renamed, internals).catch((error) => error);
  assert.ok(isMcpFormWriteError(gone), `a McpFormWriteError, got ${gone}`);
  assert.equal(gone.reason, "server-missing");
  assert.equal(gone.serverName, "remote");
  assert.match(gone.message, /does not define MCP server "remote"/);
  assert.equal(await read(), text({ mcpServers: { docs, lint } }));
});
