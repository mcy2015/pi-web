import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

// The form's layout module is CSS; under node it answers each class name as itself.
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
const { McpServerFormView } = await jiti.import("./McpServerForm.tsx");
const { emptyMcpFormUi, mcpFormUiFromServer, removeMcpFormRow, replaceMcpFormRow, restoreMcpFormRow, setMcpFormRowValue } = await jiti.import("./mcp-server-form-helpers.ts");
const { displayMcpPath } = await jiti.import("@/lib/mcp-server-display.ts");
const { SECRET_MASK } = await jiti.import("@/lib/mcp-secrets.ts");
const { translateMessage } = await jiti.import("@/lib/i18n/format.ts");
const { getLocalePlugin } = await jiti.import("@/lib/i18n/registry.ts");

/** The English pack: what the provider renders under node, where no browser language is read. */
const en = getLocalePlugin("en").messages;
const t = (key, params) => translateMessage("en", key, { en }, params);

const h = React.createElement;
const noop = () => {};

function decode(html) {
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** A pack's wording inside a RegExp: its parentheses and other metacharacters are literal. */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function text(html) {
  // A line-break opportunity is no space: the save target's path holds one after each folder.
  return decode(html.replace(/<wbr\/>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

const globalFile = { scope: "global", path: "/Users/me/.pi/agent/mcp.json", exists: true, problems: [] };
const projectFile = { scope: "project", path: "/Users/me/repo/.pi/mcp.json", exists: false, problems: [] };
const cwd = "/Users/me/repo";
const fresh = { requiresTrust: false, trusted: true, decision: null, inherited: false };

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

/** The view for a state, as the add pane mounts it: English, idle, no refusal yet. */
function view(state, props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(McpServerFormView, {
    data: overview(),
    cwd,
    state,
    onStateChange: noop,
    onScopeChange: noop,
    stores: storesOk,
    busy: false,
    controlsBusy: false,
    failure: null,
    onSubmit: noop,
    onCancel: noop,
    ...props,
  })));
}

/** The Add button's opening tag and label: the pane's one primary button. */
function addButton(html) {
  const match = html.match(/<button type="button"([^>]*)class="config-button config-button-primary[^"]*"([^>]*)>([^<]*)<\/button>/);
  assert.ok(match, "the pane has its Add button");
  return { tag: `${match[1]} ${match[2]}`, label: match[3] };
}

/** The line under the buttons: what Add points at while it waits, else what follows a save. */
function lineUnderAdd(html) {
  const match = html.match(/<div class="actions">[\s\S]*?<\/div><p([^>]*)>([^<]*)<\/p>/);
  assert.ok(match, "a line sits under the buttons");
  return { attrs: match[1], text: match[2] };
}

/** The notice of a refused save, in words (the paste pane's alert, `role="alert"`). */
function noticeText(html) {
  const at = html.indexOf('<div role="alert" class="mcp-add-failure">');
  assert.ok(at >= 0, "the pane has its notice");
  return text(html.slice(at));
}

/** The fields' group, the `<fieldset>`: its opening tag. */
function fieldsTag(html) {
  const match = html.match(/<fieldset[^>]*>/);
  assert.ok(match, "the fields sit in one group");
  return match[0];
}

/** The options of the first Source dropdown, in order: each opening tag and its label. */
function sourceOptions(html) {
  const select = html.match(/<select[^>]*aria-label="Source"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(select, "a row's source dropdown");
  return [...select[1].matchAll(/<option ([^>]*)>([^<]*)<\/option>/g)].map((match) => ({ tag: match[1], label: match[2] }));
}

/** A complete remote server — a name and a URL — so nothing but a case's own fault holds Add. */
const complete = (form = {}, extra = {}) => ({ ...emptyMcpFormUi("global"), ...extra, form: { name: "docs", transport: "http", url: "https://docs.example.com/mcp", ...form } });
/** A complete local server with one env var read from the keychain; `touched` is whether the user picked that source. */
const stdioKeychain = (sourceTouched) => {
  const base = emptyMcpFormUi("global");
  return {
    ...base,
    form: { ...base.form, name: "docs", transport: "stdio", command: "npx" },
    env: [{ key: "API_KEY", sourceTouched, row: { key: "API_KEY", op: "set", value: { source: "keychain", secret: "s3cr3t" } } }],
  };
};

test("a new server starts as a remote one: the title, where it saves, its name and URL, and Add waiting — with no command box", () => {
  const html = view(emptyMcpFormUi("global"));
  assert.ok(html.includes(`<div class="config-detail-title">${en["mcp.add.title"]}</div>`));
  assert.ok(html.includes(`<div role="group" aria-label="${en["config.saveTo"]}"`), "the save target is named as every settings section names it");
  assert.match(html, /<span class="config-field-label">Name<\/span><input[^>]*aria-label="Name"/);
  assert.match(html, /<span class="config-field-label">URL<\/span><input[^>]*aria-label="URL"/);
  assert.match(html, new RegExp(`<button type="button" aria-pressed="true" class="segment">${escapeRegExp(en["mcpForm.transport.http"])}</button>`), "remote is the chosen type");
  assert.equal(addButton(html).label, en["mcp.add.button"]);
  assert.match(addButton(html).tag, /disabled=""/, "nothing to add yet, so Add waits");
  // The local type's command box is not on the page. It is told by its label, not by the word "Command":
  // the client secret's source dropdown offers a Command source on a remote server too.
  assert.doesNotMatch(html, /<input[^>]*aria-label="Command"/);
  assert.doesNotMatch(html, /<span class="config-field-label">Command<\/span>/);
});

test("switched to a local command, the form asks for the command, its arguments and working directory, offers env vars, and drops the remote server's fields", () => {
  const base = emptyMcpFormUi("global");
  const html = view({ ...base, form: { ...base.form, name: "docs", transport: "stdio" } });
  assert.match(html, new RegExp(`<button type="button" aria-pressed="true" class="segment">${escapeRegExp(en["mcpForm.transport.stdio"])}</button>`), "local is the chosen type");
  assert.match(html, /<span class="config-field-label">Command<\/span><input[^>]*aria-label="Command"/);
  assert.match(html, new RegExp(`<textarea[^>]*aria-label="${en["mcpForm.field.args"]}"`));
  assert.match(html, new RegExp(`<input[^>]*aria-label="${en["mcpForm.field.cwd"]}"`));
  assert.ok(html.includes(`<span class="blockTitle">${en["mcpForm.env"]}</span>`), "the env vars' list, titled");
  assert.ok(html.includes(`<button type="button" class="config-button config-button-secondary config-button-small">${en["mcpForm.addEnv"]}</button>`), "its button adds one");
  assert.doesNotMatch(html, /<input[^>]*aria-label="URL"/);
  assert.doesNotMatch(html, new RegExp(`${[en["mcpForm.addHeader"], en["mcpForm.oauth"], en["mcpForm.authProvider"]].map(escapeRegExp).join("|")}`), "no headers, OAuth or auth provider for a local server");
  // A name but no command: Add waits, and the line under it asks for the command.
  assert.match(addButton(html).tag, /disabled=""/);
  assert.equal(lineUnderAdd(html).text, en["mcpForm.blocked.command"]);
});

test("a keychain row offers all four sources, previews the reference it will store, and keeps the secret in its password box alone", () => {
  // With a name the save can use: until then a keychain row previews its source and no reference.
  const html = view(stdioKeychain(false));
  assert.deepEqual(
    sourceOptions(html).map((option) => option.label),
    ["keychain", "literal", "env", "command"].map((source) => en[`mcpForm.source.${source}`]),
  );
  // A secret's name with a writable keychain: the keychain is the source, chosen and not disabled.
  const [keychain] = sourceOptions(html);
  assert.match(keychain.tag, /selected=""/);
  assert.doesNotMatch(keychain.tag, /disabled/);
  assert.match(html, new RegExp(`<input[^>]*aria-label="${escapeRegExp(en["mcpForm.row.name"])}"[^>]*value="API_KEY"`), "the row's name, as typed");
  // The preview: the row as its source, and the reference the save stores — the service with a placeholder for the
  // suffix it picks, and no secret.
  const preview = text(html.match(/<div class="config-detail-grid">([\s\S]*?)<\/div><div class="actions">/)?.[1] ?? "");
  assert.match(preview, /Keychain/);
  assert.match(preview, /pi-web\.mcp\./);
  assert.match(preview, /xxxxxx/);
  assert.doesNotMatch(preview, /s3cr3t/);
  // The secret is the password box's value alone (static markup writes a controlled value as the attribute),
  // nowhere else on the page: strip every password box and nothing of it is left.
  const boxes = html.match(/<input[^>]*type="password"[^>]*>/g);
  assert.equal(boxes?.length, 1, "one password box: the row's value");
  assert.match(boxes[0], /value="s3cr3t"/);
  assert.doesNotMatch(text(html.replace(/<input[^>]*type="password"[^>]*>/g, "")), /s3cr3t/);
});

test("while the stores are still loading, and where the keychain cannot be written, the Keychain option is disabled and says why, and Add waits", () => {
  // A row the user set to the keychain: it stays so whatever the store says.
  const state = stdioKeychain(true);
  const lines = [
    [null, en["mcpForm.blocked.storeLoading"]],
    [storesOff, t("mcpForm.blocked.keychain", { fields: "env.API_KEY" })],
  ];
  for (const [stores, line] of lines) {
    const html = view(state, { stores });
    const [keychain] = sourceOptions(html);
    assert.equal(keychain.label, en["mcpForm.source.keychain"]);
    assert.match(keychain.tag, /\bdisabled=""/, `${JSON.stringify(stores)}: the Keychain option is disabled`);
    assert.ok(keychain.tag.includes(`title="${en["mcpForm.source.keychainUnavailable"]}"`), "and its tooltip says why");
    assert.match(addButton(html).tag, /disabled=""/);
    assert.equal(lineUnderAdd(html).text, line);
  }
  // With no row of the user's, the client secret's dropdown (every remote server has it) is disabled the same way.
  assert.match(sourceOptions(view(emptyMcpFormUi("global"), { stores: null }))[0].tag, /\bdisabled=""/);
});

test("the keychain's state is said under the lists themselves, before any row uses it: still being checked, or not available on this host", () => {
  // Both lists of a server's type say it, with no row added; the OAuth client secret (a remote server's) shares the headers' line.
  const remote = view(emptyMcpFormUi("global"), { stores: null });
  const loading = `<span class="mcp-config-line is-dim">${en["mcpForm.blocked.storeLoading"]}</span>`;
  assert.equal(remote.split(loading).length - 1, 1, "under the headers, once");
  assert.ok(remote.indexOf(loading) > remote.indexOf(`<span class="blockTitle">${en["mcpForm.headers"]}</span>`), "after the headers' title");
  const base = emptyMcpFormUi("global");
  const local = view({ ...base, form: { ...base.form, name: "docs", transport: "stdio" } }, { stores: null });
  assert.equal(local.split(loading).length - 1, 1, "under the env vars, once");
  assert.ok(local.indexOf(loading) > local.indexOf(`<span class="blockTitle">${en["mcpForm.env"]}</span>`));
  // Where the keychain cannot be written: its own sentence, in the same place.
  const unavailable = `<span class="mcp-config-line is-dim">${en["mcpForm.source.keychainUnavailable"]}</span>`;
  const off = view({ ...base, form: { ...base.form, name: "docs", transport: "stdio" } }, { stores: storesOff });
  assert.equal(off.split(unavailable).length - 1, 1);
  assert.ok(!off.includes(loading), "nothing is still being checked");
  // Writable: nothing to say.
  const ok = view(emptyMcpFormUi("global"), { stores: storesOk });
  assert.ok(!ok.includes(unavailable) && !ok.includes(loading));
});

test("while a save is on its way the fields cannot be edited: the whole group is disabled, and so are the buttons", () => {
  const saving = view(complete(), { busy: true });
  assert.equal(fieldsTag(saving), '<fieldset disabled="" class="fields">');
  assert.match(addButton(saving).tag, /disabled=""/);
  assert.match(addButton(saving).tag, /aria-busy="true"/);
  assert.match(addButton(saving).label, new RegExp(`^${en["mcp.add.adding"]}$`));
  const cancel = saving.match(new RegExp(`<button type="button"([^>]*)class="config-button config-button-secondary[^"]*"([^>]*)>${en["mcpForm.cancel"]}</button>`));
  assert.ok(cancel);
  assert.match(`${cancel[1]} ${cancel[2]}`, /disabled=""/);
  // The group is the fields alone: the preview and the buttons are outside it, and idle it is not disabled.
  const idle = view(complete());
  assert.equal(fieldsTag(idle), '<fieldset class="fields">');
  assert.ok(idle.indexOf("</fieldset>") < idle.indexOf('<div class="actions">'), "the buttons come after the group");
  assert.ok(idle.indexOf("</fieldset>") < idle.indexOf(`<div class="config-detail-grid">`), "and so does the preview");
});

test("a carried secret is in a password box under a plain name too, and masked in the preview", () => {
  // The keychain's secret, switched to the literal source and renamed to a name that is nobody's secret.
  const base = emptyMcpFormUi("global");
  const html = view({
    ...base,
    form: { ...base.form, name: "docs", transport: "stdio", command: "npx" },
    env: [{ key: "r1", sourceTouched: true, carriedSecret: true, row: { key: "MY_CREDS", op: "set", value: { source: "literal", text: "s3cr3t" } } }],
  });
  const box = html.match(/<input[^>]*aria-label="Value"[^>]*>/)?.[0];
  assert.ok(box, "the row's value box");
  assert.match(box, /type="password"/, "not a text box, whatever the name");
  assert.doesNotMatch(text(html.replace(/<input[^>]*type="password"[^>]*>/g, "")), /s3cr3t/, "masked in the preview");
  // The same text typed by the user under that name is a text box.
  const typed = view({ ...base, form: { ...base.form, name: "docs", transport: "stdio", command: "npx" }, env: [{ key: "r1", sourceTouched: true, row: { key: "MY_CREDS", op: "set", value: { source: "literal", text: "s3cr3t" } } }] });
  assert.match(typed.match(/<input[^>]*aria-label="Value"[^>]*>/)?.[0] ?? "", /type="text"/);
});

test("without a name the name box is marked, Add waits, and the line it points at asks for the name", () => {
  const html = view(emptyMcpFormUi("global"));
  assert.match(html, /<input[^>]*aria-label="Name"[^>]*aria-invalid="true"/);
  const add = addButton(html);
  assert.equal(add.label, en["mcp.add.button"]);
  assert.match(add.tag, /disabled=""/);
  const line = lineUnderAdd(html);
  assert.equal(line.text, en["mcpForm.blocked.name"]);
  // The line is the one Add describes itself with.
  const id = add.tag.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id, "Add points at the line under it");
  assert.ok(line.attrs.includes(`id="${id}"`));
});

test("an emptied URL, or an absent one, holds Add with the URL's own line — the name's is gone, and no field is marked", () => {
  for (const url of ["", undefined]) {
    const html = view(complete({ url }));
    assert.match(addButton(html).tag, /disabled=""/);
    assert.equal(lineUnderAdd(html).text, en["mcpForm.blocked.url"]);
    // An emptied box is nothing to connect to, not an invalid value: the URL box takes no invalid mark.
    assert.doesNotMatch(html, /<input[^>]*aria-label="URL"[^>]*aria-invalid/);
  }
  // Typed, the same form adds.
  const typed = view(complete());
  assert.doesNotMatch(addButton(typed).tag, /disabled/);
  assert.equal(lineUnderAdd(typed).text, en["mcp.add.afterAdd"]);
});

test("a refused save is a notice in the reason's own words, carrying what the refusal came with", () => {
  const html = view(complete(), { failure: { error: "x", reason: "secret-store-unavailable" } });
  assert.equal(noticeText(html), `${en["mcp.add.failed"]} ${t("mcpForm.reason.secret-store-unavailable", { error: "x" })}`);
  // The paste pane's alert element: announced as one, as a refused Add is.
  assert.match(html, /<div role="alert" class="mcp-add-failure"><span class="mcp-config-line is-error">/);
  // Nothing was written, so the form stays as typed and Add is offered again.
  assert.doesNotMatch(addButton(html).tag, /disabled/);
});

test("a trusting step whose trust could not be taken back is said under the refusal, as a refused Add says it: the folder stays trusted", () => {
  const trust = { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false };
  const html = view({ ...complete(), scope: "project" }, { failure: { error: "x; the folder stays trusted", reason: "internal", trustKept: true, trust } });
  const shown = noticeText(html);
  const kept = t("mcp.add.trustKept", { folder: displayMcpPath(cwd) });
  assert.ok(shown.startsWith(`${en["mcp.add.failed"]} ${t("mcpForm.reason.internal", { error: "x; the folder stays trusted" })}`), "the refusal first");
  assert.ok(shown.endsWith(kept), "then the trust that was kept, last");
  assert.ok(decode(html).includes(`<span class="mcp-config-line is-warning">${kept}</span>`), "a warning line inside the alert");
  // Without the folder's decision path the panel's folder is named; without `trustKept`, no such line at all.
  const noDecisionPath = view(complete(), { failure: { error: "x", reason: "internal", trustKept: true, trust: { ...trust, decisionPath: undefined } } });
  assert.ok(noticeText(noDecisionPath).endsWith(t("mcp.add.trustKept", { folder: displayMcpPath(cwd) })));
  assert.ok(!noticeText(view(complete(), { failure: { error: "x", reason: "internal", trust } })).includes("stays trusted"));
  // A timeout says the timeout alone: no trust to keep.
  assert.ok(!noticeText(view(complete(), { failure: { timedOut: true } })).includes("stays trusted"));
});

test("a form the route refuses lists each field's problem under the notice, worded by the form with the detail in its own phrase", () => {
  const html = view(complete(), { failure: { error: "x", reason: "form-invalid", fields: [{ field: "env[0].key", problem: "row-invalid", detail: "duplicate" }] } });
  const shown = noticeText(html);
  assert.ok(shown.startsWith(`${en["mcp.add.failed"]} ${t("mcpForm.reason.form-invalid", { fields: "env[0].key" })}`), "the fields, by path");
  const problem = `env[0].key: ${t("mcpForm.problem.row-invalid", { detail: en["mcpForm.detail.duplicate"] })}`;
  assert.ok(html.includes(`<li class="mcp-add-note is-error">${problem}</li>`), "each field's problem as a line of its own");
  assert.ok(shown.endsWith(problem));
});

test("for a fresh project folder, Add trusts it in the same step: the button says so, and the line under the scope switch explains what it will do", () => {
  const html = view({ ...complete(), scope: "project" });
  assert.match(html, new RegExp(`<button type="button" aria-pressed="true" class="config-scope-switch-option">${escapeRegExp(en["skills.scope.project"])}</button>`), "project is the chosen scope");
  assert.ok(text(html).includes(displayMcpPath(projectFile.path)), "the project's file is where it saves");
  // The explanation, with the folder as the settings show it.
  const explain = t("mcp.add.trustExplain", { path: displayMcpPath(cwd) });
  assert.ok(decode(html).includes(`<p class="mcp-config-line is-warning">${explain}</p>`), "a warning line under the scope switch");
  assert.equal(explain, en["mcp.add.trustExplain"].replace("{path}", "~/repo"), "and it names the folder, shortened");
  const add = addButton(html);
  assert.equal(add.label, en["mcp.add.buttonTrust"]);
  assert.doesNotMatch(add.tag, /disabled/);
  assert.equal(lineUnderAdd(html).text, en["mcp.add.afterAdd"]);
  // The same server, saved globally: a plain Add, nothing to explain.
  const global = view(complete());
  assert.equal(addButton(global).label, en["mcp.add.button"]);
  const explainStart = en["mcp.add.trustExplain"].split("{path}")[0];
  assert.ok(!text(global).includes(explainStart), "and nothing of the trust explanation");
});

test("a project server has no auth provider to send, so the form shows neither the field nor its hint nor a preview of one; a global server shows them", () => {
  const project = view({ ...complete({ authProvider: "github-copilot" }), scope: "project" });
  assert.doesNotMatch(project, /Auth provider/, "neither the field's label nor the preview's");
  assert.ok(!text(project).includes(en["mcpForm.authProviderHint"]), "nor its hint");
  const global = view(complete({ authProvider: "github-copilot" }));
  assert.match(global, /<span class="config-field-label">Auth provider<\/span><input[^>]*aria-label="Auth provider"[^>]*value="github-copilot"/);
  assert.ok(text(global).includes(en["mcpForm.authProviderHint"]), "the hint, under the field");
  assert.match(text(global), /Auth provider github-copilot/, "the preview names the provider for a global server");
});

// ---------------------------------------------------------------------------
// An edit of a stored server (plan §6.3)

/** A server as the listing sends it: the minimum `mcpFormUiFromServer()` reads. */
const listedServer = (overrides = {}) => ({
  name: "docs", scope: "global", sourcePath: globalFile.path, configKey: "k", enabled: true, validated: true,
  envNames: [], headerNames: [], usesOAuth: false, commandFields: [], variableReferences: [], masked: false,
  ...overrides,
});
/** A Pi Web keychain reference the listing names for a row. */
const keychainSource = (kind, name, extra = {}) => ({ kind, ...(name === undefined ? {} : { name }), source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: name === undefined ? "oauth.clientSecret" : `${kind === "header" ? "headers" : kind}.${name}`, ...extra });
const keychainTag = (kind, name) => t("mcpForm.tag.keychain", { service: "pi-web.mcp.docs.7f3a2c", account: name === undefined ? "oauth.clientSecret" : `${kind === "header" ? "headers" : kind}.${name}` });
/** The text of every tag the page shows, in order. */
const tags = (html) => [...html.matchAll(/<span class="tag">([^<]*)<\/span>/g)].map((match) => decode(match[1]));
const smallButton = (label) => new RegExp(`<button type="button" class="config-button config-button-secondary config-button-small">${escapeRegExp(label)}</button>`);
/** How many source dropdowns the page has. */
const sourceSelects = (html) => html.split('aria-label="Source"').length - 1;
/** The preview grid's text. */
const previewText = (html) => text(html.match(/<div class="config-detail-grid">([\s\S]*?)<\/div><div class="actions">/)?.[1] ?? "");

test("an edit shows a kept row as the listing names it: its name read-only with the way to rename it, the keychain tag in the box's place, Replace and Remove where the source sat, and nothing to type", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "http", url: "https://x.example/mcp", headerNames: ["Authorization"],
    secretSources: [keychainSource("header", "Authorization", { scheme: "Bearer" })],
  }));
  const html = view(state);
  // The row's name box, not the server's: told by its value.
  const rowName = html.match(/<input[^>]*value="Authorization"[^>]*>/)?.[0];
  assert.ok(rowName, "the row keeps its name");
  assert.match(rowName, /\breadOnly=""/);
  assert.match(rowName, /aria-readonly="true"/);
  assert.ok(rowName.includes(`title="${en["mcpForm.edit.nameReadOnly"]}"`), "the tooltip says how to rename it");
  assert.ok(html.includes(`<span class="mcp-config-line is-dim">${en["mcpForm.edit.nameReadOnly"]}</span>`), "and so does the line under it");
  assert.deepEqual(tags(html), [keychainTag("header", "Authorization")]);
  assert.match(html, smallButton(en["mcpForm.edit.replace"]));
  assert.match(html, smallButton(en["mcpForm.edit.remove"]));
  // No value box and no × for a kept row; its source dropdown is gone (the client secret's, a row of its own, stays).
  assert.doesNotMatch(html, /aria-label="Value"/);
  assert.equal(sourceSelects(html), 1, "the client secret's dropdown alone");
  assert.doesNotMatch(html, /class="remove"/);
  assert.ok(!html.includes(en["mcp.add.title"]), "the pane titles an edit; the form does not add the add's title");
});

