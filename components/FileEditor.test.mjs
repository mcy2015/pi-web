import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { Language } = await jiti.import("@codemirror/language");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { initialFileEditorState } = await jiti.import("@/lib/harness/file-editor-state");
const { languageForPath, FileEditorOverlay } = await jiti.import("./FileEditor.tsx");

// The overlay renders through t(): once the fragment is merged into the locale packages the
// bars carry the English copy, so the expectations come from the fragment itself.
const messages = JSON.parse(readFileSync(new URL("../lib/harness/i18n-editor.json", import.meta.url), "utf8"));
const en = (key) => { const entry = messages[`harness.editor.${key}`]; assert.ok(entry, key); return entry.en; };

const h = React.createElement;

// FileEditor itself makes a CodeMirror view, which needs the DOM: it is not
// rendered here; the overlay is the part that renders to static markup.
test("languageForPath loads a language support on demand for known extensions and nothing for the rest", async () => {
  const expected = {
    "a.js": /javascript/i,
    "dir/a.jsx": /javascript/i,
    "a.mjs": /javascript/i,
    "a.cjs": /javascript/i,
    "a.ts": /typescript/i,
    "a.tsx": /typescript/i,
    "a.json": /json/i,
    "a.jsonc": /json/i,
    "README.md": /markdown/i,
    "a.markdown": /markdown/i,
    "a.py": /python/i,
    "a.css": /css/i,
    "a.html": /html/i,
    "a.htm": /html/i,
    "a.vue": /html/i,
    "a.yaml": /yaml/i,
    "a.yml": /yaml/i,
  };
  for (const [path, name] of Object.entries(expected)) {
    const pending = languageForPath(path);
    assert.ok(pending instanceof Promise, `${path} loads on demand`);
    const support = await pending;
    assert.ok(support.language instanceof Language, `${path} is a language support`);
    assert.match(support.language.name, name);
    assert.ok(support.extension !== null && typeof support.extension === "object", `${path} carries its extension`);
  }
  for (const path of ["Makefile", "notes.txt", "image.png", "dir.d/name", ".eslintrc", "a.jsx.bak", "a.ts.bak"]) {
    assert.equal(languageForPath(path), null, path);
  }
  // Extensions match without case.
  assert.ok(languageForPath("a.TS") instanceof Promise);
  // The script languages differ: TS is not parsed as JS.
  const [js, ts] = await Promise.all([languageForPath("a.js"), languageForPath("a.ts")]);
  assert.notEqual(js.language, ts.language);
});

function state(overrides) {
  return { ...initialFileEditorState, ...overrides };
}

const noop = () => {};

function renderOverlay(fileState) {
  return renderToStaticMarkup(h(I18nProvider, null, h(FileEditorOverlay, {
    state: fileState,
    onSave: noop,
    onReload: noop,
    onDiscardDraft: noop,
    onOverwrite: noop,
    onClearError: noop,
  })));
}

/** The `role="status"` bar around a text: the bars hold spans and buttons only, no nested divs. */
function barAround(html, text) {
  const at = html.indexOf(text);
  assert.ok(at >= 0, `${text} is shown`);
  const start = html.lastIndexOf("<div", at);
  const end = html.indexOf("</div>", at);
  return html.slice(start, end + "</div>".length);
}

function buttons(bar) {
  return [...bar.matchAll(/<button type="button"[^>]*>([^<]*)<\/button>/g)].map(([, label]) => label);
}

const ready = state({ status: "ready", text: "let a = 1;\n", savedText: "let a = 1;\n", version: "12:1", canEdit: true });

test("a clean, saved editor shows nothing", () => {
  assert.equal(renderOverlay(ready), "");
  assert.equal(renderOverlay(initialFileEditorState), "");
  assert.equal(renderOverlay(state({ status: "loading" })), "");
});

test("a failed load names the reason instead of the raw message and offers Reload", () => {
  const html = renderOverlay(state({
    status: "error",
    error: { code: "binary", message: "raw decoder message" },
    reason: "binary",
  }));
  const bar = barAround(html, en("binary"));
  assert.match(bar, /role="status"/);
  assert.match(bar, /aria-live="polite"/);
  assert.ok(bar.includes(en("error")));
  assert.ok(!bar.includes("raw decoder message"));
  assert.deepEqual(buttons(bar), [en("reload")]);
  // The reducer's reasons map to the camelCase message keys.
  assert.ok(renderOverlay(state({ status: "error", error: { code: "too-large", message: "x" }, reason: "too-large" })).includes(en("tooLarge")));
  assert.ok(renderOverlay(state({ status: "error", error: { code: "decode", message: "x" }, reason: "non-utf8" })).includes(en("nonUtf8")));
});

test("a load error without a reason shows the message itself", () => {
  const bar = barAround(renderOverlay(state({ status: "error", error: { code: "load", message: "HTTP 500" } })), "HTTP 500");
  assert.deepEqual(buttons(bar), [en("reload")]);
});

test("a failed save keeps the buffer: its message closes, and Reload is not offered", () => {
  const dirty = { ...ready, dirty: true, text: "let a = 2;\n", error: { code: "save", message: "HTTP 500" } };
  const bar = barAround(renderOverlay(dirty), "HTTP 500");
  assert.deepEqual(buttons(bar), [en("dismiss")]);
});

test("a conflict bar offers Reload and Overwrite, instead of the plain disk-change bar", () => {
  const html = renderOverlay({ ...ready, dirty: true, text: "let a = 2;\n", diskChanged: true, conflict: { currentVersion: "12:2" } });
  const bar = barAround(html, en("conflict"));
  assert.match(bar, /role="status"/);
  assert.match(bar, /aria-live="polite"/);
  assert.deepEqual(buttons(bar), [en("reload"), en("overwrite")]);
  assert.ok(!html.includes(en("diskChanged")));
});

test("a change on disk under a dirty buffer offers Reload and Keep mine", () => {
  const html = renderOverlay({ ...ready, dirty: true, text: "let a = 2;\n", diskChanged: true });
  const bar = barAround(html, en("diskChanged"));
  assert.deepEqual(buttons(bar), [en("reload"), en("keepMine")]);
  // The dirty buffer's own Save is still there.
  assert.deepEqual(buttons(barAround(html, en("unsaved"))), [en("save")]);
});

test("saving shows the indicator and unsaved edits show with Save only while the buffer can be saved", () => {
  const saving = renderOverlay({ ...ready, status: "saving", dirty: true, text: "let a = 2;\n" });
  assert.match(barAround(saving, en("saving")), /aria-live="polite"/);
  assert.doesNotMatch(saving, /<button/);
  assert.ok(!saving.includes(en("unsaved")));

  const unsaved = renderOverlay({ ...ready, dirty: true, text: "let a = 2;\n" });
  const bar = barAround(unsaved, en("unsaved"));
  assert.deepEqual(buttons(bar), [en("save")]);

  // Dirty under a reload in way: unsaved, but no save until it is ready again.
  const loading = renderOverlay({ ...ready, status: "loading", canEdit: false, dirty: true, text: "let a = 2;\n" });
  assert.ok(loading.includes(en("unsaved")));
  assert.doesNotMatch(loading, /<button/);
});
