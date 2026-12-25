import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { applyFormPatch, configFromForm, formProblems, readMcpFormPayload } = await jiti.import("./mcp-form.ts");
const { buildKeychainReference, keychainAccountName, KEYCHAIN_SERVICE_PREFIX } = await jiti.import("./mcp-secret-sources.ts");
const { insertMcpServer } = await jiti.import("./mcp-config-file.ts");
const { loadPiSdkInternals } = await jiti.import("./pi-sdk-internals.ts");

const internals = await loadPiSdkInternals();
assert.equal(internals.ok, true, internals.reason);

const SERVICE = `${KEYCHAIN_SERVICE_PREFIX}demo.abc123`;
/** The route's hook, as M2 backs it: one service for the entry, the account the field's path. */
const hooks = {
  keychainReference: (field, input) =>
    buildKeychainReference({ service: SERVICE, account: keychainAccountName(field), ...(input.scheme ? { scheme: input.scheme } : {}) }),
};
const T1 = (account) => `!/usr/bin/security find-generic-password -a '${account}' -s '${SERVICE}' -w`;
const T2 = (account, scheme) => `!v="$(/usr/bin/security find-generic-password -a '${account}' -s '${SERVICE}' -w)" && printf '%s %s' '${scheme}' "$v"`;

const CREATE = { mode: "create", scope: "global" };
const EDIT = { mode: "edit", scope: "global" };

// ---------------------------------------------------------------------------
// readMcpFormPayload

const CREATE_STDIO = {
  name: "lint",
  transport: "stdio",
  command: "npx",
  args: ["-y", "lint-mcp"],
  cwd: ".",
  env: [
    { key: "DEBUG", op: "set", value: { source: "literal", text: "1" } },
    { key: "HOME_DIR", op: "set", value: { source: "env", variable: "HOME" } },
    { key: "TOKEN_CMD", op: "set", value: { source: "command", command: "pass show token" } },
    { key: "API_KEY", op: "set", value: { source: "keychain", secret: "k3y" } },
  ],
  description: "Lints",
  timeout: "90",
  protocol: "2026-07-28",
  enabled: false,
  exposure: "direct",
};

const EDIT_HTTP = {
  name: "docs",
  transport: "http",
  url: "https://docs.example.com/mcp",
  headers: [
    { key: "Authorization", op: "set", value: { source: "keychain", secret: "t0k3n", scheme: "Bearer" } },
    { key: "X-Trace", op: "keep" },
    { key: "X-Old", op: "remove" },
  ],
  oauth: { clientId: "id", callbackPort: "8089", clientSecret: { op: "keep" }, clientRegistration: "" },
  description: "",
  timeout: "",
  authProvider: "openrouter",
};

test("readMcpFormPayload: a create and an edit, read back as sent, absent keys absent", () => {
  assert.deepEqual(readMcpFormPayload(CREATE_STDIO), CREATE_STDIO);
  assert.deepEqual(readMcpFormPayload(EDIT_HTTP), EDIT_HTTP);
  const bare = readMcpFormPayload({ name: "a", transport: "stdio", command: "x" });
  assert.deepEqual(bare, { name: "a", transport: "stdio", command: "x" });
  assert.deepEqual(Object.keys(bare), ["name", "transport", "command"]);
});

test("readMcpFormPayload: args are one per line, and an empty line is none", () => {
  const base = { name: "a", transport: "stdio", command: "x" };
  assert.deepEqual(readMcpFormPayload({ ...base, args: ["", "b", ""] }).args, ["b"]);
  assert.deepEqual(readMcpFormPayload({ ...base, args: ["", ""] }).args, []);
  // Whitespace is an argument like any other: only the empty line is dropped.
  assert.deepEqual(readMcpFormPayload({ ...base, args: [" "] }).args, [" "]);
  // What reaches the entry is what was read.
  assert.deepEqual(configFromForm(readMcpFormPayload({ ...base, args: ["", "b", ""] }), hooks), { command: "x", args: ["b"] });
});

test("readMcpFormPayload: the limits — 200 rows and 64 KiB of text are the most it reads", () => {
  const row = { key: "A", op: "set", value: { source: "literal", text: "x" } };
  const rows = (count) => Array.from({ length: count }, (_, index) => ({ ...row, key: `V${index}` }));
  assert.notEqual(readMcpFormPayload({ name: "a", transport: "stdio", command: "x", env: rows(200) }), undefined);
  assert.equal(readMcpFormPayload({ name: "a", transport: "stdio", command: "x", env: rows(201) }), undefined);
  assert.equal(readMcpFormPayload({ name: "a", transport: "http", url: "https://a", headers: rows(201) }), undefined);
  assert.equal(readMcpFormPayload({ name: "a", transport: "stdio", command: "x", args: rows(201).map((r) => r.key) }), undefined);
  const limit = 64 * 1024;
  assert.notEqual(readMcpFormPayload({ ...CREATE_STDIO, description: "d".repeat(limit) }), undefined);
  assert.equal(readMcpFormPayload({ ...CREATE_STDIO, description: "d".repeat(limit + 1) }), undefined);
  assert.equal(readMcpFormPayload({ name: "n".repeat(limit + 1), transport: "stdio", command: "x" }), undefined);
  assert.equal(readMcpFormPayload({ ...CREATE_STDIO, env: [{ ...row, value: { source: "keychain", secret: "s".repeat(limit + 1) } }] }), undefined);
});

test("readMcpFormPayload: anything that is not the shape is not a request", () => {
  const base = { name: "a", transport: "stdio", command: "x" };
  const bad = [
    undefined,
    null,
    "form",
    [],
    {},
    { ...base, unknown: 1 },
    { ...base, mcpServers: {} },
    { ...base, name: 5 },
    { ...base, name: undefined },
    { ...base, name: null },
    { ...base, transport: 1 },
    { ...base, command: ["x"] },
    { ...base, args: "x" },
    { ...base, args: [1] },
    { ...base, args: {} },
    { ...base, env: {} },
    { ...base, env: [null] },
    { ...base, env: [{ key: "A" }] },
    { ...base, env: [{ key: "A", op: "toggle" }] },
    { ...base, env: [{ key: "A", op: "set" }] },
    { ...base, env: [{ key: 1, op: "keep" }] },
    { ...base, env: [{ key: "A", op: "set", value: "x" }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "keep" } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "file" } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "literal" } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "literal", text: 1 } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "literal", text: "x", variable: "V" } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "env", variable: "V", text: "x" } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "command" } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "keychain", scheme: "Negotiate" } }] },
    { ...base, env: [{ key: "A", op: "set", value: { source: "keychain", secret: null } }] },
    { ...base, headers: [{ key: "A", op: "set", value: { source: "keychain", prefix: "Bearer" } }] },
    { ...base, url: 5 },
    { ...base, description: null },
    { ...base, timeout: 60 },
    { ...base, enabled: "yes" },
    { ...base, exposure: true },
    { ...base, oauth: [] },
    { ...base, oauth: { clientId: 5 } },
    { ...base, oauth: { callbackPort: 8089 } },
    { ...base, oauth: { clientRegistration: 1 } },
    { ...base, oauth: { unknown: "x" } },
    { ...base, oauth: { clientSecret: "x" } },
    { ...base, oauth: { clientSecret: { op: "replace" } } },
    { ...base, oauth: { clientSecret: { op: "set" } } },
  ];
  for (const payload of bad) {
    assert.equal(readMcpFormPayload(payload), undefined, JSON.stringify(payload));
  }
  // Empty text is a shape; whether it may be empty is formProblems' call.
  assert.deepEqual(readMcpFormPayload({ ...base, env: [{ key: "A", op: "set", value: { source: "command", command: "" } }] }).env[0].value, { source: "command", command: "" });
});