test("a kept row's tag follows the stored source: a literal, a shell command, the user's own keychain command; an env row, whose variable the listing does not send, says it is kept as stored — as does a row the listing names no source for", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "stdio", command: "npx", envNames: ["A", "B", "C", "D", "E"],
    secretSources: [
      { kind: "env", name: "A", source: "env" },
      { kind: "env", name: "B", source: "literal" },
      { kind: "env", name: "C", source: "command" },
      { kind: "env", name: "D", source: "keychain-custom" },
    ],
  }));
  assert.deepEqual(tags(view(state)), [en["mcpForm.edit.kept"], en["mcpForm.tag.literal"], en["mcpForm.tag.command"], en["mcpForm.tag.keychainCustom"], en["mcpForm.edit.kept"]]);
  // A keychain item the listing names only in part is not named at all.
  const partial = mcpFormUiFromServer(listedServer({ transport: "stdio", command: "npx", envNames: ["A"], secretSources: [{ kind: "env", name: "A", source: "keychain", service: "pi-web.mcp.docs.7f3a2c" }] }));
  assert.deepEqual(tags(view(partial)), [en["mcpForm.edit.kept"]]);
});

test("a row marked for removal is dimmed with its line, keeps its name read-only, and offers Keep alone; Replace, Remove and the tag are gone", () => {
  const opened = mcpFormUiFromServer(listedServer({
    transport: "http", url: "https://x.example/mcp", headerNames: ["Authorization"],
    secretSources: [keychainSource("header", "Authorization")],
  }));
  const html = view(removeMcpFormRow(opened, "header", 0));
  assert.ok(html.includes('<div class="row rowRemoved">'), "the row carries the mark");
  assert.equal(tags(html).length, 0);
  assert.ok(html.includes(`<span class="mcp-config-line is-dim">${en["mcpForm.edit.removedRow"]}</span>`));
  assert.match(html, smallButton(en["mcpForm.edit.restoreRow"]));
  assert.doesNotMatch(html, smallButton(en["mcpForm.edit.replace"]));
  assert.doesNotMatch(html, smallButton(en["mcpForm.edit.remove"]));
  assert.match(html.match(/<input[^>]*value="Authorization"[^>]*>/)?.[0] ?? "", /\breadOnly=""/);
  assert.equal(sourceSelects(html), 1, "the client secret's dropdown alone: the row's is gone");
  // Kept again: back to the kept row, the mark gone.
  const restored = view(restoreMcpFormRow(removeMcpFormRow(opened, "header", 0), "header", 0));
  assert.ok(!restored.includes("rowRemoved"));
  assert.match(restored, smallButton(en["mcpForm.edit.replace"]));
  assert.deepEqual(tags(restored), [keychainTag("header", "Authorization")]);
});

