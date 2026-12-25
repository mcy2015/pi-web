import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  KEYCHAIN_AUTH_SCHEMES,
  KEYCHAIN_SERVICE_PREFIX,
  SECURITY_TOOL,
  SECRET_TEXT_MAX,
  annotateHostUnsetVariables,
  buildKeychainReference,
  configFieldPath,
  describeFormFieldsInto,
  hostVariableSet,
  isKeychainIdentity,
  isManagedKeychainService,
  keychainAccountName,
  keychainServiceName,
  parseKeychainReference,
  secretSourceOf,
  validateSecretText,
} = await jiti.import("./mcp-secret-sources.ts");
const { readMcpOverview, readMcpServerConfigs, templateVariableNames } = await jiti.import("./mcp-config-read.ts");
const { resolvedConfigValues } = await jiti.import("./mcp-config-values.ts");
const { loadPiSdkInternals } = await jiti.import("./pi-sdk-internals.ts");

const internals = await loadPiSdkInternals();
assert.equal(internals.ok, true, internals.reason);
// The SDK's own parser, as the listing uses it.
const variableNames = (text) => internals.getConfigValueEnvVarNames(text);

const AUTHORIZATION = { kind: "header", name: "Authorization" };

test("a reference Pi Web writes is one of two templates, exactly, and parses back as managed", () => {
  assert.equal(
    buildKeychainReference({ service: "pi-web.mcp.hub.7f3a2c", account: "headers.Authorization" }),
    `!${SECURITY_TOOL} find-generic-password -a 'headers.Authorization' -s 'pi-web.mcp.hub.7f3a2c' -w`,
    "T1: the secret alone",
  );
  assert.deepEqual(parseKeychainReference(buildKeychainReference({ service: "pi-web.mcp.hub.7f3a2c", account: "headers.Authorization" })), {
    managed: true,
    service: "pi-web.mcp.hub.7f3a2c",
    account: "headers.Authorization",
  });
  for (const scheme of KEYCHAIN_AUTH_SCHEMES) {
    const reference = buildKeychainReference({ service: "pi-web.mcp.a-b_c.d", account: "env.API_KEY-2", scheme });
    assert.equal(
      reference,
      `!v="$(${SECURITY_TOOL} find-generic-password -a 'env.API_KEY-2' -s 'pi-web.mcp.a-b_c.d' -w)" && printf '%s %s' '${scheme}' "$v"`,
      `T2 with ${scheme}`,
    );
    assert.deepEqual(parseKeychainReference(reference), { managed: true, service: "pi-web.mcp.a-b_c.d", account: "env.API_KEY-2", scheme });
  }
  // The same shape under a service of the user's own is theirs: shown with its identities, never managed.
  const foreign = buildKeychainReference({ service: "pi-strata-hub-key", account: "henry" });
  assert.deepEqual(parseKeychainReference(foreign), { managed: false, service: "pi-strata-hub-key", account: "henry" });
  const foreignScheme = buildKeychainReference({ service: "pi-strata-hub-key", account: "henry", scheme: "Basic" });
  assert.deepEqual(parseKeychainReference(foreignScheme), { managed: false, service: "pi-strata-hub-key", account: "henry" });
  // Anything else about the shape is the user's too.
  assert.deepEqual(parseKeychainReference(`${buildKeychainReference({ service: "pi-web.mcp.x", account: "a" })} `), {
    managed: false,
    service: "pi-web.mcp.x",
    account: "a",
  });
  // The bare prefix is no service Pi Web could have written: the same shape, but the user's.
  assert.deepEqual(parseKeychainReference(buildKeychainReference({ service: "pi-web.mcp.", account: "a" })), {
    managed: false,
    service: "pi-web.mcp.",
    account: "a",
  });
});

