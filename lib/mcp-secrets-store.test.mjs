import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { createMacKeychainStore, macKeychainStore, newKeychainSuffix } = await jiti.import("./mcp-secrets-store.ts");
const { KEYCHAIN_SERVICE_PREFIX, SECRET_TEXT_MAX, SECURITY_TOOL } = await jiti.import("./mcp-secret-sources.ts");

const TIMEOUT_MS = 10_000;
const ITEM = { service: `${KEYCHAIN_SERVICE_PREFIX}demo.abc123`, account: "headers.Authorization" };

/** A stand-in for `security`: records every spawn and answers as told (one result, or one per call). */
function fakeSecurity(answer = { status: 0 }) {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return typeof answer === "function" ? answer(args, calls.length) : answer;
  };
  return { calls, run };
}

/** The macOS store over a fake spawn: the login keychain (no path) unless given. */
const storeOver = (run, options = {}) => createMacKeychainStore({ platform: "darwin", run, ...options });

/** The refusals of one spawn result, in put / exists / remove order. */
function refusalsOf(result) {
  const store = storeOver(fakeSecurity(result).run);
  return Promise.all([store.put(ITEM, "s3cr3t", { overwrite: true }), store.exists(ITEM), store.remove(ITEM)]);
}

test("put: argv mode, -U only to overwrite, -w right before the secret that closes the list", async () => {
  const { calls, run } = fakeSecurity();
  const store = storeOver(run);
  const item = { ...ITEM, label: "pi-web: demo › headers.Authorization", comment: "a comment", description: "a description" };
  assert.deepEqual(await store.put(item, "s3cr3t", { overwrite: false }), { ok: true });
  assert.deepEqual(await store.put(item, "s3cr3t", { overwrite: true }), { ok: true });
  assert.equal(calls.length, 2);
  const [created, overwritten] = calls;
  for (const call of calls) {
    assert.equal(call.command, SECURITY_TOOL);
    assert.deepEqual(call.options, { timeoutMs: TIMEOUT_MS });
    // The secret is -w's own argument, so there is never a -w that would prompt for one.
    assert.equal(call.args[call.args.indexOf("-w") + 1], "s3cr3t");
    assert.equal(call.args.at(-1), "s3cr3t");
    assert.equal(call.args.filter((arg) => arg === "s3cr3t").length, 1);
  }
  assert.deepEqual(created.args, [
    "add-generic-password", "-a", ITEM.account, "-s", ITEM.service,
    "-l", "pi-web: demo › headers.Authorization", "-j", "a comment", "-D", "a description",
    "-w", "s3cr3t",
  ]);
  assert.deepEqual(overwritten.args, [
    "add-generic-password", "-a", ITEM.account, "-s", ITEM.service,
    "-l", "pi-web: demo › headers.Authorization", "-j", "a comment", "-D", "a description",
    "-U", "-w", "s3cr3t",
  ]);
});

test("put: the label, comment and description Pi Web gives an item it creates", async () => {
  const { calls, run } = fakeSecurity();
  assert.deepEqual(await storeOver(run).put(ITEM, "s", { overwrite: true }), { ok: true });
  assert.deepEqual(calls[0].args, [
    "add-generic-password", "-a", ITEM.account, "-s", ITEM.service,
    "-l", `pi-web: ${ITEM.service}`, "-j", "Created by Pi Web (Settings › MCP)", "-D", "Pi Web MCP secret",
    "-U", "-w", "s",
  ]);
});

test("exists: reads the item's presence only, never with -w", async () => {
  const { calls, run } = fakeSecurity({ status: 44 });
  assert.deepEqual(await storeOver(run).exists(ITEM), { ok: true, exists: false });
  assert.deepEqual(calls[0], {
    command: SECURITY_TOOL,
    args: ["find-generic-password", "-a", ITEM.account, "-s", ITEM.service],
    options: { timeoutMs: TIMEOUT_MS },
  });
  assert.equal(calls[0].args.includes("-w"), false);
  assert.equal(calls[0].args.includes("-g"), false);
});

