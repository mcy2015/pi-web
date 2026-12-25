import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  addMcpFormRow,
  defaultSchemeFor,
  defaultSourceFor,
  emptyMcpFormUi,
  followSourceDefaults,
  formOutcomeActions,
  isMcpFormFieldProblems,
  keychainAvailable,
  mcpFormEditBlock,
  mcpFormEditConnectsChanged,
  mcpFormEditValuesChanged,
  mcpFormFailureClosesEditor,
  mcpFormFailureText,
  mcpFormFieldProblems,
  mcpFormOrphanedSecrets,
  mcpFormPreviewRows,
  mcpFormRefusalKey,
  mcpFormRenameWarning,
  mcpFormSubmitBlock,
  mcpFormTarget,
  mcpFormUiFromServer,
  removeMcpFormRow,
  renameMcpFormRow,
  replaceMcpFormRow,
  restoreMcpFormRow,
  setMcpFormRowScheme,
  setMcpFormRowSource,
  setMcpFormRowValue,
  submitBlockKey,
  submitBlockText,
  toFormPayload,
  toSaveRequest,
  valueIsSecret,
} = await jiti.import("./mcp-server-form-helpers.ts");
const { SECRET_MASK } = await jiti.import("@/lib/mcp-secrets.ts");
const { formProblems } = await jiti.import("@/lib/mcp-form.ts");
const { translateMessage } = await jiti.import("@/lib/i18n/format.ts");
const { getLocalePlugin, getSupportedLocales } = await jiti.import("@/lib/i18n/registry.ts");

const messages = Object.fromEntries(getSupportedLocales().map((id) => [id, getLocalePlugin(id).messages]));
const en = getLocalePlugin("en").messages;
const t = (key, params) => translateMessage("en", key, messages, params);
const hasText = (key) => typeof en[key] === "string" && en[key].length > 0;

const globalFile = { scope: "global", path: "/Users/me/.pi/agent/mcp.json", exists: true, problems: [] };
const projectFile = { scope: "project", path: "/Users/me/repo/.pi/mcp.json", exists: false, problems: [] };
const cwd = "/Users/me/repo";
const fresh = { requiresTrust: false, trusted: true, decision: null, inherited: false };
const trusted = { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false };
const untrusted = { requiresTrust: true, trusted: false, decision: null, inherited: false };

/** The overview as `McpAddServer.test.mjs` builds it: a fresh project folder by default, no servers. */
function overview(project = { cwd, trust: fresh, trustFolder: { allowed: true } }, overrides = {}) {
  return {
    mcp: { available: true },
    codemode: { sandbox: { state: "available" }, builtinDisabled: false, preference: "automatic" },
    files: [globalFile, projectFile],
    servers: [],
    ...(project ? { project } : {}),
    ...overrides,
  };
}

const storesOk = { stores: { keychain: { available: true } } };
const storesOff = { stores: { keychain: { available: false, reason: "not-macos" } } };
const context = (data = overview(), stores = storesOk, at = cwd) => ({ data, cwd: at, stores });

/** A remote server that is complete as it is: every block below adds exactly one thing to it. `form` patches its form; `extra` the state around it. */
const complete = (form = {}, extra = {}) => ({ ...emptyMcpFormUi("global"), ...extra, form: { name: "docs", transport: "http", url: "https://docs.example.com/mcp", ...form } });
/** A literal row with a stable id of its own, as the UI keeps rows. */
const literal = (key, text, id = `r-${key}`) => ({ key: id, sourceTouched: false, row: { key, op: "set", value: { source: "literal", text } } });
const keychain = (key, secret, extra = {}) => ({ key: `r-${key}`, sourceTouched: true, row: { key, op: "set", value: { source: "keychain", secret, ...extra } } });
const stdio = (overrides = {}) => ({ ...emptyMcpFormUi("global"), form: { name: "docs", transport: "stdio", command: "npx" }, ...overrides });

// ---------------------------------------------------------------------------
// Sources

test("a row's default source is the keychain for a secret's name when the keychain can be written, literal text otherwise", () => {
  for (const keychainAvailable of [true, false]) {
    const source = (kind, key) => defaultSourceFor(kind, key, keychainAvailable);
    // Names `isSecretName()` knows, by a word or by a suffix.
    assert.equal(source("env", "API_KEY"), keychainAvailable ? "keychain" : "literal");
    assert.equal(source("env", "GITHUB_TOKEN"), keychainAvailable ? "keychain" : "literal");
    assert.equal(source("env", "GITHUBTOKEN"), keychainAvailable ? "keychain" : "literal", "a word ending in a credential word");
    assert.equal(source("header", "X-Api-Key"), keychainAvailable ? "keychain" : "literal");
    // Any spelling of the Authorization header, and the client secret, which has no name at all.
    assert.equal(source("header", "Authorization"), keychainAvailable ? "keychain" : "literal");
    assert.equal(source("header", "authorization"), keychainAvailable ? "keychain" : "literal");
    assert.equal(source("oauth-client-secret", ""), keychainAvailable ? "keychain" : "literal");
    // A plain name, or one that describes where a credential lives rather than holding one.
    assert.equal(source("env", "LOG_LEVEL"), "literal");
    assert.equal(source("env", "NODE_ENV"), "literal");
    assert.equal(source("env", "API_KEY_FILE"), "literal", "a qualifier after the credential word");
    assert.equal(source("env", "TOKEN_URL"), "literal");
    assert.equal(source("header", "Content-Type"), "literal");
  }
});

test("only an Authorization header sends its keychain secret with a scheme, Bearer by default", () => {
  assert.equal(defaultSchemeFor("header", "Authorization"), "Bearer");
  assert.equal(defaultSchemeFor("header", "authorization"), "Bearer");
  assert.equal(defaultSchemeFor("header", "Proxy-Authorization"), undefined);
  assert.equal(defaultSchemeFor("header", "X-Api-Key"), undefined);
  assert.equal(defaultSchemeFor("env", "Authorization"), undefined);
  assert.equal(defaultSchemeFor("oauth-client-secret", ""), undefined);
});

test("the value box is a password box for a keychain secret, or literal text under a secret's name, whatever the row", () => {
  assert.equal(valueIsSecret("env", "API_KEY", { source: "keychain" }), true);
  assert.equal(valueIsSecret("env", "LOG_LEVEL", { source: "keychain" }), true, "a keychain secret is a secret even under a plain name");
  assert.equal(valueIsSecret("env", "API_KEY", { source: "literal", text: "x" }), true);
  assert.equal(valueIsSecret("header", "Authorization", { source: "literal", text: "x" }), true);
  assert.equal(valueIsSecret("oauth-client-secret", "", { source: "literal", text: "x" }), true);
  assert.equal(valueIsSecret("env", "LOG_LEVEL", { source: "literal", text: "debug" }), false);
  assert.equal(valueIsSecret("header", "Accept", { source: "literal", text: "application/json" }), false);
  // A variable's name or a command is not the secret itself.
  assert.equal(valueIsSecret("env", "API_KEY", { source: "env", variable: "KEY" }), false);
  assert.equal(valueIsSecret("header", "Authorization", { source: "command", command: "token" }), false);
  // A carried secret: literal text that was the keychain's, under a name that is nobody's secret. The mark alone does it,
  // and only for text that is there; another source's value is never hidden by it.
  assert.equal(valueIsSecret("env", "MY_CREDS", { source: "literal", text: "s3cr3t" }, true), true);
  assert.equal(valueIsSecret("env", "MY_CREDS", { source: "literal", text: "s3cr3t" }, false), false);
  assert.equal(valueIsSecret("env", "MY_CREDS", { source: "literal", text: "" }, true), false, "an emptied box holds nothing to hide");
  assert.equal(valueIsSecret("env", "MY_CREDS", { source: "env", variable: "KEY" }, true), false);
});

test("the keychain counts as writable only once the stores answered that it is", () => {
  assert.equal(keychainAvailable(null), false);
  assert.equal(keychainAvailable(storesOff), false);
  assert.equal(keychainAvailable(storesOk), true);
});

// ---------------------------------------------------------------------------
// Rows

test("a row follows its name until the user picks a source; the typed text travels between the two boxes that share it", () => {
  // Added empty: literal, untouched.
  let state = addMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "env"), "env");
  assert.deepEqual(state.env.map((ui) => ui.key), ["r1", "r2"]);
  assert.deepEqual(state.env[0].row, { key: "", op: "set", value: { source: "literal", text: "" } });
  assert.deepEqual(state.headers, [], "the header list is another list");
  // Typed as literal text under a secret's name: the default for the name is the keychain, so the text becomes the secret.
  state = setMcpFormRowValue(state, "env", 0, { source: "literal", text: "s3cr3t" });
  state = renameMcpFormRow(state, "env", 0, "API_KEY", true);
  assert.deepEqual(state.env[0], { key: "r1", sourceTouched: false, row: { key: "API_KEY", op: "set", value: { source: "keychain", secret: "s3cr3t" } } });
  // Renamed to a plain name: back to literal text, the secret with it.
  state = renameMcpFormRow(state, "env", 0, "LOG_LEVEL", true);
  assert.deepEqual(state.env[0].row, { key: "LOG_LEVEL", op: "set", value: { source: "literal", text: "s3cr3t" } });
  // The same name with no keychain to write stays literal.
  assert.deepEqual(renameMcpFormRow(state, "env", 0, "API_KEY", false).env[0].row.value, { source: "literal", text: "s3cr3t" });
  // An Authorization header picks up the default scheme on the way to the keychain, and keeps it on the way back.
  state = addMcpFormRow(state, "header");
  state = renameMcpFormRow(state, "header", 0, "Authorization", true);
  state = setMcpFormRowValue(state, "header", 0, { source: "literal", text: "tok" });
  state = setMcpFormRowSource(state, "header", 0, "keychain");
  assert.deepEqual(state.headers[0], { key: "r1", sourceTouched: true, row: { key: "Authorization", op: "set", value: { source: "keychain", secret: "tok", scheme: "Bearer" } } });
  assert.deepEqual(setMcpFormRowSource(state, "header", 0, "literal").headers[0].row.value, { source: "literal", text: "tok" });
  // Once the user picked a source, the name leaves it alone.
  state = renameMcpFormRow(setMcpFormRowSource(state, "env", 0, "env"), "env", 0, "API_KEY", true);
  assert.deepEqual(state.env[0], { key: "r1", sourceTouched: true, row: { key: "API_KEY", op: "set", value: { source: "env", variable: "" } } });
  // A variable or a command starts empty when switched to; only the text box literal and keychain share keeps its text.
  state = setMcpFormRowValue(state, "env", 0, { source: "env", variable: "KEY" });
  assert.deepEqual(setMcpFormRowSource(state, "env", 0, "command").env[0].row.value, { source: "command", command: "" });
  assert.deepEqual(setMcpFormRowSource(setMcpFormRowSource(state, "env", 0, "literal"), "env", 0, "env").env[0].row.value, { source: "env", variable: "" });
  // The scheme is a keychain row's alone: the secret alone is T1, and only a header row may carry one in the preview.
  state = setMcpFormRowScheme(state, "header", 0, "Basic");
  assert.deepEqual(state.headers[0].row.value, { source: "keychain", secret: "tok", scheme: "Basic" });
  assert.deepEqual(setMcpFormRowScheme(state, "header", 0, undefined).headers[0].row.value, { source: "keychain", secret: "tok" });
  assert.equal(setMcpFormRowScheme(setMcpFormRowSource(state, "header", 0, "literal"), "header", 0, "Basic").headers[0].row.value.scheme, undefined);
  // Removing a row is by index; the client secret is not a list.
  state = removeMcpFormRow(state, "env", 0);
  assert.deepEqual(state.env.map((ui) => ui.key), ["r2"]);
  assert.deepEqual(removeMcpFormRow(state, "env", 5), state, "an index that is not there removes nothing");
});

test("a secret the keychain box held stays a secret in the literal box, under whatever name, until the user empties the box", () => {
  // The keychain's secret, switched to literal text: carried, so still a password box and still masked in the preview.
  let state = setMcpFormRowSource(renameMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "env"), "env", 0, "API_KEY", true), "env", 0, "keychain");
  state = setMcpFormRowValue(state, "env", 0, { ...state.env[0].row.value, secret: "s3cr3t" });
  state = setMcpFormRowSource(state, "env", 0, "literal");
  assert.deepEqual(state.env[0], { key: "r1", sourceTouched: true, carriedSecret: true, row: { key: "API_KEY", op: "set", value: { source: "literal", text: "s3cr3t" } } });
  assert.equal(valueIsSecret("env", "API_KEY", state.env[0].row.value, state.env[0].carriedSecret), true);
  // Renamed to a name that is nobody's secret: carried still, so not shown as plain text.
  state = renameMcpFormRow(state, "env", 0, "MY_CREDS", true);
  assert.equal(state.env[0].carriedSecret, true);
  assert.equal(valueIsSecret("env", "MY_CREDS", state.env[0].row.value, state.env[0].carriedSecret), true, "keychain → literal, then a plain name: still a secret");
  // The same by the default: an untouched keychain row renamed to a plain name becomes literal text, carried.
  const byDefault = renameMcpFormRow(renameMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "env"), "env", 0, "API_KEY", true), "env", 0, "LOG_LEVEL", true);
  assert.deepEqual(byDefault.env[0], { key: "r1", sourceTouched: false, carriedSecret: true, row: { key: "LOG_LEVEL", op: "set", value: { source: "literal", text: "" } } });
  assert.equal(valueIsSecret("env", "LOG_LEVEL", byDefault.env[0].row.value, true), false, "nothing was in the box, so nothing is hidden");
  // The preview masks it, under the plain name too; the payload still carries the text, as the save needs it.
  const masked = mcpFormPreviewRows({ ...stdio(), env: state.env }, t);
  assert.equal(masked.find((row) => row.label === "env.MY_CREDS").value, SECRET_MASK);
  assert.ok(!JSON.stringify(masked).includes("s3cr3t"), "the preview never shows it");
  assert.deepEqual(toFormPayload({ ...stdio(), env: state.env }).env, [{ key: "MY_CREDS", op: "set", value: { source: "literal", text: "s3cr3t" } }]);
  // The user types into the box: a keystroke on the pasted secret keeps it a password box (most of the text is still the secret);
  // emptying the box ends the carrying, so what is typed next is shown as text under a plain name.
  state = setMcpFormRowValue(state, "env", 0, { source: "literal", text: "s3cr3t2" });
  assert.equal(state.env[0].carriedSecret, true, "still carried while the box holds text");
  assert.equal(valueIsSecret("env", "MY_CREDS", state.env[0].row.value, state.env[0].carriedSecret), true);
  state = setMcpFormRowValue(state, "env", 0, { source: "literal", text: "" });
  assert.deepEqual(state.env[0], { key: "r1", sourceTouched: true, row: { key: "MY_CREDS", op: "set", value: { source: "literal", text: "" } } }, "the mark is gone");
  assert.equal(valueIsSecret("env", "MY_CREDS", state.env[0].row.value, state.env[0].carriedSecret), false);
  // Another source leaves nothing literal to carry: the mark goes with the text, and does not come back with the box.
  let switched = setMcpFormRowSource(renameMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "env"), "env", 0, "API_KEY", true), "env", 0, "keychain");
  switched = setMcpFormRowSource(switched, "env", 0, "literal");
  assert.equal(switched.env[0].carriedSecret, true);
  switched = setMcpFormRowSource(switched, "env", 0, "env");
  assert.equal("carriedSecret" in switched.env[0], false, "a variable carries no text");
  assert.deepEqual(setMcpFormRowSource(switched, "env", 0, "literal").env[0], { key: "r1", sourceTouched: true, row: { key: "API_KEY", op: "set", value: { source: "literal", text: "" } } }, "back to an empty literal box: nothing carried");
  // Text typed by the user under a secret's name is masked by that name alone; the name gone, it is plain text.
  const typed = setMcpFormRowValue(renameMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "env"), "env", 0, "API_KEY", false), "env", 0, { source: "literal", text: "sk-live" });
  assert.equal(valueIsSecret("env", "API_KEY", typed.env[0].row.value), true);
  assert.equal(valueIsSecret("env", "LOG_LEVEL", renameMcpFormRow(typed, "env", 0, "LOG_LEVEL", false).env[0].row.value), false, "typed as text, never the keychain's");
});