test("a keychain identity is [A-Za-z0-9._-]+ and nothing else is offered the keychain", () => {
  for (const value of ["a", "pi-web.mcp.a-b_c.d", "headers.Authorization", "env.API_KEY-2", "0", "_"]) {
    assert.equal(isKeychainIdentity(value), true, value);
  }
  for (const value of ["", "a b", "X Key", "a'b", 'a"b', "a$b", "a`b", "a/b", "密", "a\nb", "a;b"]) {
    assert.equal(isKeychainIdentity(value), false, value);
  }
  assert.equal(keychainServiceName("hub", "7f3a2c"), "pi-web.mcp.hub.7f3a2c");
  assert.equal(keychainServiceName("hub", ""), undefined);
  assert.equal(keychainServiceName("my hub", "7f3a2c"), undefined);
  assert.equal(keychainServiceName("hub", "7f3a2c!"), undefined);
  assert.equal(isManagedKeychainService("pi-web.mcp.hub.7f3a2c"), true);
  // The bare prefix is nobody's: Pi Web always writes `pi-web.mcp.<server>.<suffix>`.
  assert.equal(isManagedKeychainService("pi-web.mcp."), false);
  assert.equal(isManagedKeychainService("pi-strata-hub-key"), false);
  assert.equal(isManagedKeychainService("xpi-web.mcp.a"), false);

  assert.equal(configFieldPath({ kind: "env", name: "API_KEY" }), "env.API_KEY");
  assert.equal(configFieldPath({ kind: "header", name: "Authorization" }), "headers.Authorization");
  assert.equal(configFieldPath({ kind: "oauth-client-secret" }), "oauth.clientSecret");
  assert.equal(configFieldPath({ kind: "header", name: "X Key" }), "headers.X Key", "as written, whatever the name");
  assert.equal(keychainAccountName({ kind: "env", name: "API_KEY" }), "env.API_KEY");
  assert.equal(keychainAccountName({ kind: "oauth-client-secret" }), "oauth.clientSecret");
  assert.equal(keychainAccountName({ kind: "header", name: "X Key" }), undefined);
  assert.equal(keychainAccountName({ kind: "env" }), undefined);

  assert.throws(() => buildKeychainReference({ service: "pi-web.mcp.a b", account: "a" }), RangeError);
  assert.throws(() => buildKeychainReference({ service: "pi-web.mcp.a", account: "a'b" }), RangeError);
  assert.throws(() => buildKeychainReference({ service: "", account: "a" }), RangeError);
});

test("the user's own keychain command is recognised, its identities read off it, and never rewritten", () => {
  // What the user wrote by hand before the form existed.
  assert.deepEqual(parseKeychainReference("!echo Bearer $(security find-generic-password -a henry -s pi-strata-hub-key -w)"), {
    managed: false,
    service: "pi-strata-hub-key",
    account: "henry",
  });
  assert.deepEqual(parseKeychainReference('!security find-generic-password -a "henry" -s "pi-strata-hub-key" -w'), {
    managed: false,
    service: "pi-strata-hub-key",
    account: "henry",
  });
  assert.deepEqual(parseKeychainReference("!security find-generic-password -s 'pi other key' -a henry -w"), {
    managed: false,
    service: "pi other key",
    account: "henry",
  });
  // A flag inside a quoted value is part of the value, not a second option.
  assert.deepEqual(parseKeychainReference("!security find-generic-password -a 'henry -s decoy' -s real -w"), {
    managed: false,
    service: "real",
    account: "henry -s decoy",
  });
  // Named twice: which one is read cannot be known, so neither is.
  assert.deepEqual(parseKeychainReference("!security find-generic-password -s a -s b -a henry -w"), { managed: false, account: "henry" });
  assert.deepEqual(parseKeychainReference("!security find-generic-password -a x -a y -s a -w"), { managed: false, service: "a" });
  assert.deepEqual(parseKeychainReference("!security find-generic-password -w"), { managed: false });
  assert.deepEqual(parseKeychainReference("!security find-generic-password -s"), { managed: false });
  // Not the keychain at all.
  for (const value of ["${KEY}", "literal", "!op read x", "!echo Bearer ${TOKEN}", ""]) {
    assert.equal(parseKeychainReference(value), undefined, value);
  }
});