test("readMcpFormPayload: `keep` only where an edit may put it", () => {
  const base = { name: "a", transport: "stdio", command: "x" };
  const row = { key: "A", op: "set", value: { source: "literal", text: "x" } };
  const bad = [
    { ...base, env: [{ key: "A", op: "keep", value: row.value }] },
    { ...base, env: [{ key: "A", op: "remove", value: row.value }] },
    { ...base, env: [{ ...row, op: "set", value: { source: "keep" } }] },
    { ...base, oauth: { clientSecret: { op: "keep", key: "x" } } },
    { ...base, oauth: { clientSecret: { op: "keep", value: row.value } } },
    { ...base, oauth: { clientSecret: { op: "remove", value: row.value } } },
  ];
  for (const payload of bad) {
    assert.equal(readMcpFormPayload(payload), undefined, JSON.stringify(payload));
  }
  // Where it belongs, both modes read it; whether it is allowed there is formProblems' call.
  assert.deepEqual(readMcpFormPayload({ ...base, env: [{ key: "A", op: "keep" }] }).env, [{ key: "A", op: "keep" }]);
  assert.deepEqual(readMcpFormPayload({ ...base, oauth: { clientSecret: { op: "remove" } } }).oauth, { clientSecret: { op: "remove" } });
});

test("readMcpFormPayload: reads shapes, not values — an enum outside its union passes to formProblems", () => {
  const form = readMcpFormPayload({ name: "a", transport: "sse", protocol: "x", exposure: "everything", oauth: { clientRegistration: "x" } });
  assert.deepEqual(form, { name: "a", transport: "sse", protocol: "x", exposure: "everything", oauth: { clientRegistration: "x" } });
  assert.deepEqual(formProblems(form, CREATE), [
    { field: "transport", problem: "transport-invalid" },
    { field: "oauth.clientRegistration", problem: "scalar-invalid" },
    { field: "protocol", problem: "scalar-invalid" },
    { field: "exposure", problem: "scalar-invalid" },
  ]);
});

// ---------------------------------------------------------------------------
// formProblems

const STDIO = { name: "a", transport: "stdio", command: "x" };
const HTTP = { name: "a", transport: "http", url: "https://a.example/mcp" };
const problemsOf = (form, options = CREATE) => formProblems(form, options).map(({ field, problem }) => `${field} ${problem}`);

test("formProblems: nothing wrong with the least, in either mode and scope", () => {
  for (const options of [CREATE, EDIT, { mode: "create", scope: "project" }, { mode: "edit", scope: "project" }]) {
    assert.deepEqual(formProblems(STDIO, options), [], JSON.stringify(options));
    assert.deepEqual(formProblems(HTTP, options), [], JSON.stringify(options));
    assert.deepEqual(formProblems(CREATE_STDIO, options), [], JSON.stringify(options));
  }
  assert.deepEqual(formProblems(EDIT_HTTP, EDIT), []);
  // Everything the form can carry, at its defaults.
  assert.deepEqual(formProblems({
    ...STDIO, args: [], cwd: "", env: [], description: "", timeout: "60", protocol: "auto", enabled: true, exposure: "codemode",
  }, CREATE), []);
  assert.deepEqual(formProblems({
    ...HTTP, headers: [], authProvider: "", oauth: { callbackPort: "65535", clientRegistration: "cimd", clientSecret: { op: "set", value: { source: "literal", text: "s" } } },
  }, CREATE), []);
});

test("formProblems: the name is pi's server name rule", () => {
  for (const name of ["", "has space", "has.dot", "has/slash", "中文", "!", "a\n"]) {
    assert.deepEqual(formProblems({ ...STDIO, name }, CREATE), [{ field: "name", problem: "name-invalid" }], JSON.stringify(name));
  }
  for (const name of ["a", "A-b_2", "0", "-", "_"]) assert.deepEqual(formProblems({ ...STDIO, name }, CREATE), [], name);
});

test("formProblems: the transport picks the one required field; in an edit an absent one is kept", () => {
  assert.deepEqual(problemsOf({ name: "a", transport: "sse" }), ["transport transport-invalid"]);
  assert.deepEqual(problemsOf({ name: "a", transport: "stdio" }), ["command transport-invalid"]);
  assert.deepEqual(problemsOf({ name: "a", transport: "stdio", command: "  " }), ["command transport-invalid"]);
  assert.deepEqual(problemsOf({ name: "a", transport: "stdio", command: "" }), ["command transport-invalid"]);
  assert.deepEqual(problemsOf({ name: "a", transport: "http" }), ["url transport-invalid"]);
  assert.deepEqual(problemsOf({ name: "a", transport: "http", url: "" }), ["url transport-invalid"]);
  // An edit keeps what the entry has; the other transport's field is not looked at.
  assert.deepEqual(problemsOf({ name: "a", transport: "stdio" }, EDIT), []);
  assert.deepEqual(problemsOf({ name: "a", transport: "http" }, EDIT), []);
  assert.deepEqual(problemsOf({ name: "a", transport: "http", url: "https://a", command: "" }, EDIT), []);
  assert.deepEqual(problemsOf({ name: "a", transport: "stdio", command: "x", url: "" }, EDIT), []);
});

test("formProblems: rows need a key, one per list (headers whatever the case)", () => {
  const row = (key, extra = {}) => ({ key, op: "set", value: { source: "literal", text: "x" }, ...extra });
  assert.deepEqual(problemsOf({ ...STDIO, env: [{ key: "", op: "set", value: { source: "literal", text: "x" } }] }), ["env[0].key row-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, env: [{ key: "  ", op: "set", value: { source: "literal", text: "x" } }] }), ["env[0].key row-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, env: [row("A"), row("B"), row("A")] }), ["env[2].key row-invalid"]);
  // Environment variable names are case-sensitive.
  assert.deepEqual(problemsOf({ ...STDIO, env: [row("A"), row("a")] }), []);
  // HTTP header names are not.
  assert.deepEqual(problemsOf({ ...HTTP, headers: [row("X-A"), row("x-a")] }), ["headers[1].key row-invalid"]);
  // A removed and a set row of one key disagree.
  assert.deepEqual(problemsOf({ ...HTTP, headers: [{ key: "X-A", op: "remove" }, row("X-A")] }, EDIT), ["headers[1].key row-invalid"]);
  // Two lists are independent.
  assert.deepEqual(problemsOf({ ...STDIO, env: [row("A")] }), []);
});

