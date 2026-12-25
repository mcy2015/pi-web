import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// POST /api/mcp { action: "save" } writes the user's files, trust.json and the
// login keychain, so every case runs against a PI_CODING_AGENT_DIR in a
// temporary folder and a fake secret store, never the real ~/.pi/agent or the
// real keychain.
const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-mcp-save-route-")));
const agentDir = join(root, "agent");
const trusted = join(root, "trusted");
const untrusted = join(root, "untrusted");
const fresh = join(root, "fresh");
const fresh2 = join(root, "fresh-2");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousDisable = process.env.PI_WEB_DISABLE_MCP;
process.env.PI_CODING_AGENT_DIR = agentDir;
delete process.env.PI_WEB_DISABLE_MCP;
await mkdir(agentDir, { recursive: true });

// One jiti instance for the route and the fork modules it loads: the store
// the test sets, and the patch below, land on the objects the route sees.
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");
const { GET, POST } = await jiti.import("./route.ts");
const { handleMcpSave, mcpFormSecretStore, setMcpFormSecretStore } = await jiti.import("@/lib/mcp-form-route");
const secretsStore = await jiti.import("@/lib/mcp-secrets-store");
const { getProjectTrustStatus } = await jiti.import("@/lib/project-trust");
const { loadPiSdkInternals } = await jiti.import("@/lib/pi-sdk-internals");
for (const folder of [trusted, untrusted, fresh, fresh2, root]) allowFileRoot(folder);

// The hard interlock. The real store's writes throw, so a request that
// reached them would answer 500 and fail its case; the count proves none did.
let realStoreWrites = 0;
before(() => {
  assert.equal(mcpFormSecretStore(), secretsStore.macKeychainStore, "the route and this test see one module");
  secretsStore.macKeychainStore.put = async () => {
    realStoreWrites += 1;
    throw new Error("real keychain write attempted in test");
  };
  secretsStore.macKeychainStore.remove = async () => {
    realStoreWrites += 1;
    throw new Error("real keychain remove attempted in test");
  };
});

const globalPath = join(agentDir, "mcp.json");
const trustPath = join(agentDir, "trust.json");
const projectPath = (cwd) => join(cwd, ".pi", "mcp.json");
const trustStore = new ProjectTrustStore(agentDir);

const docs = { url: "https://docs.example.com/mcp" };
const api = {
  url: "https://api.example.com/mcp",
  type: "http",
  timeout: 90,
  protocol: "2026-07-28",
  description: "old",
  headers: { "X-Api-Key": "k", "X-Old": "gone", "X-Keep": "kept" },
  oauth: { clientId: "cid", scope: "read" },
  "x-note": "keep me",
};
const local = { command: "node", args: ["s.js"], env: { A: "1" }, type: "stdio" };
const fileText = (servers) => `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
const globalText = fileText({ docs, api, local });

const SECRET = "test-secret-value-9f3a";
const T1 = (service, account) => `!/usr/bin/security find-generic-password -a '${account}' -s '${service}' -w`;
const T2 = (service, account, scheme) => `!v="$(/usr/bin/security find-generic-password -a '${account}' -s '${service}' -w)" && printf '%s %s' '${scheme}' "$v"`;
const SERVICE_SOURCE = /^pi-web\.mcp\.[A-Za-z0-9_-]+\.[0-9a-f]{6}$/;
/** An http server with one keychain-sourced Bearer header. */
const keychainForm = (name, extra = {}) => ({
  name,
  transport: "http",
  url: `https://${name}.example.com/mcp`,
  headers: [{ key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET, scheme: "Bearer" } }],
  ...extra,
});

// Every put the fake stores saw, and what the cases say they should have seen.
let fakePuts = 0;
let expectedPuts = 0;
/** Records what a case is about to assert, so the file's last check proves the stores saw exactly that. */
const puts = (count) => { expectedPuts += count; };

/** A stand-in for the keychain: records service, account and overwrite (never the secret), answers as told. */
function fakeStore() {
  return {
    calls: [],
    /** What `available()` answers. */
    avail: { ok: true },
    /** The outcome of every put, or a function of the call's number since `answer()` set it (from 1). */
    nextPut: undefined,
    since: 0,
    id: "keychain",
    /** Makes the next puts answer as `outcome` (one outcome, or a function of the call's number from 1). */
    answer(outcome) {
      this.since = this.calls.length;
      this.nextPut = outcome;
    },
    async available() { return this.avail; },
    async put(item, _secret, { overwrite }) {
      fakePuts += 1;
      this.calls.push({ service: item.service, account: item.account, overwrite });
      return typeof this.nextPut === "function" ? this.nextPut(this.calls.length - this.since) : (this.nextPut ?? { ok: true });
    },
    async exists() { return { ok: true, exists: false }; },
    async remove() { return { ok: true }; },
  };
}

let fake;
beforeEach(async () => {
  delete process.env.PI_WEB_DISABLE_MCP;
  fake = fakeStore();
  setMcpFormSecretStore(fake);
  await writeFile(globalPath, globalText);
  await rm(trustPath, { force: true });
  for (const folder of [trusted, untrusted, fresh, fresh2]) await rm(folder, { recursive: true, force: true });
  for (const folder of [trusted, untrusted, fresh, fresh2]) await mkdir(folder, { recursive: true });
  await mkdir(join(trusted, ".pi"));
  await writeFile(projectPath(trusted), fileText({ repo: { command: "node" } }));
  trustStore.set(trusted, true);
  await mkdir(join(untrusted, ".pi", "extensions"), { recursive: true });
});