test("a keychain row loses its scheme when it is renamed to something that is not an Authorization header", () => {
  // The user set the source: the name leaves it alone, but a scheme belongs to an Authorization header alone.
  let state = setMcpFormRowSource(renameMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "header"), "header", 0, "Authorization", true), "header", 0, "keychain");
  state = setMcpFormRowValue(state, "header", 0, { source: "keychain", secret: "tok", scheme: "Bearer" });
  assert.deepEqual(renameMcpFormRow(state, "header", 0, "X-Api-Key", true).headers[0].row, { key: "X-Api-Key", op: "set", value: { source: "keychain", secret: "tok" } });
  // Any spelling of the header keeps it; so does a secret-free keychain value (nothing to strip).
  assert.deepEqual(renameMcpFormRow(state, "header", 0, "authorization", true).headers[0].row.value, { source: "keychain", secret: "tok", scheme: "Bearer" });
  assert.deepEqual(renameMcpFormRow(state, "header", 0, "AUTHORIZATION", true).headers[0].row.value, { source: "keychain", secret: "tok", scheme: "Bearer" });
  // The default's path too: an untouched Authorization row (Bearer picked up on the way to the keychain) renamed to another
  // secret's name keeps the keychain and loses the scheme; a plain name becomes literal text.
  const untouched = renameMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "header"), "header", 0, "Authorization", true);
  assert.equal(untouched.headers[0].row.value.scheme, "Bearer");
  assert.deepEqual(renameMcpFormRow(untouched, "header", 0, "X-Api-Key", true).headers[0].row.value, { source: "keychain" });
  assert.deepEqual(renameMcpFormRow(untouched, "header", 0, "Accept", true).headers[0].row.value, { source: "literal", text: "" });
});

test("the defaults are re-followed when the keychain's availability arrives, or a name was typed before it did", () => {
  const typed = setMcpFormRowValue(renameMcpFormRow(addMcpFormRow(emptyMcpFormUi("global"), "env"), "env", 0, "API_KEY", false), "env", 0, { source: "literal", text: "s3cr3t" });
  const before = followSourceDefaults(typed, false);
  assert.equal(before, typed, "nothing to change: the same object");
  const after = followSourceDefaults(typed, true);
  assert.deepEqual(after.env[0].row.value, { source: "keychain", secret: "s3cr3t" });
  // A row the user decided stays as decided, whatever the name or the store; the untouched client secret follows the store still.
  const decided = setMcpFormRowSource(typed, "env", 0, "literal");
  const followed = followSourceDefaults(decided, true);
  assert.equal(followed.env[0], decided.env[0], "the same row object");
  assert.deepEqual(followed.clientSecret.row.value, { source: "keychain" });
  // The client secret follows too: untouched, it is the keychain's once the store can be written.
  assert.deepEqual(followSourceDefaults(emptyMcpFormUi("global"), true).clientSecret.row.value, { source: "keychain" });
  assert.deepEqual(followSourceDefaults(emptyMcpFormUi("global"), false).clientSecret.row.value, { source: "literal", text: "" });
});

// ---------------------------------------------------------------------------
// The payload

test("the payload carries only what the server's type reads: empty scalars and the other type's fields are left out", () => {
  // Everything optional left empty or at its default: the name and the type alone.
  assert.deepEqual(toFormPayload(complete({ url: "  ", description: "", timeout: "", enabled: true, exposure: "codemode", protocol: "auto" })), { name: "docs", transport: "http" });
  // A remote server: the command, arguments, working directory and env stay in the form for a switch back, but are not sent.
  const http = toFormPayload(complete({
    url: "https://x", command: "npx", args: ["a"], cwd: "/w", authProvider: "gh", description: "d", timeout: "10", enabled: false, exposure: "direct", protocol: "2026-07-28",
    oauth: { clientId: "id" },
  }, { env: [literal("A", "1")], headers: [literal("H", "v")] }));
  assert.deepEqual(http, {
    name: "docs", transport: "http", url: "https://x", headers: [{ key: "H", op: "set", value: { source: "literal", text: "v" } }],
    authProvider: "gh", oauth: { clientId: "id" }, description: "d", timeout: "10", protocol: "2026-07-28", enabled: false, exposure: "direct",
  });
  // A local server: the URL, headers, OAuth and auth provider are the other side's.
  const local = toFormPayload(stdio({ form: { name: "docs", transport: "stdio", command: "npx", args: ["-y", "", "pkg", ""], cwd: "", url: "https://x", authProvider: "gh" }, env: [literal("A", "1")], headers: [literal("H", "v")] }));
  assert.deepEqual(local, { name: "docs", transport: "stdio", command: "npx", args: ["-y", "pkg"], env: [{ key: "A", op: "set", value: { source: "literal", text: "1" } }] });
});

test("a row is sent as the route reads it, with its name and not its id, and an argument per non-empty line", () => {
  const state = stdio({ form: { name: "docs", transport: "stdio", command: "npx", args: ["-y", "", "@acme/lint-mcp", ""] }, env: [literal("A", "1", "ui-id-1"), keychain("B", "s")] });
  const { env, args } = toFormPayload(state);
  assert.deepEqual(args, ["-y", "@acme/lint-mcp"]);
  assert.deepEqual(env, [
    { key: "A", op: "set", value: { source: "literal", text: "1" } },
    { key: "B", op: "set", value: { source: "keychain", secret: "s" } },
  ]);
  assert.ok(env.every((row) => !("key" in row && row.key.startsWith("ui-id")) && !("sourceTouched" in row)), "the UI's id and flag stay in the browser");
});

test("the auth provider is sent for a global server only; the client secret once touched, or with another OAuth member", () => {
  assert.deepEqual(toFormPayload(complete({ url: "https://x", authProvider: "gh" })), { name: "docs", transport: "http", url: "https://x", authProvider: "gh" });
  assert.deepEqual(toFormPayload({ ...complete({ url: "https://x", authProvider: "gh" }), scope: "project" }), { name: "docs", transport: "http", url: "https://x" });
  // Pristine: untouched and empty, left out whole.
  assert.equal("oauth" in toFormPayload(complete()), false);
  // Untouched but with another member set: the member alone, the default registration omitted.
  assert.deepEqual(toFormPayload(complete({ url: "https://x", oauth: { clientId: "id", clientRegistration: "auto", callbackPort: "" } })).oauth, { clientId: "id" });
  // Touched: sent as one row without a name, the registration's non-default value with it.
  const touched = { ...complete(), clientSecret: { key: "", sourceTouched: true, row: { key: "", op: "set", value: { source: "keychain", secret: "s" } } } };
  assert.deepEqual(toFormPayload(touched).oauth, { clientSecret: { op: "set", value: { source: "keychain", secret: "s" } } });
  assert.deepEqual(toFormPayload({ ...touched, form: { ...touched.form, oauth: { clientRegistration: "dcr" } } }).oauth, {
    clientRegistration: "dcr", clientSecret: { op: "set", value: { source: "keychain", secret: "s" } },
  });
});

test("the save request is the payload under the scope it is saved in, and trusts the folder only when asked", () => {
  const state = complete();
  const plain = toSaveRequest(state, false);
  assert.deepEqual(plain, { action: "save", scope: "global", form: toFormPayload(state) });
  assert.equal("trustFolder" in plain, false);
  assert.deepEqual(toSaveRequest({ ...state, scope: "project" }, true), { action: "save", scope: "project", form: toFormPayload(state), trustFolder: true });
});

// ---------------------------------------------------------------------------
// Where it may go

test("the target follows the paste pane's rules: no project, trusted, untrusted, fresh, and a folder whose trust would reach too far", () => {
  const noProject = mcpFormTarget(overview(null), null, "global", t);
  assert.deepEqual(noProject, {
    scope: "global", path: globalFile.path, projectDisabled: true,
    disabledReasonKey: "mcp.add.projectBlocked.no-project", disabledReason: "Open a project to add a server to its .pi/mcp.json.",
    trustable: false, trustFolder: false, trustExplainPath: null,
  });
  // Without a listing of the file, the location is the bare file name.
  assert.equal(mcpFormTarget({ ...overview(null), files: [] }, null, "global", t).path, "mcp.json");
  // A decision trusts the folder: Project is plain, nothing to explain.
  assert.deepEqual(mcpFormTarget(overview({ cwd, trust: trusted }), cwd, "project", t), {
    scope: "project", path: projectFile.path, projectDisabled: false, disabledReasonKey: null, disabledReason: null,
    trustable: false, trustFolder: false, trustExplainPath: null,
  });
  assert.equal(mcpFormTarget(overview({ cwd, trust: trusted }), cwd, "global", t).projectDisabled, false);
  // Untrusted: the reason is said under the switch, Project stays selectable while it is the chosen scope, and Trust is offered.
  const untrustedProject = overview({ cwd, trust: untrusted });
  assert.deepEqual(mcpFormTarget(untrustedProject, cwd, "project", t), {
    scope: "project", path: projectFile.path, projectDisabled: false,
    disabledReasonKey: "mcp.add.projectBlocked.project-untrusted", disabledReason: "This project is not trusted, so Pi Web does not write its .pi/mcp.json. Trust it first.",
    trustable: true, trustFolder: false, trustExplainPath: null,
  });
  const untrustedGlobal = mcpFormTarget(untrustedProject, cwd, "global", t);
  assert.equal(untrustedGlobal.projectDisabled, true);
  assert.equal(untrustedGlobal.disabledReasonKey, "mcp.add.projectBlocked.project-untrusted");
  assert.equal(untrustedGlobal.trustable, true);
  // A fresh folder: Add trusts it in the same step, and the explanation names the folder as the path display does.
  assert.deepEqual(mcpFormTarget(overview(), cwd, "project", t), {
    scope: "project", path: projectFile.path, projectDisabled: false, disabledReasonKey: null, disabledReason: null,
    trustable: false, trustFolder: true, trustExplainPath: cwd,
  });
  assert.equal(mcpFormTarget(overview(), cwd, "global", t).trustFolder, false, "only a project save trusts");
  // Too broad: the breadth's own sentence, with its path as the settings show it; Project unavailable from Global.
  const breadth = { kind: "contains-folder", path: `${cwd}/app` };
  const broad = overview({ cwd, trust: fresh, trustFolder: { allowed: false, reason: "trust-too-broad", breadth } });
  const broadText = "This folder holds ~/repo/app, another folder Pi Web knows, which trusting it would trust too. Pi Web does not do that by itself; add the server globally.";
  assert.equal(broadText, t("mcp.add.projectBlocked.trust-too-broad.contains-folder", { path: "~/repo/app" }));
  assert.deepEqual(mcpFormTarget(broad, cwd, "global", t), {
    scope: "global", path: globalFile.path, projectDisabled: true,
    disabledReasonKey: "mcp.add.projectBlocked.trust-too-broad.contains-folder", disabledReason: broadText,
    trustable: false, trustFolder: false, trustExplainPath: null,
  });
  assert.equal(mcpFormTarget(broad, cwd, "project", t).projectDisabled, false);
  assert.equal(mcpFormTarget(broad, cwd, "project", t).disabledReason, broadText, "the chosen scope still says why Add will wait");
  // A project file that cannot be written makes Project unavailable too, in the file problem's words.
  const broken = overview({ cwd, trust: trusted }, { files: [globalFile, { ...projectFile, problems: [{ reason: "unparsable", error: "{" }] }] });
  const fileTarget = mcpFormTarget(broken, cwd, "global", t);
  assert.equal(fileTarget.projectDisabled, true);
  assert.equal(fileTarget.disabledReasonKey, "mcp.add.projectBlocked.file-problem");
  assert.equal(fileTarget.disabledReason, "~/repo/.pi/mcp.json cannot be written: The file is not valid JSON, so none of its servers load.");
  // The non-blocking file problem leaves Project available.
  const minor = overview({ cwd, trust: trusted }, { files: [globalFile, { ...projectFile, problems: [{ reason: "auto-enable-codemode-invalid", error: "x" }] }] });
  assert.equal(mcpFormTarget(minor, cwd, "global", t).projectDisabled, false);
});