test("the client secret is a kept row without a name: its tag, Replace and Remove; removed, Keep", () => {
  const opened = mcpFormUiFromServer(listedServer({
    transport: "http", url: "https://x.example/mcp", usesOAuth: true, oauthNames: ["clientSecret"],
    secretSources: [keychainSource("oauth-client-secret")],
  }));
  const html = view(opened);
  assert.ok(html.includes('<div class="row rowWithoutName">'));
  assert.deepEqual(tags(html), [keychainTag("oauth-client-secret")]);
  assert.match(html, smallButton(en["mcpForm.edit.replace"]));
  assert.match(html, smallButton(en["mcpForm.edit.remove"]));
  // No name, so no sentence about renaming it.
  assert.ok(!html.includes(en["mcpForm.edit.nameReadOnly"]));
  assert.doesNotMatch(html, /aria-label="Client secret"[^>]*>/, "no box for the stored secret");
  const removed = view(removeMcpFormRow(opened, "oauth-client-secret", 0));
  assert.ok(removed.includes('<div class="row rowWithoutName rowRemoved">'));
  assert.match(removed, smallButton(en["mcpForm.edit.restoreRow"]));
  assert.doesNotMatch(removed, smallButton(en["mcpForm.edit.replace"]));
});

test("a keychain row replaced but not typed into opens on its stored source — an Authorization header with its scheme — and is told that empty keeps the stored secret; typed into, or in a create, the line is not there", () => {
  const opened = mcpFormUiFromServer(listedServer({
    transport: "http", url: "https://x.example/mcp", headerNames: ["Authorization"],
    secretSources: [keychainSource("header", "Authorization", { scheme: "Basic" })],
  }));
  const replaced = view(replaceMcpFormRow(opened, "header", 0));
  const box = replaced.match(/<input[^>]*aria-label="Value"[^>]*>/)?.[0];
  assert.ok(box, "the row has its box again");
  assert.match(box, /type="password"/);
  assert.match(box, /value=""/);
  const keepsLine = `<span class="mcp-config-line is-dim">${en["mcpForm.edit.emptyKeepsStored"]}</span>`;
  // Once under the row's box, and once in the preview for the same row (dim, as a kept row's line): the route keeps the stored item, so no reference is previewed.
  assert.equal(replaced.split(keepsLine).length - 1, 2, "under the row's box, and in the preview");
  const rowBox = replaced.indexOf('aria-label="Value"');
  assert.ok(replaced.indexOf(keepsLine) > rowBox && replaced.indexOf(keepsLine) < replaced.indexOf("config-detail-grid"), "the first is under the row's box");
  assert.ok(replaced.includes(`<div class="config-detail-grid-value">${keepsLine}</div>`), "the second is the preview's");
  assert.equal(sourceSelects(replaced), 2, "and its source dropdown, beside the client secret's");
  assert.match(replaced, /<option value="Basic" selected="">/, "the stored scheme, as loaded");
  assert.doesNotMatch(replaced, smallButton(en["mcpForm.edit.replace"]), "nothing left to replace");
  assert.deepEqual(tags(replaced), [], "no tag: the value is the form's now");
  // Typed into: a rotation, no line about keeping.
  const typed = view(setMcpFormRowValue(replaceMcpFormRow(opened, "header", 0), "header", 0, { source: "keychain", secret: "n3w", scheme: "Basic" }));
  assert.ok(!typed.includes(en["mcpForm.edit.emptyKeepsStored"]));
  assert.match(typed.match(/<input[^>]*aria-label="Value"[^>]*>/)?.[0] ?? "", /value="n3w"/);
  // The client secret of an entry without one: a new form's row, following the keychain by default — nothing is stored to keep.
  assert.ok(!view(opened).includes(en["mcpForm.edit.emptyKeepsStored"]));
  // A create's keychain row without its secret is a problem to fix, not a keep.
  const create = view({ ...stdioKeychain(true), env: [{ key: "API_KEY", sourceTouched: true, row: { key: "API_KEY", op: "set", value: { source: "keychain" } } }] });
  assert.ok(!create.includes(en["mcpForm.edit.emptyKeepsStored"]));
});