after(async () => {
  try {
    assert.equal(realStoreWrites, 0, "no request reached the real keychain store");
    assert.equal(fakePuts, expectedPuts, "the fake stores saw exactly the puts the cases asserted");
  } finally {
    setMcpFormSecretStore(undefined);
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousDisable === undefined) delete process.env.PI_WEB_DISABLE_MCP;
    else process.env.PI_WEB_DISABLE_MCP = previousDisable;
    await rm(root, { recursive: true, force: true });
  }
});

async function post(body, headers = {}) {
  const response = await POST(new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

const save = (body) => post({ action: "save", ...body });
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const trustFile = async () => (existsSync(trustPath) ? readJson(trustPath) : {});
/** The `configKey` the listing gives an entry, as the page loads it before an edit. */
async function configKeyOf(name, scope = "global", cwd) {
  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
  const listed = await (await GET(new Request(`http://localhost/api/mcp${query}`, { headers: { host: "localhost" } }))).json();
  const server = listed.servers.find((item) => item.scope === scope && item.name === name);
  assert.ok(server, `${scope} server "${name}" is listed`);
  return server.configKey;
}
/** An edit of `name` through the route, with the key the file holds now. */
const editOf = async (name, form, extra = {}) => save({ scope: "global", form, edit: { name, configKey: await configKeyOf(name) }, ...extra });

test("a new stdio server with a literal env is appended to the global file with the writer's bytes", async () => {
  const form = {
    name: "lint",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@scope/lint-mcp"],
    env: [{ key: "DEBUG", op: "set", value: { source: "literal", text: "1" } }],
    description: "Linter",
    timeout: "30",
  };
  const { status, body } = await save({ scope: "global", form });
  assert.equal(status, 200);
  assert.deepEqual(body.saved, { scope: "global", name: "lint", path: globalPath });
  assert.equal(body.storedSecrets, undefined, "nothing went to the keychain");
  assert.equal(body.undo, undefined, "a new server has nothing to undo");
  assert.equal(body.trust, undefined);
  const servers = (await readJson(globalPath)).mcpServers;
  assert.deepEqual(servers.lint, { command: "npx", args: ["-y", "@scope/lint-mcp"], env: { DEBUG: "1" }, description: "Linter", timeout: 30 });
  assert.deepEqual(Object.keys(servers.lint), ["command", "args", "env", "description", "timeout"], "known keys in a fixed order, defaults omitted");
  assert.deepEqual(Object.keys(servers), ["docs", "api", "local", "lint"], "appended last");
  const listed = body.servers.find((server) => server.name === "lint");
  assert.deepEqual(listed.secretSources, [{ kind: "env", name: "DEBUG", source: "literal" }]);
  assert.equal(listed.timeout, 30);
  assert.equal(fake.calls.length, 0);
});

test("a keychain-sourced Authorization header: one new item, the T2 reference in the file, the item named in the answer", async () => {
  const { status, body } = await save({ scope: "global", form: keychainForm("remote") });
  assert.equal(status, 200);
  assert.equal(fake.calls.length, 1);
  puts(1);
  const [call] = fake.calls;
  assert.match(call.service, SERVICE_SOURCE);
  assert.ok(call.service.startsWith("pi-web.mcp.remote."), "named for the server");
  assert.equal(call.account, "headers.Authorization");
  assert.equal(call.overwrite, false);
  const stored = (await readJson(globalPath)).mcpServers.remote;
  assert.deepEqual(stored, { url: "https://remote.example.com/mcp", headers: { Authorization: T2(call.service, "headers.Authorization", "Bearer") } });
  assert.deepEqual(body.storedSecrets, [{ service: call.service, account: "headers.Authorization" }]);
  const source = body.servers.find((server) => server.name === "remote").secretSources[0];
  assert.deepEqual(source, { kind: "header", name: "Authorization", source: "keychain", service: call.service, account: "headers.Authorization", scheme: "Bearer" });
  assert.ok(!JSON.stringify(body).includes(SECRET), "the secret never reaches the answer");
  assert.ok(!(await readFile(globalPath, "utf8")).includes(SECRET), "nor the file");
  assert.ok(!JSON.stringify(fake.calls).includes(SECRET), "nor what the store was asked for, as far as the test records it");
});

test("a keychain row for an env var or the OAuth client secret gets a T1 reference and its own item", async () => {
  const form = {
    name: "three",
    transport: "http",
    url: "https://three.example.com/mcp",
    headers: [
      { key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET, scheme: "Basic" } },
      { key: "X-Token", op: "set", value: { source: "keychain", secret: SECRET } },
    ],
    oauth: { clientId: "cid", clientSecret: { op: "set", value: { source: "keychain", secret: SECRET } } },
  };
  const { status, body } = await save({ scope: "global", form });
  assert.equal(status, 200);
  assert.equal(fake.calls.length, 3);
  puts(3);
  assert.deepEqual(fake.calls.map((call) => [call.account, call.overwrite]), [["headers.Authorization", false], ["headers.X-Token", false], ["oauth.clientSecret", false]]);
  assert.equal(new Set(fake.calls.map((call) => call.service)).size, 3, "one item per row");
  const stored = (await readJson(globalPath)).mcpServers.three;
  assert.equal(stored.headers.Authorization, T2(fake.calls[0].service, "headers.Authorization", "Basic"));
  assert.equal(stored.headers["X-Token"], T1(fake.calls[1].service, "headers.X-Token"));
  assert.equal(stored.oauth.clientSecret, T1(fake.calls[2].service, "oauth.clientSecret"));
  assert.deepEqual(body.storedSecrets, fake.calls.map(({ service, account }) => ({ service, account })));
});

test("a store that is not available refuses before anything is written", async () => {
  fake.avail = { ok: false, reason: "not-macos" };
  const { status, body } = await save({ scope: "global", form: keychainForm("remote") });
  assert.equal(status, 409);
  assert.equal(body.reason, "secret-store-unavailable");
  assert.match(body.error, /the login keychain is not available here \(not-macos\)/);
  assert.equal(fake.calls.length, 0, "nothing was put");
  assert.equal(await readFile(globalPath, "utf8"), globalText);
  // A form without a keychain row never asks the store.
  const plain = await save({ scope: "global", form: { name: "plain", transport: "http", url: "https://plain.example.com/mcp" } });
  assert.equal(plain.status, 200);
  assert.equal(fake.calls.length, 0);
});

test("a conflicting item, a timeout, and a second row that fails: nothing reaches the file, and the items written first are named", async () => {
  const unchanged = await readFile(globalPath, "utf8");
  fake.answer({ ok: false, reason: "conflict", status: 45 });
  const conflict = await save({ scope: "global", form: keychainForm("remote") });
  assert.deepEqual([conflict.status, conflict.body.reason], [409, "secret-store-conflict"]);
  assert.match(conflict.body.error, /already holds an item .*nothing was written to mcp\.json/);
  assert.equal(conflict.body.storedSecrets, undefined, "nothing was written before it");
  assert.equal(await readFile(globalPath, "utf8"), unchanged);

  fake.answer({ ok: false, reason: "timeout" });
  const timeout = await save({ scope: "global", form: keychainForm("remote") });
  assert.deepEqual([timeout.status, timeout.body.reason], [409, "secret-store-unavailable"]);
  assert.match(timeout.body.error, /locked/);
  assert.equal(await readFile(globalPath, "utf8"), unchanged);

  fake.answer((call) => (call === 2 ? { ok: false, reason: "failed", status: 1 } : { ok: true }));
  const twoRows = keychainForm("remote", {
    headers: [
      { key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET, scheme: "Bearer" } },
      { key: "X-Api-Key", op: "set", value: { source: "keychain", secret: SECRET } },
    ],
  });
  const second = await save({ scope: "global", form: twoRows });
  assert.equal(second.status, 409);
  assert.equal(second.body.reason, "secret-store-unavailable");
  assert.equal(fake.calls.length, 4, "one, one, two");
  puts(4);
  assert.deepEqual(second.body.storedSecrets, [{ service: fake.calls[2].service, account: "headers.Authorization" }], "the first row's item, now an orphan");
  assert.equal(await readFile(globalPath, "utf8"), unchanged);

  fake.answer({ ok: false, reason: "invalid-secret", problem: "not-printable-ascii" });
  const invalid = await save({ scope: "global", form: keychainForm("remote") });
  puts(1);
  assert.deepEqual([invalid.status, invalid.body.reason], [400, "secret-invalid"]);
  assert.deepEqual(invalid.body.fields, [{ field: "headers[0].value", problem: "value-invalid", detail: "not-printable-ascii" }]);
  assert.equal(await readFile(globalPath, "utf8"), unchanged);
  assert.ok(!JSON.stringify([conflict.body, timeout.body, second.body, invalid.body]).includes(SECRET));
});