test("formProblems: a row's key is a name — an env var by the SDK's rule, a header an RFC 9110 token", () => {
  const row = (key, extra = {}) => ({ key, op: "set", value: { source: "literal", text: "x" }, ...extra });
  for (const key of ["MY-VAR", "A.B", "A B", "1A", "0", "$A", "X~Api", "A\tB"]) {
    assert.deepEqual(problemsOf({ ...STDIO, env: [row(key)] }), ["env[0].key row-invalid"], key);
  }
  for (const key of ["X Bad: Name", "X-Api-Key ", " X-Api-Key", "X/Api", "X(Api)", "a,b", "a;b", "中文", "X\tApi"]) {
    assert.deepEqual(problemsOf({ ...HTTP, headers: [row(key)] }), ["headers[0].key row-invalid"], key);
  }
  for (const key of ["__token__", "_", "A_1", "a", "PATH__PREFIX__"]) assert.deepEqual(problemsOf({ ...STDIO, env: [row(key)] }), [], key);
  for (const key of ["X-API-Key", "Authorization", "__token__", "0", "!#$%&'*+-.^_`|~"]) assert.deepEqual(problemsOf({ ...HTTP, headers: [row(key)] }), [], key);
  // Each list has its own rule: a header's token is not a variable's name, and the other way round.
  assert.deepEqual(problemsOf({ ...STDIO, env: [row("0")] }), ["env[0].key row-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, headers: [row("0")] }), []);
  assert.deepEqual(problemsOf({ ...STDIO, env: [row("A_B")] }), []);
  // The detail names the rule, whatever the row's op.
  assert.deepEqual(formProblems({ ...STDIO, env: [{ key: "MY-VAR", op: "remove" }] }, EDIT), [
    { field: "env[0].key", problem: "row-invalid", detail: "not a variable name" },
  ]);
  assert.deepEqual(formProblems({ ...HTTP, headers: [{ key: "X Bad: Name", op: "remove" }] }, EDIT), [
    { field: "headers[0].key", problem: "row-invalid", detail: "not a header name" },
  ]);
});

test("formProblems: keep and remove are an edit's", () => {
  const env = [{ key: "A", op: "keep" }, { key: "B", op: "remove" }];
  assert.deepEqual(problemsOf({ ...STDIO, env }, CREATE), ["env[0].op row-invalid", "env[1].op row-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, env }, EDIT), []);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { clientSecret: { op: "keep" } } }, CREATE), ["oauth.clientSecret.op row-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { clientSecret: { op: "remove" } } }, CREATE), ["oauth.clientSecret.op row-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { clientSecret: { op: "keep" } } }, EDIT), []);
});

test("formProblems: set values — variable names, non-empty commands, keychain names and secrets, schemes only on Authorization", () => {
  const set = (key, value) => ({ key, op: "set", value });
  const literal = { source: "literal", text: "" };
  // Any literal text is the file's business, even empty.
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("A", literal)] }), []);
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("A", { source: "env", variable: "GOOD_NAME_1" })] }), []);
  for (const variable of ["", "1A", "A-B", "A B", "A.B", "$A"]) {
    assert.deepEqual(problemsOf({ ...STDIO, env: [set("A", { source: "env", variable })] }), ["env[0].value value-invalid"], variable);
  }
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("A", { source: "command", command: "op read x" })] }), []);
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("A", { source: "command", command: "" })] }), ["env[0].value value-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("A", { source: "command", command: " " })] }), ["env[0].value value-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("API_KEY", { source: "keychain", secret: "k" })] }), []);
  assert.deepEqual(problemsOf({ ...HTTP, headers: [set("Authorization", { source: "keychain", secret: "k", scheme: "Token" })] }), []);
  assert.deepEqual(problemsOf({ ...HTTP, headers: [set("authorization", { source: "keychain", secret: "k", scheme: "Basic" })] }), []);
  // No secret: the item the entry references is kept.
  assert.deepEqual(problemsOf({ ...HTTP, headers: [set("Authorization", { source: "keychain", scheme: "Bearer" })] }, EDIT), []);
});

test("formProblems: a keychain row whose field name cannot be an account", () => {
  const set = (key, value) => ({ key, op: "set", value });
  // Legal header names (RFC 9110 tokens) outside KEYCHAIN_IDENTITY: the keychain is the only thing wrong.
  for (const key of ["X'Api", "X~Api", "X!Api", "X%Api", "X&Api"]) {
    assert.deepEqual(formProblems({ ...HTTP, headers: [set(key, { source: "keychain", secret: "k" })] }, CREATE), [
      { field: "headers[0].value", problem: "keychain-unavailable", detail: "the field name cannot be a keychain account" },
    ], key);
  }
  // The same names are fine as literals.
  assert.deepEqual(problemsOf({ ...HTTP, headers: [set("X'Api", { source: "literal", text: "v" })] }), []);
  // A secret that cannot be stored, with the secret text's own problem as the detail.
  assert.deepEqual(formProblems({ ...HTTP, headers: [set("Authorization", { source: "keychain", secret: " padded" })] }, CREATE), [
    { field: "headers[0].value", problem: "value-invalid", detail: "edge-whitespace" },
  ]);
  assert.deepEqual(formProblems({ ...HTTP, oauth: { clientSecret: { op: "set", value: { source: "keychain", secret: "" } } } }, CREATE), [
    { field: "oauth.clientSecret.value", problem: "value-invalid", detail: "empty" },
  ]);
  assert.deepEqual(formProblems({ ...HTTP, oauth: { clientSecret: { op: "set", value: { source: "keychain", secret: "k" } } } }, CREATE), []);
  // Both wrong: both said.
  assert.deepEqual(formProblems({ ...HTTP, headers: [set("X'Api", { source: "keychain", secret: " " })] }, CREATE), [
    { field: "headers[0].value", problem: "keychain-unavailable", detail: "the field name cannot be a keychain account" },
    { field: "headers[0].value", problem: "value-invalid", detail: "edge-whitespace" },
  ]);
});

test("formProblems: a create's keychain row carries its secret; an edit's without one keeps the stored item", () => {
  const set = (key, value) => ({ key, op: "set", value });
  const missing = { source: "keychain" };
  const needs = (field) => [{ field, problem: "value-invalid", detail: "a new entry needs its secret" }];
  assert.deepEqual(formProblems({ ...STDIO, env: [set("API_KEY", missing)] }, CREATE), needs("env[0].value"));
  assert.deepEqual(formProblems({ ...HTTP, headers: [set("X-Api-Key", missing)] }, CREATE), needs("headers[0].value"));
  assert.deepEqual(formProblems({ ...HTTP, oauth: { clientSecret: { op: "set", value: missing } } }, CREATE), needs("oauth.clientSecret.value"));
  // A scheme and still no secret.
  assert.deepEqual(formProblems({ ...HTTP, headers: [set("Authorization", { source: "keychain", scheme: "Bearer" })] }, CREATE), needs("headers[0].value"));
  // An edit has a stored item to keep: nothing wrong.
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("API_KEY", missing)] }, EDIT), []);
  assert.deepEqual(problemsOf({ ...HTTP, headers: [set("Authorization", { source: "keychain", scheme: "Bearer" })] }, EDIT), []);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { clientSecret: { op: "set", value: missing } } }, EDIT), []);
  // Both wrong, both said, in the value's order.
  assert.deepEqual(formProblems({ ...HTTP, headers: [set("X'Api", missing)] }, CREATE), [
    { field: "headers[0].value", problem: "keychain-unavailable", detail: "the field name cannot be a keychain account" },
    ...needs("headers[0].value"),
  ]);
});