test("an edit's boxes show what the entry stores, and say so under a value the listing masked; typed over, the box shows the typing and the line goes", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "http", url: `https://x.example/${SECRET_MASK}/mcp`, masked: true, description: "The docs", timeout: 30, protocol: "2026-07-28", authProvider: "github-copilot",
  }));
  let changes = 0;
  const html = view(state, { onStateChange: () => { changes += 1; } });
  assert.match(html, new RegExp(`<input[^>]*aria-label="URL"[^>]*value="https://x\\.example/${SECRET_MASK}/mcp"`), "the masked URL, as the listing shows it");
  assert.match(html, /<input[^>]*aria-label="Description"[^>]*value="The docs"/);
  assert.match(html, /<input[^>]*aria-label="Auth provider"[^>]*value="github-copilot"/);
  assert.match(html, /<input[^>]*aria-label="Timeout \(seconds\)"[^>]*value="30"/);
  assert.match(html, /<option value="2026-07-28" selected="">/, "the stored protocol is the chosen one");
  assert.equal(html.split(`<span class="mcp-config-line is-warning">${en["mcpForm.edit.maskedValue"]}</span>`).length - 1, 1, "one line under the masked URL");
  assert.equal(changes, 0, "showing a stored value writes nothing back into the form");
  assert.equal(state.form.url, undefined);
  // Typed over: the box is the user's, and nothing in it is hidden.
  const typed = view({ ...state, form: { ...state.form, url: "https://new.example/mcp" } });
  assert.match(typed, /<input[^>]*aria-label="URL"[^>]*value="https:\/\/new\.example\/mcp"/);
  assert.ok(!typed.includes(en["mcpForm.edit.maskedValue"]));
  // A local server: the command line and working directory as stored, the line under arguments the listing masked.
  const local = view(mcpFormUiFromServer(listedServer({ transport: "stdio", command: "npx", args: ["-y", `--pass=${SECRET_MASK}`], cwd: "/srv", masked: true })));
  assert.match(local, /<input[^>]*aria-label="Command"[^>]*value="npx"/);
  assert.match(local, /<textarea[^>]*aria-label="Arguments"[^>]*>-y\n--pass=•••<\/textarea>/);
  assert.match(local, /<input[^>]*aria-label="Working directory"[^>]*value="\/srv"/);
  assert.equal(local.split(`<span class="mcp-config-line is-warning">${en["mcpForm.edit.maskedValue"]}</span>`).length - 1, 1, "under the arguments alone");
});