test("a name the file defines is refused with a free one, for a new server and for a rename; an invalid form names its fields", async () => {
  const taken = await save({ scope: "global", form: { name: "docs", transport: "http", url: "https://else.example.com/mcp" } });
  assert.deepEqual([taken.status, taken.body.reason, taken.body.name, taken.body.suggestedName, taken.body.path], [409, "name-taken", "docs", "docs-2", globalPath]);

  const rename = await save({ scope: "global", form: { name: "docs", transport: "http" }, edit: { name: "api", configKey: await configKeyOf("api") } });
  assert.deepEqual([rename.status, rename.body.reason, rename.body.suggestedName], [409, "name-taken", "docs-2"], "a rename onto a taken name");

  const invalidName = await save({ scope: "global", form: { name: "my docs", transport: "http", url: "https://x.example.com/mcp" } });
  assert.deepEqual([invalidName.status, invalidName.body.reason], [400, "form-invalid"]);
  assert.deepEqual(invalidName.body.fields, [{ field: "name", problem: "name-invalid" }]);

  const noCommand = await save({ scope: "global", form: { name: "x", transport: "stdio" } });
  assert.deepEqual([noCommand.status, noCommand.body.reason], [400, "form-invalid"]);
  assert.deepEqual(noCommand.body.fields, [{ field: "command", problem: "transport-invalid" }]);

  assert.equal(await readFile(globalPath, "utf8"), globalText);
  assert.equal(fake.calls.length, 0);
});