test("formProblems: a scheme belongs to an Authorization header only", () => {
  const set = (key, value) => ({ key, op: "set", value });
  const scheme = { source: "keychain", secret: "k", scheme: "Bearer" };
  assert.deepEqual(problemsOf({ ...HTTP, headers: [set("X-Api-Key", scheme)] }), ["headers[0].value value-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, env: [set("API_KEY", scheme)] }), ["env[0].value value-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { clientSecret: { op: "set", value: scheme } } }), ["oauth.clientSecret.value value-invalid"]);
  // A scheme on a non-keychain value is not a request at all (readMcpFormPayload).
  assert.equal(readMcpFormPayload({ ...HTTP, headers: [set("X-Api-Key", { source: "literal", text: "x", scheme: "Bearer" })] }), undefined);
});

test("formProblems: scalars", () => {
  assert.deepEqual(problemsOf({ ...STDIO, timeout: "0" }), ["timeout scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, timeout: "abc" }), ["timeout scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, timeout: "1.5" }), ["timeout scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, timeout: "-1" }), ["timeout scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, timeout: "1e3" }), ["timeout scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, timeout: "99999999999999999999" }), ["timeout scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { callbackPort: "0" } }), ["oauth.callbackPort scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { callbackPort: "65536" } }), ["oauth.callbackPort scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { callbackPort: "abc" } }), ["oauth.callbackPort scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { callbackPort: "-1" } }), ["oauth.callbackPort scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, protocol: "2025-01-01" }), ["protocol scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, oauth: { clientRegistration: "none" } }), ["oauth.clientRegistration scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, exposure: "everything" }), ["exposure scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, args: "x" }), ["args scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, args: [1] }), ["args scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...STDIO, enabled: "yes" }), ["enabled scalar-invalid"]);
  for (const timeout of ["1", "60", "010"]) assert.deepEqual(problemsOf({ ...STDIO, timeout }), [], timeout);
  for (const callbackPort of ["1", "8089", "65535"]) assert.deepEqual(problemsOf({ ...HTTP, oauth: { callbackPort } }), [], callbackPort);
  for (const exposure of ["codemode", "deferred", "direct", "hidden"]) assert.deepEqual(problemsOf({ ...STDIO, exposure }), [], exposure);
  for (const protocol of ["auto", "2026-07-28", ""]) assert.deepEqual(problemsOf({ ...STDIO, protocol }), [], protocol);
  for (const clientRegistration of ["auto", "cimd", "dcr", ""]) assert.deepEqual(problemsOf({ ...HTTP, oauth: { clientRegistration } }), [], clientRegistration);
});

test("formProblems: an auth provider is one word, and global-only", () => {
  assert.deepEqual(problemsOf({ ...HTTP, authProvider: "openrouter" }), []);
  assert.deepEqual(problemsOf({ ...HTTP, authProvider: "" }), []);
  assert.deepEqual(problemsOf({ ...HTTP, authProvider: " " }), ["authProvider scalar-invalid"]);
  assert.deepEqual(problemsOf({ ...HTTP, authProvider: "two words" }), ["authProvider scalar-invalid"]);
  assert.deepEqual(formProblems({ ...HTTP, authProvider: "openrouter" }, { mode: "create", scope: "project" }), [
    { field: "authProvider", problem: "scalar-invalid", detail: "global-only" },
  ]);
  assert.deepEqual(formProblems({ ...HTTP, authProvider: "openrouter" }, { mode: "edit", scope: "project" }), [
    { field: "authProvider", problem: "scalar-invalid", detail: "global-only" },
  ]);
  assert.deepEqual(formProblems({ ...HTTP, authProvider: "" }, { mode: "create", scope: "project" }), []);
});

test("formProblems: a stdio server has no headers — a row of that list is refused, whatever its op but `remove` or its value", () => {
  const set = (key, value) => ({ key, op: "set", value });
  const noHeaders = [{ field: "headers[0].op", problem: "row-invalid", detail: "a stdio server has no headers" }];
  assert.deepEqual(formProblems({ ...STDIO, headers: [set("Authorization", { source: "literal", text: "x" })] }, CREATE), noHeaders);
  // The case with teeth: a keychain row there would have stored an item the entry never reads, and the row's own checks do not add to it.
  assert.deepEqual(formProblems({ ...STDIO, headers: [set("X'Api", { source: "keychain", secret: " padded" })] }, CREATE), noHeaders);
  // A `keep` is not a removal either, in an edit; the second row is said too.
  assert.deepEqual(problemsOf({ ...STDIO, headers: [{ key: "Authorization", op: "keep" }, { key: "", op: "set", value: { source: "literal", text: "x" } }] }, EDIT), [
    "headers[0].op row-invalid",
    "headers[1].op row-invalid",
  ]);
});

test("formProblems: a stdio server has no oauth — a set client secret is refused, as a row", () => {
  const secret = { op: "set", value: { source: "keychain", secret: "k" } };
  assert.deepEqual(formProblems({ ...STDIO, oauth: { clientId: "cid", clientSecret: secret } }, CREATE), [
    { field: "oauth.clientSecret.op", problem: "row-invalid", detail: "a stdio server has no oauth" },
  ]);
  // An edit's `keep` / `remove` change nothing there, and are not refused for it.
  assert.deepEqual(problemsOf({ ...STDIO, oauth: { clientSecret: { op: "remove" } } }, EDIT), []);
});

test("formProblems: a stdio server sends no provider token — a set `authProvider` is refused", () => {
  assert.deepEqual(formProblems({ ...STDIO, authProvider: "openrouter" }, CREATE), [
    { field: "authProvider", problem: "scalar-invalid", detail: "a stdio server sends no provider token" },
  ]);
  // `"` removes the key, which a stdio entry never had: fine, as on http.
  assert.deepEqual(problemsOf({ ...STDIO, authProvider: "" }, CREATE), []);
  // In a project both rules say so, in the form's order.
  assert.deepEqual(formProblems({ ...STDIO, authProvider: "two words" }, { mode: "create", scope: "project" }), [
    { field: "authProvider", problem: "scalar-invalid", detail: "whitespace" },
    { field: "authProvider", problem: "scalar-invalid", detail: "global-only" },
    { field: "authProvider", problem: "scalar-invalid", detail: "a stdio server sends no provider token" },
  ]);
});

test("formProblems: an HTTP server has no env — a row of that list is refused, whatever its op but `remove` or its value", () => {
  const set = (key, value) => ({ key, op: "set", value });
  const noEnv = [{ field: "env[0].op", problem: "row-invalid", detail: "an HTTP server has no env" }];
  assert.deepEqual(formProblems({ ...HTTP, env: [set("API_KEY", { source: "literal", text: "x" })] }, CREATE), noEnv);
  assert.deepEqual(formProblems({ ...HTTP, env: [set("MY-VAR", { source: "env", variable: "BAD-NAME" })] }, CREATE), noEnv);
  assert.deepEqual(formProblems({ ...HTTP, env: [{ key: "API_KEY", op: "keep" }] }, EDIT), noEnv);
});