test("an OAuth member the entry stores and the user has not typed over is an empty box that says so, and the registration dropdown offers the stored choice; typed over, the box shows it", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "http", url: "https://x.example/mcp", usesOAuth: true, oauthNames: ["clientId", "callbackPort", "clientRegistration", "scope"],
  }));
  const html = view(state);
  const storedBox = new RegExp(`aria-label="([^"]+)" placeholder="${escapeRegExp(en["mcpForm.edit.storedValue"])}"[^>]*value=""`, "g");
  assert.deepEqual([...html.matchAll(storedBox)].map((match) => match[1]), ["Client ID", "Callback port", "Scope"].map((label) => en[`mcpForm.oauth.${{ "Client ID": "clientId", "Callback port": "callbackPort", "Scope": "scope" }[label]}`]));
  const select = html.match(/<select[^>]*aria-label="Client registration"[^>]*>[\s\S]*?<\/select>/)?.[0];
  assert.ok(select, "the registration dropdown");
  assert.match(select, new RegExp(`<option value="__stored__" selected="">${escapeRegExp(en["mcpForm.edit.storedValue"])}</option><option value="auto">`), "the stored choice first, chosen");
  assert.equal(state.form.oauth, undefined, "nothing of the entry's members is in the form");
  // Typed over: the member's box is the user's, with no word of storage.
  const typed = view({ ...state, form: { ...state.form, oauth: { clientId: "abc" } } });
  assert.match(typed, /<input[^>]*aria-label="Client ID"[^>]*value="abc"/);
  assert.match(typed, /<option value="auto" selected="">/, "the registration falls back to Automatic once the box is the user's and nothing was chosen for it");
  assert.doesNotMatch(typed, /aria-label="Client ID"[^>]*placeholder/);
  // A create offers the three choices alone.
  const create = view(emptyMcpFormUi("global"));
  assert.ok(!create.includes("__stored__") && !create.includes(en["mcpForm.edit.storedValue"]));
});