test("an entry the SDK's validator refuses is refused with its words, after the form's own checks and before the keychain", async () => {
  const internals = await loadPiSdkInternals();
  assert.equal(internals.ok, true, internals.reason);
  // The store is asked only after the checks: one that is not available does not turn this into `secret-store-unavailable`.
  fake.avail = { ok: false, reason: "not-macos" };
  const words = "url: invalid URL";
  const refusing = { ...internals, validateMcpServerConfig: () => words };
  const response = await handleMcpSave({ agentDir, project: undefined, internals: refusing, body: { scope: "global", form: keychainForm("remote") }, store: fake });
  const body = await response.json();
  assert.deepEqual([response.status, body.reason, body.error, body.name], [409, "server-invalid", words, "remote"]);
  assert.equal(fake.calls.length, 0, "checked before anything is stored");
  assert.equal(await readFile(globalPath, "utf8"), globalText);
  // An edit is checked the same way: the stored entry passes the real validator (so its key is the one the listing gave), the edit's result does not.
  const editChecking = { ...internals, validateMcpServerConfig: (name, value) => (value?.description === "new" ? words : internals.validateMcpServerConfig(name, value)) };
  const edited = await handleMcpSave({
    agentDir,
    project: undefined,
    internals: editChecking,
    body: { scope: "global", form: { name: "api", transport: "http", description: "new" }, edit: { name: "api", configKey: await configKeyOf("api") } },
    store: fake,
  });
  assert.deepEqual([edited.status, (await edited.json()).reason], [409, "server-invalid"]);
});

test("an env row that names PI_WEB_PASSWORD is refused, as every write is", async () => {
  const form = { name: "pw", transport: "stdio", command: "node", env: [{ key: "TOKEN", op: "set", value: { source: "env", variable: "PI_WEB_PASSWORD" } }] };
  const { status, body } = await save({ scope: "global", form });
  assert.deepEqual([status, body.reason, body.name], [409, "web-password", "pw"]);
  assert.equal(await readFile(globalPath, "utf8"), globalText);
});

test("a trusted project takes a ${VAR} row and a keychain row, but no literal secret; an untrusted one takes nothing", async () => {
  const literal = await save({ scope: "project", cwd: trusted, form: { name: "repo2", transport: "stdio", command: "node", env: [{ key: "API_KEY", op: "set", value: { source: "literal", text: "sk-live-0123456789abcdef0123" } }] } });
  assert.deepEqual([literal.status, literal.body.reason, literal.body.fields], [409, "secret-global-only", ["env.API_KEY"]]);
  assert.ok(!JSON.stringify(literal.body).includes("sk-live"));

  const variable = await save({ scope: "project", cwd: trusted, form: { name: "repo3", transport: "stdio", command: "node", env: [{ key: "API_KEY", op: "set", value: { source: "env", variable: "REPO_KEY" } }] } });
  assert.equal(variable.status, 200);
  assert.deepEqual(variable.body.saved, { scope: "project", name: "repo3", path: projectPath(trusted) });
  assert.deepEqual(variable.body.trust, { requiresTrust: true, trusted: true, decision: true, decisionPath: trusted, inherited: false });
  assert.equal((await readJson(projectPath(trusted))).mcpServers.repo3.env.API_KEY, "${REPO_KEY}");

  const keychain = await save({ scope: "project", cwd: trusted, form: keychainForm("repo4") });
  assert.equal(keychain.status, 200);
  puts(1);
  assert.equal(fake.calls.length, 1);
  assert.match(fake.calls[0].service, /^pi-web\.mcp\.repo4\.[0-9a-f]{6}$/);
  assert.deepEqual(Object.keys((await readJson(projectPath(trusted))).mcpServers), ["repo", "repo3", "repo4"]);
  assert.ok(!(await readFile(projectPath(trusted), "utf8")).includes(SECRET));

  const before = await readFile(projectPath(trusted), "utf8");
  const refused = await save({ scope: "project", cwd: untrusted, form: keychainForm("repo5") });
  assert.deepEqual([refused.status, refused.body.reason], [403, "project-untrusted"]);
  assert.equal(existsSync(projectPath(untrusted)), false);
  assert.equal(fake.calls.length, 1, "the keychain was not written for a folder that refuses");
  assert.equal(await readFile(projectPath(trusted), "utf8"), before);
  // An edit of a project entry is under the same rule.
  const editRefused = await save({ scope: "project", cwd: untrusted, form: { name: "repo", transport: "stdio", description: "x" }, edit: { name: "repo", configKey: "stale" } });
  assert.deepEqual([editRefused.status, editRefused.body.reason], [403, "project-untrusted"]);
});

