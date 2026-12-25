import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// The fork-local `/api/mcp/form`: the edit's undo and the keychain's forget.
// Undo writes the user's `mcp.json`, forget would delete from the login
// keychain, so every case runs against a PI_CODING_AGENT_DIR in a temporary
// folder and a fake secret store, never the real ~/.pi/agent or the real
// keychain. An edit to undo is made for real, through `POST /api/mcp { action:
// "save" }`, so the hold the undo takes is the one the save made.
const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-mcp-form-route-")));
const agentDir = join(root, "agent");
const trusted = join(root, "trusted");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousDisable = process.env.PI_WEB_DISABLE_MCP;
process.env.PI_CODING_AGENT_DIR = agentDir;
delete process.env.PI_WEB_DISABLE_MCP;
await mkdir(agentDir, { recursive: true });

// One jiti instance for both routes and the fork modules they load: the store
// the test sets, and the patch below, land on the objects the routes see.
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const form = await jiti.import("./route.ts");
const mcp = await jiti.import("../../route.ts");
const { mcpFormSecretStore, setMcpFormSecretStore } = await jiti.import("@/lib/mcp-form-route");
const secretsStore = await jiti.import("@/lib/mcp-secrets-store");
const { getProjectTrustStatus } = await jiti.import("@/lib/project-trust");
for (const folder of [trusted, root]) allowFileRoot(folder);

// The hard interlock. The real store's writes, lookups and removals throw, so
// a request that reached them would answer 500 and fail its case (a lookup
// would run `security`); the count proves none did. `available()` is left
// alone: it spawns nothing, and GET asks it.
let realStoreCalls = 0;
before(() => {
  assert.equal(mcpFormSecretStore(), secretsStore.macKeychainStore, "the routes and this test see one module");
  secretsStore.macKeychainStore.put = async () => {
    realStoreCalls += 1;
    throw new Error("real keychain write attempted in test");
  };
  secretsStore.macKeychainStore.exists = async () => {
    realStoreCalls += 1;
    throw new Error("real keychain lookup attempted in test");
  };
  secretsStore.macKeychainStore.remove = async () => {
    realStoreCalls += 1;
    throw new Error("real keychain remove attempted in test");
  };
});

const globalPath = join(agentDir, "mcp.json");
const trustPath = join(agentDir, "trust.json");
const projectPath = join(trusted, ".pi", "mcp.json");
const trustStore = new ProjectTrustStore(agentDir);

const docs = { url: "https://docs.example.com/mcp" };
const api = { url: "https://api.example.com/mcp", description: "old" };
const local = { command: "node", args: ["s.js"], env: { A: "1" }, type: "stdio" };
const repo = { command: "node" };
const fileText = (servers) => `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
const globalText = fileText({ docs, api, local });
const projectText = fileText({ repo });

const SECRET = "test-secret-value-9f3a";
/** An http server with one keychain-sourced Bearer header. */
const keychainForm = (name) => ({
  name,
  transport: "http",
  url: `https://${name}.example.com/mcp`,
  headers: [{ key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET, scheme: "Bearer" } }],
});

/** A stand-in for the keychain: records what it was asked (never the secret), answers as told. */
function fakeStore() {
  return {
    id: "keychain",
    /** Every `put`: service, account and overwrite. */
    puts: [],
    /** Every `exists` and `remove`, in order. */
    asks: [],
    /** What `available()` answers. */
    avail: { ok: true },
    existsAnswer: { ok: true, exists: true },
    removeAnswer: { ok: true },
    async available() { return this.avail; },
    async put(item, _secret, { overwrite }) {
      this.puts.push({ service: item.service, account: item.account, overwrite });
      return { ok: true };
    },
    async exists(item) {
      this.asks.push({ op: "exists", service: item.service, account: item.account });
      return this.existsAnswer;
    },
    async remove(item) {
      this.asks.push({ op: "remove", service: item.service, account: item.account });
      return this.removeAnswer;
    },
  };
}