// ---------------------------------------------------------------------------
// Why Add waits

test("a complete form is not blocked; each single fault blocks with its own kind, in the paste pane's order", () => {
  assert.equal(mcpFormSubmitBlock(complete(), context()), undefined);
  assert.equal(mcpFormSubmitBlock(stdio({ form: { name: "docs", transport: "stdio", command: "npx", args: ["", "x"] }, env: [keychain("API_KEY", "s3cr3t")] }), context()), undefined);

  // 1. MCP off: the operator turned it off, or its modules did not load. A project turning it back on is not off.
  const off = (mcp) => context(overview(undefined, { mcp }));
  assert.deepEqual(mcpFormSubmitBlock(complete(), off({ available: false, reason: "operator-disabled", error: "x" })), { kind: "mcp-off" });
  assert.deepEqual(mcpFormSubmitBlock(complete(), off({ available: false, reason: "internals-unavailable", error: "x" })), { kind: "mcp-off" });
  assert.equal(mcpFormSubmitBlock(complete(), off({ available: false, reason: "builtin-disabled", error: "x" })), undefined);

  // 2. The name: empty, or one pi refuses.
  assert.deepEqual(mcpFormSubmitBlock(complete({ name: "" }), context()), { kind: "name" });
  assert.deepEqual(mcpFormSubmitBlock(complete({ name: "My Server!" }), context()), { kind: "name" });
  assert.deepEqual(mcpFormSubmitBlock(complete({ name: "文档" }), context()), { kind: "name" });

  // 3. A name the file has already, with a free one to suggest and the file it is in.
  assert.deepEqual(mcpFormSubmitBlock(complete(), context(overview(undefined, { servers: [{ name: "docs", scope: "global" }] }))), {
    kind: "name-taken", name: "docs", suggestedName: "docs-2", path: globalFile.path,
  });
  // Both taken: the next free one.
  assert.equal(mcpFormSubmitBlock(complete(), context(overview(undefined, { servers: [{ name: "docs", scope: "global" }, { name: "docs-2", scope: "global" }] }))).suggestedName, "docs-3");
  // Only the chosen scope's file counts: a project save is not held by a global server of the name.
  assert.equal(mcpFormSubmitBlock(complete({}, { scope: "project" }), context({ ...overview(), servers: [{ name: "docs", scope: "global" }] })), undefined);
  // No listing of the file the name is taken in: no path to name.
  assert.deepEqual(mcpFormSubmitBlock(complete(), context({ ...overview(), files: [projectFile], servers: [{ name: "docs", scope: "global" }] })), {
    kind: "name-taken", name: "docs", suggestedName: "docs-2",
  });

  // 4. The command or the URL, by the server's type.
  assert.deepEqual(mcpFormSubmitBlock(complete({ url: "  " }), context()), { kind: "transport", transport: "http" });
  assert.deepEqual(mcpFormSubmitBlock(complete({ url: undefined }), context()), { kind: "transport", transport: "http" });
  assert.deepEqual(mcpFormSubmitBlock(stdio({ form: { name: "docs", transport: "stdio", command: "" } }), context()), { kind: "transport", transport: "stdio" });
  assert.deepEqual(mcpFormSubmitBlock(stdio({ form: { name: "docs", transport: "stdio", url: "https://x" } }), context()), { kind: "transport", transport: "stdio" }, "a URL is not a command");

  // 5. A keychain row: while the stores are still loading, then when the keychain cannot be written. Only the server type's rows count.
  const withKeychain = stdio({ env: [keychain("API_KEY", "s3cr3t")] });
  assert.deepEqual(mcpFormSubmitBlock(withKeychain, context(overview(), null)), { kind: "store-loading" });
  assert.deepEqual(mcpFormSubmitBlock(withKeychain, context(overview(), storesOff)), { kind: "keychain", fields: ["env.API_KEY"] });
  assert.equal(mcpFormSubmitBlock(withKeychain, context()), undefined);
  // A header's Authorization and a touched client secret count too, by their path labels; an untouched, empty client secret does not.
  const secretRows = complete({}, { headers: [keychain("Authorization", "s", { scheme: "Bearer" })], clientSecret: { key: "", sourceTouched: true, row: { key: "", op: "set", value: { source: "keychain", secret: "c" } } } });
  assert.deepEqual(mcpFormSubmitBlock(secretRows, context(overview(), storesOff)), { kind: "keychain", fields: ["headers.Authorization", "oauth.clientSecret"] });
  assert.deepEqual(mcpFormSubmitBlock(complete({}, { clientSecret: { key: "", sourceTouched: false, row: { key: "", op: "set", value: { source: "keychain" } } } }), context(overview(), null)), undefined);
  // The other type's keychain rows are not sent, so they do not block.
  assert.equal(mcpFormSubmitBlock(stdio({ headers: [keychain("Authorization", "s")] }), context(overview(), null)), undefined);

  // 6. The fields: the local formProblems(), by count.
  assert.deepEqual(mcpFormSubmitBlock(stdio({ env: [literal("A", "1", "a"), literal("A", "2", "b")] }), context()), { kind: "fields", count: 1 });
  assert.deepEqual(mcpFormSubmitBlock(complete({}, { headers: [literal("X-A", "1", "a"), literal("x-a", "2", "b")] }), context()), { kind: "fields", count: 1 }, "header names are case-insensitive");
  assert.deepEqual(mcpFormSubmitBlock(complete({}, { headers: [literal("X A", "1"), literal("Bad(header)", "x")] }), context()), { kind: "fields", count: 2 }, "two names that are not header tokens");
  // The other type's list is not sent, so a bad env name on a remote server is nothing to fix.
  assert.equal(mcpFormSubmitBlock(complete({}, { env: [literal("1BAD", "x")] }), context()), undefined);
  assert.deepEqual(mcpFormSubmitBlock(complete({ url: "https://x", authProvider: "gh copilot" }), context()), { kind: "fields", count: 1 }, "a provider with a space in it");

  // 7. The project: untrusted.
  assert.deepEqual(mcpFormSubmitBlock({ ...complete(), scope: "project" }, context(overview({ cwd, trust: untrusted }))), { kind: "scope", block: { kind: "project-untrusted", trustable: true } });
  assert.deepEqual(mcpFormSubmitBlock({ ...complete(), scope: "project" }, context(overview(), storesOk, null)), { kind: "scope", block: { kind: "no-project" } });
  assert.equal(mcpFormSubmitBlock({ ...complete(), scope: "project" }, context()), undefined, "a fresh folder is trusted in the same step");

  // 8. The file: a problem that keeps the writer from changing it.
  assert.deepEqual(mcpFormSubmitBlock(complete(), context(overview(undefined, { files: [{ ...globalFile, problems: [{ reason: "unparsable", error: "{" }] }, projectFile] }))), {
    kind: "file", path: globalFile.path, reason: "unparsable",
  });
  assert.equal(mcpFormSubmitBlock(complete(), context(overview(undefined, { files: [{ ...globalFile, problems: [{ reason: "auto-enable-codemode-invalid", error: "x" }] }, projectFile] }))), undefined);
});

test("a literal secret keeps a project save from being sent: Add waits with the paste pane's block, naming the fields and the way out", () => {
  const literalSecret = { ...complete({}, { headers: [literal("Authorization", "Bearer sk-live-0123456789abcdef0123"), literal("LOG_LEVEL", "debug")] }), scope: "project" };
  assert.deepEqual(mcpFormSubmitBlock(literalSecret, context()), { kind: "scope", block: { kind: "secret", fields: ["headers.Authorization"], fixed: false } });
  // The words, as the paste pane's: the fields, and that a variable can be read where each sits.
  assert.equal(
    submitBlockText(mcpFormSubmitBlock(literalSecret, context()), t),
    "headers.Authorization holds a secret as plain text, so this server can be saved only globally. To save it in the project, choose “Read it from a variable of the computer running Pi Web” for it.",
  );
  assert.equal(submitBlockKey(mcpFormSubmitBlock(literalSecret, context()), t), "mcp.add.projectBlocked.secret");
  // The same form saved globally has nothing to wait for: a literal secret is allowed there.
  assert.equal(mcpFormSubmitBlock({ ...literalSecret, scope: "global" }, context()), undefined);
  // Fixed: a credential in the URL, the command or its arguments sits where pi reads no variable.
  const inUrl = { ...complete({ url: "https://user:pass@docs.example.com/mcp" }), scope: "project" };
  assert.deepEqual(mcpFormSubmitBlock(inUrl, context()), { kind: "scope", block: { kind: "secret", fields: ["url"], fixed: true } });
  // A keychain row and a variable are no literal secret: the project save goes, as the preview says.
  const safe = { ...stdio({ env: [keychain("API_KEY", "s3cr3t"), { key: "r2", sourceTouched: true, row: { key: "TOKEN", op: "set", value: { source: "env", variable: "T" } } }] }), scope: "project" };
  assert.equal(mcpFormSubmitBlock(safe, context()), undefined);
  // A literal client secret counts as the paste pane's `oauth.clientSecret` does; a keychain one does not.
  const clientSecret = { ...complete(), scope: "project", clientSecret: { key: "", sourceTouched: true, row: { key: "", op: "set", value: { source: "literal", text: "c1" } } } };
  assert.deepEqual(mcpFormSubmitBlock(clientSecret, context()), { kind: "scope", block: { kind: "secret", fields: ["oauth.clientSecret"], fixed: false } });
  assert.equal(mcpFormSubmitBlock({ ...clientSecret, clientSecret: { ...clientSecret.clientSecret, row: { key: "", op: "set", value: { source: "keychain", secret: "c1" } } } }, context()), undefined);
  // The folder's own block is said first, and a field problem before either.
  assert.deepEqual(mcpFormSubmitBlock(literalSecret, context(overview({ cwd, trust: untrusted }))), { kind: "scope", block: { kind: "project-untrusted", trustable: true } });
  assert.deepEqual(mcpFormSubmitBlock({ ...literalSecret, headers: [literal("X A", "1")] }, context()), { kind: "fields", count: 1 });
});

test("with several faults, the earliest in the order is the one said", () => {
  const off = overview(undefined, { mcp: { available: false, reason: "operator-disabled", error: "x" }, servers: [{ name: "docs", scope: "global" }] });
  assert.equal(mcpFormSubmitBlock(complete({ name: "", url: "" }), context(off, null))?.kind, "mcp-off");
  assert.equal(mcpFormSubmitBlock(complete({ name: "", url: "" }), context(overview(undefined, { servers: [{ name: "docs", scope: "global" }] }), null))?.kind, "name");
  assert.equal(mcpFormSubmitBlock(complete({ url: "" }), context(overview(undefined, { servers: [{ name: "docs", scope: "global" }] }), null))?.kind, "name-taken");
  assert.equal(mcpFormSubmitBlock(complete({ url: "", authProvider: "a b" }), context())?.kind, "transport");
  assert.equal(mcpFormSubmitBlock(stdio({ env: [keychain("API_KEY", "s"), literal("A", "1", "a"), literal("A", "2", "b")] }), context(overview(), null))?.kind, "store-loading");
  assert.equal(mcpFormSubmitBlock(stdio({ env: [keychain("API_KEY", "s"), literal("A", "1", "a"), literal("A", "2", "b")] }), context(overview(), storesOff))?.kind, "keychain");
  assert.equal(mcpFormSubmitBlock({ ...stdio({ env: [literal("A", "1", "a"), literal("A", "2", "b")] }), scope: "project" }, context(overview({ cwd, trust: untrusted })))?.kind, "fields");
  assert.equal(mcpFormSubmitBlock(complete(), context(overview({ cwd, trust: untrusted }, { files: [{ ...globalFile, problems: [{ reason: "unparsable", error: "{" }] }, projectFile] })))?.kind, "file", "a global save is not the project's to be blocked by");
});

test("the line under Add is a message the packs have, with its fields filled in", () => {
  const blocks = [
    { kind: "mcp-off" }, { kind: "name" }, { kind: "name-taken", name: "docs", suggestedName: "docs-2", path: globalFile.path },
    { kind: "transport", transport: "stdio" }, { kind: "transport", transport: "http" },
    { kind: "keychain", fields: ["env.API_KEY"] }, { kind: "keychain" }, { kind: "store-loading" }, { kind: "fields", count: 3 },
    { kind: "masked-value", fields: ["args", "url"] },
    { kind: "scope", block: { kind: "project-untrusted", trustable: true } }, { kind: "scope" },
    { kind: "file", path: globalFile.path, reason: "unparsable" }, { kind: "file" },
  ];
  const keys = {
    "mcp-off": "mcp.reason.mcp-off", name: "mcpForm.blocked.name", "name-taken": "mcp.add.nameTaken",
    "transport:stdio": "mcpForm.blocked.command", "transport:http": "mcpForm.blocked.url",
    keychain: "mcpForm.blocked.keychain", "store-loading": "mcpForm.blocked.storeLoading", fields: "mcpForm.blocked.fields", "masked-value": "mcpForm.blocked.maskedValue",
    "scope:block": "mcp.add.projectBlocked.project-untrusted", "scope:none": "mcp.add.projectBlocked.project-untrusted",
    file: "mcp.add.projectBlocked.file-problem",
  };
  for (const block of blocks) {
    const key = submitBlockKey(block, t);
    assert.equal(key, keys[block.kind === "transport" ? `transport:${block.transport}` : block.kind === "scope" && block.block ? "scope:block" : block.kind === "scope" ? "scope:none" : block.kind], `${block.kind}: the key`);
    assert.ok(hasText(key), `${key} is in the English pack`);
    const text = submitBlockText(block, t);
    assert.ok(text.length > 0 && text !== key, `${block.kind}: worded, not the key echoed`);
  }
  // The words, with what each block carries.
  assert.equal(submitBlockText({ kind: "mcp-off" }, t), "MCP is off on this Pi Web server, so it changes no server.");
  assert.equal(submitBlockText({ kind: "name" }, t), "Enter a server name (letters, digits, - and _)");
  assert.equal(submitBlockText({ kind: "transport", transport: "stdio" }, t), "Enter the command to run");
  assert.equal(submitBlockText({ kind: "transport", transport: "http" }, t), "Enter the server URL");
  assert.equal(submitBlockText({ kind: "store-loading" }, t), "Checking the login keychain…");
  assert.equal(submitBlockText({ kind: "keychain", fields: ["env.API_KEY", "headers.Authorization"] }, t), "The login keychain is not available here; choose another source for env.API_KEY, headers.Authorization");
  assert.equal(submitBlockText({ kind: "keychain" }, t), "The login keychain is not available here; choose another source for ");
  assert.equal(submitBlockText({ kind: "masked-value", fields: ["args", "url"] }, t), "A value still holds a hidden part; type it in full to replace it");
  assert.equal(submitBlockText({ kind: "fields", count: 3 }, t), "Fix the 3 highlighted fields");
  assert.equal(submitBlockText({ kind: "name-taken", name: "docs", suggestedName: "docs-2", path: globalFile.path }, t), "~/.pi/agent/mcp.json already has a server named docs.");
  assert.equal(submitBlockText({ kind: "name-taken", name: "docs", suggestedName: "docs-2" }, t), "mcp.json already has a server named docs.", "no file: the bare name");
  assert.equal(submitBlockText({ kind: "scope", block: { kind: "project-untrusted", trustable: true } }, t), "This project is not trusted, so Pi Web does not write its .pi/mcp.json. Trust it first.");
  assert.equal(submitBlockText({ kind: "file", path: projectFile.path, reason: "unparsable" }, t), "~/repo/.pi/mcp.json cannot be written: The file is not valid JSON, so none of its servers load.");
  assert.equal(submitBlockText({ kind: "file" }, t), "mcp.json cannot be written: ", "nothing carried: the location alone, and no reason yet");
  // A hidden character in a name or a path is shown escaped, never as itself.
  assert.equal(submitBlockText({ kind: "name-taken", name: "do\u200bscs", suggestedName: "x" }, t), "mcp.json already has a server named do\\u{200B}scs.");
  // One field: its own sentence, as the packs' `...One` plurals do; the key is in the pack.
  assert.equal(submitBlockKey({ kind: "fields", count: 1 }, t), "mcpForm.blocked.fieldsOne");
  assert.ok(hasText("mcpForm.blocked.fieldsOne"));
  assert.equal(submitBlockText({ kind: "fields", count: 1 }, t), "Fix the highlighted field");
  assert.equal(submitBlockText({ kind: "fields", count: 2 }, t), "Fix the 2 highlighted fields");
});