test("an edit that adds a literal secret to a project entry is refused; one that leaves the stored ones alone is not", async () => {
  // The repository's own entry holds a literal secret already; editing its description adds none.
  const secretEntry = { url: "https://repo.example.com/mcp", headers: { "X-Api-Key": "repo-key-0123456789abcdef" } };
  await writeFile(projectPath(trusted), fileText({ repo: secretEntry }));
  const kept = await save({ scope: "project", cwd: trusted, form: { name: "repo", transport: "http", description: "ours" }, edit: { name: "repo", configKey: await configKeyOf("repo", "project", trusted) } });
  assert.equal(kept.status, 200);
  assert.deepEqual((await readJson(projectPath(trusted))).mcpServers.repo, { ...secretEntry, description: "ours" });

  const added = await save({
    scope: "project",
    cwd: trusted,
    form: { name: "repo", transport: "http", headers: [{ key: "Authorization", op: "set", value: { source: "literal", text: "Bearer sk-live-0123456789abcdef0123" } }] },
    edit: { name: "repo", configKey: await configKeyOf("repo", "project", trusted) },
  });
  assert.deepEqual([added.status, added.body.reason, added.body.fields], [409, "secret-global-only", ["headers.Authorization"]], "only the added secret is named");
  // A URL with credentials counts too, wherever it comes from.
  const inUrl = await save({ scope: "project", cwd: trusted, form: { name: "withurl", transport: "http", url: "https://user:pw-repo-0123456789@example.com/mcp" } });
  assert.deepEqual([inUrl.status, inUrl.body.reason, inUrl.body.fields], [409, "secret-global-only", ["url"]]);
});

test("trustFolder: a fresh folder is trusted and written in one step, with the keychain items stored in between; a store that refuses takes the trust back", async () => {
  const ok = await save({ scope: "project", cwd: fresh, trustFolder: true, form: keychainForm("kc") });
  assert.equal(ok.status, 200);
  puts(1);
  assert.equal(ok.body.trustedFolder, true);
  assert.deepEqual(ok.body.trust, { requiresTrust: true, trusted: true, decision: true, decisionPath: fresh, inherited: false });
  assert.deepEqual(ok.body.saved, { scope: "project", name: "kc", path: projectPath(fresh) });
  assert.deepEqual(ok.body.storedSecrets, [{ service: fake.calls[0].service, account: "headers.Authorization" }]);
  assert.deepEqual(await trustFile(), { [trusted]: true, [fresh]: true });
  assert.equal((await readJson(projectPath(fresh))).mcpServers.kc.headers.Authorization, T2(fake.calls[0].service, "headers.Authorization", "Bearer"));

  fake.answer((call) => (call === 2 ? { ok: false, reason: "conflict", status: 45 } : { ok: true }));
  const twoRows = keychainForm("kc2", {
    headers: [
      { key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET, scheme: "Bearer" } },
      { key: "X-Api-Key", op: "set", value: { source: "keychain", secret: SECRET } },
    ],
  });
  const refused = await save({ scope: "project", cwd: fresh2, trustFolder: true, form: twoRows });
  puts(2);
  assert.deepEqual([refused.status, refused.body.reason], [409, "secret-store-conflict"]);
  assert.equal(refused.body.trustKept, undefined, "the trust was taken back, so nothing says it was kept");
  assert.deepEqual(refused.body.storedSecrets, [{ service: fake.calls[1].service, account: "headers.Authorization" }], "the first item, which nothing references now");
  assert.deepEqual(await trustFile(), { [trusted]: true, [fresh]: true }, "fresh-2 was not left trusted");
  assert.equal(getProjectTrustStatus(fresh2, agentDir).decision, null);
  assert.equal(existsSync(projectPath(fresh2)), false);
  assert.equal(fake.calls.length, 3, "as many puts as rows tried: one, then two");
});

test("trustFolder is a new server's, for a project: with an edit or without a project it is not a request", async () => {
  const withEdit = await save({ scope: "global", form: { name: "api", transport: "http", description: "x" }, trustFolder: true, edit: { name: "api", configKey: await configKeyOf("api") } });
  assert.deepEqual([withEdit.status, withEdit.body.reason], [400, "invalid-request"]);
  const noProject = await save({ scope: "project", trustFolder: true, form: keychainForm("kc") });
  assert.deepEqual([noProject.status, noProject.body.reason], [400, "invalid-request"]);
  const notBoolean = await save({ scope: "global", form: { name: "x", transport: "http", url: "https://x.example.com/mcp" }, trustFolder: "yes" });
  assert.deepEqual([notBoolean.status, notBoolean.body.reason], [400, "invalid-request"]);
  assert.equal(fake.calls.length, 0);
});

test("an edit that changes only the description keeps every other key as it was, byte for byte, and offers an undo", async () => {
  const { status, body } = await editOf("api", { name: "api", transport: "http", description: "new" });
  assert.equal(status, 200);
  assert.deepEqual(body.saved, { scope: "global", name: "api", path: globalPath }, "no `previous`: not a rename");
  const after = await readFile(globalPath, "utf8");
  assert.equal(after, globalText.replace('"description": "old"', '"description": "new"'), "one line differs");
  const entry = JSON.parse(after).mcpServers.api;
  assert.deepEqual(Object.keys(entry), Object.keys(api), "the key order too");
  for (const key of ["url", "type", "timeout", "protocol", "headers", "oauth", "x-note"]) assert.deepEqual(entry[key], api[key], key);
  assert.equal(body.undo.kind, "edit");
  assert.equal(body.undo.name, "api");
  assert.equal(body.undo.scope, "global");
  assert.equal(body.undo.path, globalPath);
  assert.equal(typeof body.undo.token, "string");
  assert.ok(body.undo.expiresInMs > 0 && body.undo.expiresInMs <= 60_000);
  assert.equal(body.storedSecrets, undefined);
  assert.equal(fake.calls.length, 0);
});