test("renaming a server that is signed in to OAuth, or holds OAuth state, is warned of under the name — a warning, not an error; the same name, a server without OAuth, or a create is not", () => {
  const base = listedServer({ transport: "http", url: "https://x.example/mcp", usesOAuth: true, signedIn: true });
  const renamed = { ...mcpFormUiFromServer(base), form: { ...mcpFormUiFromServer(base).form, name: "docs2" } };
  const html = view(renamed);
  const warning = t("mcpForm.edit.renameOAuth", { name: "docs", next: "docs2" });
  assert.ok(html.includes(`<span class="mcp-config-line is-warning">${warning}</span>`), "under the name box, as a warning");
  assert.doesNotMatch(html, /role="alert"/);
  assert.match(html, /<span class="config-field-label">Name<\/span><input[^>]*aria-label="Name"[^>]*value="docs2"/);
  assert.ok(html.indexOf('aria-label="Name"') < html.indexOf(warning), "after the name box");
  // The name it was opened under: nothing to warn of.
  assert.ok(!view(mcpFormUiFromServer(base)).includes("mcpForm"));
  assert.ok(!view(mcpFormUiFromServer(base)).includes(en["mcpForm.edit.renameOAuth"].split("{name}")[0]));
  // OAuth state without a token warns the same way; no OAuth at all does not.
  const stateOnly = listedServer({ transport: "http", url: "https://x.example/mcp", usesOAuth: true, oauthStateStored: true });
  assert.ok(view({ ...mcpFormUiFromServer(stateOnly), form: { ...mcpFormUiFromServer(stateOnly).form, name: "docs2" } }).includes(warning));
  const plain = listedServer({ transport: "http", url: "https://x.example/mcp" });
  assert.ok(!view({ ...mcpFormUiFromServer(plain), form: { ...mcpFormUiFromServer(plain).form, name: "docs2" } }).includes(en["mcpForm.edit.renameOAuth"].split("{name}")[0]));
  assert.ok(!view(complete({ name: "docs2" })).includes(en["mcpForm.edit.renameOAuth"].split("{name}")[0]), "nor a create");
});