// ---------------------------------------------------------------------------
// The preview

test("the preview shows each value by its source: a password box's value masked, the rest as written, a keychain row as the reference it stores", () => {
  const state = complete({}, {
    headers: [
      literal("Authorization", "Bearer sk-live-0123456789abcdef0123"),
      literal("LOG_LEVEL", "debug"),
      { key: "r3", sourceTouched: true, row: { key: "X-Token", op: "set", value: { source: "env", variable: "MY_TOKEN" } } },
      { key: "r4", sourceTouched: true, row: { key: "X-Trace", op: "set", value: { source: "command", command: "uuidgen" } } },
      { key: "r5", sourceTouched: true, row: { key: "X-Auth", op: "set", value: { source: "keychain", secret: "s3cr3t", scheme: "Bearer" } } },
    ],
    clientSecret: { key: "", sourceTouched: true, row: { key: "", op: "set", value: { source: "keychain", secret: "c1" } } },
  });
  const rows = mcpFormPreviewRows(state, t);
  assert.deepEqual(rows, [
    { label: "Transport", value: "HTTP" },
    { label: "URL", value: "https://docs.example.com/mcp", mono: true },
    // Only what was typed into a password box is hidden (ADR 0006): the mask, never the value.
    { label: "headers.Authorization", value: SECRET_MASK },
    { label: "headers.LOG_LEVEL", value: "debug" },
    { label: "headers.X-Token", value: "${MY_TOKEN}", mono: true },
    { label: "headers.X-Trace", value: "!uuidgen", mono: true },
    // A keychain row: its source, and the reference that will be written — the service with a placeholder for the suffix
    // the save picks, T2 with the scheme for an Authorization header, T1 for the client secret; no secret anywhere.
    { label: "headers.X-Auth", value: "Keychain" },
    {
      label: "Stored reference · headers.X-Auth", mono: true,
      value: "!v=\"$(/usr/bin/security find-generic-password -a 'headers.X-Auth' -s 'pi-web.mcp.docs.xxxxxx' -w)\" && printf '%s %s' 'Bearer' \"$v\"",
    },
    { label: "oauth.clientSecret", value: "Keychain" },
    { label: "Stored reference · oauth.clientSecret", mono: true, value: "!/usr/bin/security find-generic-password -a 'oauth.clientSecret' -s 'pi-web.mcp.docs.xxxxxx' -w" },
  ]);
  const shown = JSON.stringify(rows);
  assert.ok(!shown.includes("s3cr3t") && !shown.includes("c1") && !shown.includes("sk-live"), "no secret in the preview");
  assert.ok(shown.includes("pi-web.mcp.docs.xxxxxx"), "the service, with the suffix a placeholder");
  assert.equal(rows.filter((row) => row.label.startsWith("Stored reference")).length, 2);
  // An Authorization header without a scheme stores T1, the secret alone.
  const alone = mcpFormPreviewRows(complete({}, { headers: [{ key: "r1", sourceTouched: true, row: { key: "Authorization", op: "set", value: { source: "keychain", secret: "s" } } }] }), t);
  assert.equal(alone.at(-1).value, "!/usr/bin/security find-generic-password -a 'headers.Authorization' -s 'pi-web.mcp.docs.xxxxxx' -w");
  assert.ok(!alone.at(-1).value.includes("Bearer"));
});

test("a local server previews its command line as written, with the empty argument lines left out", () => {
  const rows = mcpFormPreviewRows(stdio({ form: { name: "docs", transport: "stdio", command: "npx", args: ["-y", "", "@acme/lint-mcp", ""], cwd: "/work dir" }, env: [keychain("API_KEY", "s3cr3t")] }), t);
  assert.deepEqual(rows, [
    { label: "Transport", value: "stdio" },
    { label: "Command", value: "npx -y @acme/lint-mcp", mono: true },
    { label: "Working directory", value: "/work dir", mono: true },
    { label: "env.API_KEY", value: "Keychain" },
    { label: "Stored reference · env.API_KEY", value: "!/usr/bin/security find-generic-password -a 'env.API_KEY' -s 'pi-web.mcp.docs.xxxxxx' -w", mono: true },
  ]);
  // An untouched, empty client secret is not the remote server's to preview; the provider is shown for a global server.
  assert.ok(!rows.some((row) => row.label === "oauth.clientSecret"));
  const provider = mcpFormPreviewRows(complete({ url: "https://x", authProvider: "github-copilot" }), t);
  assert.deepEqual(provider.at(-1), { label: "Auth provider", value: "github-copilot" });
  // A hidden character in the command, an argument, the working directory or the URL is shown escaped, never as itself
  // (the command line quotes what holds one, as `formatMcpCommandLine` does anything unusual).
  const hidden = mcpFormPreviewRows(stdio({ form: { name: "docs", transport: "stdio", command: "npx\u200b", args: ["-y", "pk\u200bg"], cwd: "/wor\u200bkd" } }), t);
  assert.deepEqual(hidden.slice(1, 3), [
    { label: "Command", value: "\"npx\\u{200B}\" -y \"pk\\u{200B}g\"", mono: true },
    { label: "Working directory", value: "/wor\\u{200B}kd", mono: true },
  ]);
  assert.equal(mcpFormPreviewRows(complete({ url: "https://docs.example.com/mc\u200bp" }), t)[1].value, "https://docs.example.com/mc\\u{200B}p");
});

test("until the name is one the save can use, a keychain row previews its source and no reference", () => {
  const rows = mcpFormPreviewRows(complete({ name: "" }, { headers: [{ key: "r1", sourceTouched: true, row: { key: "Authorization", op: "set", value: { source: "keychain", secret: "s" } } }] }), t);
  assert.deepEqual(rows.slice(-1), [{ label: "headers.Authorization", value: "Keychain" }]);
  assert.ok(!rows.some((row) => row.label.startsWith("Stored reference")));
});

test("for a project target, the preview says what a literal secret or a keychain reference means there", () => {
  const literalSecret = { ...complete({}, { headers: [literal("Authorization", "Bearer sk-live-0123456789abcdef0123"), literal("LOG_LEVEL", "debug")] }), scope: "project" };
  const warning = { label: "Save to", value: en["mcpForm.preview.projectLiteral"], tone: "warning" };
  assert.equal(warning.value, "A literal secret cannot be saved to a project; use Keychain or an environment variable");
  assert.deepEqual(mcpFormPreviewRows(literalSecret, t).slice(-1), [warning]);
  // Globally the same form has nothing to say: the literal secret is allowed there.
  assert.ok(!mcpFormPreviewRows({ ...literalSecret, scope: "global" }, t).some((row) => row.label === "Save to"));
  // A literal client secret counts; a plain value does not.
  const clientSecret = { ...complete(), scope: "project", clientSecret: { key: "", sourceTouched: true, row: { key: "", op: "set", value: { source: "literal", text: "c1" } } } };
  assert.deepEqual(mcpFormPreviewRows(clientSecret, t).slice(-1), [warning]);
  assert.deepEqual(mcpFormPreviewRows({ ...complete({}, { headers: [literal("LOG_LEVEL", "debug")] }), scope: "project" }, t).slice(-1), [{ label: "headers.LOG_LEVEL", value: "debug" }]);
  // A keychain reference can be committed; the line says so, dimly, and comes after the literal one when both apply.
  const keychainRow = { ...complete({}, { headers: [literal("Authorization", "tok"), keychain("X-Api-Key", "s")] }), scope: "project" };
  const dim = { label: "Save to", value: en["mcpForm.preview.projectKeychain"], tone: "dim" };
  assert.equal(dim.value, "Only the Mac and account that created it can read a keychain value; the reference can be committed");
  assert.deepEqual(mcpFormPreviewRows(keychainRow, t).slice(-2), [warning, dim]);
  assert.deepEqual(mcpFormPreviewRows({ ...keychainRow, headers: keychainRow.headers.slice(1) }, t).slice(-1), [dim]);
  // An env var read by a local server is a literal secret in the project file too.
  assert.deepEqual(mcpFormPreviewRows({ ...stdio({ env: [literal("API_KEY", "sk-live-0123456789abcdef0123")] }), scope: "project" }, t).slice(-1), [warning]);
});

// ---------------------------------------------------------------------------
// Field problems in words

test("each field problem is worded by its problem and its detail, the server's own detail shown as written when the form has no phrase for it", () => {
  const fields = [
    { field: "env[0].key", problem: "row-invalid", detail: "empty" },
    { field: "env[0].value", problem: "value-invalid", detail: "empty" },
    { field: "env[0].value", problem: "value-invalid", detail: "too-long" },
    { field: "env[0].value", problem: "value-invalid", detail: "not-printable-ascii" },
    { field: "env[0].value", problem: "value-invalid", detail: "edge-whitespace" },
    { field: "env[1].key", problem: "row-invalid", detail: "duplicate" },
    { field: "env[0].value", problem: "value-invalid", detail: "not a variable name" },
    { field: "headers[0].key", problem: "row-invalid", detail: "not a header name" },
    { field: "oauth.clientSecret.value", problem: "value-invalid", detail: "a new entry needs its secret" },
    { field: "headers[0].op", problem: "row-invalid", detail: "a stdio server has no headers" },
    { field: "env[0].value", problem: "value-invalid", detail: "two rows share one keychain item" },
    { field: "env[0].value", problem: "value-invalid" },
    { field: "name", problem: "name-invalid" },
    { field: "env[0].value", problem: "keychain-unavailable", detail: "the field name cannot be a keychain account" },
    { field: "url", problem: "transport-invalid" },
    { field: "command", problem: "transport-invalid" },
    { field: "name", problem: "form-invalid" },
    { field: "timeout", problem: "scalar-invalid" },
    { field: "authProvider", problem: "scalar-invalid", detail: "whitespace" },
    { field: "env[0].op", problem: "row-invalid", detail: "keep and remove are edit-only" },
  ];
  const expected = [
    ["env[0].key", "Invalid row (empty name)"],
    ["env[0].value", "Invalid value (empty)"],
    ["env[0].value", "Invalid value (longer than 4096 characters)"],
    ["env[0].value", "Invalid value (only printable ASCII characters are allowed)"],
    ["env[0].value", "Invalid value (no leading or trailing whitespace)"],
    ["env[1].key", "Invalid row (duplicate name)"],
    ["env[0].value", "Invalid value (not a variable name)"],
    ["headers[0].key", "Invalid row (not a header name)"],
    ["oauth.clientSecret.value", "Invalid value (a new entry needs its secret)"],
    ["headers[0].op", "Invalid row (this server type has no such field)"],
    ["env[0].value", "Invalid value (two rows share one keychain item)"],
    ["env[0].value", "Invalid value"],
    ["name", "A server name uses letters, digits, _ and - only."],
    ["env[0].value", "This name cannot be stored in the login keychain"],
    ["url", "Enter the server URL"],
    ["command", "Enter the command to run"],
    ["name", "The form has problems: name"],
    ["timeout", "Invalid value"],
    ["authProvider", "Invalid value (whitespace)"],
    ["env[0].op", "Invalid row (keep and remove are edit-only)"],
  ];
  const worded = mcpFormFieldProblems(fields, t);
  assert.deepEqual(worded, fields.map((field, index) => ({ field: field.field, text: expected[index][1] })));
  assert.deepEqual(worded.map((problem) => problem.field), expected.map(([field]) => field));
  // The same words as the packs: the detail phrases by their keys.
  assert.equal(worded[2].text, t("mcpForm.problem.value-invalid", { detail: t("mcpForm.detail.too-long") }));
  assert.equal(worded[12].text, en["mcp.reason.name-invalid"]);
  // Whether a failure's fields are the route's field problems, or the paths another reason names.
  assert.equal(isMcpFormFieldProblems([{ field: "a", problem: "b" }]), true);
  assert.equal(isMcpFormFieldProblems([]), true);
  assert.equal(isMcpFormFieldProblems(["env.API_KEY"]), false);
  assert.equal(isMcpFormFieldProblems([{ field: "a" }]), false);
  assert.equal(isMcpFormFieldProblems(undefined), false);
});