test("formProblems: an HTTP server has no args — a non-empty list is refused, an empty one is not", () => {
  assert.deepEqual(formProblems({ ...HTTP, args: ["-y", "x"] }, CREATE), [{ field: "args", problem: "scalar-invalid", detail: "an HTTP server has no args" }]);
  assert.deepEqual(problemsOf({ ...HTTP, args: [] }, CREATE), []);
});

test("formProblems: an HTTP server has no cwd — a set one is refused, an empty one is not", () => {
  assert.deepEqual(formProblems({ ...HTTP, cwd: "." }, CREATE), [{ field: "cwd", problem: "scalar-invalid", detail: "an HTTP server has no cwd" }]);
  assert.deepEqual(problemsOf({ ...HTTP, cwd: "" }, EDIT), []);
});

test("formProblems: a `remove` row of the other transport's list passes, since it changes nothing", () => {
  assert.deepEqual(problemsOf({ ...STDIO, headers: [{ key: "Authorization", op: "remove" }, { key: "X-Old", op: "remove" }] }, EDIT), []);
  assert.deepEqual(problemsOf({ ...HTTP, env: [{ key: "A", op: "remove" }] }, EDIT), []);
  // A `remove` is still an edit's only, as everywhere: in a create it is refused for that, not for its side.
  assert.deepEqual(formProblems({ ...STDIO, headers: [{ key: "Authorization", op: "remove" }] }, CREATE), [
    { field: "headers[0].op", problem: "row-invalid", detail: "keep and remove are edit-only" },
  ]);
});

test("formProblems: everything wrong at once, in the form's order", () => {
  const form = readMcpFormPayload({
    name: "bad name",
    transport: "http",
    url: "",
    headers: [
      { key: "X-Api-Key", op: "set", value: { source: "env", variable: "bad-name" } },
      { key: "x-api-key", op: "remove" },
    ],
    oauth: { callbackPort: "70000", clientSecret: { op: "keep" } },
    timeout: "0",
    protocol: "x",
    exposure: "x",
    authProvider: "a b",
  });
  assert.deepEqual(formProblems(form, CREATE), [
    { field: "name", problem: "name-invalid" },
    { field: "url", problem: "transport-invalid" },
    { field: "headers[0].value", problem: "value-invalid", detail: "not a variable name" },
    { field: "headers[1].key", problem: "row-invalid", detail: "duplicate" },
    { field: "headers[1].op", problem: "row-invalid", detail: "keep and remove are edit-only" },
    { field: "oauth.clientSecret.op", problem: "row-invalid", detail: "keep and remove are edit-only" },
    { field: "oauth.callbackPort", problem: "scalar-invalid" },
    { field: "timeout", problem: "scalar-invalid" },
    { field: "protocol", problem: "scalar-invalid" },
    { field: "exposure", problem: "scalar-invalid" },
    { field: "authProvider", problem: "scalar-invalid", detail: "whitespace" },
  ]);
});

// ---------------------------------------------------------------------------
// configFromForm

test("configFromForm: a stdio entry, whole, with its keys in order", () => {
  const entry = configFromForm(CREATE_STDIO, hooks);
  assert.deepEqual(entry, {
    command: "npx",
    args: ["-y", "lint-mcp"],
    cwd: ".",
    env: {
      DEBUG: "1",
      HOME_DIR: "${HOME}",
      TOKEN_CMD: "!pass show token",
      API_KEY: T1("env.API_KEY"),
    },
    description: "Lints",
    timeout: 90,
    protocol: "2026-07-28",
    enabled: false,
    exposure: "direct",
  });
  assert.deepEqual(Object.keys(entry), ["command", "args", "cwd", "env", "description", "timeout", "protocol", "enabled", "exposure"]);
  assert.deepEqual(Object.keys(entry.env), ["DEBUG", "HOME_DIR", "TOKEN_CMD", "API_KEY"]);
});

test("configFromForm: an http entry, whole, with oauth and auth", () => {
  const entry = configFromForm({
    name: "docs",
    transport: "http",
    url: "https://docs.example.com/mcp",
    headers: [
      { key: "Authorization", op: "set", value: { source: "keychain", secret: "t0k3n", scheme: "Bearer" } },
      { key: "X-Api-Key", op: "set", value: { source: "keychain", secret: "k3y" } },
      { key: "X-Literal", op: "set", value: { source: "literal", text: "v" } },
      { key: "X-Env", op: "set", value: { source: "env", variable: "X_TOKEN" } },
      { key: "X-Command", op: "set", value: { source: "command", command: "op read x" } },
    ],
    oauth: {
      clientId: "client-1",
      callbackPort: "8089",
      callbackUrl: "http://127.0.0.1:8089/callback",
      scope: "read write",
      clientName: "Pi Web",
      authServerMetadataUrl: "https://docs.example.com/.well-known/oauth-authorization-server",
      clientRegistration: "dcr",
      clientSecret: { op: "set", value: { source: "keychain", secret: "c" } },
    },
    authProvider: "openrouter",
    description: "Docs",
    timeout: "30",
    protocol: "auto",
    enabled: true,
    exposure: "codemode",
  }, hooks);
  assert.deepEqual(entry, {
    url: "https://docs.example.com/mcp",
    headers: {
      Authorization: T2("headers.Authorization", "Bearer"),
      "X-Api-Key": T1("headers.X-Api-Key"),
      "X-Literal": "v",
      "X-Env": "${X_TOKEN}",
      "X-Command": "!op read x",
    },
    oauth: {
      clientId: "client-1",
      callbackPort: 8089,
      callbackUrl: "http://127.0.0.1:8089/callback",
      scope: "read write",
      clientName: "Pi Web",
      authServerMetadataUrl: "https://docs.example.com/.well-known/oauth-authorization-server",
      clientRegistration: "dcr",
      clientSecret: T1("oauth.clientSecret"),
    },
    auth: { provider: "openrouter" },
    description: "Docs",
    timeout: 30,
  });
  assert.deepEqual(Object.keys(entry), ["url", "headers", "oauth", "auth", "description", "timeout"]);
  assert.deepEqual(Object.keys(entry.oauth), [
    "clientId", "callbackPort", "callbackUrl", "scope", "clientName", "authServerMetadataUrl", "clientRegistration", "clientSecret",
  ]);
});