test("a value's source: the keychain first, then a command, then variables, else the file", () => {
  const managed = buildKeychainReference({ service: "pi-web.mcp.hub.7f3a2c", account: "headers.Authorization", scheme: "Bearer" });
  assert.deepEqual(secretSourceOf(AUTHORIZATION, managed, variableNames(managed)), {
    ...AUTHORIZATION,
    source: "keychain",
    service: "pi-web.mcp.hub.7f3a2c",
    account: "headers.Authorization",
    scheme: "Bearer",
  });
  const alone = buildKeychainReference({ service: "pi-web.mcp.hub.7f3a2c", account: "env.API_KEY" });
  assert.deepEqual(secretSourceOf({ kind: "env", name: "API_KEY" }, alone, variableNames(alone)), {
    kind: "env",
    name: "API_KEY",
    source: "keychain",
    service: "pi-web.mcp.hub.7f3a2c",
    account: "env.API_KEY",
  });
  // The user's command mentions a variable: still theirs, shown as such.
  const custom = "!echo Bearer ${HOME} $(security find-generic-password -a henry -s pi-strata-hub-key -w)";
  assert.deepEqual(secretSourceOf(AUTHORIZATION, custom, variableNames(custom)), {
    ...AUTHORIZATION,
    source: "keychain-custom",
    service: "pi-strata-hub-key",
    account: "henry",
  });
  assert.deepEqual(secretSourceOf(AUTHORIZATION, "!echo ${X}", variableNames("!echo ${X}")), { ...AUTHORIZATION, source: "command" });
  assert.deepEqual(secretSourceOf(AUTHORIZATION, "!op read x", []), { ...AUTHORIZATION, source: "command" });
  assert.deepEqual(secretSourceOf(AUTHORIZATION, "Bearer ${TOKEN}-x", variableNames("Bearer ${TOKEN}-x")), { ...AUTHORIZATION, source: "env" });
  assert.deepEqual(secretSourceOf({ kind: "env", name: "TOKEN" }, "$TOKEN", ["TOKEN"]), { kind: "env", name: "TOKEN", source: "env" });
  assert.deepEqual(secretSourceOf({ kind: "env", name: "HOME" }, "$$HOME", variableNames("$$HOME")), { kind: "env", name: "HOME", source: "literal" });
  assert.deepEqual(secretSourceOf({ kind: "env", name: "BANG" }, "$!x", variableNames("$!x")), { kind: "env", name: "BANG", source: "literal" });
  assert.deepEqual(secretSourceOf({ kind: "oauth-client-secret" }, "literal-secret", []), { kind: "oauth-client-secret", source: "literal" });
  assert.deepEqual(secretSourceOf({ kind: "env", name: "EMPTY" }, "", []), { kind: "env", name: "EMPTY", source: "literal" });
  // Both parsers the listing may use agree on what these values reference (a command value is never parsed).
  for (const value of ["Bearer ${TOKEN}-x", "$TOKEN", "$$HOME", "$!x", "${USER}:${PASS}", "${not a name}", "$$", "$", "$"]) {
    assert.deepEqual(templateVariableNames(value), variableNames(value), value);
  }
  assert.deepEqual(variableNames(managed), [], "a command value references no variable by name");
});