// ---------------------------------------------------------------------------
// Refusals in words

test("every reason a save can be refused with has a key in the packs and words of its own", async () => {
  // The codes, read from their definitions so a new one without words fails here.
  const apiTypes = await readFile(new URL("../lib/api-types.ts", import.meta.url), "utf8");
  const refusalSource = apiTypes.slice(apiTypes.indexOf("export type McpRefusalReason ="), apiTypes.indexOf("export interface McpErrorResponse"));
  const upstream = [...refusalSource.matchAll(/^\s*\| "([a-z-]+)"/gm)].map((match) => match[1]);
  const route = await readFile(new URL("../lib/mcp-form-route.ts", import.meta.url), "utf8");
  const fork = [...route.match(/export type McpFormRefusalReason = ([^;]+);/)[1].matchAll(/"([a-z-]+)"/g)].map((match) => match[1]);
  assert.equal(fork.length, 8);
  assert.deepEqual(fork, ["form-invalid", "secret-invalid", "secret-store-unavailable", "secret-store-conflict", "entry-changed", "secret-not-managed", "secret-in-use", "secret-missing"]);
  assert.ok(upstream.length >= 40, "the upstream union was found");
  assert.ok(upstream.includes("name-taken") && upstream.includes("internal") && upstream.includes("trust-too-broad"));
  const all = [...fork, ...upstream];
  assert.equal(new Set(all).size, all.length, "no code is both");

  const expectedKeys = {
    "form-invalid": "mcpForm.reason.form-invalid",
    "secret-invalid": "mcpForm.reason.secret-invalid",
    "secret-store-unavailable": "mcpForm.reason.secret-store-unavailable",
    "secret-store-conflict": "mcpForm.reason.secret-store-conflict",
    "entry-changed": "mcpForm.reason.entry-changed",
    // The forget action's codes, which a save never answers, share the form's internal words.
    "secret-not-managed": "mcpForm.reason.internal",
    "secret-in-use": "mcpForm.reason.internal",
    "secret-missing": "mcpForm.reason.internal",
    "name-taken": "mcp.add.nameTaken",
    "server-invalid": "mcp.add.refused.server-invalid",
    "web-password": "mcp.add.blocked.web-password",
    "secret-global-only": "mcp.add.projectBlocked.secret",
    "project-untrusted": "mcp.reason.project-untrusted",
    "mcp-off": "mcp.reason.mcp-off",
    "invalid-request": "mcp.reason.invalid-request",
    internal: "mcpForm.reason.internal",
    "trust-too-broad": "mcp.reason.trust-too-broad",
    locked: "mcp.reason.locked",
    "folder-not-fresh": "mcp.reason.folder-not-fresh",
  };
  for (const reason of all) {
    const key = mcpFormRefusalKey(reason);
    assert.ok(hasText(key), `${reason}: ${key} is in the English pack`);
    assert.ok(!key.startsWith("mcpForm.reason.") || fork.includes(reason) || reason === "internal", `${reason}: the form's own keys are for its own codes`);
    const text = mcpFormFailureText({ error: "x", reason }, t);
    assert.ok(text.length > 0 && text !== key, `${reason}: worded, not the key echoed`);
    if (expectedKeys[reason]) assert.equal(key, expectedKeys[reason], `${reason}: the key`);
    if (key.startsWith("mcp.reason.")) assert.equal(text, en[key], `${reason}: the upstream sentence as it is`);
  }
});

test("a refusal's words carry what it came with: the file and the name, the validator's message, the fields, the breadth", () => {
  // The form's own reasons.
  assert.equal(mcpFormFailureText({ error: "x", reason: "form-invalid" }, t), "The form has problems: x");
  assert.equal(mcpFormFailureText({ error: "x", reason: "form-invalid", fields: [{ field: "env[0].value", problem: "value-invalid", detail: "empty" }, { field: "url", problem: "transport-invalid" }] }, t), "The form has problems: env[0].value, url");
  assert.equal(mcpFormFailureText({ error: "x", reason: "form-invalid", fields: ["env.API_KEY"] }, t), "The form has problems: x", "paths are not field problems");
  assert.equal(mcpFormFailureText({ error: "x", reason: "secret-invalid" }, t), "A secret cannot be stored: x");
  assert.equal(mcpFormFailureText({ error: "The secret for env[0].value cannot be stored in the login keychain", reason: "secret-invalid", fields: [{ field: "env[0].value", problem: "value-invalid", detail: "not-printable-ascii" }] }, t), "A secret cannot be stored: Invalid value (only printable ASCII characters are allowed)");
  assert.equal(mcpFormFailureText({ error: "locked", reason: "secret-store-unavailable" }, t), "The login keychain could not be written (locked); it may be locked. Nothing was written to mcp.json");
  assert.equal(mcpFormFailureText({ error: "x", reason: "secret-store-conflict" }, t), "The login keychain already holds an item under this name; nothing was written to mcp.json");
  assert.equal(mcpFormFailureText({ error: "x", reason: "entry-changed" }, t), "The entry changed since it was loaded; refresh and edit it again");
  assert.equal(mcpFormFailureText({ error: "ENOENT", reason: "internal" }, t), "Pi Web could not save it: ENOENT");
  assert.equal(mcpFormFailureText({ error: "do\u200bscs", reason: "internal" }, t), "Pi Web could not save it: do\\u{200B}scs", "a hidden character in the diagnostic is shown escaped");
  // A taken name: the file and the name, as the add pane words it; the free name is the form's button to offer, not these words.
  assert.equal(mcpFormFailureText({ error: "x", reason: "name-taken", name: "docs", path: globalFile.path, suggestedName: "docs-2" }, t), "~/.pi/agent/mcp.json already has a server named docs.");
  assert.equal(mcpFormFailureText({ error: "x", reason: "name-taken", name: "docs", suggestedName: "docs-2" }, t), "mcp.json already has a server named docs.");
  assert.equal(mcpFormFailureText({ error: "x", reason: "name-taken" }, t), en["mcp.reason.name-taken"], "no name: the generic sentence");
  // The validator's message, which names fields and never values; a hidden character in it shown escaped.
  assert.equal(mcpFormFailureText({ error: 'server "server": url must be an http or https URL', reason: "server-invalid", name: "server" }, t), 'pi refuses it as filled in: server "server": url must be an http or https URL');
  assert.equal(mcpFormFailureText({ error: "x", reason: "web-password", name: "server" }, t), "It references PI_WEB_PASSWORD, so Pi Web does not add it.");
  // A literal secret in a project: the fields, and whether a variable can be read where each sits.
  assert.equal(
    mcpFormFailureText({ error: "x", reason: "secret-global-only", fields: ["env.API_KEY"] }, t),
    "env.API_KEY holds a secret as plain text, so this server can be saved only globally. To save it in the project, choose “Read it from a variable of the computer running Pi Web” for it.",
  );
  assert.equal(
    mcpFormFailureText({ error: "x", reason: "secret-global-only", fields: ["env.API_KEY", "url"] }, t),
    "env.API_KEY, url holds a secret as plain text where pi reads no variable (the URL, the command or its arguments), so this server can be saved only globally.",
    "one field pi reads no variable in makes it fixed",
  );
  assert.equal(mcpFormFailureText({ error: "x", reason: "secret-global-only" }, t), en["mcp.reason.secret-global-only"]);
  // A breadth names what trusting would reach too; without one, the generic sentence.
  assert.equal(mcpFormFailureText({ error: "x", reason: "trust-too-broad", breadth: { kind: "contains-agent-dir", path: "/Users/me/.pi/agent" } }, t), "This folder holds Pi's agent folder (~/.pi/agent). Pi Web does not trust it by itself, since every folder in it would be trusted too; add the server globally.");
  assert.equal(mcpFormFailureText({ error: "x", reason: "trust-too-broad" }, t), en["mcp.reason.trust-too-broad"]);
  assert.equal(mcpFormFailureText({ error: "x", reason: "project-untrusted" }, t), "This project is not trusted, so Pi Web does not change its .pi/mcp.json.");
});

// ---------------------------------------------------------------------------
// After the save

const { mcpFormSavedPlan } = await jiti.import("./mcp-server-form-helpers.ts");

/** The saved server as the overview lists it: validated, connectable, nothing to refuse a Test over. */
const listedServer = (scope, sourcePath, overrides = {}) => ({
  name: "docs", scope, sourcePath, configKey: "k", enabled: true, validated: true,
  envNames: [], headerNames: [], usesOAuth: false, commandFields: [], variableReferences: [], masked: false,
  ...overrides,
});

test("the plan after a save is the Add's: the saved server's row, the Added notice, the server to test once, the folder's trust", () => {
  const saved = { scope: "global", name: "docs", path: globalFile.path };
  const listed = listedServer("global", globalFile.path);
  const plan = mcpFormSavedPlan({ ...overview(), saved, servers: [listed] }, cwd);
  assert.equal(plan.key, "global\0docs");
  // As `submitAdd` builds it: the server, its file, its key; no folder without the trusting step.
  assert.deepEqual(plan.added, { scope: "global", name: "docs", path: globalFile.path, key: "global\0docs" });
  assert.equal(plan.test, listed);
  assert.equal(plan.trust, undefined);
});

test("a project save names the folder it trusted in the notice, and hands the page the folder's trust", () => {
  const trust = { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false };
  const saved = { scope: "project", name: "docs", path: projectFile.path };
  const listed = listedServer("project", projectFile.path);
  // The overview after the step, where the folder's decision is recorded: a project server is tested only then.
  const afterStep = overview({ cwd, trust: trusted, trustFolder: { allowed: true } });
  const plan = mcpFormSavedPlan({ ...afterStep, saved, servers: [listed], trust, trustedFolder: true }, cwd);
  assert.equal(plan.key, "project\0docs");
  assert.deepEqual(plan.added, { scope: "project", name: "docs", path: projectFile.path, key: "project\0docs", trustedFolder: cwd });
  assert.equal(plan.test, listed);
  assert.equal(plan.trust, trust);
  // Without the trusting step no folder is named; the step's folder is the panel's, so without a project it is not either.
  const withoutStep = mcpFormSavedPlan({ ...afterStep, saved, servers: [listed], trust }, cwd);
  assert.deepEqual(withoutStep.added, { scope: "project", name: "docs", path: projectFile.path, key: "project\0docs" });
  assert.equal(withoutStep.trust, trust, "the page still learns the trust as it is");
  assert.deepEqual(mcpFormSavedPlan({ ...afterStep, saved, servers: [listed], trustedFolder: true }, null).added, { scope: "project", name: "docs", path: projectFile.path, key: "project\0docs" });
});

test("the server to test is left out when the route would refuse the Test, as after an Add", () => {
  const saved = { scope: "global", name: "docs", path: globalFile.path };
  const planWith = (server, data = overview()) => mcpFormSavedPlan({ ...data, saved, servers: [server] }, cwd).test;
  // An entry pi refuses, one the validator did not check, one that references PI_WEB_PASSWORD, and MCP off.
  assert.equal(planWith(listedServer("global", globalFile.path, { invalidError: "url must be an http or https URL" })), undefined);
  assert.equal(planWith(listedServer("global", globalFile.path, { validated: false })), undefined);
  assert.equal(planWith(listedServer("global", globalFile.path, { webPasswordField: "url" })), undefined);
  assert.equal(planWith(listedServer("global", globalFile.path), overview(undefined, { mcp: { available: false, reason: "operator-disabled", error: "x" } })), undefined);
  // A project server of an untrusted folder, and one the listing does not have: nothing to test.
  assert.equal(planWith(listedServer("project", projectFile.path), overview({ cwd, trust: untrusted })), undefined);
  assert.equal(mcpFormSavedPlan({ ...overview(), saved, servers: [] }, cwd).test, undefined);
  // The same project server once the folder is trusted.
  assert.ok(mcpFormSavedPlan({ ...overview({ cwd, trust: trusted }), saved: { scope: "project", name: "docs", path: projectFile.path }, servers: [listedServer("project", projectFile.path)] }, cwd).test);
});

test("a save that timed out is said as a change that timed out", () => {
  assert.equal(mcpFormFailureText({ timedOut: true }, t), en["mcp.actionTimedOut"]);
});

test("what the pane does with a save's answer: the overview to the panel on success, a reload on a refusal or a timeout, the folder's trust either way", () => {
  const trust = { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false };
  const saved = { scope: "project", name: "docs", path: projectFile.path };
  // Success: the overview goes to the panel, nothing failed, and a project write's trust goes to the page.
  const body = { ...overview({ cwd, trust: trusted }), saved, servers: [listedServer("project", projectFile.path)], trust };
  assert.deepEqual(formOutcomeActions({ ok: true, data: body }), { failed: false, saved: body, trust });
  // A global save carries no trust: nothing is handed up for one.
  const global = { ...overview(), saved: { scope: "global", name: "docs", path: globalFile.path } };
  assert.deepEqual(formOutcomeActions({ ok: true, data: global }), { failed: false, saved: global });
  // A refusal: nothing saved, the listing is reloaded; a trust the answer carries (a trusting step that could not be taken back) still reaches the page.
  const kept = { error: "x; the folder stays trusted", reason: "internal", trustKept: true, trust };
  assert.deepEqual(formOutcomeActions({ ok: false, failure: kept, status: 500, timedOut: false }), { failed: true, trust });
  assert.deepEqual(formOutcomeActions({ ok: false, failure: { error: "already", reason: "name-taken", name: "docs", suggestedName: "docs-2" }, status: 409, timedOut: false }), { failed: true });
  // A timeout: the same reload, and no trust — there was no answer to carry one.
  assert.deepEqual(formOutcomeActions({ ok: false, failure: { error: "POST /api/mcp did not answer within 15000 ms", reason: "internal" }, status: 0, timedOut: true }), { failed: true });
});

// ---------------------------------------------------------------------------
// An edit of a stored server (plan §6.3)