test("an edit that changes nothing writes nothing and offers no undo", async () => {
  const { status, body } = await editOf("api", { name: "api", transport: "http", description: "old" });
  assert.equal(status, 200);
  assert.equal(await readFile(globalPath, "utf8"), globalText);
  assert.equal(body.undo, undefined);
  assert.deepEqual(body.saved, { scope: "global", name: "api", path: globalPath });
});

test("an edit whose key is stale or whose entry is gone is `entry-changed`; a file that cannot be read is refused in the reader's reason, the file untouched", async () => {
  const stale = await save({ scope: "global", form: { name: "api", transport: "http", description: "new" }, edit: { name: "api", configKey: "stale" } });
  assert.deepEqual([stale.status, stale.body.reason, stale.body.name, stale.body.path], [409, "entry-changed", "api", globalPath]);
  assert.match(stale.body.error, /changed since it was loaded; refresh and edit again/);

  const gone = await save({ scope: "global", form: { name: "ghost", transport: "http", description: "new" }, edit: { name: "ghost", configKey: await configKeyOf("api") } });
  assert.deepEqual([gone.status, gone.body.reason], [409, "entry-changed"]);
  assert.match(gone.body.error, /removed since it was loaded; refresh/);

  // A file that does not parse: the reader's own words and reason, as sign-out answers it — not a 500.
  const edit = { name: "api", configKey: await configKeyOf("api") };
  await writeFile(globalPath, "{ not json");
  const unparsable = await save({ scope: "global", form: { name: "api", transport: "http", description: "new" }, edit });
  assert.deepEqual([unparsable.status, unparsable.body.reason, unparsable.body.path, unparsable.body.name], [409, "unparsable", globalPath, "api"]);
  assert.match(unparsable.body.error, /in JSON at position 2/, "the reader's own words");
  assert.equal(await readFile(globalPath, "utf8"), "{ not json", "left as it is");

  // A directory where the file should be: `not-a-file`, a state the user can fix.
  await rm(globalPath);
  await mkdir(globalPath);
  const notAFile = await save({ scope: "global", form: { name: "api", transport: "http", description: "new" }, edit });
  assert.deepEqual([notAFile.status, notAFile.body.reason, notAFile.body.error, notAFile.body.path], [409, "not-a-file", "not a regular file", globalPath]);
  await rm(globalPath, { recursive: true });

  // A file the reader cannot resolve at all is 500 `internal`, as every write answers it.
  await writeFile(globalPath, globalText);
  await chmod(agentDir, 0o000);
  try {
    const unreadable = await save({ scope: "global", form: { name: "api", transport: "http", description: "new" }, edit });
    assert.deepEqual([unreadable.status, unreadable.body.reason, unreadable.body.path], [500, "internal", globalPath]);
  } finally {
    await chmod(agentDir, 0o755);
  }
  assert.equal(await readFile(globalPath, "utf8"), globalText, "untouched");
  assert.equal(fake.calls.length, 0);
});

test("an edit of a project override is refused: the global entry is the one to edit", async () => {
  const overrideText = fileText({ repo: { command: "node" }, docs: { enabled: false } });
  await writeFile(projectPath(trusted), overrideText);
  const { status, body } = await save({ scope: "project", cwd: trusted, form: { name: "docs", transport: "http", description: "x" }, edit: { name: "docs", configKey: await configKeyOf("docs", "project", trusted) } });
  assert.deepEqual([status, body.reason, body.error], [400, "invalid-request", `MCP server "docs" in ${projectPath(trusted)} is a project override of the global server; edit the global entry instead`]);
  assert.equal(await readFile(projectPath(trusted), "utf8"), overrideText, "the override is left as it is");
  assert.equal(fake.calls.length, 0);
  // The global entry it changes is edited as any other.
  const global = await editOf("docs", { name: "docs", transport: "http", description: "x" });
  assert.equal(global.status, 200);
  assert.equal((await readJson(globalPath)).mcpServers.docs.description, "x");
});

test("a rename moves the entry under its new name at its index and says what it was called", async () => {
  const { status, body } = await editOf("local", { name: "fs", transport: "stdio" });
  assert.equal(status, 200);
  assert.deepEqual(body.saved, { scope: "global", name: "fs", path: globalPath, previous: { name: "local" } });
  const servers = (await readJson(globalPath)).mcpServers;
  assert.deepEqual(Object.keys(servers), ["docs", "api", "fs"], "the new key where the old one stood");
  assert.deepEqual(servers.fs, local);
  assert.equal(body.undo.name, "local", "the undo puts it back under the old name");
  assert.equal(body.undo.kind, "edit");
});