test("the form fields of an entry: one source per resolved value in the file's order, scalars only as written", () => {
  const keychain = buildKeychainReference({ service: "pi-web.mcp.filesystem.1a2b3c", account: "env.API_KEY" });
  const stdio = {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem"],
    env: { PATH: "/usr/bin:/bin", API_KEY: keychain, HOME: "${HOME}", DEBUG: "1", COUNT: 1, TOKEN: "!op read x" },
    timeout: 30,
    protocol: "auto",
    type: "stdio",
  };
  const stdioInfo = { envNames: Object.keys(stdio.env) };
  describeFormFieldsInto(stdioInfo, stdio, variableNames);
  assert.deepEqual(
    stdioInfo.secretSources,
    resolvedConfigValues(stdio).map(({ value, ...field }) => ({ ...field, ...secretSourceOf(field, value, variableNames(value)) })),
    "in resolvedConfigValues() order",
  );
  assert.deepEqual(stdioInfo.secretSources, [
    { kind: "env", name: "PATH", source: "literal" },
    { kind: "env", name: "API_KEY", source: "keychain", service: "pi-web.mcp.filesystem.1a2b3c", account: "env.API_KEY" },
    { kind: "env", name: "HOME", source: "env" },
    { kind: "env", name: "DEBUG", source: "literal" },
    { kind: "env", name: "TOKEN", source: "command" },
  ]);
  assert.deepEqual({ timeout: stdioInfo.timeout, protocol: stdioInfo.protocol, type: stdioInfo.type }, { timeout: 30, protocol: "auto", type: "stdio" });
  assert.equal(Object.hasOwn(stdioInfo, "oauthNames"), false, "a stdio entry has no oauth");

  const bearer = buildKeychainReference({ service: "pi-web.mcp.hub.7f3a2c", account: "headers.Authorization", scheme: "Basic" });
  const http = {
    url: "https://hub.example.com/mcp",
    headers: { Authorization: bearer, Accept: "application/json", "X-Run": "!op read x", "X-Env": "$HOME" },
    oauth: { clientId: "abc", clientSecret: "${OAUTH_SECRET}", callbackPort: 8080 },
    timeout: 90,
    protocol: "2026-07-28",
    type: "streamable-http",
  };
  const httpInfo = {};
  describeFormFieldsInto(httpInfo, http, variableNames);
  assert.deepEqual(httpInfo, {
    secretSources: [
      { kind: "header", name: "Authorization", source: "keychain", service: "pi-web.mcp.hub.7f3a2c", account: "headers.Authorization", scheme: "Basic" },
      { kind: "header", name: "Accept", source: "literal" },
      { kind: "header", name: "X-Run", source: "command" },
      { kind: "header", name: "X-Env", source: "env" },
      { kind: "oauth-client-secret", source: "env" },
    ],
    timeout: 90,
    protocol: "2026-07-28",
    type: "streamable-http",
    oauthNames: ["clientId", "clientSecret", "callbackPort"],
  });
  assert.ok(!JSON.stringify(httpInfo).includes("abc"), "oauth values are never sent, only their keys");
  // The client secret is a resolved value even when it is the oauth object's only member.
  const secretOnly = {};
  describeFormFieldsInto(secretOnly, { url: "https://x.example/", oauth: { clientSecret: "literal" } }, variableNames);
  assert.deepEqual(secretOnly, { secretSources: [{ kind: "oauth-client-secret", source: "literal" }], oauthNames: ["clientSecret"] });
});

test("scalars the form shows are set only when written as their type, and absent means absent", () => {
  const info = {};
  describeFormFieldsInto(info, { command: "x", env: { A: "1" }, timeout: "90", protocol: "", type: 42, oauth: {} }, variableNames);
  assert.deepEqual(info, { secretSources: [{ kind: "env", name: "A", source: "literal" }] });
  const notFinite = {};
  describeFormFieldsInto(notFinite, { url: "https://x.example/", timeout: Number.NaN, protocol: null, type: ["http"] }, variableNames);
  assert.deepEqual(notFinite, {});
  // A timeout of 0 or a negative one is the SDK's to refuse; it is reported as written.
  const odd = {};
  describeFormFieldsInto(odd, { url: "https://x.example/", timeout: 0, protocol: "later", type: "sse" }, variableNames);
  assert.deepEqual(odd, { timeout: 0, protocol: "later", type: "sse" });
  // Nothing to show: no key at all.
  const plain = {};
  describeFormFieldsInto(plain, { command: "npx", args: ["-y", "server"], env: "not an object", headers: [] }, variableNames);
  assert.deepEqual(plain, {});
  assert.equal(Object.hasOwn(plain, "secretSources"), false);
  // Not an object.
  for (const config of ["text", null, undefined, [], 42]) {
    const info = {};
    describeFormFieldsInto(info, config, variableNames);
    assert.deepEqual(info, {}, String(config));
  }
});