test("configFromForm: defaults are omitted, so the least form writes the least entry", () => {
  const least = configFromForm({
    name: "a", transport: "stdio", command: "node", args: [], cwd: "", env: [], description: "", timeout: "", protocol: "auto", enabled: true, exposure: "codemode",
  }, hooks);
  assert.deepEqual(least, { command: "node" });
  assert.deepEqual(configFromForm(STDIO, hooks), { command: "x" });
  assert.deepEqual(configFromForm(HTTP, hooks), { url: "https://a.example/mcp" });
  // "" is the default spelled without "auto"; only a value that is not the default is written.
  assert.deepEqual(configFromForm({ ...STDIO, protocol: "" }, hooks), { command: "x" });
  assert.deepEqual(configFromForm({ ...STDIO, protocol: "2026-07-28" }, hooks), { command: "x", protocol: "2026-07-28" });
  assert.deepEqual(configFromForm({ ...STDIO, enabled: false }, hooks), { command: "x", enabled: false });
  assert.deepEqual(configFromForm({ ...STDIO, exposure: "hidden" }, hooks), { command: "x", exposure: "hidden" });
  // oauth with nothing set is no oauth at all.
  assert.deepEqual(configFromForm({ ...HTTP, oauth: {} }, hooks), { url: "https://a.example/mcp" });
  assert.deepEqual(configFromForm({ ...HTTP, oauth: { clientId: "", clientSecret: { op: "keep" } } }, hooks), { url: "https://a.example/mcp" });
  // "auto" is clientRegistration's default, as it is protocol's: only a value that is not the default is written.
  assert.deepEqual(configFromForm({ ...HTTP, oauth: { clientRegistration: "auto" } }, hooks), { url: "https://a.example/mcp" });
  assert.deepEqual(configFromForm({ ...HTTP, oauth: { clientRegistration: "" } }, hooks), { url: "https://a.example/mcp" });
  assert.deepEqual(configFromForm({ ...HTTP, oauth: { clientRegistration: "dcr" } }, hooks), { url: "https://a.example/mcp", oauth: { clientRegistration: "dcr" } });
  // The other transport's fields are not an entry's.
  assert.deepEqual(configFromForm({ ...STDIO, url: "https://a", headers: [{ key: "X", op: "set", value: { source: "literal", text: "v" } }] }, hooks), { command: "x" });
  assert.deepEqual(configFromForm({ ...HTTP, command: "x", args: ["a"] }, hooks), { url: "https://a.example/mcp" });
});

test("configFromForm: literal text is escaped as pi stores it, and only literals are", () => {
  const entry = configFromForm({
    ...HTTP,
    headers: [{ key: "X-Lit", op: "set", value: { source: "literal", text: "!$HOME $$/x $$" } }],
  }, hooks);
  assert.deepEqual(entry.headers, { "X-Lit": "$!$$HOME $$$$/x $$$$" });
  // Not at the start, a `!` is text.
  const env = configFromForm({
    ...STDIO, env: [
      { key: "A", op: "set", value: { source: "literal", text: "pre !post $X" } },
      { key: "B", op: "set", value: { source: "literal", text: "$" } },
      { key: "C", op: "set", value: { source: "literal", text: "" } },
    ],
  }, hooks);
  assert.deepEqual(env.env, { A: "pre !post $$X", B: "$$", C: "" });
  // env, command and keychain sources are written as they are: the variable, the command, the reference.
  const sources = configFromForm({
    ...STDIO, env: [
      { key: "A", op: "set", value: { source: "env", variable: "A_TOKEN" } },
      { key: "B", op: "set", value: { source: "command", command: "echo !$HOME" } },
      { key: "C", op: "set", value: { source: "keychain", secret: "s" } },
    ],
  }, hooks);
  assert.deepEqual(sources.env, { A: "${A_TOKEN}", B: "!echo !$HOME", C: T1("env.C") });
});

test("configFromForm: the hook receives the field and the input, and chooses the reference", () => {
  const asked = [];
  const custom = {
    keychainReference: (field, input) => {
      asked.push([field, input]);
      return "!my-tool read " + JSON.stringify(field);
    },
  };
  configFromForm({
    ...HTTP,
    headers: [
      { key: "Authorization", op: "set", value: { source: "keychain", secret: "s", scheme: "Bearer" } },
      { key: "X-Api-Key", op: "set", value: { source: "keychain" } },
    ],
    oauth: { clientSecret: { op: "set", value: { source: "keychain", secret: "c" } } },
  }, custom);
  assert.deepEqual(asked, [
    [{ kind: "header", name: "Authorization" }, { source: "keychain", secret: "s", scheme: "Bearer" }],
    [{ kind: "header", name: "X-Api-Key" }, { source: "keychain" }],
    [{ kind: "oauth-client-secret" }, { source: "keychain", secret: "c" }],
  ]);
});