test("an edit's buttons say Save, and Saving… while the save is on its way; an untouched edit can be saved as it stands", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "http", url: "https://x.example/mcp", headerNames: ["Authorization"], oauthNames: ["clientSecret"],
    secretSources: [keychainSource("header", "Authorization"), keychainSource("oauth-client-secret")],
  }));
  const html = view(state);
  const save = addButton(html);
  assert.equal(save.label, en["mcpForm.edit.save"]);
  assert.doesNotMatch(save.tag, /disabled/, "kept rows are no problem; the stored URL stands in for the typed one");
  assert.doesNotMatch(html, /aria-invalid/, "and nothing is marked");
  assert.equal(lineUnderAdd(html).text, en["mcpForm.edit.afterSave"], "an edit says what its save does, not what an add's does");
  const saving = view(state, { busy: true });
  assert.equal(addButton(saving).label, en["mcpForm.edit.saving"]);
  assert.match(addButton(saving).tag, /aria-busy="true"/);
  // A create keeps its own words.
  assert.equal(addButton(view(complete())).label, en["mcp.add.button"]);
  assert.equal(addButton(view(complete(), { busy: true })).label, en["mcp.add.adding"]);
});

test("an edit's preview shows the stored command line under what was typed, and each kept or removed row in its place by its line", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "stdio", command: "npx", args: ["-y", "x"], envNames: ["A", "B"],
    secretSources: [keychainSource("env", "A"), { kind: "env", name: "B", source: "literal" }],
  }));
  const html = view(state);
  const preview = previewText(html);
  assert.match(preview, /npx -y x/, "the stored command line");
  assert.match(preview, new RegExp(`env\\.A ${escapeRegExp(keychainTag("env", "A"))}`));
  assert.match(preview, new RegExp(`env\\.B ${escapeRegExp(en["mcpForm.tag.literal"])}`));
  assert.ok(html.includes(`<div class="config-detail-grid-value"><span class="mcp-config-line is-dim">${en["mcpForm.tag.literal"]}</span></div>`), "a kept row's line is dim");
  assert.doesNotMatch(preview, /Keychain\n/, "no source row of a set keychain row: nothing is written for a kept one");
  // A removed row says so, where it sat; a typed command line replaces the stored one.
  const changed = { ...removeMcpFormRow(state, "env", 1), form: { ...state.form, command: "node" } };
  const changedPreview = previewText(view(changed));
  assert.match(changedPreview, new RegExp(`env\\.A ${escapeRegExp(keychainTag("env", "A"))} env\\.B ${escapeRegExp(en["mcpForm.edit.removedRow"])}`));
  assert.match(changedPreview, /node -y x/);
  assert.doesNotMatch(changedPreview, /npx/);
  // An HTTP entry: the kept client secret is in the preview too, which leaves out an entry's absent one.
  const http = mcpFormUiFromServer(listedServer({ transport: "http", url: "https://x.example/mcp", oauthNames: ["clientSecret"], secretSources: [keychainSource("oauth-client-secret")] }));
  assert.match(previewText(view(http)), new RegExp(`oauth\\.clientSecret ${escapeRegExp(keychainTag("oauth-client-secret"))}`));
  assert.doesNotMatch(previewText(view(mcpFormUiFromServer(listedServer({ transport: "http", url: "https://x.example/mcp" })))), /oauth\.clientSecret/);
});

test("a create's page has nothing of an edit in it", () => {
  const html = view(stdioKeychain(false));
  for (const key of ["mcpForm.edit.replace", "mcpForm.edit.restoreRow", "mcpForm.edit.kept", "mcpForm.edit.removedRow", "mcpForm.edit.emptyKeepsStored", "mcpForm.edit.maskedValue", "mcpForm.edit.storedValue", "mcpForm.edit.nameReadOnly"]) {
    assert.ok(!html.includes(en[key]), `${key} is an edit's`);
  }
  assert.doesNotMatch(html, smallButton(en["mcpForm.edit.remove"]));
  assert.doesNotMatch(html, /class="tag"|rowRemoved|rowActions|__stored__|readOnly=""/);
});