test("an empty string is an unset variable, as the SDK resolves it, and only global entries are annotated", () => {
  assert.equal(hostVariableSet({ X: "" }, "X"), false);
  assert.equal(hostVariableSet({ X: "0" }, "X"), true);
  assert.equal(hostVariableSet({ X: " " }, "X"), true);
  assert.equal(hostVariableSet(undefined, "HOME"), false);
  assert.equal(hostVariableSet({}, "HOME"), false);
  assert.equal(hostVariableSet({ HOME: "/tmp" }, "HOME"), true);

  const globalEntry = {
    scope: "global",
    variableReferences: [
      { kind: "env", name: "A", variables: ["Z", "B", "A", "Z"] },
      { kind: "header", name: "H", variables: ["A", "M"] },
    ],
  };
  const project = { scope: "project", variableReferences: [{ kind: "env", name: "P", variables: ["UNSET_TOO", "A"] }] };
  const override = { scope: "project", override: { keys: ["enabled"] }, variableReferences: [{ kind: "env", name: "A", variables: ["UNSET_TOO"] }] };
  const allSet = { scope: "global", variableReferences: [{ kind: "env", name: "A", variables: ["Z", "M"] }] };
  const noneReferenced = { scope: "global", variableReferences: [] };
  const servers = [globalEntry, project, override, allSet, noneReferenced];
  annotateHostUnsetVariables(servers, { Z: "1", A: "", M: "m" });
  assert.deepEqual(globalEntry.hostUnsetVariables, ["A", "B"], "sorted, each once");
  assert.equal(Object.hasOwn(project, "hostUnsetVariables"), false, "a repository must not learn what the host has");
  assert.equal(Object.hasOwn(override, "hostUnsetVariables"), false, "an override row is a project row");
  assert.equal(Object.hasOwn(allSet, "hostUnsetVariables"), false, "all set: no key");
  assert.equal(Object.hasOwn(noneReferenced, "hostUnsetVariables"), false);
  assert.equal(servers.length, 5);

  annotateHostUnsetVariables([allSet], undefined);
  assert.deepEqual(allSet.hostUnsetVariables, ["M", "Z"], "without an environment every reference is unset");
  const withoutEnvironment = { scope: "global", variableReferences: [{ kind: "env", name: "A", variables: ["A"] }] };
  annotateHostUnsetVariables([withoutEnvironment], { A: "set" });
  assert.equal(Object.hasOwn(withoutEnvironment, "hostUnsetVariables"), false);
});

test("secret text is printable ASCII with no whitespace at either end, at most 4096 characters", () => {
  assert.equal(validateSecretText(""), "empty");
  assert.equal(validateSecretText("x".repeat(SECRET_TEXT_MAX + 1)), "too-long");
  assert.equal(validateSecretText("påss"), "not-printable-ascii");
  assert.equal(validateSecretText("密钥"), "not-printable-ascii");
  assert.equal(validateSecretText("line\nbreak"), "not-printable-ascii");
  assert.equal(validateSecretText("tab\tseparated"), "not-printable-ascii");
  assert.equal(validateSecretText("\x7f"), "not-printable-ascii");
  assert.equal(validateSecretText(" leading"), "edge-whitespace");
  assert.equal(validateSecretText("trailing "), "edge-whitespace");
  assert.equal(validateSecretText("both "), "edge-whitespace");
  assert.equal(validateSecretText("x".repeat(SECRET_TEXT_MAX) + " "), "too-long", "length is checked on the raw text first");
  for (const acceptable of [
    "-",
    "-leading-dash",
    "0",
    "with spaces ' \" $ ` ; & | ( ) and \\ backslash",
    "~!@#$%^&*()_+`-=}{[]|:;<>?,./",
    "x".repeat(SECRET_TEXT_MAX),
  ]) {
    assert.equal(validateSecretText(acceptable), undefined, acceptable);
  }
});