test("configFromForm: an env var named `__proto__` is a key like any other", () => {
  const entry = configFromForm({
    ...STDIO, env: [{ key: "__proto__", op: "set", value: { source: "literal", text: "x" } }],
  }, hooks);
  assert.equal(Object.hasOwn(entry.env, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(entry.env), Object.prototype);
  assert.deepEqual(JSON.parse(JSON.stringify(entry)), JSON.parse('{"command":"x","env":{"__proto__":"x"}}'));
  assert.equal(entry.env.__proto__, "x");
});

// ---------------------------------------------------------------------------
// applyFormPatch

/** An http entry as a file holds it: everything the form can mention, plus what it cannot. */
const RAW = {
  type: "http",
  url: "https://docs.example.com/mcp",
  headers: { Authorization: "Bearer ${DOCS_TOKEN}", "X-Trace": "1", "X-Old": "2" },
  oauth: { clientId: "old-id", callbackPort: 9000, clientSecret: "old-secret", scope: "read" },
  auth: { provider: "openrouter" },
  description: "old",
  timeout: 90,
  protocol: "2026-07-28",
  enabled: false,
  exposure: "direct",
  "x-note": "kept",
};
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
/** A shallow copy of `object` without `keys`: what the entry looks like once a key is removed. */
const without = (object, ...keys) => {
  const copy = { ...object };
  for (const key of keys) delete copy[key];
  return copy;
};

/** Patches `raw` with the form, asserting on the way that `raw` is untouched. */
function patched(raw, form) {
  const before = clone(raw);
  const result = applyFormPatch(raw, form, hooks);
  assert.deepEqual(raw, before, "the input was mutated");
  return result;
}

test("applyFormPatch: only the description changes, and the rest is the entry as written", () => {
  const result = patched(RAW, { name: "docs", transport: "http", description: "new" });
  assert.deepEqual(result, { ...RAW, description: "new" });
  assert.deepEqual(Object.keys(result), Object.keys(RAW));
  assert.notEqual(result, RAW);
  // A nested object the form does not mention is shared, not copied: it is never written to.
  assert.equal(result.headers, RAW.headers);
  assert.equal(result.oauth, RAW.oauth);
  // Nothing mentioned at all: a copy, nothing more.
  assert.deepEqual(patched(RAW, { name: "docs", transport: "http" }), RAW);
  assert.deepEqual(patched(RAW, { name: "docs", transport: "http", headers: [], oauth: {} }), RAW);
});

test("applyFormPatch: keep rows leave the list alone; remove rows delete, and a missing one is no-op", () => {
  const keep = [{ key: "X-Trace", op: "keep" }];
  assert.deepEqual(patched(RAW, { name: "docs", transport: "http", headers: keep }).headers, RAW.headers);
  const removed = patched(RAW, { name: "docs", transport: "http", headers: [{ key: "X-Old", op: "remove" }, { key: "X-Missing", op: "remove" }] });
  assert.deepEqual(removed.headers, { Authorization: "Bearer ${DOCS_TOKEN}", "X-Trace": "1" });
  assert.deepEqual(Object.keys(removed.headers), ["Authorization", "X-Trace"]);
  // The list is rewritten only where the rows touch it: x-note and the rest stay.
  assert.deepEqual(removed.oauth, RAW.oauth);
  assert.equal(removed["x-note"], "kept");
});

test("applyFormPatch: a set row replaces its key in place, or is appended; the last row wins", () => {
  const set = (key, value) => ({ key, op: "set", value });
  const result = patched(RAW, { name: "docs", transport: "http", headers: [
    set("Authorization", { source: "keychain", secret: "n3w", scheme: "Bearer" }),
    set("X-New", { source: "literal", text: "$$" }),
    set("X-New", { source: "env", variable: "X_NEW" }),
  ] });
  assert.deepEqual(result.headers, {
    Authorization: T2("headers.Authorization", "Bearer"),
    "X-Trace": "1",
    "X-Old": "2",
    "X-New": "${X_NEW}",
  });
  assert.deepEqual(Object.keys(result.headers), ["Authorization", "X-Trace", "X-Old", "X-New"]);
  // A keychain row without a secret writes the reference the hook gives: the item the entry references, kept.
  const kept = patched(RAW, { name: "docs", transport: "http", headers: [set("Authorization", { source: "keychain", scheme: "Bearer" })] });
  assert.equal(kept.headers.Authorization, T2("headers.Authorization", "Bearer"));
});

test("applyFormPatch: a list emptied is removed; one the entry lacks starts from nothing", () => {
  const result = patched(RAW, { name: "docs", transport: "http", headers: [{ key: "Authorization", op: "remove" }, { key: "X-Trace", op: "remove" }, { key: "X-Old", op: "remove" }] });
  assert.equal(Object.hasOwn(result, "headers"), false);
  assert.equal(Object.hasOwn(RAW, "headers"), true);
  const stdio = patched({ command: "x", "x-note": "kept" }, { name: "a", transport: "stdio", env: [{ key: "A", op: "set", value: { source: "literal", text: "1" } }] });
  assert.deepEqual(stdio, { command: "x", env: { A: "1" }, "x-note": "kept" });
  assert.deepEqual(Object.keys(stdio), ["command", "x-note", "env"]);
  // A remove of everything in a list the entry lacks removes nothing.
  assert.deepEqual(patched({ command: "x" }, { name: "a", transport: "stdio", env: [{ key: "A", op: "remove" }] }), { command: "x" });
});

test("applyFormPatch: oauth.clientSecret — keep, remove, set", () => {
  const base = { name: "docs", transport: "http" };
  assert.deepEqual(patched(RAW, { ...base, oauth: { clientSecret: { op: "keep" } } }).oauth, RAW.oauth);
  const removed = patched(RAW, { ...base, oauth: { clientSecret: { op: "remove" } } }).oauth;
  assert.deepEqual(removed, { clientId: "old-id", callbackPort: 9000, scope: "read" });
  const set = patched(RAW, { ...base, oauth: { clientSecret: { op: "set", value: { source: "keychain", secret: "n3w" } } } }).oauth;
  assert.deepEqual(set, { clientId: "old-id", callbackPort: 9000, clientSecret: T1("oauth.clientSecret"), scope: "read" });
  // A member the entry lacks is appended; "" removes one; the port is a number.
  const members = patched(RAW, { ...base, oauth: { clientId: "", callbackPort: "8089", callbackUrl: "http://127.0.0.1:8089/callback", scope: "" } }).oauth;
  assert.deepEqual(members, { callbackPort: 8089, clientSecret: "old-secret", callbackUrl: "http://127.0.0.1:8089/callback" });
  assert.deepEqual(Object.keys(members), ["callbackPort", "clientSecret", "callbackUrl"]);
  // "auto", like "", removes clientRegistration: the default a create omits.
  const registration = patched({ url: "https://a", oauth: { clientRegistration: "dcr", scope: "read" } }, { ...base, oauth: { clientRegistration: "auto" } });
  assert.deepEqual(registration, { url: "https://a", oauth: { scope: "read" } });
  assert.deepEqual(patched({ url: "https://a", oauth: { scope: "read" } }, { ...base, oauth: { clientRegistration: "cimd" } }).oauth, { scope: "read", clientRegistration: "cimd" });
});

test("applyFormPatch: an oauth with no member left is removed", () => {
  const result = patched(RAW, { name: "docs", transport: "http", oauth: { clientId: "", callbackPort: "", clientSecret: { op: "remove" }, scope: "" } });
  assert.deepEqual(result, without(RAW, "oauth"));
  assert.equal(Object.hasOwn(result, "oauth"), false);
  assert.equal(Object.hasOwn(patched(RAW, { name: "docs", transport: "http", oauth: {} }), "oauth"), true);
  // An oauth that was empty to begin with goes too, once mentioned.
  assert.equal(Object.hasOwn(patched({ url: "https://a", oauth: {} }, { name: "a", transport: "http", oauth: {} }), "oauth"), false);
});

test("applyFormPatch: \"\" removes an optional key, and a value sets or replaces one", () => {
  const result = patched(RAW, { name: "docs", transport: "http", url: "", description: "", timeout: "", protocol: "", authProvider: "" });
  assert.deepEqual(result, { type: "http", headers: RAW.headers, oauth: RAW.oauth, enabled: false, exposure: "direct", "x-note": "kept" });
  const stdio = patched({ command: "x", args: ["a"], cwd: ".", description: "d" }, { name: "a", transport: "stdio", command: "", args: [], cwd: "", description: "" });
  assert.deepEqual(stdio, {});
  const set = patched(RAW, { name: "docs", transport: "http", description: "new", timeout: "30", protocol: "auto", authProvider: "anthropic" });
  assert.deepEqual(set, { ...without(RAW, "protocol"), description: "new", timeout: 30, auth: { provider: "anthropic" } });
  assert.equal(Object.hasOwn(set, "protocol"), false);
  assert.deepEqual(Object.keys(set), Object.keys(RAW).filter((key) => key !== "protocol"));
});

test("applyFormPatch: enabled true and exposure codemode remove their key, as the SDK's editor does", () => {
  const on = patched(RAW, { name: "docs", transport: "http", enabled: true, exposure: "codemode" });
  assert.deepEqual(on, without(RAW, "enabled", "exposure"));
  const off = patched({ url: "https://a" }, { name: "a", transport: "http", enabled: false, exposure: "hidden" });
  assert.deepEqual(off, { url: "https://a", enabled: false, exposure: "hidden" });
});

test("applyFormPatch: new keys are appended in the form's order, after the entry's own", () => {
  const result = patched({ type: "http", url: "https://a", "x-note": "kept" }, {
    name: "a", transport: "http", description: "d", timeout: "30", enabled: false, exposure: "hidden",
    headers: [{ key: "X", op: "set", value: { source: "literal", text: "v" } }],
    authProvider: "openrouter",
  });
  assert.deepEqual(result, { type: "http", url: "https://a", "x-note": "kept", headers: { X: "v" }, auth: { provider: "openrouter" }, description: "d", timeout: 30, enabled: false, exposure: "hidden" });
  assert.deepEqual(Object.keys(result), ["type", "url", "x-note", "headers", "auth", "description", "timeout", "enabled", "exposure"]);
});

test("applyFormPatch: a change of transport drops `type` and the other side whole; the same transport keeps everything", () => {
  const stdio = { name: "a", transport: "stdio", command: "x" };
  const http = { name: "a", transport: "http", url: "https://b" };
  // http → stdio: url, headers, oauth, auth and type go; the rest stays; the form's fields apply after.
  assert.deepEqual(patched({ type: "http", url: "https://a", headers: { A: "1" }, description: "d" }, stdio), { command: "x", description: "d" });
  assert.deepEqual(patched(RAW, { ...stdio, env: [{ key: "A", op: "set", value: { source: "literal", text: "1" } }] }), {
    command: "x", env: { A: "1" }, description: "old", timeout: 90, protocol: "2026-07-28", enabled: false, exposure: "direct", "x-note": "kept",
  });
  // stdio → http: command, args, cwd, env and type go.
  assert.deepEqual(patched({ type: "stdio", command: "x", args: ["a"], cwd: ".", env: { A: "1" }, description: "d", "x-note": "kept" }, http), { url: "https://b", description: "d", "x-note": "kept" });
  assert.deepEqual(patched({ command: "x" }, http), { url: "https://b" });
  // The same transport: `type` stays as written, and so does everything the form does not mention.
  assert.deepEqual(patched({ type: "http", url: "https://a" }, { name: "a", transport: "http", url: "https://b" }), { type: "http", url: "https://b" });
  assert.deepEqual(patched({ type: "streamable-http", url: "https://a", headers: { A: "1" }, auth: { provider: "openrouter" } }, {
    name: "a", transport: "http", headers: [{ key: "B", op: "set", value: { source: "literal", text: "2" } }],
  }), { type: "streamable-http", url: "https://a", headers: { A: "1", B: "2" }, auth: { provider: "openrouter" } });
  assert.deepEqual(patched({ type: "stdio", command: "x", env: { A: "1" } }, { ...stdio, command: "y" }), { type: "stdio", command: "y", env: { A: "1" } });
  // The form's rows for the new transport apply as usual; a remove or keep of what the switch dropped is no-op.
  assert.deepEqual(patched({ url: "https://a", headers: { A: "1" } }, { ...stdio, headers: [{ key: "A", op: "remove" }] }), { command: "x" });
  assert.deepEqual(patched({ command: "x" }, { ...http, env: [{ key: "A", op: "keep" }, { key: "B", op: "remove" }] }), { url: "https://b" });
  // An entry with neither url nor command reads as stdio, so http is a switch that drops nothing that is there.
  assert.deepEqual(patched({ description: "d" }, http), { url: "https://b", description: "d" });
  assert.deepEqual(patched("junk", http), { url: "https://b" });
});

test("applyFormPatch: an entry that is not an object is patched onto an empty one; an env var named `__proto__` stays a key", () => {
  assert.deepEqual(patched("junk", { name: "a", transport: "stdio", command: "x" }), { command: "x" });
  assert.deepEqual(patched(undefined, { name: "a", transport: "http", url: "https://a" }), { url: "https://a" });
  const result = patched({ command: "x", env: JSON.parse('{"__proto__": "file"}') }, {
    name: "a", transport: "stdio", env: [{ key: "__proto__", op: "set", value: { source: "literal", text: "new" } }],
  });
  assert.equal(Object.hasOwn(result.env, "__proto__"), true);
  assert.equal(result.env.__proto__, "new");
  assert.equal(Object.getPrototypeOf(result.env), Object.prototype);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), JSON.parse('{"command":"x","env":{"__proto__":"new"}}'));
  assert.notEqual(result.env.__proto__, Object.prototype);
  // A removal of it drops the key, and the prototype stays Object.prototype's.
  const removed = patched({ command: "x", env: JSON.parse('{"__proto__": "file", "A": "1"}') }, {
    name: "a", transport: "stdio", env: [{ key: "__proto__", op: "remove" }],
  });
  assert.deepEqual(removed, { command: "x", env: { A: "1" } });
});