/** A value with a hidden part, as the listing masks it. */
const maskedUrl = "https://user:•••@docs.example.com/mcp";
const keychainSource = (kind, name, extra = {}) => ({ kind, ...(name === undefined ? {} : { name }), source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: name === undefined ? "oauth.clientSecret" : `${kind === "header" ? "headers" : kind}.${name}`, ...extra });

test("the form opens on a stored local server with every row kept and its source named, the scalars kept for display, and the switches in the form", () => {
  const server = listedServer("global", globalFile.path, {
    transport: "stdio", command: "/usr/bin/npx", args: ["-y", "pkg"], cwd: "/work", description: "Docs", timeout: 30, protocol: "2026-07-28",
    envNames: ["API_KEY", "LOG_LEVEL"],
    secretSources: [keychainSource("env", "API_KEY"), { kind: "env", name: "LOG_LEVEL", source: "literal" }],
  });
  const state = mcpFormUiFromServer(server);
  assert.equal(state.scope, "global");
  assert.equal(state.mode, "edit");
  assert.deepEqual(state.editing, { scope: "global", name: "docs", configKey: "k", signedIn: false, oauthStateStored: false });
  // The form is the draft: the name, the transport, and the switches, which are always sent; every other box is `form.x ?? stored.x`.
  assert.deepEqual(state.form, { name: "docs", transport: "stdio", enabled: true, exposure: "codemode" });
  assert.deepEqual(state.env, [
    { key: "r1", sourceTouched: false, row: { key: "API_KEY", op: "set", value: { source: "literal", text: "" } }, edit: { op: "keep", kept: { source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: "env.API_KEY" } } },
    { key: "r2", sourceTouched: false, row: { key: "LOG_LEVEL", op: "set", value: { source: "literal", text: "" } }, edit: { op: "keep", kept: { source: "literal" } } },
  ]);
  assert.deepEqual(state.headers, []);
  assert.deepEqual(state.clientSecret, emptyMcpFormUi("global").clientSecret, "no client secret stored: the create's untouched, empty row");
  assert.deepEqual(state.stored, { command: "/usr/bin/npx", args: ["-y", "pkg"], cwd: "/work", description: "Docs", timeout: "30", protocol: "2026-07-28", maskedFields: [] });
  // The transport is the listing's; without one, a URL means remote, as the route reads it.
  assert.equal(mcpFormUiFromServer(listedServer("global", globalFile.path, { url: "https://x" })).form.transport, "http");
  assert.equal(mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: "https://x" })).form.transport, "http");
  assert.equal(mcpFormUiFromServer(listedServer("global", globalFile.path)).form.transport, "stdio");
  // The exposure as stored (Code mode when the entry has none); a disabled server is off in the form.
  assert.equal(mcpFormUiFromServer(listedServer("global", globalFile.path, { exposure: "direct" })).form.exposure, "direct");
  assert.equal(mcpFormUiFromServer(listedServer("global", globalFile.path, { enabled: false })).form.enabled, false);
  // A row the listing has no source for (a value that is not a string) is kept, with nothing to say about where it comes from.
  const unnamed = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "stdio", command: "npx", envNames: ["A"] }));
  assert.deepEqual(unnamed.env[0].edit, { op: "keep" });
  assert.deepEqual(unnamed.stored, { command: "npx", maskedFields: [] });
});

test("a stored remote server: the client secret kept when the entry has one, the OAuth members as placeholders, the masked values marked, a header's source matched whatever its case", () => {
  const server = listedServer("global", globalFile.path, {
    transport: "http", url: maskedUrl, masked: true, authProvider: "github-copilot", description: "",
    headerNames: ["authorization", "X-Trace"], usesOAuth: true, signedIn: true, oauthStateStored: true,
    oauthNames: ["clientId", "clientSecret", "callbackPort", "unknownMember"],
    secretSources: [
      keychainSource("header", "Authorization", { scheme: "Bearer" }),
      { kind: "header", name: "X-Trace", source: "command" },
      { kind: "oauth-client-secret", source: "literal" },
    ],
  });
  const state = mcpFormUiFromServer(server);
  assert.deepEqual(state.form, { name: "docs", transport: "http", enabled: true, exposure: "codemode" });
  assert.deepEqual(state.env, []);
  assert.deepEqual(state.headers, [
    { key: "r1", sourceTouched: false, row: { key: "authorization", op: "set", value: { source: "literal", text: "" } }, edit: { op: "keep", kept: { source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: "headers.Authorization", scheme: "Bearer" } } },
    { key: "r2", sourceTouched: false, row: { key: "X-Trace", op: "set", value: { source: "literal", text: "" } }, edit: { op: "keep", kept: { source: "command" } } },
  ]);
  assert.deepEqual(state.clientSecret, { key: "", sourceTouched: false, row: { key: "", op: "set", value: { source: "literal", text: "" } }, edit: { op: "keep", kept: { source: "literal" } } });
  // The listing gives the OAuth members, not their values: the form's members as placeholders, `clientSecret` a row of its own, a member the form has no box for left to the entry.
  assert.deepEqual(state.stored, { url: maskedUrl, description: "", authProvider: "github-copilot", oauth: { clientId: "", callbackPort: "" }, maskedFields: ["url"] });
  assert.deepEqual(state.editing, { scope: "global", name: "docs", configKey: "k", signedIn: true, oauthStateStored: true });
  // A project entry is edited in its project.
  assert.equal(mcpFormUiFromServer(listedServer("project", projectFile.path, { transport: "http", url: "https://x" })).editing.scope, "project");
});

test("a value the listing masked is marked where it is, and only there", () => {
  const masked = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "stdio", command: `token=${SECRET_MASK}`, args: ["-y", `--pass=${SECRET_MASK}`, "pkg"], cwd: `/Users/${SECRET_MASK}/work`, masked: true,
  }));
  assert.deepEqual(masked.stored.maskedFields, ["command", "args", "cwd"]);
  const partly = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "stdio", command: "npx", args: ["-y", `--pass=${SECRET_MASK}`], masked: true }));
  assert.deepEqual(partly.stored.maskedFields, ["args"]);
  assert.deepEqual(partly.stored.args, ["-y", `--pass=${SECRET_MASK}`], "the masked text itself is what is shown");
});

test("replacing a kept row opens it for input from its stored source's start, and the form's defaults leave a kept row alone", () => {
  const state = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "stdio", command: "npx", envNames: ["API_KEY", "TOKEN", "TRACE", "LEVEL", "AUTHORIZATION"],
    secretSources: [
      keychainSource("env", "API_KEY"),
      { kind: "env", name: "TOKEN", source: "env" },
      { kind: "env", name: "TRACE", source: "command" },
      { kind: "env", name: "LEVEL", source: "literal" },
      { kind: "env", name: "AUTHORIZATION", source: "keychain-custom", service: "login", account: "mine" },
    ],
  }));
  // The keychain keeps its item until a secret is typed (a rotation: no secret means keep); a variable or a command starts empty; the rest as literal text.
  const replaced = state.env.reduce((s, _, index) => replaceMcpFormRow(s, "env", index), state);
  assert.deepEqual(replaced.env.map((ui) => ui.row.value), [
    { source: "keychain" }, { source: "env", variable: "" }, { source: "command", command: "" }, { source: "literal", text: "" }, { source: "literal", text: "" },
  ]);
  assert.deepEqual(replaced.env.map((ui) => ui.key), ["r1", "r2", "r3", "r4", "r5"], "the ids stay");
  assert.deepEqual(replaced.env.map((ui) => ui.row.key), ["API_KEY", "TOKEN", "TRACE", "LEVEL", "AUTHORIZATION"], "the names stay");
  assert.ok(replaced.env.every((ui) => ui.sourceTouched === true && !("edit" in ui) && !("carriedSecret" in ui)), "the form's own from here on, nothing carried");
  assert.deepEqual(toFormPayload(replaced).env, [
    { key: "API_KEY", op: "set", value: { source: "keychain" } },
    { key: "TOKEN", op: "set", value: { source: "env", variable: "" } },
    { key: "TRACE", op: "set", value: { source: "command", command: "" } },
    { key: "LEVEL", op: "set", value: { source: "literal", text: "" } },
    { key: "AUTHORIZATION", op: "set", value: { source: "literal", text: "" } },
  ]);
  // A keychain row keeps the scheme its reference sent, else takes an Authorization header's default; any other header sends the secret alone.
  const http = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "http", url: "https://x", headerNames: ["Authorization", "X-Auth"],
    secretSources: [keychainSource("header", "Authorization", { scheme: "Basic" }), keychainSource("header", "X-Auth", { scheme: "Bearer" })],
  }));
  assert.deepEqual(replaceMcpFormRow(http, "header", 0).headers[0].row.value, { source: "keychain", scheme: "Basic" }, "as stored");
  assert.deepEqual(replaceMcpFormRow(http, "header", 1).headers[1].row.value, { source: "keychain" }, "a scheme belongs to an Authorization header alone, even one the reference stored: the route keeps the reference's own on a rotation");
  assert.deepEqual(formProblems(toFormPayload(replaceMcpFormRow(http, "header", 1)), { mode: "edit", scope: "global" }), []);
  assert.deepEqual(replaceMcpFormRow(http, "header", 1).headers[0].edit, { op: "keep", kept: { source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: "headers.Authorization", scheme: "Basic" } }, "the other row untouched");
  const plain = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: "https://x", headerNames: ["Authorization"], secretSources: [keychainSource("header", "Authorization")] }));
  assert.deepEqual(replaceMcpFormRow(plain, "header", 0).headers[0].row.value, { source: "keychain", scheme: "Bearer" }, "the default for the header");
  // The client secret is a list of one.
  const secret = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: "https://x", oauthNames: ["clientSecret"], secretSources: [keychainSource("oauth-client-secret")] }));
  assert.deepEqual(replaceMcpFormRow(secret, "oauth-client-secret", 0).clientSecret, { key: "", sourceTouched: true, replaced: true, row: { key: "", op: "set", value: { source: "keychain" } } }, "marked as replaced, so an empty keychain box keeps the stored item");
  // A row that is not kept is returned as it is; an index that is not there changes nothing.
  assert.equal(replaceMcpFormRow(replaced, "env", 0), replaced);
  assert.equal(replaceMcpFormRow(state, "env", 9), state);
  // Once replaced, the row is the form's own: the source follows the user, the value box is the keychain's, and a typed secret makes it a rotation.
  const rotated = setMcpFormRowValue(replaceMcpFormRow(secret, "oauth-client-secret", 0), "oauth-client-secret", 0, { source: "keychain", secret: "new" });
  assert.deepEqual(toFormPayload(rotated).oauth, { clientSecret: { op: "set", value: { source: "keychain", secret: "new" } } });
  assert.equal(valueIsSecret("env", "API_KEY", replaced.env[0].row.value), true);
  // The defaults are not re-followed onto a kept row: a secret's name does not turn its placeholder into a keychain value.
  // (The client secret of a local server is the create's empty row, and follows the store as before; it is never sent for a local server.)
  assert.ok(followSourceDefaults(state, true).env.every((ui, at) => ui === state.env[at]), "the kept rows are the same objects");
  assert.equal(followSourceDefaults(secret, true), secret, "the client secret too");
});

test("removing a stored row marks it for the save instead of dropping it, and Keep takes the mark back", () => {
  const state = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "stdio", command: "npx", envNames: ["A", "B"], secretSources: [keychainSource("env", "A"), { kind: "env", name: "B", source: "literal" }],
  }));
  const removed = removeMcpFormRow(state, "env", 0);
  assert.deepEqual(removed.env.map((ui) => ui.key), ["r1", "r2"], "the row stays in the list");
  assert.deepEqual(removed.env[0].edit, { op: "remove", kept: { source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: "env.A" } }, "where the value comes from stays, to say what the keychain keeps");
  assert.deepEqual(removed.env[0].row, state.env[0].row, "nothing to send but the op");
  assert.equal(removeMcpFormRow(removed, "env", 0), removed, "removing again changes nothing");
  assert.deepEqual(toFormPayload(removed).env, [{ key: "A", op: "remove" }, { key: "B", op: "keep" }]);
  const restored = restoreMcpFormRow(removed, "env", 0);
  assert.deepEqual(restored.env[0].edit, { op: "keep", kept: { source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: "env.A" } });
  assert.equal(restoreMcpFormRow(state, "env", 0), state, "a kept row is kept already");
  assert.equal(restoreMcpFormRow(removed, "env", 5), removed);
  assert.deepEqual(toFormPayload(restored).env, [{ key: "A", op: "keep" }, { key: "B", op: "keep" }]);
  // The client secret too, as the list of one it is.
  const secret = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: "https://x", oauthNames: ["clientSecret"], secretSources: [keychainSource("oauth-client-secret")] }));
  assert.deepEqual(toFormPayload(removeMcpFormRow(secret, "oauth-client-secret", 0)).oauth, { clientSecret: { op: "remove" } });
  assert.deepEqual(toFormPayload(restoreMcpFormRow(removeMcpFormRow(secret, "oauth-client-secret", 0), "oauth-client-secret", 0)).oauth, { clientSecret: { op: "keep" } });
  // A row typed into the form is dropped, as in a create.
  assert.deepEqual(removeMcpFormRow(addMcpFormRow(state, "env"), "env", 2).env.map((ui) => ui.key), ["r1", "r2"]);
});

test("a stored row keeps the name it was loaded with, kept or marked for removal; once replaced it is the form's own", () => {
  const state = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "stdio", command: "npx", envNames: ["A"], secretSources: [{ kind: "env", name: "A", source: "literal" }] }));
  assert.equal(renameMcpFormRow(state, "env", 0, "B", true), state, "kept: the same object");
  const removed = removeMcpFormRow(state, "env", 0);
  assert.equal(renameMcpFormRow(removed, "env", 0, "B", true), removed, "removed too: its key is the one the entry is to lose");
  assert.equal(renameMcpFormRow(replaceMcpFormRow(state, "env", 0), "env", 0, "B", true).env[0].row.key, "B", "replaced: typed over");
});