test("the listing carries the form fields, and never runs a command to get them", async (t) => {
  // Real paths, so the paths reported compare equal on macOS, whose temp folder is a link.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-mcp-secret-sources-")));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const canary = join(root, "canary");
  const managed = buildKeychainReference({ service: "pi-web.mcp.hub.7f3a2c", account: "headers.Authorization", scheme: "Bearer" });
  writeFileSync(
    join(agentDir, "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          hub: {
            url: "https://hub.example.com/mcp",
            headers: { Authorization: managed, "X-Home": "${HOME}" },
            // Not a hex run: `configKey` is hex and a temp path is alphanumeric, so this value cannot turn up by chance.
            oauth: { clientId: "oauth-value-not-sent", clientSecret: "${PI_WEB_TEST_UNSET_VAR}" },
            timeout: 90,
            protocol: "2026-07-28",
          },
          // A command value that would leave a trace if anything ran it.
          canary: { command: "node", args: ["server.js"], env: { CANARY: `!touch '${canary}'` } },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(cwd, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { repo: { command: "node", env: { TOKEN: "${PI_WEB_TEST_UNSET_VAR}" } } } }, null, 2),
  );
  const environment = { HOME: "/tmp/host-home", PATH: "/usr/bin:/bin" };
  const project = { cwd, allowedRoots: new Set([cwd]) };
  const byName = (servers) => Object.fromEntries(servers.map((server) => [`${server.scope}:${server.name}`, server]));

  const listed = byName(readMcpServerConfigs({ agentDir, project, internals }).servers);
  const hub = listed["global:hub"];
  assert.deepEqual(hub.secretSources, [
    { kind: "header", name: "Authorization", source: "keychain", service: "pi-web.mcp.hub.7f3a2c", account: "headers.Authorization", scheme: "Bearer" },
    { kind: "header", name: "X-Home", source: "env" },
    { kind: "oauth-client-secret", source: "env" },
  ]);
  assert.equal(hub.timeout, 90);
  assert.equal(hub.protocol, "2026-07-28");
  assert.equal(Object.hasOwn(hub, "type"), false);
  assert.deepEqual(hub.oauthNames, ["clientId", "clientSecret"]);
  assert.deepEqual(hub.commandFields, [{ kind: "header", name: "Authorization" }], "the command field is reported as before");
  assert.deepEqual(hub.variableReferences, [
    { kind: "header", name: "X-Home", variables: ["HOME"] },
    { kind: "oauth-client-secret", variables: ["PI_WEB_TEST_UNSET_VAR"] },
  ]);
  assert.equal(Object.hasOwn(hub, "hostUnsetVariables"), false, "readMcpServerConfigs() does not look at the host's environment");
  assert.deepEqual(listed["global:canary"].commandFields, [{ kind: "env", name: "CANARY" }]);
  assert.deepEqual(listed["global:canary"].secretSources, [{ kind: "env", name: "CANARY", source: "command" }]);
  const sent = JSON.stringify(listed);
  assert.ok(!sent.includes("find-generic-password"), "the command text is not sent either");
  assert.ok(!sent.includes("oauth-value-not-sent"), "oauth values are not sent");
  assert.equal(existsSync(canary), false);

  const rows = byName((await readMcpOverview({ agentDir, project, environment })).servers);
  assert.deepEqual(rows["global:hub"].secretSources, hub.secretSources);
  assert.deepEqual(rows["global:hub"].hostUnsetVariables, ["PI_WEB_TEST_UNSET_VAR"], "HOME is set in the given environment");
  assert.equal(Object.hasOwn(rows["global:canary"], "hostUnsetVariables"), false);
  assert.deepEqual(rows["project:repo"].variableReferences, [{ kind: "env", name: "TOKEN", variables: ["PI_WEB_TEST_UNSET_VAR"] }]);
  assert.equal(Object.hasOwn(rows["project:repo"], "hostUnsetVariables"), false, "a repository must not learn what the host has");
  assert.deepEqual(rows["project:repo"].secretSources, [{ kind: "env", name: "TOKEN", source: "env" }]);
  assert.equal(existsSync(canary), false, "GET ran no command");
});

test("a managed reference that names no keychain item prints nothing and exits non-zero", { skip: process.platform !== "darwin" }, () => {
  // Read-only: `find-generic-password` of a service nobody has ever created. T2's assignment takes the
  // substitution's exit status (44), so `&&` stops before printf and pi sees a failed command, not `Bearer `.
  const service = keychainServiceName("nonexistent", randomBytes(3).toString("hex"));
  assert.ok(service.startsWith(`${KEYCHAIN_SERVICE_PREFIX}nonexistent.`));
  const references = [
    buildKeychainReference({ service, account: "env.API_KEY" }),
    buildKeychainReference({ service, account: "headers.Authorization", scheme: "Bearer" }),
  ];
  assert.notEqual(parseKeychainReference(references[1])?.scheme, undefined, "what is run is a managed reference");
  for (const reference of references) {
    const run = spawnSync("/bin/sh", ["-c", reference.slice(1)], { encoding: "utf8", timeout: 10_000 });
    assert.ifError(run.error);
    assert.notEqual(run.status, 0, reference);
    assert.equal(run.stdout, "", reference);
  }
});
