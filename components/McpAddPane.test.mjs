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
const { McpAddPane, MCP_ADD_MODE_STORAGE_KEY, readMcpAddMode, writeMcpAddMode } = await jiti.import("./McpAddPane.tsx");
const { EMPTY_MCP_ADD_DRAFT } = await jiti.import("./mcp-add-helpers.ts");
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