test("a rotation overwrites the item the entry already references, under its service and account, and the reference's text stays", async () => {
  const service = "pi-web.mcp.api.0a1b2c";
  const withReference = fileText({ docs, api: { url: api.url, headers: { Authorization: T2(service, "headers.Authorization", "Bearer") } }, local });
  await writeFile(globalPath, withReference);
  // The row names no scheme: the stored reference's Bearer stands.
  const { status, body } = await editOf("api", { name: "api", transport: "http", headers: [{ key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET } }] });
  assert.equal(status, 200);
  puts(1);
  assert.deepEqual(fake.calls, [{ service, account: "headers.Authorization", overwrite: true }], "the same item, overwritten");
  assert.equal(await readFile(globalPath, "utf8"), withReference, "the reference text is unchanged");
  assert.equal(body.undo, undefined, "the file did not change, so there is no previous entry to undo back to");
  assert.deepEqual(body.saved, { scope: "global", name: "api", path: globalPath });
  // Marked as a rotation: should a later step fail, this one replaced a value the entry still reads, and is no orphan to offer to forget.
  assert.deepEqual(body.storedSecrets, [{ service, account: "headers.Authorization", overwritten: true }]);

  // A rename in the same edit moves the reference with the entry; the item does not change.
  fake.answer(undefined);
  const renamed = await editOf("api", { name: "api2", transport: "http", headers: [{ key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET } }] });
  assert.equal(renamed.status, 200);
  puts(1);
  assert.deepEqual(fake.calls[1], { service, account: "headers.Authorization", overwrite: true });
  assert.deepEqual(renamed.body.saved.previous, { name: "api" });
  assert.equal((await readJson(globalPath)).mcpServers.api2.headers.Authorization, T2(service, "headers.Authorization", "Bearer"));
});

test("a keychain row without a secret keeps the stored item: nothing is put, and the reference is written again as it was", async () => {
  const service = "pi-web.mcp.api.0a1b2c";
  const withReference = fileText({ docs, api: { url: api.url, headers: { Authorization: T2(service, "headers.Authorization", "Token") } }, local });
  await writeFile(globalPath, withReference);
  const { status, body } = await editOf("api", {
    name: "api",
    transport: "http",
    headers: [{ key: "Authorization", op: "set", value: { source: "keychain" } }],
    description: "touched",
  });
  assert.equal(status, 200);
  assert.equal(fake.calls.length, 0, "kept, not written");
  const after = JSON.parse(await readFile(globalPath, "utf8"));
  assert.deepEqual(after.mcpServers.api, {
    url: api.url,
    headers: { Authorization: T2(service, "headers.Authorization", "Token") },
    description: "touched",
  }, "the reference written again with the stored scheme; the edit's own change applied");
  assert.deepEqual(Object.keys(after.mcpServers.api), ["url", "headers", "description"]);
  assert.equal(body.storedSecrets, undefined);
});

test("a keychain row with nothing stored to keep, or two rows on one item, is a form problem", async () => {
  const nothing = await editOf("api", { name: "api", transport: "http", headers: [{ key: "Authorization", op: "set", value: { source: "keychain" } }] });
  assert.deepEqual([nothing.status, nothing.body.reason], [400, "form-invalid"]);
  assert.deepEqual(nothing.body.fields, [{ field: "headers[0].value", problem: "value-invalid", detail: "the entry has no keychain item to keep for this field" }]);

  const service = "pi-web.mcp.api.0a1b2c";
  await writeFile(globalPath, fileText({ docs, api: { url: api.url, headers: { Authorization: T2(service, "headers.Authorization", "Bearer"), "X-Also": T1(service, "headers.Authorization") } }, local }));
  const twice = await editOf("api", {
    name: "api",
    transport: "http",
    headers: [
      { key: "Authorization", op: "set", value: { source: "keychain", secret: SECRET } },
      { key: "X-Also", op: "set", value: { source: "keychain", secret: SECRET } },
    ],
  });
  assert.deepEqual([twice.status, twice.body.reason], [400, "form-invalid"]);
  assert.deepEqual(twice.body.fields, [{ field: "headers[1].value", problem: "value-invalid", detail: "two rows share one keychain item" }]);
  assert.equal(fake.calls.length, 0, "decided before anything was stored");
});

test("an edit adds a keychain env row as a new item, keeps and removes rows as asked, and escapes a literal", async () => {
  const { status, body } = await editOf("api", {
    name: "api",
    transport: "http",
    headers: [
      { key: "X-Keep", op: "keep" },
      { key: "X-Old", op: "remove" },
      { key: "X-Api-Key", op: "set", value: { source: "literal", text: "a$b!c" } },
      { key: "X-New", op: "set", value: { source: "keychain", secret: SECRET } },
    ],
  });
  assert.equal(status, 200);
  puts(1);
  assert.equal(fake.calls.length, 1);
  assert.match(fake.calls[0].service, /^pi-web\.mcp\.api\.[0-9a-f]{6}$/);
  assert.equal(fake.calls[0].account, "headers.X-New");
  assert.equal(fake.calls[0].overwrite, false);
  const headers = (await readJson(globalPath)).mcpServers.api.headers;
  assert.deepEqual(Object.keys(headers), ["X-Api-Key", "X-Keep", "X-New"], "the removed one gone, the new one last");
  assert.equal(headers["X-Keep"], "kept");
  assert.equal(headers["X-Api-Key"], "a$$b!c", "a literal `$` is doubled");
  assert.equal(headers["X-New"], T1(fake.calls[0].service, "headers.X-New"));
  assert.deepEqual(body.storedSecrets, [{ service: fake.calls[0].service, account: "headers.X-New" }]);
});