// ---------------------------------------------------------------------------
// The byte contract: what the form builds is what the writer writes, and what the SDK accepts.

const STDIO_FORM = readMcpFormPayload(CREATE_STDIO);
const HTTP_FORM = readMcpFormPayload({
  name: "docs",
  transport: "http",
  url: "https://docs.example.com/mcp",
  headers: [
    { key: "Authorization", op: "set", value: { source: "keychain", secret: "t0k3n", scheme: "Bearer" } },
    { key: "X-Api-Key", op: "set", value: { source: "keychain", secret: "k3y" } },
    { key: "X-Trace", op: "set", value: { source: "env", variable: "DOCS_TRACE" } },
    { key: "X-Plain", op: "set", value: { source: "literal", text: "plain $$value" } },
  ],
  oauth: { clientId: "client-1", callbackPort: "8089", callbackUrl: "http://127.0.0.1:8089/callback", clientSecret: { op: "set", value: { source: "keychain", secret: "c" } } },
  description: "Docs",
  timeout: "30",
  enabled: false,
  exposure: "deferred",
});

test("the byte contract: the entry the form builds is written as is — the SDK's own add writes the same bytes — and the SDK's validator accepts it", async (t) => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-mcp-form-")));
  const agentDir = join(root, "agent");
  await mkdir(agentDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { scope: "global", agentDir };
  const sdkPath = join(root, "sdk.json");
  for (const [name, form, patch] of [
    ["lint", STDIO_FORM, null],
    ["docs", HTTP_FORM, null],
    ["patched", HTTP_FORM, { name: "docs", transport: "http", description: "Patched", timeout: "45", headers: [{ key: "X-Plain", op: "remove" }, { key: "X-New", op: "set", value: { source: "command", command: "echo hi" } }] }],
  ]) {
    const entry = patch ? applyFormPatch(configFromForm(form, hooks), patch, hooks) : configFromForm(form, hooks);
    const validated = internals.validateMcpServerConfig(name, entry);
    assert.equal(typeof validated, "object", `${name}: ${validated}`);
    const result = await insertMcpServer(target, name, entry);
    assert.equal(result.written, true, `${name}: written`);
    // A new entry, stdio and http, as the SDK's own editor adds it to a file of its own: the same bytes, step for step.
    if (!patch) {
      assert.equal(internals.addMcpServerConfig(sdkPath, name, entry), false, `${name}: added, not replaced`);
      assert.equal(await readFile(join(agentDir, "mcp.json"), "utf8"), await readFile(sdkPath, "utf8"), `${name}: the SDK's addMcpServerConfig() writes the same bytes`);
    }
    const document = JSON.parse(await readFile(join(agentDir, "mcp.json"), "utf8"));
    assert.deepEqual(document.mcpServers[name], entry, name);
    assert.deepEqual(Object.keys(document.mcpServers[name]), Object.keys(entry), `${name}: key order`);
  }
  // The patched entry, read back, is the original with the two header rows and two scalars changed.
  const document = JSON.parse(await readFile(join(agentDir, "mcp.json"), "utf8"));
  const { docs, patched } = document.mcpServers;
  assert.deepEqual(patched, { ...docs, headers: { ...without(docs.headers, "X-Plain"), "X-New": "!echo hi" }, description: "Patched", timeout: 45 });
});