let fake;
beforeEach(async () => {
  delete process.env.PI_WEB_DISABLE_MCP;
  fake = fakeStore();
  setMcpFormSecretStore(fake);
  await writeFile(globalPath, globalText);
  await rm(trustPath, { force: true });
  await rm(trusted, { recursive: true, force: true });
  await mkdir(join(trusted, ".pi"), { recursive: true });
  await writeFile(projectPath, projectText);
  trustStore.set(trusted, true);
});

after(async () => {
  try {
    assert.equal(realStoreCalls, 0, "no request reached the real keychain store");
  } finally {
    setMcpFormSecretStore(undefined);
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousDisable === undefined) delete process.env.PI_WEB_DISABLE_MCP;
    else process.env.PI_WEB_DISABLE_MCP = previousDisable;
    await rm(root, { recursive: true, force: true });
  }
});

const JSON_HEADERS = { host: "localhost", "Content-Type": "application/json" };
async function postTo(route, body, headers = {}) {
  const response = await route.POST(new Request("http://localhost/api/mcp/form", {
    method: "POST",
    headers: { ...JSON_HEADERS, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}
const post = (body, headers) => postTo(form, body, headers);
/** A change through `/api/mcp`, the way the page makes one. */
const mcpPost = (body) => postTo(mcp, body);
const undo = (token, extra = {}) => post({ action: "undo", token, ...extra });
const forget = (service, account, extra = {}) => post({ action: "forget", service, account, ...extra });
const readGlobal = async () => readFile(globalPath, "utf8");
const keysOf = async (path) => Object.keys(JSON.parse(await readFile(path, "utf8")).mcpServers);

/** The `configKey` the listing gives an entry, as the page loads it before an edit. */
async function configKeyOf(name, scope = "global", cwd) {
  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  const listed = await (await mcp.GET(new Request(`http://localhost/api/mcp${query}`, { headers: { host: "localhost" } }))).json();
  const server = listed.servers.find((item) => item.scope === scope && item.name === name);
  assert.ok(server, `${scope} server "${name}" is listed`);
  return server.configKey;
}
/** An edit of global `name` through the save, with the key the file holds now; its undo token. */
async function editAndHold(name, formBody, extra = {}) {
  const { status, body } = await mcpPost({ action: "save", scope: "global", form: formBody, edit: { name, configKey: await configKeyOf(name) }, ...extra });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.undo?.kind, "edit", "the save offered an undo");
  assert.equal(typeof body.undo.token, "string");
  return body.undo.token;
}

test("GET says whether the keychain is available, from the platform and the disk alone", async () => {
  const response = await form.GET(new Request("http://localhost/api/mcp/form", { headers: { host: "localhost" } }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ["stores"]);
  assert.deepEqual(Object.keys(body.stores), ["keychain"]);
  assert.equal(typeof body.stores.keychain.available, "boolean");
  if (process.platform === "darwin") {
    assert.equal(body.stores.keychain.available, true);
    assert.equal(body.stores.keychain.reason, undefined);
  } else {
    assert.equal(body.stores.keychain.available, false);
    assert.equal(body.stores.keychain.reason, "not-macos");
  }
  const denied = await form.GET(new Request("http://localhost/api/mcp/form", { headers: { host: "localhost", origin: "https://evil.example", "sec-fetch-site": "cross-site" } }));
  assert.deepEqual([denied.status, await denied.json()], [403, { error: "Untrusted API request", reason: "request-denied" }]);
  assert.equal(fake.puts.length + fake.asks.length, 0, "GET asks the store nothing");
});

test("POST's guards: another page, not JSON, nothing to do, a bad cwd, or MCP off refuse before anything is read", async () => {
  assert.deepEqual(
    await post({ action: "undo", token: "x" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
    { status: 403, body: { error: "Untrusted API request", reason: "request-denied" } },
  );
  assert.deepEqual(
    await post({ action: "undo", token: "x" }, { "Content-Type": "text/plain" }),
    { status: 415, body: { error: "Content-Type must be application/json", reason: "content-type" } },
  );
  const notJson = await post("{ not json");
  assert.deepEqual([notJson.status, notJson.body], [400, { error: "Invalid JSON body", reason: "invalid-request" }]);
  // A JSON array or null parses; the route asks for an object.
  for (const body of ["[1,2]", "null", '"a string"']) {
    const notObject = await post(body);
    assert.deepEqual([body, notObject.status, notObject.body], [body, 400, { error: "Expected a JSON object", reason: "invalid-request" }]);
  }
  for (const action of [undefined, "save", "remove", "Undo", 7]) {
    const unknown = await post({ action, token: "x" });
    assert.deepEqual([unknown.status, unknown.body.reason, unknown.body.error], [400, "invalid-request", "action must be undo or forget"], String(action));
  }
  const relative = await post({ action: "undo", token: "x", cwd: "relative/path" });
  assert.deepEqual([relative.status, relative.body.reason], [400, "cwd-invalid"]);
  // An existing file inside the allowed roots is allowed, then found not to be a folder.
  const notAFolder = await post({ action: "forget", service: "pi-web.mcp.x.0a1b2c", account: "headers.Authorization", cwd: globalPath });
  assert.deepEqual([notAFolder.status, notAFolder.body.reason], [400, "cwd-not-directory"]);
  const outside = await post({ action: "undo", token: "x", cwd: "/elsewhere/entirely" });
  assert.deepEqual([outside.status, outside.body.reason], [403, "cwd-denied"]);

  process.env.PI_WEB_DISABLE_MCP = "1";
  try {
    const off = await post({ action: "undo", token: "x" });
    assert.deepEqual([off.status, off.body.reason], [409, "mcp-off"]);
    assert.match(off.body.error, /changes no MCP server/);
    assert.equal(fake.puts.length + fake.asks.length, 0, "nothing reached the store");
  } finally {
    delete process.env.PI_WEB_DISABLE_MCP;
  }
  assert.equal(await readGlobal(), globalText);
});

test("a token that is not a token is not a request; an unknown one has nothing to undo", async () => {
  for (const token of [undefined, null, 7, "", "x".repeat(201)]) {
    const refused = await post({ action: "undo", token });
    assert.deepEqual([refused.status, refused.body.reason], [400, "invalid-request"], JSON.stringify(token));
  }
  const unknown = await undo("no-such-token");
  assert.deepEqual([unknown.status, unknown.body.reason, unknown.body.error], [410, "undo-unavailable", "Nothing to undo: the edit is unknown, already undone, or older than 60 seconds"]);
  assert.equal(await readGlobal(), globalText);
  // A removal's token is not an edit's: the two holds are apart.
  const removed = await mcpPost({ action: "remove", scope: "global", name: "docs" });
  assert.equal(removed.status, 200);
  const notAnEdit = await undo(removed.body.undo.token);
  assert.equal(notAnEdit.status, 410);
  await writeFile(globalPath, globalText);
});

test("undo puts the edited entry back byte for byte, once; the page's cwd only shapes the overview", async () => {
  const token = await editAndHold("api", { name: "api", transport: "http", description: "new" });
  assert.equal(await readGlobal(), globalText.replace('"description": "old"', '"description": "new"'), "the edit landed");
  const { status, body } = await undo(token);
  assert.equal(status, 200);
  assert.deepEqual(body.restored, { scope: "global", name: "api" });
  assert.ok(Array.isArray(body.servers) && body.servers.some((server) => server.name === "api"), "the overview GET would give");
  assert.equal(body.project, undefined, "no project was asked for");
  assert.equal(await readGlobal(), globalText, "the original bytes");
  assert.equal(fake.puts.length + fake.asks.length, 0, "an undo never touches the keychain");

  // With the page's project: the global entry is undone the same, and the overview covers the project.
  const again = await editAndHold("api", { name: "api", transport: "http", description: "newer" });
  const withProject = await undo(again, { cwd: trusted });
  assert.equal(withProject.status, 200);
  assert.equal(withProject.body.project?.cwd, trusted);
  assert.equal(await readGlobal(), globalText);

  const second = await undo(token);
  assert.deepEqual([second.status, second.body.reason], [410, "undo-unavailable"], "a token undoes once");
});

test("undo of a rename brings the old name back at its index and takes the new one away", async () => {
  const token = await editAndHold("local", { name: "fs", transport: "stdio" });
  assert.deepEqual(await keysOf(globalPath), ["docs", "api", "fs"]);
  const { status, body } = await undo(token);
  assert.equal(status, 200);
  assert.deepEqual(body.restored, { scope: "global", name: "local" });
  assert.deepEqual(await keysOf(globalPath), ["docs", "api", "local"], "the old key where it stood");
  assert.equal(await readGlobal(), globalText, "the original bytes");
});

test("an entry changed again after the edit is not undone: the file keeps the newer change, and the hold ends", async () => {
  const token = await editAndHold("api", { name: "api", transport: "http", description: "new" });
  const newer = globalText.replace('"description": "old"', '"description": "newer"').replace('"url": "https://docs.example.com/mcp"', '"url": "https://docs.example.com/mcp", "description": "meanwhile"');
  await writeFile(globalPath, newer);
  const { status, body } = await undo(token);
  assert.deepEqual([status, body.reason, body.path, body.name], [409, "undo-name-taken", globalPath, "api"]);
  assert.match(body.error, /MCP server "api" was changed again since the edit, so the edit is not undone/);
  assert.equal(await readGlobal(), newer, "the newer change stays, nothing else was written");

  // The edit's entry removed since is the same refusal.
  const removed = await editAndHold("api", { name: "api", transport: "http", description: "new" });
  const withoutApi = fileText({ docs, local });
  await writeFile(globalPath, withoutApi);
  const gone = await undo(removed);
  assert.deepEqual([gone.status, gone.body.reason, gone.body.name], [409, "undo-name-taken", "api"]);
  assert.equal(await readGlobal(), withoutApi);

  // Not put back: the same token has nothing left.
  const again = await undo(token);
  assert.equal(again.status, 410);
  await writeFile(globalPath, globalText);
});

test("an undo whose file cannot be written hands the edit back, for the time it has left", async () => {
  const token = await editAndHold("api", { name: "api", transport: "http", description: "new" });
  const edited = await readGlobal();
  await writeFile(globalPath, "{ not json");
  const refused = await undo(token);
  assert.deepEqual([refused.status, refused.body.reason, refused.body.path], [409, "unparsable", globalPath]);
  assert.equal(await readGlobal(), "{ not json", "a file that does not parse is left as it is");
  await writeFile(globalPath, edited);
  const retried = await undo(token);
  assert.equal(retried.status, 200, "the same token still undoes once the file is readable again");
  assert.equal(await readGlobal(), globalText);
});

test("a project entry's undo re-checks its folder's trust: refused while untrusted, the edit held until it is", async () => {
  const { status, body } = await mcpPost({ action: "save", scope: "project", cwd: trusted, form: { name: "repo", transport: "stdio", description: "x" }, edit: { name: "repo", configKey: await configKeyOf("repo", "project", trusted) } });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.undo?.scope, "project");
  assert.equal(await readFile(projectPath, "utf8"), projectText.replace('"command": "node"', '"command": "node",\n      "description": "x"'));

  trustStore.set(trusted, false);
  assert.equal(getProjectTrustStatus(trusted, agentDir).decision, false);
  const refused = await undo(body.undo.token);
  assert.deepEqual([refused.status, refused.body.reason], [403, "project-untrusted"]);
  assert.match(refused.body.error, /not trusted, so its \.pi\/mcp\.json is not changed/);
  assert.ok((await readFile(projectPath, "utf8")).includes('"description": "x"'), "still edited");

  trustStore.set(trusted, true);
  const undone = await undo(body.undo.token, { cwd: trusted });
  assert.equal(undone.status, 200, "the hold was handed back, so the same token works now");
  assert.deepEqual(undone.body.restored, { scope: "project", name: "repo" });
  assert.equal(await readFile(projectPath, "utf8"), projectText, "the original bytes");
});

test("forget refuses an item that is not Pi Web's, or not a name at all, before the store is asked", async () => {
  for (const [service, account] of [
    [undefined, "headers.Authorization"],
    ["pi-web.mcp.x.0a1b2c", undefined],
    ["pi-web.mcp.x.0a1b2c", "headers Authorization"],
    ["pi-web.mcp.x/0a1b2c", "headers.Authorization"],
    [7, "headers.Authorization"],
  ]) {
    const refused = await forget(service, account);
    assert.deepEqual([refused.status, refused.body.reason], [400, "invalid-request"], `${service} / ${account}`);
  }
  for (const service of ["com.example.passwords", "pi-web.mcp.", "pi-web.mcpx.0a1b2c", "Pi-Web.mcp.x.0a1b2c"]) {
    const refused = await forget(service, "headers.Authorization");
    assert.deepEqual([refused.status, refused.body.reason, refused.body.error], [409, "secret-not-managed", "Pi Web only forgets items it created (service pi-web.mcp.…)"], service);
  }
  assert.equal(fake.puts.length + fake.asks.length, 0, "nothing reached the store");
});

test("forget refuses an item an entry still reads, naming them, before the store is asked; a removal makes it an orphan", async () => {
  const saved = await mcpPost({ action: "save", scope: "global", form: keychainForm("remote") });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const item = saved.body.storedSecrets[0];
  assert.match(item.service, /^pi-web\.mcp\.remote\.[0-9a-f]{6}$/);

  const inUse = await forget(item.service, item.account);
  assert.deepEqual([inUse.status, inUse.body.reason, inUse.body.names], [409, "secret-in-use", ["global:remote"]]);
  assert.match(inUse.body.error, /still read by global:remote/);
  assert.equal(fake.asks.length, 0, "the store was not asked");

  // A project entry that reads the same item counts too, by its scope and name.
  const service = item.service;
  const T2 = `!v="$(/usr/bin/security find-generic-password -a '${item.account}' -s '${service}' -w)" && printf '%s %s' 'Bearer' "$v"`;
  await writeFile(projectPath, fileText({ repo, repo2: { url: "https://repo2.example.com/mcp", headers: { Authorization: T2 } } }));
  const both = await forget(service, item.account, { cwd: trusted });
  assert.deepEqual([both.status, both.body.names], [409, ["global:remote", "project:repo2"]]);
  assert.equal(fake.asks.length, 0);
  // Without the page's project, only the global file is scanned.
  const globalOnly = await forget(service, item.account);
  assert.deepEqual(globalOnly.body.names, ["global:remote"]);

  // Remove both readers: the item is an orphan now.
  assert.equal((await mcpPost({ action: "remove", scope: "global", name: "remote" })).status, 200);
  await writeFile(projectPath, projectText);
  assert.equal(fake.asks.length, 0, "still nothing asked while an entry read it");
  assert.equal(await readGlobal(), globalText);
});

test("forget refuses while a file does not list in full — in the file's reason, before the store is asked — and a file that lists is no refusal", async () => {
  const service = "pi-web.mcp.gone.0a1b2c";
  const account = "headers.Authorization";
  await writeFile(globalPath, "{ not json");
  const globalBroken = await forget(service, account);
  assert.deepEqual([globalBroken.status, globalBroken.body.reason, globalBroken.body.path], [409, "unparsable", globalPath]);
  assert.match(globalBroken.body.error, /; nothing was forgotten$/);
  assert.equal(fake.puts.length + fake.asks.length, 0, "the store was not asked");
  assert.equal(await readGlobal(), "{ not json", "a file that does not parse is left as it is");

  // The page's project file counts the same; without a project only the global one is read.
  await writeFile(globalPath, globalText);
  await writeFile(projectPath, "[]");
  const projectBroken = await forget(service, account, { cwd: trusted });
  assert.deepEqual([projectBroken.status, projectBroken.body.reason, projectBroken.body.path], [409, "invalid-shape", projectPath]);
  assert.equal(fake.puts.length + fake.asks.length, 0);
  const noProject = await forget(service, account);
  assert.equal(noProject.status, 200, "the global file lists in full, so the store was asked and the item removed");
  assert.deepEqual(fake.asks, [{ op: "exists", service, account }, { op: "remove", service, account }]);

  // A file the reader cannot resolve is 500 `internal`, as every write answers it.
  await chmod(agentDir, 0o000);
  try {
    const unreadable = await forget(service, account);
    assert.deepEqual([unreadable.status, unreadable.body.reason, unreadable.body.path], [500, "internal", globalPath]);
    assert.match(unreadable.body.error, /; nothing was forgotten$/);
    assert.equal(fake.asks.length, 2, "nothing more was asked");
  } finally {
    await chmod(agentDir, 0o755);
  }

  // A problem that keeps the servers listed — `autoEnableCodemode` of the wrong type — is no refusal.
  await writeFile(projectPath, projectText);
  await writeFile(globalPath, `${JSON.stringify({ mcpServers: { docs, api, local }, autoEnableCodemode: "yes" }, null, 2)}\n`);
  const listed = await forget(service, account);
  assert.deepEqual([listed.status, listed.body], [200, { forgotten: true, service, account }]);
  assert.deepEqual(fake.asks.slice(2), [{ op: "exists", service, account }, { op: "remove", service, account }]);
  assert.ok(!fake.asks.some((ask) => ask.op === "remove" && (ask.service !== service || ask.account !== account)), "no other item was removed");
});

test("forget asks the store whether the item exists, then removes it once; every other answer is a refusal that names no secret", async () => {
  const service = "pi-web.mcp.gone.0a1b2c";
  const account = "headers.Authorization";
  assert.ok(!JSON.parse(globalText).mcpServers.gone, "nothing references the item");

  fake.existsAnswer = { ok: true, exists: false };
  const missing = await forget(service, account);
  assert.deepEqual([missing.status, missing.body], [404, { error: `The login keychain holds no item ${service} / ${account}`, reason: "secret-missing" }]);
  assert.deepEqual(fake.asks, [{ op: "exists", service, account }], "asked once, removed never");

  fake.existsAnswer = { ok: true, exists: true };
  fake.removeAnswer = { ok: true };
  const forgotten = await forget(service, account);
  assert.deepEqual([forgotten.status, forgotten.body], [200, { forgotten: true, service, account }]);
  assert.deepEqual(fake.asks.slice(1), [{ op: "exists", service, account }, { op: "remove", service, account }], "one lookup, one removal");

  // The store's own refusal of a service it does not manage, and a removal that fails.
  fake.removeAnswer = { ok: false, reason: "not-managed" };
  const notManaged = await forget(service, account);
  assert.deepEqual([notManaged.status, notManaged.body.reason], [409, "secret-not-managed"]);
  fake.removeAnswer = { ok: false, reason: "timeout" };
  const timedOut = await forget(service, account);
  assert.deepEqual([timedOut.status, timedOut.body.reason, timedOut.body.error], [409, "secret-store-unavailable", `The login keychain could not remove ${service} / ${account}: it may be locked`]);
  fake.removeAnswer = { ok: false, reason: "failed", status: 51 };
  const failed = await forget(service, account);
  assert.match(failed.body.error, /could not remove .*: failed \(exit status 51\)/);

  // A lookup that fails: the item is left alone, and the reason carries the status, never the tool's output.
  const removesSoFar = fake.asks.filter((ask) => ask.op === "remove").length;
  fake.existsAnswer = { ok: false, reason: "failed", status: 36 };
  const notAsked = await forget(service, account);
  assert.deepEqual([notAsked.status, notAsked.body.reason, notAsked.body.error], [409, "secret-store-unavailable", `The login keychain could not be asked about ${service} / ${account}: failed (exit status 36)`]);
  assert.equal(fake.asks.filter((ask) => ask.op === "remove").length, removesSoFar, "no removal was tried after a failed lookup");

  // A store that throws answers the same, without the thrown message.
  fake.existsAnswer = undefined;
  fake.exists = async () => { throw new Error("security: could not be reached: " + SECRET); };
  const threw = await forget(service, account);
  assert.deepEqual([threw.status, threw.body.reason], [409, "secret-store-unavailable"]);
  assert.ok(!JSON.stringify(threw.body).includes(SECRET), "the store's message is not repeated");
});

test("forget needs the store to be available, and says why it is not", async () => {
  fake.avail = { ok: false, reason: "tool-missing" };
  const refused = await forget("pi-web.mcp.x.0a1b2c", "env.API_KEY");
  assert.deepEqual([refused.status, refused.body.reason, refused.body.error], [409, "secret-store-unavailable", "The login keychain is not available here (tool-missing)"]);
  assert.equal(fake.asks.length, 0, "not asked when it cannot answer");
});