test("remove: deletes by service and account", async () => {
  const { calls, run } = fakeSecurity();
  assert.deepEqual(await storeOver(run).remove(ITEM), { ok: true });
  assert.deepEqual(calls[0].args, ["delete-generic-password", "-a", ITEM.account, "-s", ITEM.service]);
});

test("an explicit keychain path is the last argument of every call; the timeout is configurable", async () => {
  const keychainPath = "/tmp/pi-web-test/probe.keychain-db";
  const { calls, run } = fakeSecurity();
  const store = storeOver(run, { keychainPath, timeoutMs: 2500 });
  await store.put(ITEM, "s3cr3t", { overwrite: true });
  await store.exists(ITEM);
  await store.remove(ITEM);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.args.at(-1), keychainPath);
    assert.equal(call.args.filter((arg) => arg === keychainPath).length, 1);
    assert.deepEqual(call.options, { timeoutMs: 2500 });
  }
  // -w still holds the secret; the path follows it.
  assert.deepEqual(calls[0].args.slice(-3), ["-w", "s3cr3t", keychainPath]);
  assert.deepEqual(calls[1].args, ["find-generic-password", "-a", ITEM.account, "-s", ITEM.service, keychainPath]);
  assert.deepEqual(calls[2].args, ["delete-generic-password", "-a", ITEM.account, "-s", ITEM.service, keychainPath]);
});