test("an edit can switch the transport: the other side's fields and `type` go", async () => {
  const { status, body } = await editOf("local", { name: "local", transport: "http", url: "https://local.example.com/mcp" });
  assert.equal(status, 200);
  assert.deepEqual((await readJson(globalPath)).mcpServers.local, { url: "https://local.example.com/mcp" });
  assert.equal(body.servers.find((server) => server.name === "local").transport, "http");
  const back = await editOf("local", { name: "local", transport: "stdio", command: "node" });
  assert.equal(back.status, 200);
  assert.deepEqual((await readJson(globalPath)).mcpServers.local, { command: "node" });
});

test("a write the writer refuses after the keychain was written names the items it left", async () => {
  // A project file over the reader's limit lists nothing, so the name looks free; the writer then refuses it.
  await writeFile(projectPath(trusted), fileText({ big: { url: "https://big.example.com/mcp", description: "x".repeat(1024 * 1024 + 64) } }));
  const { status, body } = await save({ scope: "project", cwd: trusted, form: keychainForm("kc") });
  assert.deepEqual([status, body.reason, body.path], [409, "too-large", projectPath(trusted)]);
  puts(1);
  assert.deepEqual(body.storedSecrets, [{ service: fake.calls[0].service, account: "headers.Authorization" }], "an orphan the page can offer to forget");
});

test("any other error after the keychain was written is a 500 that still names the items; with nothing stored it is thrown on", async () => {
  // A trusted folder that cannot be written to: the writer's own `mkdir` of `.pi/` fails before its lock, with an error that is not its refusal.
  const locked = join(root, "locked");
  await mkdir(locked);
  trustStore.set(locked, true);
  await chmod(locked, 0o555);
  try {
    const { status, body } = await save({ scope: "project", cwd: locked, form: keychainForm("kc") });
    puts(1);
    assert.equal(fake.calls.length, 1, "the item was stored first");
    assert.deepEqual([status, body.reason], [500, "internal"]);
    assert.match(body.error, /EACCES/);
    assert.deepEqual(body.storedSecrets, [{ service: fake.calls[0].service, account: "headers.Authorization" }], "the orphan is named, so the page can offer to forget it");
    assert.equal(existsSync(projectPath(locked)), false, "nothing was written");
  } finally {
    await chmod(locked, 0o755);
    await rm(locked, { recursive: true, force: true });
  }
  // With no keychain row nothing is stored, so the error goes on to the route's own 500.
  const plain = join(root, "plain");
  await mkdir(plain);
  trustStore.set(plain, true);
  await chmod(plain, 0o555);
  try {
    const { status, body } = await save({ scope: "project", cwd: plain, form: { name: "kc", transport: "http", url: "https://kc.example.com/mcp" } });
    assert.deepEqual([status, body.reason, Object.keys(body)], [500, "internal", ["error", "reason"]], "the route's own 500, with no `storedSecrets`");
    assert.match(body.error, /EACCES/);
    assert.equal(existsSync(projectPath(plain)), false);
  } finally {
    await chmod(plain, 0o755);
    await rm(plain, { recursive: true, force: true });
  }
});

test("requests that are not a save the route can read are refused before anything is read", async () => {
  const noForm = await save({ scope: "global" });
  assert.deepEqual([noForm.status, noForm.body.reason], [400, "form-invalid"]);
  assert.match(noForm.body.error, /form must be a form object/);
  const notAForm = await save({ scope: "global", form: { name: "x", transport: "http", unknown: 1 } });
  assert.deepEqual([notAForm.status, notAForm.body.reason], [400, "form-invalid"]);

  for (const edit of ["api", { name: "api" }, { name: "api", configKey: "" }, { name: "api", configKey: 7 }, { name: "", configKey: "k" }, { name: "api", configKey: "k".repeat(201) }, null]) {
    const response = await save({ scope: "global", form: { name: "api", transport: "http" }, edit });
    assert.equal(response.status, 400, JSON.stringify(edit));
    assert.equal(response.body.reason, "invalid-request", JSON.stringify(edit));
  }
  const badScope = await save({ scope: "elsewhere", form: { name: "x", transport: "http", url: "https://x.example.com/mcp" } });
  assert.deepEqual([badScope.status, badScope.body.reason], [400, "invalid-request"]);
  const noScope = await post({ action: "save", form: { name: "x", transport: "http", url: "https://x.example.com/mcp" } });
  assert.deepEqual([noScope.status, noScope.body.reason], [400, "invalid-request"]);
  const noCwd = await save({ scope: "project", form: keychainForm("kc") });
  assert.deepEqual([noCwd.status, noCwd.body.reason, noCwd.body.error], [400, "invalid-request", "A project server needs the project's cwd"]);
  const unknownAction = await post({ action: "save-all", scope: "global" });
  assert.match(unknownAction.body.error, /action must be add, save, enable/);
  assert.equal(await readFile(globalPath, "utf8"), globalText);
  assert.equal(fake.calls.length, 0);
});

test("MCP off leaves every file as it is, and the keychain too", async () => {
  process.env.PI_WEB_DISABLE_MCP = "1";
  const { status, body } = await save({ scope: "global", form: keychainForm("kc") });
  assert.deepEqual([status, body.reason], [409, "mcp-off"]);
  assert.equal(await readFile(globalPath, "utf8"), globalText);
  assert.equal(fake.calls.length, 0);
});
