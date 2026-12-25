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
const { emptyMcpFormUi } = await jiti.import("./mcp-server-form-helpers.ts");
const { displayMcpPath } = await jiti.import("@/lib/mcp-server-display.ts");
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
