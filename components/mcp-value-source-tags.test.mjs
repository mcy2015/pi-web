import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

// Reached through SettingsUi, the panel's layout modules are CSS; under node each answers its class names as themselves.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export default new Proxy({}, { get: (_, key) => String(key) });",
    };
  },
});

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const {
  McpKeychainFactLine,
  McpKeychainUnresolvedLine,
  McpNamesWithSources,
  McpValueSourceTags,
  mcpKeychainFact,
  mcpKeychainUnresolved,
  mcpValueSourceTag,
} = await jiti.import("./McpValueSourceTags.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");

const h = React.createElement;
const messages = enLocale.messages;
const m = (key, params = {}) => messages[key].replace(/\{(\w+)\}/g, (_, name) => params[name]);

function render(element) {
  return renderToStaticMarkup(h(I18nProvider, null, element));
}

function decode(html) {
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** The text of the markup, tags dropped, entities decoded. */
function text(html) {
  return decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

const SERVICE = "pi-web.mcp.github.7f3a2c";

function server(overrides = {}) {
  return {
    name: "github",
    scope: "global",
    sourcePath: "/Users/me/.pi/agent/mcp.json",
    configKey: "key",
    enabled: true,
    validated: true,
    envNames: [],
    headerNames: [],
    usesOAuth: false,
    commandFields: [],
    variableReferences: [],
    masked: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// mcpValueSourceTag
// ---------------------------------------------------------------------------

test("a value read from the keychain names the item, as a reference Pi Web wrote it", () => {
  const keychain = server({
    secretSources: [{ kind: "header", name: "Authorization", source: "keychain", service: SERVICE, account: "headers.Authorization", scheme: "Bearer" }],
  });
  assert.deepEqual(mcpValueSourceTag(keychain, "header", "Authorization"), {
    key: "mcpForm.tag.keychain",
    params: { service: SERVICE, account: "headers.Authorization" },
  });
  // A reference without both names (an older listing) still gets the tag, with what it has.
  assert.deepEqual(mcpValueSourceTag(server({ secretSources: [{ kind: "env", name: "T", source: "keychain" }] }), "env", "T"), {
    key: "mcpForm.tag.keychain",
    params: { service: "", account: "" },
  });
});

test("a header's source is found whatever the case, as HTTP reads header names", () => {
  const s = server({ secretSources: [{ kind: "header", name: "authorization", source: "keychain", service: SERVICE, account: "headers.Authorization" }] });
  assert.equal(mcpValueSourceTag(s, "header", "Authorization")?.params?.service, SERVICE);
  assert.equal(mcpValueSourceTag(s, "header", "AUTHORIZATION")?.params?.account, "headers.Authorization");
  // An env var is case-sensitive.
  const e = server({ secretSources: [{ kind: "env", name: "TOKEN", source: "literal" }] });
  assert.equal(mcpValueSourceTag(e, "env", "token"), undefined);
  assert.equal(mcpValueSourceTag(e, "env", "TOKEN")?.key, "mcpForm.tag.literal");
});

test("the client secret is matched by kind alone: it has no name", () => {
  const s = server({ secretSources: [{ kind: "oauth-client-secret", source: "keychain", service: SERVICE, account: "oauth.clientSecret" }] });
  assert.equal(mcpValueSourceTag(s, "oauth-client-secret", "oauth.clientSecret")?.params?.account, "oauth.clientSecret");
  assert.equal(mcpValueSourceTag(s, "oauth-client-secret", "")?.key, "mcpForm.tag.keychain");
});

test("the user's own keychain command, a literal and a shell command each have their tag", () => {
  const s = server({
    secretSources: [
      { kind: "header", name: "X-Own", source: "keychain-custom", service: "pi-strata-hub-key", account: "henry" },
      { kind: "header", name: "X-Plain", source: "literal" },
      { kind: "env", name: "TOKEN", source: "command" },
    ],
  });
  assert.deepEqual(mcpValueSourceTag(s, "header", "X-Own"), { key: "mcpForm.tag.keychainCustom" });
  assert.deepEqual(mcpValueSourceTag(s, "header", "X-Plain"), { key: "mcpForm.tag.literal" });
  assert.deepEqual(mcpValueSourceTag(s, "env", "TOKEN"), { key: "mcpForm.tag.command" });
});

test("a variable names the first one the value references; unset on the host it is a warning, for a global entry only", () => {
  const references = [{ kind: "header", name: "Authorization", variables: ["GITHUB_TOKEN", "OTHER"] }];
  const set = server({ variableReferences: references, secretSources: [{ kind: "header", name: "Authorization", source: "env" }] });
  assert.deepEqual(mcpValueSourceTag(set, "header", "Authorization"), { key: "mcpForm.tag.env", params: { variable: "GITHUB_TOKEN" } });

  const unset = server({
    variableReferences: references,
    hostUnsetVariables: ["GITHUB_TOKEN"],
    secretSources: [{ kind: "header", name: "Authorization", source: "env" }],
  });
  assert.deepEqual(mcpValueSourceTag(unset, "header", "Authorization"), { key: "mcpForm.tag.variableUnset", params: { variable: "GITHUB_TOKEN" } });

  // A project entry learns nothing of the host: the listing gives it no unset list, and one present would be ignored.
  const project = { ...unset, scope: "project" };
  assert.deepEqual(mcpValueSourceTag(project, "header", "Authorization"), { key: "mcpForm.tag.env", params: { variable: "GITHUB_TOKEN" } });

  // Another variable unset does not make this one a warning.
  const otherUnset = { ...unset, hostUnsetVariables: ["OTHER"] };
  assert.equal(mcpValueSourceTag(otherUnset, "header", "Authorization")?.key, "mcpForm.tag.env");
});

test("a field the listing names no source for has no tag", () => {
  assert.equal(mcpValueSourceTag(server(), "env", "TOKEN"), undefined);
  assert.equal(mcpValueSourceTag(server({ secretSources: [{ kind: "env", name: "OTHER", source: "literal" }] }), "env", "TOKEN"), undefined);
  // A different kind with the same name is another field.
  const s = server({ secretSources: [{ kind: "env", name: "X", source: "literal" }] });
  assert.equal(mcpValueSourceTag(s, "header", "X"), undefined);
});

// ---------------------------------------------------------------------------
// mcpKeychainFact
// ---------------------------------------------------------------------------

test("a global entry whose commands all read the keychain states the items in their order, once each", () => {
  const s = server({
    commandFields: [{ kind: "header", name: "Authorization" }, { kind: "env", name: "API_KEY" }, { kind: "oauth-client-secret" }],
    secretSources: [
      { kind: "env", name: "API_KEY", source: "keychain", service: "pi-web.mcp.github.a1b2c3", account: "env.API_KEY" },
      { kind: "header", name: "authorization", source: "keychain", service: SERVICE, account: "headers.Authorization", scheme: "Bearer" },
      { kind: "oauth-client-secret", source: "keychain", service: "pi-web.mcp.github.d4e5f6", account: "oauth.clientSecret" },
    ],
  });
  assert.deepEqual(mcpKeychainFact(s), [`${SERVICE} › headers.Authorization`, "pi-web.mcp.github.a1b2c3 › env.API_KEY", "pi-web.mcp.github.d4e5f6 › oauth.clientSecret"]);
});

test("the keychain fact is for a global entry whose every command is a managed reference with both names", () => {
  const managed = { kind: "header", name: "Authorization", source: "keychain", service: SERVICE, account: "headers.Authorization" };
  const header = { kind: "header", name: "Authorization" };
  // A project entry keeps the generic warning.
  assert.equal(mcpKeychainFact(server({ scope: "project", commandFields: [header], secretSources: [managed] })), undefined);
  // One command that is something else: the user's own keychain command, or any shell command.
  assert.equal(mcpKeychainFact(server({ commandFields: [header], secretSources: [{ ...managed, source: "keychain-custom" }] })), undefined);
  assert.equal(mcpKeychainFact(server({ commandFields: [header], secretSources: [{ ...managed, source: "command" }] })), undefined);
  // A reference without its names, or no source listed.
  assert.equal(mcpKeychainFact(server({ commandFields: [header], secretSources: [{ kind: "header", name: "Authorization", source: "keychain" }] })), undefined);
  assert.equal(mcpKeychainFact(server({ commandFields: [header] })), undefined);
  // No command at all.
  assert.equal(mcpKeychainFact(server()), undefined);
  // One of several commands not managed.
  const two = server({
    commandFields: [header, { kind: "env", name: "T" }],
    secretSources: [managed, { kind: "env", name: "T", source: "command" }],
  });
  assert.equal(mcpKeychainFact(two), undefined);
});

// ---------------------------------------------------------------------------
// mcpKeychainUnresolved
// ---------------------------------------------------------------------------

test("the SDK's failed-shell-command error names every managed item the entry reads, once each", () => {
  const s = server({
    secretSources: [
      { kind: "header", name: "Authorization", source: "keychain", service: SERVICE, account: "headers.Authorization", scheme: "Bearer" },
      { kind: "env", name: "API_KEY", source: "keychain", service: "pi-web.mcp.github.a1b2c3", account: "env.API_KEY" },
      { kind: "header", name: "Authorization", source: "keychain", service: SERVICE, account: "headers.Authorization" },
      { kind: "header", name: "X-Own", source: "keychain-custom", service: "pi-strata-hub-key", account: "henry" },
      { kind: "env", name: "PLAIN", source: "literal" },
    ],
  });
  const error = "Failed to resolve headers.Authorization from shell command: •••";
  assert.deepEqual(mcpKeychainUnresolved(s, error), [
    { service: SERVICE, account: "headers.Authorization" },
    { service: "pi-web.mcp.github.a1b2c3", account: "env.API_KEY" },
  ]);
});

test("any other error, or none, names nothing", () => {
  const s = server({ secretSources: [{ kind: "header", name: "Authorization", source: "keychain", service: SERVICE, account: "headers.Authorization" }] });
  assert.deepEqual(mcpKeychainUnresolved(s, undefined), []);
  assert.deepEqual(mcpKeychainUnresolved(s, ""), []);
  assert.deepEqual(mcpKeychainUnresolved(s, "Failed to resolve env.TOKEN from environment variable: T"), []);
  assert.deepEqual(mcpKeychainUnresolved(s, "Connection refused"), []);
  assert.deepEqual(mcpKeychainUnresolved(s, "from shell command: Failed to resolve"), [{ service: SERVICE, account: "headers.Authorization" }]);
  assert.deepEqual(mcpKeychainUnresolved(s, "Failed to resolve"), []);
  // An item without both names cannot be named.
  assert.deepEqual(mcpKeychainUnresolved(server({ secretSources: [{ kind: "env", name: "T", source: "keychain" }] }), "Failed to resolve x from shell command: y"), []);
});

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

test("a tag renders as a dim line inside the chips, a warning for an unset variable, nothing without a source", () => {
  const s = server({
    variableReferences: [{ kind: "header", name: "Authorization", variables: ["GITHUB_TOKEN"] }],
    hostUnsetVariables: ["GITHUB_TOKEN"],
    secretSources: [
      { kind: "header", name: "Authorization", source: "env" },
      { kind: "header", name: "X-Plain", source: "literal" },
    ],
  });
  const unset = decode(render(h(McpValueSourceTags, { server: s, kind: "header", name: "Authorization" })));
  assert.equal(unset, `<span class="mcp-config-line is-warning">${m("mcpForm.tag.variableUnset", { variable: "GITHUB_TOKEN" })}</span>`);
  const plain = decode(render(h(McpValueSourceTags, { server: s, kind: "header", name: "X-Plain" })));
  assert.equal(plain, `<span class="mcp-config-line is-dim">${m("mcpForm.tag.literal")}</span>`);
  assert.equal(render(h(McpValueSourceTags, { server: s, kind: "header", name: "X-None" })), "");
});

test("the names render as chips, each followed by its source tag, hidden characters escaped", () => {
  // A non-breaking space in the last name: a hidden character, shown escaped in the chip.
  const plainName = "X\u00A0Plain";
  const s = server({
    scope: "project",
    headerNames: ["Authorization", "X-Api-Key", plainName],
    secretSources: [
      { kind: "header", name: "authorization", source: "keychain", service: SERVICE, account: "headers.Authorization", scheme: "Bearer" },
      { kind: "header", name: "X-Api-Key", source: "keychain-custom" },
      { kind: "header", name: plainName, source: "literal" },
    ],
  });
  const html = render(h(McpNamesWithSources, { server: s, kind: "header", names: s.headerNames }));
  const shown = text(html);
  assert.ok(shown.includes(`Authorization ${m("mcpForm.tag.keychain", { service: SERVICE, account: "headers.Authorization" })}`), shown);
  assert.ok(shown.includes(`X-Api-Key ${m("mcpForm.tag.keychainCustom")}`), shown);
  // The chip is mono text with the escape; the tag follows it.
  assert.match(html, /<code class="mcp-config-chip">Authorization<\/code><span class="mcp-config-line is-dim">Keychain › pi-web\.mcp\.github\.7f3a2c › headers\.Authorization<\/span>/);
  assert.match(html, /X-Api-Key<\/code><span class="mcp-config-line is-dim">Keychain \(your own command\)<\/span>/);
  // A non-breaking space is a hidden character, escaped in the chip and never in the tag's text.
  assert.match(html, /<code class="mcp-config-chip">X\\u\{00A0\}Plain<\/code><span class="mcp-config-line is-dim">In plain text, in mcp\.json<\/span>/);
  // The same wrapping classes as the upstream name list, one row per name.
  assert.match(html, /^<span class="mcp-config-lines"><span class="mcp-config-chips"><code /);
  assert.equal((html.match(/<span class="mcp-config-chips">/g) ?? []).length, 3);
  // A name without a listed source keeps its chip alone.
  const partial = render(h(McpNamesWithSources, { server: server({ secretSources: [] }), kind: "header", names: ["A", "B"] }));
  assert.equal(partial, '<span class="mcp-config-lines"><span class="mcp-config-chips"><code class="mcp-config-chip">A</code></span><span class="mcp-config-chips"><code class="mcp-config-chip">B</code></span></span>');
  assert.equal(render(h(McpNamesWithSources, { server: server(), kind: "env", names: [] })), '<span class="mcp-config-lines"></span>');
});

test("the keychain fact line states the items of a global entry, and is nothing for any other entry", () => {
  const s = server({
    commandFields: [{ kind: "header", name: "Authorization" }, { kind: "env", name: "API_KEY" }],
    secretSources: [
      { kind: "header", name: "Authorization", source: "keychain", service: SERVICE, account: "headers.Authorization" },
      { kind: "env", name: "API_KEY", source: "keychain", service: SERVICE, account: "env.API_KEY" },
    ],
  });
  const html = decode(render(h(McpKeychainFactLine, { server: s })));
  assert.equal(html, `<span class="mcp-config-line">${m("mcpForm.detail.keychainFact", { items: `${SERVICE} › headers.Authorization, ${SERVICE} › env.API_KEY` })}</span>`);
  assert.equal(render(h(McpKeychainFactLine, { server: { ...s, scope: "project" } })), "");
  assert.equal(render(h(McpKeychainFactLine, { server: server() })), "");
});

test("the unresolved line warns once per managed item on the SDK's failed-shell-command error, and is nothing otherwise", () => {
  const s = server({
    secretSources: [
      { kind: "header", name: "Authorization", source: "keychain", service: SERVICE, account: "headers.Authorization" },
      { kind: "env", name: "API_KEY", source: "keychain", service: "pi-web.mcp.github.a1b2c3", account: "env.API_KEY" },
    ],
  });
  const html = decode(render(h(McpKeychainUnresolvedLine, { server: s, testError: "Failed to resolve env.API_KEY from shell command: •••" })));
  assert.equal(html,
    `<span class="mcp-config-line is-warning">${m("mcpForm.detail.keychainUnresolved", { service: SERVICE, account: "headers.Authorization" })}</span>`
    + `<span class="mcp-config-line is-warning">${m("mcpForm.detail.keychainUnresolved", { service: "pi-web.mcp.github.a1b2c3", account: "env.API_KEY" })}</span>`);
  assert.equal(render(h(McpKeychainUnresolvedLine, { server: s, testError: "Connection refused" })), "");
  assert.equal(render(h(McpKeychainUnresolvedLine, { server: s })), "");
  assert.equal(render(h(McpKeychainUnresolvedLine, { server: server(), testError: "Failed to resolve x from shell command: y" })), "");
});