test("an edit sends what the user typed and nothing for a box left as stored; the switches always", () => {
  const state = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "stdio", command: "npx", args: ["-y", "pkg"], cwd: "/work", description: "Docs", timeout: 30, protocol: "auto",
    envNames: ["A"], secretSources: [{ kind: "env", name: "A", source: "literal" }],
  }));
  // Nothing typed: the name, the transport, the switches, and every row as keep. The command, the arguments, the working directory and the description are in `stored`, not the payload.
  assert.deepEqual(toFormPayload(state), { name: "docs", transport: "stdio", enabled: true, exposure: "codemode", env: [{ key: "A", op: "keep" }] });
  const typed = (form) => ({ ...state, form: { ...state.form, ...form } });
  // Only the description changed: only the description is sent; the command is not in the payload.
  assert.deepEqual(toFormPayload(typed({ description: "New" })), { name: "docs", transport: "stdio", enabled: true, exposure: "codemode", env: [{ key: "A", op: "keep" }], description: "New" });
  assert.equal("command" in toFormPayload(state), false);
  // An emptied box removes its key (`""` goes, where a create sends nothing); a default restores it.
  assert.deepEqual(toFormPayload(typed({ cwd: "", description: "", timeout: "", protocol: "auto" })), {
    name: "docs", transport: "stdio", enabled: true, exposure: "codemode", cwd: "", env: [{ key: "A", op: "keep" }], description: "", timeout: "", protocol: "auto",
  });
  assert.deepEqual(toFormPayload(typed({ protocol: "" })), { name: "docs", transport: "stdio", enabled: true, exposure: "codemode", env: [{ key: "A", op: "keep" }], protocol: "" });
  // The command and the arguments as typed, an empty line none; the arguments emptied remove the key.
  assert.deepEqual(toFormPayload(typed({ command: "node", args: ["", "x", ""] })), { name: "docs", transport: "stdio", enabled: true, exposure: "codemode", command: "node", args: ["x"], env: [{ key: "A", op: "keep" }] });
  assert.deepEqual(toFormPayload(typed({ args: [""] })).args, []);
  // The switches off the default are sent as the user set them.
  assert.deepEqual(toFormPayload(typed({ enabled: false, exposure: "direct" })), { name: "docs", transport: "stdio", enabled: false, exposure: "direct", env: [{ key: "A", op: "keep" }] });
  // A remote server: the URL kept until typed over, an OAuth member as typed, the registration's default sent to remove its key, the provider only globally, `""` removing it.
  const http = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "http", url: maskedUrl, authProvider: "gh", oauthNames: ["clientId", "clientRegistration", "clientSecret"],
    secretSources: [{ kind: "oauth-client-secret", source: "literal" }],
  }));
  assert.deepEqual(toFormPayload(http), { name: "docs", transport: "http", enabled: true, exposure: "codemode", oauth: { clientSecret: { op: "keep" } } });
  const httpTyped = (form) => ({ ...http, form: { ...http.form, ...form } });
  assert.deepEqual(toFormPayload(httpTyped({ url: "https://y", authProvider: "", oauth: { clientId: "id", clientRegistration: "auto" } })), {
    name: "docs", transport: "http", enabled: true, exposure: "codemode", url: "https://y", authProvider: "", oauth: { clientId: "id", clientRegistration: "auto", clientSecret: { op: "keep" } },
  });
  // The masked URL sent as shown would replace the whole value: it is sent only once typed over, which is the form's own doing.
  assert.equal("url" in toFormPayload(http), false);
  assert.equal(toFormPayload(httpTyped({ url: maskedUrl })).url, maskedUrl);
  const project = { ...http, scope: "project", editing: { ...http.editing, scope: "project" } };
  assert.equal("authProvider" in toFormPayload({ ...project, form: { ...project.form, authProvider: "gh" } }), false, "a project server sends no provider");
  // The payload passes the route's edit rules, and only theirs.
  assert.deepEqual(formProblems(toFormPayload(state), { mode: "edit", scope: "global" }), []);
  assert.deepEqual(formProblems(toFormPayload(httpTyped({ url: "https://y", authProvider: "", oauth: { clientId: "id", clientRegistration: "auto" } })), { mode: "edit", scope: "global" }), []);
});

test("the save request of an edit is addressed to the entry it was opened on, under its own scope, and never trusts a folder", () => {
  const state = mcpFormUiFromServer(listedServer("project", projectFile.path, { transport: "http", url: "https://x" }));
  const request = toSaveRequest(state, true);
  assert.deepEqual(request, { action: "save", scope: "project", form: toFormPayload(state), edit: { scope: "project", name: "docs", configKey: "k" } });
  assert.equal("trustFolder" in request, false);
  // The entry's scope decides, not a state scope moved since.
  assert.equal(toSaveRequest({ ...state, scope: "global" }, false).scope, "project");
  assert.deepEqual(toSaveRequest({ ...state, scope: "global" }, false).edit, { scope: "project", name: "docs", configKey: "k" });
});

test("in an edit the local checks are the edit's: the entry's own name is free, the stored command connects, and keep and remove rows are no field problem", () => {
  const state = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "stdio", command: "npx", envNames: ["A", "B"], secretSources: [{ kind: "env", name: "A", source: "literal" }, { kind: "env", name: "B", source: "literal" }],
  }));
  // The listing holds the entry itself.
  const data = overview(undefined, { servers: [listedServer("global", globalFile.path, { transport: "stdio", command: "npx" })] });
  assert.equal(mcpFormSubmitBlock(state, context(data)), undefined);
  // The same form read as a create waits twice over: its own name is "taken", and keep rows are edit-only.
  const asCreate = { ...state, mode: "create", editing: undefined };
  assert.equal(mcpFormSubmitBlock(asCreate, context(data))?.kind, "name-taken");
  assert.equal(mcpFormSubmitBlock({ ...asCreate, form: { ...asCreate.form, name: "other", command: "npx" } }, context(data))?.kind, "fields", "keep and remove are edit-only");
  const asCreateComplete = { ...asCreate, form: { ...asCreate.form, name: "other", command: "npx" } };
  assert.deepEqual(formProblems(toFormPayload(asCreateComplete), { mode: "create", scope: "global" }), [
    { field: "env[0].op", problem: "row-invalid", detail: "keep and remove are edit-only" },
    { field: "env[1].op", problem: "row-invalid", detail: "keep and remove are edit-only" },
  ]);
  assert.deepEqual(formProblems(toFormPayload(removeMcpFormRow(state, "env", 1)), { mode: "edit", scope: "global" }), []);
  // Another entry's name is still taken, with a free one to suggest.
  const withOther = overview(undefined, { servers: [listedServer("global", globalFile.path, { transport: "stdio", command: "npx" }), listedServer("global", globalFile.path, { name: "other" })] });
  assert.deepEqual(mcpFormSubmitBlock({ ...state, form: { ...state.form, name: "other" } }, context(withOther)), { kind: "name-taken", name: "other", suggestedName: "other-2", path: globalFile.path });
  // The command is not in the form until typed over: the stored one is what connects, and whitespace there is nothing to connect to.
  assert.equal("command" in state.form, false);
  assert.equal(mcpFormSubmitBlock({ ...state, stored: { ...state.stored, command: " " } }, context(data))?.kind, "transport");
  assert.equal(mcpFormSubmitBlock({ ...state, form: { ...state.form, command: "" } }, context(data))?.kind, "transport", "emptied");
  assert.equal(mcpFormSubmitBlock({ ...state, form: { ...state.form, command: "node" } }, context(data)), undefined);
  // A remote entry: the stored URL connects, masked or not.
  const http = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: maskedUrl }));
  assert.equal(mcpFormSubmitBlock(http, context(data)), undefined);
  // A kept keychain row writes nothing, so the store is not needed; one replaced, without a secret yet, waits for it as a create's does.
  const keychainState = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "stdio", command: "npx", envNames: ["API_KEY"], secretSources: [keychainSource("env", "API_KEY")] }));
  assert.equal(mcpFormSubmitBlock(keychainState, context(data, storesOff)), undefined);
  assert.equal(mcpFormSubmitBlock(keychainState, context(data, null)), undefined);
  assert.deepEqual(mcpFormSubmitBlock(replaceMcpFormRow(keychainState, "env", 0), context(data, storesOff)), { kind: "keychain", fields: ["env.API_KEY"] });
  assert.deepEqual(mcpFormSubmitBlock(replaceMcpFormRow(keychainState, "env", 0), context(data, null)), { kind: "store-loading" });
});

test("renaming warns only when it signs the server out of OAuth: a signed-in server or one with OAuth state, and only once the name changed", () => {
  const signedIn = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: "https://x", usesOAuth: true, signedIn: true }));
  assert.equal(mcpFormRenameWarning(signedIn), false, "the name is still its own");
  assert.equal(mcpFormRenameWarning({ ...signedIn, form: { ...signedIn.form, name: "docs2" } }), true);
  const state = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: "https://x", usesOAuth: true, oauthStateStored: true }));
  assert.equal(mcpFormRenameWarning({ ...state, form: { ...state.form, name: "docs2" } }), true, "state without a token counts");
  const plain = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: "https://x" }));
  assert.equal(mcpFormRenameWarning({ ...plain, form: { ...plain.form, name: "docs2" } }), false, "nothing of OAuth stored");
  // A create never warns.
  assert.equal(mcpFormRenameWarning(complete({ name: "x" })), false);
});

test("whether an edit re-connects: the URL, the command line, a name, a value's source or item count; the description, the switches, the exposure and the server's name do not", () => {
  const before = listedServer("global", globalFile.path, {
    transport: "http", url: "https://x", headerNames: ["Authorization"], usesOAuth: true,
    secretSources: [keychainSource("header", "Authorization", { scheme: "Bearer" })],
  });
  const after = (overrides) => ({ ...before, ...overrides });
  assert.equal(mcpFormEditConnectsChanged(before, after({})), false);
  assert.equal(mcpFormEditConnectsChanged(before, after({ url: "https://y" })), true);
  assert.equal(mcpFormEditConnectsChanged(before, after({ description: "Docs", enabled: false, exposure: "direct", name: "docs2", masked: true })), false);
  assert.equal(mcpFormEditConnectsChanged(before, after({ secretSources: [{ ...before.secretSources[0], service: "pi-web.mcp.docs.other" }] })), true, "another keychain item");
  assert.equal(mcpFormEditConnectsChanged(before, after({ secretSources: [{ ...before.secretSources[0], source: "literal" }] })), true, "another source");
  assert.equal(mcpFormEditConnectsChanged(before, after({ secretSources: [{ ...before.secretSources[0], scheme: undefined }] })), true, "the scheme the reference sends");
  assert.equal(mcpFormEditConnectsChanged(before, after({ headerNames: ["Authorization", "X-Trace"], secretSources: [...before.secretSources, { kind: "header", name: "X-Trace", source: "literal" }] })), true, "a header added");
  assert.equal(mcpFormEditConnectsChanged(before, after({ usesOAuth: false })), true);
  assert.equal(mcpFormEditConnectsChanged(before, after({ oauthNames: ["clientId"], usesOAuth: true })), true);
  assert.equal(mcpFormEditConnectsChanged(before, after({ authProvider: "gh" })), true);
  // A local server: the command, its arguments in order, and the working directory.
  const local = listedServer("global", globalFile.path, { transport: "stdio", command: "npx", args: ["-y", "pkg"], cwd: "/w" });
  assert.equal(mcpFormEditConnectsChanged(local, { ...local, args: ["-y", "pkg"] }), false);
  assert.equal(mcpFormEditConnectsChanged(local, { ...local, args: ["pkg", "-y"] }), true, "the order of the arguments is the command's");
  assert.equal(mcpFormEditConnectsChanged(local, { ...local, cwd: "/other" }), true);
  assert.equal(mcpFormEditConnectsChanged(local, { ...local, command: "node" }), true);
  // The same names in another order connect the same.
  const lists = listedServer("global", globalFile.path, { transport: "stdio", command: "npx", envNames: ["A", "B"], secretSources: [{ kind: "env", name: "A", source: "literal" }, { kind: "env", name: "B", source: "literal" }] });
  assert.equal(mcpFormEditConnectsChanged(lists, { ...lists, envNames: ["B", "A"], secretSources: [lists.secretSources[1], lists.secretSources[0]] }), false);
});

test("the keychain items an edit leaves behind: Pi Web's own items read before and not after, each once", () => {
  const before = listedServer("global", globalFile.path, {
    transport: "http", url: "https://x", headerNames: ["Authorization", "X-Key", "X-Custom"],
    secretSources: [
      keychainSource("header", "Authorization"), keychainSource("header", "X-Key"),
      { kind: "header", name: "X-Custom", source: "keychain-custom", service: "login", account: "mine" },
    ],
  });
  // Nothing changed: nothing orphaned.
  assert.deepEqual(mcpFormOrphanedSecrets(before, before), []);
  // The Authorization row replaced by a literal: its item is orphaned; X-Key's is still read.
  const replaced = { ...before, secretSources: [before.secretSources[1], { kind: "header", name: "Authorization", source: "literal" }, before.secretSources[2]] };
  assert.deepEqual(mcpFormOrphanedSecrets(before, replaced), [{ service: "pi-web.mcp.docs.7f3a2c", account: "headers.Authorization" }]);
  // A removal (nothing after) orphans both of Pi Web's; the user's own command is never Pi Web's to forget.
  assert.deepEqual(mcpFormOrphanedSecrets(before, undefined), [
    { service: "pi-web.mcp.docs.7f3a2c", account: "headers.Authorization" }, { service: "pi-web.mcp.docs.7f3a2c", account: "headers.X-Key" },
  ]);
  assert.deepEqual(mcpFormOrphanedSecrets(undefined, before), []);
  // Duplicates collapse.
  const twice = { ...before, secretSources: [before.secretSources[0], before.secretSources[0]] };
  assert.deepEqual(mcpFormOrphanedSecrets(twice, undefined), [{ service: "pi-web.mcp.docs.7f3a2c", account: "headers.Authorization" }]);
});

test("only an entry changed under the form, or no answer in time, ends the editing; other refusals keep it", () => {
  assert.equal(mcpFormFailureClosesEditor({ timedOut: true }), true);
  assert.equal(mcpFormFailureClosesEditor({ error: "x", reason: "entry-changed", name: "docs" }), true);
  assert.equal(mcpFormFailureClosesEditor({ error: "x", reason: "name-taken", name: "docs", suggestedName: "docs-2" }), false);
  assert.equal(mcpFormFailureClosesEditor({ error: "x", reason: "form-invalid", fields: [] }), false);
  assert.equal(mcpFormFailureClosesEditor({ error: "x", reason: "internal" }), false);
});

