import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

// The pane's layout module and the form's are CSS; under node each answers its class names as themselves.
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
const { McpAddPane, MCP_ADD_MODE_STORAGE_KEY, readMcpAddMode, writeMcpAddMode, mcpFormCancelActions, mcpFormEditingKey, mcpFormOpeningState, mcpFormSaveActions } = await jiti.import("./McpAddPane.tsx");
const { EMPTY_MCP_ADD_DRAFT } = await jiti.import("./mcp-add-helpers.ts");
const { replaceMcpFormRow, toSaveRequest } = await jiti.import("./mcp-server-form-helpers.ts");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");

const h = React.createElement;
const messages = enLocale.messages;
const noop = () => {};

function decode(html) {
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** The text of the markup, tags dropped, entities decoded. */
function text(html) {
  return decode(html.replace(/<wbr\/>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** A message's text, to match literally in a RegExp (its parentheses and dots are not syntax). */
function literal(message) {
  return message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

/** The pane as the panel mounts it: English, idle, the paste's empty draft, nothing refused. */
function pane(props = {}) {
  return decode(renderToStaticMarkup(h(I18nProvider, null, h(McpAddPane, {
    data: overview(),
    cwd,
    draft: EMPTY_MCP_ADD_DRAFT,
    busy: false,
    controlsBusy: false,
    failure: null,
    onDraftChange: noop,
    onSubmit: noop,
    onSaved: noop,
    onBusyChange: noop,
    ...props,
    ...(props.draft ? { draft: { ...EMPTY_MCP_ADD_DRAFT, ...props.draft } } : {}),
  }))));
}

/** A stored server as the overview lists it: validated, connectable, nothing to refuse an edit over. */
function listedServer(overrides = {}) {
  return {
    name: "docs", scope: "global", sourcePath: globalFile.path, configKey: "k", enabled: true, validated: true,
    envNames: [], headerNames: [], usesOAuth: false, commandFields: [], variableReferences: [], masked: false,
    ...overrides,
  };
}

/** The pane opened on a stored server (an edit), the listing naming it. */
function editPane(server, props = {}) {
  return pane({ editing: server, data: { ...overview(), servers: [server] }, ...props });
}

/** The titles of the markup, in order. */
function titles(html) {
  return [...html.matchAll(/class="config-detail-title">([^<]*)</g)].map((match) => match[1]);
}

/** The mode switch, first in the pane: its two buttons as `[label, aria-pressed]`, in order. */
function modeButtons(html) {
  const group = html.match(/<div class="pane"><div class="segmented">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(group, "the pane opens with its mode switch");
  return [...group.matchAll(/<button type="button" aria-pressed="([^"]*)" class="segment">([^<]*)<\/button>/g)].map((match) => [match[2], match[1]]);
}

/** The Add button's opening tag and label. */
function addButton(html) {
  const match = html.match(/<button type="button"([^>]*)class="config-button config-button-primary[^"]*"([^>]*)>([^<]*)<\/button>/);
  assert.ok(match, "the pane has its Add button");
  return { tag: `${match[1]} ${match[2]}`, label: match[3] };
}

/** The buttons of the Save to switch, as `[label, aria-pressed]`. */
function saveToOptions(html) {
  const group = html.match(new RegExp(`<div role="group" aria-label="${messages["config.saveTo"]}"[^>]*>([\\s\\S]*?)</div>`))?.[1];
  assert.ok(group, "the form has its Save to switch");
  return [...group.matchAll(/<button type="button" aria-pressed="([^"]*)" class="config-scope-switch-option">([^<]*)<\/button>/g)].map((match) => [match[2], match[1]]);
}

/** A store that remembers what was written under a key, or throws when asked anything. */
function storage(initial) {
  const items = new Map(initial ? [[MCP_ADD_MODE_STORAGE_KEY, initial]] : []);
  const writes = [];
  return {
    writes,
    readable: { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => { writes.push([key, value]); items.set(key, value); } },
    throwing: { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceededError"); } },
  };
}

test("the mode is remembered under one key: the form only when that is what was written, never anything else", () => {
  assert.equal(MCP_ADD_MODE_STORAGE_KEY, "pi-web:mcp-add-mode");
  // No store at all (here, under node: no window), a null one, an empty one, and every other value: the paste.
  assert.equal(readMcpAddMode(), "paste");
  assert.equal(readMcpAddMode(null), "paste");
  assert.equal(readMcpAddMode(storage().readable), "paste");
  for (const value of ["", "FORM", "Paste", "paste", "form ", "1", "null"]) {
    assert.equal(readMcpAddMode({ getItem: () => value }), "paste", JSON.stringify(value));
  }
  assert.equal(readMcpAddMode({ getItem: () => null }), "paste");
  assert.equal(readMcpAddMode({ getItem: () => "form" }), "form");
  assert.equal(readMcpAddMode(storage("form").readable), "form");
  // A store that cannot be read is no error: the paste.
  assert.equal(readMcpAddMode(storage().throwing), "paste");
  // Writing is best effort too: the key and the mode, or nothing and no throw.
  const store = storage();
  writeMcpAddMode("form", store.readable);
  writeMcpAddMode("paste", store.readable);
  assert.deepEqual(store.writes, [[MCP_ADD_MODE_STORAGE_KEY, "form"], [MCP_ADD_MODE_STORAGE_KEY, "paste"]]);
  assert.equal(readMcpAddMode(store.readable), "paste");
  writeMcpAddMode("form", store.throwing);
  writeMcpAddMode("form");
  assert.equal(readMcpAddMode(store.readable), "paste", "a refused write leaves the stored mode as it was");
});

test("the pane opens on the paste: the switch above it, Paste pressed, and the paste's own box", () => {
  const html = pane();
  assert.deepEqual(modeButtons(html), [[messages["mcpForm.mode.paste"], "true"], [messages["mcpForm.mode.form"], "false"]]);
  // The paste pane as it was, under the switch: its box, its catalogs, its Add waiting for a paste.
  assert.match(html, new RegExp(`<textarea id="mcp-add-source" aria-label="${messages["mcp.add.inputLabel"]}"`));
  assert.match(html, /class="config-add-source-catalog">glama\.ai</);
  assert.match(addButton(html).tag, /disabled=""/);
  assert.equal(addButton(html).label, messages["mcp.add.button"]);
  assert.doesNotMatch(html, /aria-label="URL"/, "no form until it is picked");
  // One title for the whole pane: the switch adds no heading of its own.
  assert.equal(html.match(/class="config-detail-title">/g)?.length, 1);
});

test("the paste's props reach the paste pane, and the form's refusal does not: a refused paste is said under the paste alone", () => {
  const refused = { error: "server \"server\": url must be an http or https URL", reason: "server-invalid", name: "server" };
  const paste = pane({ failure: refused, busy: true });
  assert.match(text(paste), /Not added: pi refuses it as filled in: server "server": url must be an http or https URL/);
  assert.match(addButton(paste).tag, /aria-busy="true"/);
  // The same prop in the form's mode is the form's own, and none was refused there yet.
  const form = pane({ failure: refused, initialMode: "form" });
  assert.doesNotMatch(text(form), /Not added:/);
});

test("picked Form shows the form instead: Form pressed, the form's boxes, no paste box, and Cancel back to the paste", () => {
  const html = pane({ initialMode: "form" });
  assert.deepEqual(modeButtons(html), [[messages["mcpForm.mode.paste"], "false"], [messages["mcpForm.mode.form"], "true"]]);
  assert.match(html, new RegExp(`aria-label="${messages["mcpForm.field.url"]}"`));
  assert.match(html, new RegExp(`aria-label="${messages["config.name"]}"`));
  assert.doesNotMatch(html, new RegExp(`aria-label="${messages["mcp.add.inputLabel"]}"`));
  assert.doesNotMatch(html, /config-add-source-catalog/, "the catalogs belong to the paste");
  // The form's buttons under its preview; an empty form's Add waits for a name.
  assert.equal(text(html).includes(messages["mcpForm.cancel"]), true);
  assert.match(addButton(html).tag, /disabled=""/);
  assert.equal(addButton(html).label, messages["mcp.add.button"]);
});

test("the scope is shared: a scope picked in the paste's draft is the form's Save to", () => {
  const html = pane({ draft: { scope: "project" }, initialMode: "form" });
  assert.deepEqual(saveToOptions(html), [[messages["skills.scope.global"], "false"], [messages["skills.scope.project"], "true"]]);
  assert.match(text(html), /\/\.pi\/mcp\.json/, "the project file is the target");
  // Without a pick the form saves globally, as the paste does.
  assert.deepEqual(saveToOptions(pane({ initialMode: "form" })), [[messages["skills.scope.global"], "true"], [messages["skills.scope.project"], "false"]]);
});

test("while another change is on its way the form waits too: Add and Cancel disabled", () => {
  const waiting = pane({ initialMode: "form", controlsBusy: true });
  assert.match(addButton(waiting).tag, /disabled=""/);
  const cancel = waiting.match(new RegExp(`<button type="button"([^>]*)class="config-button config-button-secondary[^"]*"([^>]*)>${messages["mcpForm.cancel"]}</button>`));
  assert.ok(cancel, "the form has its Cancel");
  assert.match(`${cancel[1]} ${cancel[2]}`, /disabled=""/);
  // Idle, Cancel works (Add still waits for the empty form's name, which is its own line's to say).
  const idle = pane({ initialMode: "form" });
  const idleCancel = idle.match(new RegExp(`<button type="button"([^>]*)class="config-button config-button-secondary[^"]*"([^>]*)>${messages["mcpForm.cancel"]}</button>`));
  assert.ok(idleCancel);
  assert.doesNotMatch(`${idleCancel[1]} ${idleCancel[2]}`, /disabled/);
});

// ---------------------------------------------------------------------------
// An edit of a stored server

test("an edit opens on the form alone: no switch, the entry's name for the title, its fields from the listing, no paste box", () => {
  const server = listedServer({ transport: "http", url: "https://docs.example/mcp", headerNames: ["Authorization"], description: "The docs" });
  // The add's remembered mode, whatever it was, has no say: an edit is never the paste.
  const html = editPane(server, { initialMode: "paste" });
  // The pane's switch is the first thing under `.pane`; the form's own transport switch is another.
  assert.doesNotMatch(html, /<div class="pane"><div class="segmented">/, "no [Paste | Form] switch");
  assert.doesNotMatch(html, new RegExp(`>${messages["mcpForm.mode.paste"]}<`));
  assert.doesNotMatch(html, new RegExp(`>${messages["mcpForm.mode.form"]}<`));
  assert.doesNotMatch(html, new RegExp(`aria-label="${messages["mcp.add.inputLabel"]}"`), "no paste box");
  assert.doesNotMatch(html, /config-add-source-catalog/, "the catalogs belong to the paste");
  // One title for the whole pane: the pane's, naming the entry, where the switch stands for an add; the form's own Add title is left out in an edit.
  assert.deepEqual(titles(html), ["Edit docs"]);
  // The form's boxes, as the listing has the entry: its name, the transport pressed, its header row by name.
  assert.match(html, new RegExp(`aria-label="${messages["config.name"]}"[^>]*value="docs"`));
  const transport = html.match(new RegExp(`<div role="group" aria-label="${messages["mcpForm.transport"]}"[^>]*>([\\s\\S]*?)</div>`))?.[1];
  assert.ok(transport, "the form has its transport switch");
  assert.match(transport, new RegExp(`aria-pressed="true" class="segment">${literal(messages["mcpForm.transport.http"])}</button>`));
  assert.match(transport, new RegExp(`aria-pressed="false" class="segment">${literal(messages["mcpForm.transport.stdio"])}</button>`));
  assert.match(html, new RegExp(`aria-label="${messages["mcpForm.row.name"]}"[^>]*value="Authorization"`));
  // The stored URL stands in for the empty box, so Save does not wait.
  assert.doesNotMatch(addButton(html).tag, /disabled/);
  assert.equal(text(html).includes(messages["mcpForm.cancel"]), true, "the form has its Cancel");
  // Back on an add, the same instance shows the switch again.
  assert.deepEqual(modeButtons(pane()), [[messages["mcpForm.mode.paste"], "true"], [messages["mcpForm.mode.form"], "false"]]);
});

test("the scope of an edit is the entry's, not the add's: a project entry's form has the project file for its target", () => {
  const server = listedServer({ scope: "project", sourcePath: projectFile.path, transport: "http", url: "https://docs.example/mcp" });
  // The add's own scope is global here (the paste's draft), and is not consulted.
  const html = editPane(server, { draft: { scope: "global" } });
  assert.match(text(html), /\/\.pi\/mcp\.json/, "the project file is the target");
  // In an edit the Save to switch stays to show the file, and offers the entry's scope alone: the other one is disabled, so an edit never changes files.
  if (html.includes(`aria-label="${messages["config.saveTo"]}"`)) {
    assert.deepEqual(saveToOptions(html), [[messages["skills.scope.project"], "true"]], "only the entry's scope can be chosen");
    assert.match(text(html), new RegExp(messages["skills.scope.global"]), "the other scope is still named, as disabled");
  }
});

test("an edit's Cancel closes the editor and nothing else: no mode remembered, no switch to the paste; a create's switches back", () => {
  const close = mcpFormCancelActions(listedServer());
  assert.deepEqual(close, { close: true });
  // The pane switches (and so writes `pi-web:mcp-add-mode`) only for a `switchTo`; an edit has none.
  assert.equal("switchTo" in close, false);
  assert.deepEqual(mcpFormCancelActions(undefined), { close: false, switchTo: "paste" });
});

test("an edit's save that worked goes to onEdited with the entry as loaded and whether the request set a connecting value, never onSaved; a create's goes to onSaved", () => {
  const previous = listedServer();
  const body = { ...overview(), saved: { scope: "global", name: "docs", path: globalFile.path } };
  // Nothing typed over: only the name and the switches travel; the listing alone would say the same.
  const untouched = toSaveRequest(mcpFormOpeningState(previous, undefined), false);
  const actions = mcpFormSaveActions({ ok: true, data: body }, previous, untouched);
  assert.deepEqual(actions.edited, { body, previous, valuesChanged: false });
  assert.equal(actions.saved, undefined);
  assert.equal(actions.failure, null, "nothing to show, nothing to tell the panel");
  assert.equal(actions.trust, undefined, "a success's trust travels in its body");
  assert.deepEqual(mcpFormSaveActions({ ok: true, data: body }, undefined), { saved: body, failure: null });
  // A connecting value set: the signal is true even though the source did not change — a rotation, which the listing cannot tell from no change.
  const rotated = replaceMcpFormRow(mcpFormOpeningState(listedServer({ transport: "http", url: "https://x", headerNames: ["Authorization"], secretSources: [{ kind: "header", name: "Authorization", source: "keychain", service: "pi-web.mcp.docs.7f3a2c", account: "headers.Authorization" }] }), undefined), "header", 0);
  assert.equal(mcpFormSaveActions({ ok: true, data: body }, previous, toSaveRequest(rotated, false)).edited.valuesChanged, true);
  // Only the description typed over: false. The working directory typed over, even to the same text: true (this entry is stdio, so its URL is not a field the request carries).
  const base = mcpFormOpeningState(previous, undefined);
  assert.equal(mcpFormSaveActions({ ok: true, data: body }, previous, toSaveRequest({ ...base, form: { ...base.form, description: "New" } }, false)).edited.valuesChanged, false);
  assert.equal(mcpFormSaveActions({ ok: true, data: body }, previous, toSaveRequest({ ...base, form: { ...base.form, cwd: "/tmp" } }, false)).edited.valuesChanged, true);
  // A caller that passes no request (none was sent): nothing was set.
  assert.equal(mcpFormSaveActions({ ok: true, data: body }, previous).edited.valuesChanged, false);
});

test("a refused or unanswered edit is shown in the form and handed to onFailed with its reason; a refusal's trust reaches the page", () => {
  const previous = listedServer();
  const trust = { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false };
  const refusal = { error: "The entry changed since it was loaded; refresh and edit it again", reason: "entry-changed", trust };
  const refused = mcpFormSaveActions({ ok: false, failure: refusal, status: 409, timedOut: false }, previous);
  assert.deepEqual(refused, { failure: refusal, trust });
  assert.equal(refused.edited, undefined);
  assert.equal(refused.saved, undefined);
  // No answer within the wait: the save may still land, so the listing is read again; the failure says that alone.
  const timedOut = mcpFormSaveActions({ ok: false, failure: { error: "HTTP 504", reason: "internal" }, status: 504, timedOut: true }, previous);
  assert.deepEqual(timedOut, { failure: { timedOut: true } });
  // A refusal that carries no trust hands none over, in a create as in an edit.
  const bare = { error: "name is taken", reason: "name-taken", suggestedName: "docs-2" };
  assert.deepEqual(mcpFormSaveActions({ ok: false, failure: bare, status: 400, timedOut: false }, previous), { failure: bare });
  assert.deepEqual(mcpFormSaveActions({ ok: false, failure: bare, status: 400, timedOut: false }, undefined), { failure: bare });
});

test("the form follows the entry it is open on: another content key or name reopens it, the same entry reloaded does not; a create's key is null", () => {
  const server = listedServer();
  assert.equal(mcpFormEditingKey(undefined), null);
  assert.equal(mcpFormEditingKey(server), "k\0docs");
  assert.equal(mcpFormEditingKey({ ...server }), "k\0docs", "the same entry as another object: the listing reloaded under the form");
  assert.notEqual(mcpFormEditingKey({ ...server, configKey: "k2" }), "k\0docs", "the entry's content changed");
  assert.notEqual(mcpFormEditingKey({ ...server, name: "api" }), "k\0docs", "renamed");
  // Opened on the entry: its scope, name and transport, every value row kept; a create opens empty in the pane's scope.
  const state = mcpFormOpeningState(listedServer({ transport: "http", url: "https://x", headerNames: ["Authorization"] }), "project");
  assert.equal(state.mode, "edit");
  assert.equal(state.scope, "global");
  assert.equal(state.form.name, "docs");
  assert.equal(state.form.transport, "http");
  assert.deepEqual(state.headers.map((ui) => [ui.row.key, ui.edit.op]), [["Authorization", "keep"]]);
  const created = mcpFormOpeningState(undefined, "project");
  assert.equal(created.mode, undefined);
  assert.equal(created.scope, "project");
  assert.equal(created.form.name, "");
});