// Every shape the spawn reports, and what each operation makes of it. The
// order of reading is the same for all three: the tool is missing, it timed
// out (ETIMEDOUT, or killed by spawnSync's SIGTERM), any other error, then the
// exit status (45 only matters to put, 44 to exists and remove).
const SHAPES = [
  ["exit 0", { status: 0 }, { ok: true }, { ok: true, exists: true }, { ok: true }],
  ["exit 45", { status: 45 }, { ok: false, reason: "conflict", status: 45 }, { ok: false, reason: "failed", status: 45 }, { ok: false, reason: "failed", status: 45 }],
  ["exit 44", { status: 44 }, { ok: false, reason: "failed", status: 44 }, { ok: true, exists: false }, { ok: true }],
  ["exit 1", { status: 1 }, { ok: false, reason: "failed", status: 1 }, { ok: false, reason: "failed", status: 1 }, { ok: false, reason: "failed", status: 1 }],
  ["ENOENT", { status: null, error: { code: "ENOENT" } }, { ok: false, reason: "unavailable" }, { ok: false, reason: "unavailable" }, { ok: false, reason: "unavailable" }],
  ["ETIMEDOUT with SIGTERM", { status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT" } }, { ok: false, reason: "timeout" }, { ok: false, reason: "timeout" }, { ok: false, reason: "timeout" }],
  ["SIGTERM alone", { status: null, signal: "SIGTERM" }, { ok: false, reason: "timeout" }, { ok: false, reason: "timeout" }, { ok: false, reason: "timeout" }],
  ["another error", { status: null, error: { code: "EACCES" } }, { ok: false, reason: "failed" }, { ok: false, reason: "failed" }, { ok: false, reason: "failed" }],
  ["an error before a status", { status: 1, error: {} }, { ok: false, reason: "failed" }, { ok: false, reason: "failed" }, { ok: false, reason: "failed" }],
  ["no status and no error", { status: null }, { ok: false, reason: "failed" }, { ok: false, reason: "failed" }, { ok: false, reason: "failed" }],
];

test("results: every spawn shape maps to the same refusals in put, exists and remove", async () => {
  for (const [name, result, put, exists, remove] of SHAPES) {
    assert.deepEqual(await refusalsOf(result), [put, exists, remove], name);
  }
});

test("results: no outcome carries what `security` printed, since it echoes its arguments", async () => {
  const leak = "SECURITY_ECHOED_-w_s3cr3t";
  const store = storeOver(fakeSecurity({ status: 36, stdout: leak, stderr: leak }).run);
  for (const outcome of [await store.put(ITEM, "s3cr3t", { overwrite: true }), await store.exists(ITEM), await store.remove(ITEM)]) {
    assert.equal(JSON.stringify(outcome).includes(leak), false, JSON.stringify(outcome));
    assert.equal(JSON.stringify(outcome).includes("s3cr3t"), false, JSON.stringify(outcome));
  }
});

test("guards: a name that is not an identity refuses put, exists and remove before anything spawns", async () => {
  const { calls, run } = fakeSecurity();
  const store = storeOver(run);
  const items = [
    { ...ITEM, service: "pi-web.mcp.d emo" },
    { ...ITEM, service: "pi-web.mcp.demo.abc123\n" },
    { ...ITEM, account: "headers.Authoriza'tion" },
    { ...ITEM, account: "" },
    { ...ITEM, service: "" },
    { service: 5, account: ITEM.account },
    { account: ITEM.account },
    null,
  ];
  for (const item of items) {
    for (const outcome of [await store.put(item, "s3cr3t", { overwrite: true }), await store.exists(item), await store.remove(item)]) {
      assert.deepEqual(outcome, { ok: false, reason: "invalid-item" }, JSON.stringify(item));
    }
  }
  assert.equal(calls.length, 0);
});

test("guards: a service Pi Web does not own is not written (invalid-item) and not deleted (not-managed); exists only asks", async () => {
  const { calls, run } = fakeSecurity();
  const store = storeOver(run);
  const foreign = { service: "pi-strata-hub-key", account: "henry" };
  assert.deepEqual(await store.put(foreign, "s3cr3t", { overwrite: true }), { ok: false, reason: "invalid-item" });
  assert.deepEqual(await store.remove(foreign), { ok: false, reason: "not-managed" });
  assert.equal(calls.length, 0, "nothing spawned for the refusals");
  // Whether an item exists leaks nothing and changes nothing, so any identity may be asked about.
  assert.deepEqual(await store.exists(foreign), { ok: true, exists: true });
  assert.equal(calls.length, 1);
});

test("guards: a secret that cannot make the round trip through the keychain is refused before the spawn", async () => {
  const { calls, run } = fakeSecurity();
  const store = storeOver(run);
  const secrets = [
    ["", "empty"],
    ["x".repeat(SECRET_TEXT_MAX + 1), "too-long"],
    ["密钥", "not-printable-ascii"],
    ["tab\there", "not-printable-ascii"],
    [" padded", "edge-whitespace"],
    ["padded ", "edge-whitespace"],
    [5, "empty"],
  ];
  for (const [secret, problem] of secrets) {
    assert.deepEqual(await store.put(ITEM, secret, { overwrite: true }), { ok: false, reason: "invalid-secret", problem }, String(secret));
  }
  assert.equal(calls.length, 0);
  // The item is checked before the secret.
  assert.deepEqual(await store.put({ ...ITEM, account: "no good" }, "", { overwrite: true }), { ok: false, reason: "invalid-item" });
  // Everything `security` prints as it stands: a leading dash, quotes, `$`, a backtick.
  assert.deepEqual(await store.put(ITEM, `-w '$HOME' \`x\``, { overwrite: true }), { ok: true });
  assert.equal(calls.length, 1);
});

test("available(): not on another platform; a missing tool, unless the spawn is injected", () => {
  assert.deepEqual(createMacKeychainStore({ platform: "linux" }).available(), { ok: false, reason: "not-macos" });
  assert.deepEqual(createMacKeychainStore({ platform: "win32" }).available(), { ok: false, reason: "not-macos" });
  assert.deepEqual(createMacKeychainStore({ platform: "darwin", securityPath: "/nonexistent/security" }).available(), { ok: false, reason: "tool-missing" });
  assert.deepEqual(createMacKeychainStore({ platform: "darwin", securityPath: "/nonexistent/security", run: fakeSecurity().run }).available(), { ok: true });
  assert.deepEqual(storeOver(fakeSecurity().run).available(), { ok: true });
  if (process.platform === "darwin" && existsSync(SECURITY_TOOL)) {
    assert.deepEqual(macKeychainStore.available(), { ok: true });
  }
  assert.equal(macKeychainStore.id, "keychain");
  assert.equal(storeOver(fakeSecurity().run).id, "keychain");
});

test("newKeychainSuffix(): six lowercase hex characters, never the same twice in a row of draws", () => {
  const suffixes = Array.from({ length: 20 }, () => newKeychainSuffix());
  for (const suffix of suffixes) assert.match(suffix, /^[0-9a-f]{6}$/);
  assert.equal(new Set(suffixes).size, 20);
});

// The real `security`, only when asked for (`PI_WEB_TEST_KEYCHAIN=1`) and only
// on macOS, and only ever against a scratch keychain: never the prompt mode,
// never the login keychain. `create-keychain` may add the scratch keychain to
// the user's search list, so the list is compared before and after and put
// back when it differs (which fails the test), and the login keychain is asked
// — without -w, on the default search list — whether anything of ours is left.
test(
  "opt-in: the real `security` on a scratch keychain",
  { skip: process.env.PI_WEB_TEST_KEYCHAIN !== "1" || process.platform !== "darwin" ? "set PI_WEB_TEST_KEYCHAIN=1 on macOS" : false },
  async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-mcp-secrets-store-")));
    const keychainPath = join(dir, "probe.keychain-db");
    assert.equal(existsSync(keychainPath), false, `an old scratch keychain is still in ${dir}`);
    const security = (args) => spawnSync(SECURITY_TOOL, args, { encoding: "utf8", timeout: TIMEOUT_MS });
    const listKeychains = () => security(["list-keychains", "-d", "user"]).stdout;
    const before = listKeychains();
    const service = `${KEYCHAIN_SERVICE_PREFIX}test.${newKeychainSuffix()}`;
    const item = { service, account: "env.API_KEY" };

    t.after(() => {
      // Off the search list and off the disk, then the two checks.
      security(["delete-keychain", keychainPath]);
      rmSync(dir, { recursive: true, force: true });
      const after = listKeychains();
      if (after !== before) {
        const paths = [...before.matchAll(/"([^"]+)"/g)].map(([, path]) => path);
        security(["list-keychains", "-d", "user", "-s", ...paths]);
        assert.fail(`the keychain search list changed and was put back:\nbefore:\n${before}after:\n${after}`);
      }
      const residue = security(["find-generic-password", "-s", service, "-a", item.account]);
      assert.equal(residue.status, 44, `the login keychain holds ${service} (rc ${residue.status}):\n${residue.stdout}`);
      assert.equal(existsSync(keychainPath), false, "the scratch keychain file is gone");
    });

    const created = security(["create-keychain", "-p", randomBytes(16).toString("hex"), keychainPath]);
    assert.equal(created.status, 0, `create-keychain: ${created.stderr}`);
    const store = createMacKeychainStore({ keychainPath });
    assert.deepEqual(await store.put(item, "s3cr3t", { overwrite: false }), { ok: true });
    assert.deepEqual(await store.put(item, "other", { overwrite: false }), { ok: false, reason: "conflict", status: 45 });
    assert.deepEqual(await store.put(item, "rotated", { overwrite: true }), { ok: true });
    assert.deepEqual(await store.exists(item), { ok: true, exists: true });
    assert.deepEqual(await store.remove(item), { ok: true });
    assert.deepEqual(await store.exists(item), { ok: true, exists: false });
    assert.deepEqual(await store.remove(item), { ok: true });
  },
);