test("the hidden-part warning stays under a box as long as the mask is still in what the box shows — the args box writes its `•••` line back on the first keystroke — and goes only once the mask is typed out", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "stdio", command: "npx", args: ["-y", `--pass=${SECRET_MASK}`], masked: true,
  }));
  const warning = `<span class="mcp-config-line is-warning">${en["mcpForm.edit.maskedValue"]}</span>`;
  // Untouched: the line is there.
  assert.equal(view(state).split(warning).length - 1, 1);
  // The user adds one argument below: the textarea hands back every line, the masked one included; the warning must not vanish while `•••` remains.
  const afterKeystroke = { ...state, form: { ...state.form, args: ["-y", `--pass=${SECRET_MASK}`, "-v"] } };
  assert.equal(view(afterKeystroke).split(warning).length - 1, 1, "still warned after typing");
  assert.match(addButton(view(afterKeystroke)).tag, /disabled=""/, "and Save waits: the mask would be saved");
  assert.equal(lineUnderAdd(view(afterKeystroke)).text, en["mcpForm.blocked.maskedValue"]);
  // Typed out in full: the box is the user's, nothing is hidden, the line goes and Save is offered.
  const replaced = { ...state, form: { ...state.form, args: ["-y", "--pass=open"] } };
  assert.ok(!view(replaced).includes(warning));
  assert.doesNotMatch(addButton(view(replaced)).tag, /disabled/);
  // The URL: a keystroke appended to the masked URL keeps the mask, and the warning with it.
  const http = mcpFormUiFromServer(listedServer({ transport: "http", url: `https://user:${SECRET_MASK}@docs.example.com/mcp`, masked: true }));
  const appended = { ...http, form: { ...http.form, url: `https://user:${SECRET_MASK}@docs.example.com/mcp/` } };
  assert.equal(view(appended).split(warning).length - 1, 1);
  assert.equal(lineUnderAdd(view(appended)).text, en["mcpForm.blocked.maskedValue"]);
  // A box that never held the mask is not warned about, typed or not.
  const cleanCommand = view({ ...state, form: { ...state.form, command: "node" } });
  assert.equal(cleanCommand.split(warning).length - 1, 1, "the arguments' warning alone");
  assert.ok(cleanCommand.indexOf(warning) > cleanCommand.indexOf('aria-label="Arguments"'), "under the arguments, not the command");
});

test("a kept env row whose variable Pi Web's environment does not set is a warning tag in the detail's words — in the row and in the preview — while a set variable keeps the plain tag", () => {
  const state = mcpFormUiFromServer(listedServer({
    transport: "stdio", command: "npx", envNames: ["MISSING", "SET"],
    secretSources: [{ kind: "env", name: "MISSING", source: "env" }, { kind: "env", name: "SET", source: "env" }],
    variableReferences: [{ kind: "env", name: "MISSING", variables: ["MISSING"] }, { kind: "env", name: "SET", variables: ["SET"] }],
    hostUnsetVariables: ["MISSING"],
  }));
  const html = view(state);
  const unset = t("mcpForm.tag.variableUnset", { variable: "MISSING" });
  const set = t("mcpForm.tag.env", { variable: "SET" });
  const markup = decode(html);
  assert.ok(markup.includes(`<span class="tag tagWarning">${unset}</span>`), "the unset variable's tag carries the warning class");
  assert.ok(markup.includes(`<span class="tag">${set}</span>`), "a set variable's does not");
  assert.equal(html.split('<span class="tag').length - 1, 2, "both rows keep a tag");
  // The preview: the same words, as a warning line where a kept row's line is dim.
  const preview = previewText(html);
  assert.ok(markup.includes(`<div class="config-detail-grid-value"><span class="mcp-config-line is-warning">${unset}</span></div>`), "a warning in the preview");
  assert.ok(markup.includes(`<div class="config-detail-grid-value"><span class="mcp-config-line is-dim">${set}</span></div>`), "the set one stays dim");
  assert.match(preview, new RegExp(`env\\.MISSING ${escapeRegExp(unset)} env\\.SET ${escapeRegExp(set)}`));
  // A project entry: the listing says nothing of the host's environment to it, so no warning.
  const project = mcpFormUiFromServer(listedServer({ scope: "project", sourcePath: projectFile.path, transport: "stdio", command: "npx", envNames: ["MISSING"], secretSources: [{ kind: "env", name: "MISSING", source: "env" }], variableReferences: [{ kind: "env", name: "MISSING", variables: ["MISSING"] }], hostUnsetVariables: ["MISSING"] }));
  assert.ok(!view(project).includes("tag is-warning"));
  assert.ok(!view(project).includes(unset));
});

test("a keychain row replaced but left empty previews the line that says the stored item is kept, not a new reference — the route keeps the old service and account for it", () => {
  const opened = mcpFormUiFromServer(listedServer({
    transport: "http", url: "https://x.example/mcp", headerNames: ["Authorization"], oauthNames: ["clientSecret"],
    secretSources: [keychainSource("header", "Authorization", { scheme: "Basic" }), keychainSource("oauth-client-secret")],
  }));
  const replaced = { ...replaceMcpFormRow(opened, "header", 0), clientSecret: replaceMcpFormRow(opened, "oauth-client-secret", 0).clientSecret };
  const html = view(replaced);
  const preview = previewText(html);
  assert.match(preview, new RegExp(`headers\\.Authorization ${escapeRegExp(en["mcpForm.edit.emptyKeepsStored"])}`));
  assert.match(preview, new RegExp(`oauth\\.clientSecret ${escapeRegExp(en["mcpForm.edit.emptyKeepsStored"])}`));
  assert.doesNotMatch(preview, /pi-web\.mcp\./, "no reference text for a row that writes none");
  assert.doesNotMatch(preview, /Stored reference/, "and no reference row");
  assert.ok(html.includes(`<div class="config-detail-grid-value"><span class="mcp-config-line is-dim">${en["mcpForm.edit.emptyKeepsStored"]}</span></div>`), "dim, as a kept row's line");
  // Typed into: a rotation, and the reference the save will write is previewed as for any set keychain row.
  const typed = setMcpFormRowValue(replaced, "header", 0, { source: "keychain", secret: "n3w", scheme: "Basic" });
  const typedPreview = previewText(view(typed));
  assert.match(typedPreview, /headers\.Authorization Keychain/);
  assert.match(typedPreview, /pi-web\.mcp\.docs\.xxxxxx/);
  assert.doesNotMatch(typedPreview, new RegExp(`headers\\.Authorization ${escapeRegExp(en["mcpForm.edit.emptyKeepsStored"])}`));
  // A kept row (not replaced) still shows its tag in the preview, not this line.
  const keptPreview = previewText(view(opened));
  assert.match(keptPreview, new RegExp(`headers\\.Authorization ${escapeRegExp(keychainTag("header", "Authorization"))}`));
  assert.doesNotMatch(keptPreview, new RegExp(en["mcpForm.edit.emptyKeepsStored"]));
});