test("what keeps a stored server from the form, in the panel's order", () => {
  const ok = listedServer("global", globalFile.path, { transport: "http", url: "https://x" });
  assert.equal(mcpFormEditBlock(ok, undefined), undefined);
  assert.equal(mcpFormEditBlock(ok, "mcp-off"), "write-block");
  assert.equal(mcpFormEditBlock(ok, "project-untrusted"), "write-block");
  assert.equal(mcpFormEditBlock({ ...ok, invalidError: "url must be an http or https URL", override: { keys: ["enabled"] }, notAnObject: true, validated: false }, "mcp-off"), "write-block", "the scope's block first");
  assert.equal(mcpFormEditBlock({ ...ok, invalidError: "x", override: { keys: ["enabled"] }, notAnObject: true, validated: false }, undefined), "invalid");
  assert.equal(mcpFormEditBlock({ ...ok, override: { keys: ["enabled"] }, notAnObject: true, validated: false }, undefined), "override");
  assert.equal(mcpFormEditBlock({ ...ok, notAnObject: true, validated: false }, undefined), "not-object");
  assert.equal(mcpFormEditBlock({ ...ok, validated: false }, undefined), "unchecked");
});

test("after an edit that renamed the server, the plan selects the row by its new name", () => {
  const saved = { scope: "global", name: "docs2", path: globalFile.path, previous: { name: "docs" } };
  const listed = listedServer("global", globalFile.path, { name: "docs2" });
  const plan = mcpFormSavedPlan({ ...overview(), saved, servers: [listed] }, cwd);
  assert.equal(plan.key, "global\0docs2");
  assert.deepEqual(plan.added, { scope: "global", name: "docs2", path: globalFile.path, key: "global\0docs2" });
  assert.equal(plan.test, listed, "the entry as the overview lists it now, by the new name");
  // The old name's row is not there to select, and nothing is tested.
  assert.equal(mcpFormSavedPlan({ ...overview(), saved, servers: [listedServer("global", globalFile.path, { name: "docs" })] }, cwd).test, undefined);
  // An edit carries no trusting step: no folder in the notice.
  assert.equal("trustedFolder" in plan.added, false);
});

test("the edit copy is in all three packs, with the same placeholders in each", () => {
  const keys = [
    "mcpForm.edit.title", "mcpForm.edit.button", "mcpForm.edit.save", "mcpForm.edit.saving", "mcpForm.edit.kept", "mcpForm.edit.replace", "mcpForm.edit.remove",
    "mcpForm.edit.removedRow", "mcpForm.edit.restoreRow", "mcpForm.edit.nameReadOnly", "mcpForm.edit.emptyKeepsStored", "mcpForm.edit.maskedValue",
    "mcpForm.edit.storedValue", "mcpForm.edit.renameOAuth",
    "mcpForm.tag.keychain", "mcpForm.tag.keychainCustom", "mcpForm.tag.env", "mcpForm.tag.variableUnset", "mcpForm.tag.literal", "mcpForm.tag.command",
    "mcpForm.detail.keychainFact", "mcpForm.detail.keychainUnresolved", "mcpForm.trust.keychain",
    "mcpForm.blocked.maskedValue", "mcpForm.edit.afterSave",
    "mcpForm.notice.edited", "mcpForm.notice.keptTitle", "mcpForm.notice.keptAfterRemove", "mcpForm.notice.keptAfterEdit",
    "mcpForm.notice.forget", "mcpForm.notice.forgetting", "mcpForm.notice.forgetFailed",
    "mcpForm.notice.reason.secret-in-use", "mcpForm.notice.reason.secret-missing", "mcpForm.notice.reason.secret-not-managed",
  ];
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const key of keys) {
    const expected = placeholders(en[key]);
    assert.ok(expected !== undefined && en[key].length > 0, `${key} is in the English pack`);
    for (const locale of ["zh-CN", "zh-TW", "ko", "ru", "ar"]) {
      const text = messages[locale][key];
      assert.equal(typeof text, "string", `${key} in ${locale}`);
      assert.deepEqual(placeholders(text), expected, `${key}: the same placeholders in ${locale}`);
    }
    assert.notEqual(messages["zh-CN"][key], en[key], `${key}: translated`);
  }
  assert.equal(t("mcpForm.edit.title", { name: "docs" }), "Edit docs");
  assert.equal(translateMessage("zh-CN", "mcpForm.edit.title", messages, { name: "docs" }), "编辑 docs");
  assert.equal(t("mcpForm.edit.renameOAuth", { name: "docs", next: "docs2" }), "Renaming signs docs out of OAuth (its credentials are kept under its name) and changes its tool names to mcp__docs2__");
  assert.equal(t("mcpForm.tag.keychain", { service: "pi-web.mcp.docs.7f3a2c", account: "headers.Authorization" }), "Keychain › pi-web.mcp.docs.7f3a2c › headers.Authorization");
});

// ---------------------------------------------------------------------------
// What the request says a connection uses (the signal the listing alone misses)

test("a request carries a change a connection uses when any row is set — a rotation included — or the client secret, an OAuth member or a connecting scalar is present; name, description and the switches never", () => {
  // An untouched edit: every row kept, only the name and the switches in the payload. Nothing a connection uses.
  const untouched = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "http", url: "https://x", headerNames: ["Authorization"], usesOAuth: true, oauthNames: ["clientSecret"],
    secretSources: [keychainSource("header", "Authorization"), keychainSource("oauth-client-secret")],
  }));
  assert.equal(mcpFormEditValuesChanged(toFormPayload(untouched)), false);
  // Only the description, the switches, the exposure or the name: no connection reads them as a change.
  const typed = (form) => toFormPayload({ ...untouched, form: { ...untouched.form, ...form } });
  assert.equal(mcpFormEditValuesChanged(typed({ description: "New" })), false);
  assert.equal(mcpFormEditValuesChanged(typed({ enabled: false })), false);
  assert.equal(mcpFormEditValuesChanged(typed({ exposure: "direct" })), false);
  assert.equal(mcpFormEditValuesChanged(typed({ name: "docs2" })), false);
  assert.equal(mcpFormEditValuesChanged(typed({ description: "New", enabled: false, exposure: "direct", name: "docs2" })), false);
  // A kept row is not a value; a removed one is the listing's to show.
  assert.equal(mcpFormEditValuesChanged(toFormPayload(removeMcpFormRow(untouched, "header", 0))), false);
  // A row replaced is set, even to the same source with no secret typed: the listing cannot tell a rotation from no change.
  assert.equal(mcpFormEditValuesChanged(toFormPayload(replaceMcpFormRow(untouched, "header", 0))), true, "keychain → keychain, no secret yet");
  assert.equal(mcpFormEditValuesChanged(toFormPayload(setMcpFormRowValue(replaceMcpFormRow(untouched, "header", 0), "header", 0, { source: "keychain", secret: "n3w" }))), true, "a rotation");
  assert.equal(mcpFormEditValuesChanged(toFormPayload(replaceMcpFormRow(untouched, "oauth-client-secret", 0))), true, "the client secret set");
  // Any set row of either list, and any OAuth member present.
  assert.equal(mcpFormEditValuesChanged(typed({ url: "https://x", headers: [{ key: "X-Trace", op: "set", value: { source: "literal", text: "t" } }] })), true);
  assert.equal(mcpFormEditValuesChanged(typed({ url: "https://x", oauth: { clientId: "id", clientSecret: { op: "keep" } } })), true, "clientId changed");
  // Each connecting scalar present, typed over even to the same text (the request says it was set, and cannot say whether it differs).
  for (const [form, why] of [
    [{ transport: "stdio", command: "npx" }, "command"], [{ transport: "stdio", command: "npx", args: ["-y"] }, "args"], [{ transport: "stdio", command: "npx", cwd: "/w" }, "cwd"],
    [{ url: "https://x" }, "url"], [{ url: "https://x", authProvider: "gh" }, "authProvider"], [{ url: "https://x", timeout: "30" }, "timeout"], [{ url: "https://x", protocol: "2026-07-28" }, "protocol"],
  ]) {
    assert.equal(mcpFormEditValuesChanged(typed(form)), true, why);
  }
  // The payload of a create: whatever is in it is the create's, and the function reads only the form.
  assert.equal(mcpFormEditValuesChanged(toFormPayload(complete())), true);
  assert.equal(mcpFormEditValuesChanged({ name: "docs", transport: "http" }), false);
});

test("an edit whose payload still holds the listing's mask in a scalar is blocked locally, naming the fields; a create's `•••` is the user's own text and is not", () => {
  const data = overview(undefined, { servers: [listedServer("global", globalFile.path, { transport: "stdio", command: "npx" })] });
  // A local entry with a masked argument and a masked working directory; the args box writes every line back, the mask included.
  const local = mcpFormUiFromServer(listedServer("global", globalFile.path, {
    transport: "stdio", command: "npx", args: ["-y", `--pass=${SECRET_MASK}`], cwd: `/Users/${SECRET_MASK}/work`, masked: true,
  }));
  assert.equal(mcpFormSubmitBlock(local, context(data)), undefined, "left as stored, the scalars are not in the payload");
  // The args box touched (a keystroke in the textarea): the mask comes back in `form.args`, and the save waits.
  const argsTouched = { ...local, form: { ...local.form, args: ["-y", `--pass=${SECRET_MASK}`, ""] } };
  assert.deepEqual(mcpFormSubmitBlock(argsTouched, context(data)), { kind: "masked-value", fields: ["args"] });
  assert.equal(submitBlockKey(mcpFormSubmitBlock(argsTouched, context(data)), t), "mcpForm.blocked.maskedValue");
  // The working directory typed over without the hidden part: that one is fine; with it, both are named.
  assert.equal(mcpFormSubmitBlock({ ...argsTouched, form: { ...argsTouched.form, args: ["-y", "--pass=open"] } }, context(data)), undefined);
  const both = { ...argsTouched, form: { ...argsTouched.form, cwd: `/Users/${SECRET_MASK}/work` } };
  assert.deepEqual(mcpFormSubmitBlock(both, context(data)), { kind: "masked-value", fields: ["args", "cwd"] }, "in the payload's order");
  // The command too; a masked URL on a remote entry.
  assert.deepEqual(mcpFormSubmitBlock({ ...local, form: { ...local.form, command: `token=${SECRET_MASK}` } }, context(data)), { kind: "masked-value", fields: ["command"] });
  const http = mcpFormUiFromServer(listedServer("global", globalFile.path, { transport: "http", url: maskedUrl, masked: true }));
  assert.equal(mcpFormSubmitBlock(http, context(data)), undefined, "the stored URL connects as the listing shows it");
  assert.deepEqual(mcpFormSubmitBlock({ ...http, form: { ...http.form, url: maskedUrl } }, context(data)), { kind: "masked-value", fields: ["url"] });
  assert.equal(mcpFormSubmitBlock({ ...http, form: { ...http.form, url: "https://user:open@docs.example.com/mcp" } }, context(data)), undefined);
  // Ranked after the field problems (a highlighted field is said first) and before the project block.
  assert.equal(mcpFormSubmitBlock({ ...both, form: { ...both.form, args: [...both.form.args, "x"] }, env: [literal("A", "1", "a"), literal("A", "2", "b")] }, context(data))?.kind, "fields");
  // A create: `•••` is what the user typed, and the save goes as for any text.
  assert.equal(mcpFormSubmitBlock(complete({ url: `https://user:${SECRET_MASK}@docs.example.com/mcp` }), context()), undefined);
  assert.equal(mcpFormSubmitBlock(stdio({ form: { name: "docs", transport: "stdio", command: "npx", args: [`--pass=${SECRET_MASK}`] } }), context()), undefined);
  // Only the server type's own scalars count: a masked URL kept in the form behind a local server is not sent.
  assert.equal(mcpFormSubmitBlock({ ...local, form: { ...local.form, url: maskedUrl } }, context(data)), undefined);
});

test("a kept env row of a global entry whose variable Pi Web's environment does not set is marked so; a set variable, a project entry, or a row of another source is not", () => {
  const server = listedServer("global", globalFile.path, {
    transport: "stdio", command: "npx", envNames: ["MISSING", "SET", "LEVEL"],
    secretSources: [{ kind: "env", name: "MISSING", source: "env" }, { kind: "env", name: "SET", source: "env" }, { kind: "env", name: "LEVEL", source: "literal" }],
    variableReferences: [{ kind: "env", name: "MISSING", variables: ["MISSING"] }, { kind: "env", name: "SET", variables: ["SET"] }],
    hostUnsetVariables: ["MISSING"],
  });
  const state = mcpFormUiFromServer(server);
  assert.deepEqual(state.env.map((ui) => ui.edit.kept), [
    { source: "env", variable: "MISSING", unset: true },
    { source: "env", variable: "SET" },
    { source: "literal" },
  ]);
  // All set: no mark. A project entry: the listing says nothing of the host's environment to it, so no mark either.
  assert.ok(mcpFormUiFromServer({ ...server, hostUnsetVariables: [] }).env.every((ui) => !("unset" in ui.edit.kept)));
  assert.ok(mcpFormUiFromServer({ ...server, scope: "project", sourcePath: projectFile.path }).env.every((ui) => !("unset" in ui.edit.kept)));
  // An env row with no variable the listing names is never marked: there is no variable to say is unset.
  const unnamed = mcpFormUiFromServer({ ...server, variableReferences: [] });
  assert.deepEqual(unnamed.env[0].edit.kept, { source: "env" });
  // The mark stays with a removal (where the value comes from is kept, to say what the keychain keeps).
  assert.deepEqual(removeMcpFormRow(state, "env", 0).env[0].edit, { op: "remove", kept: { source: "env", variable: "MISSING", unset: true } });
  // The listing without `hostUnsetVariables` at all (an older server): no mark.
  const bare = { ...server };
  delete bare.hostUnsetVariables;
  assert.ok(mcpFormUiFromServer(bare).env.every((ui) => !("unset" in ui.edit.kept)));
});
