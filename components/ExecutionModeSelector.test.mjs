import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ExecutionModeSelector, ExecutionModeOptions } = await jiti.import("./ExecutionModeSelector.tsx");

const MODES = ["default", "ask", "plan", "confirm", "auto-edit", "full"];
const LABELS = ["Default", "Ask", "Plan", "Confirm", "Auto edit", "Full"];

function fakeController(overrides = {}) {
  return {
    mode: "default",
    effectiveMode: "default",
    planEnabled: false,
    planAvailable: true,
    async setMode() {},
    async cycleMode() {},
    loading: false,
    ...overrides,
  };
}

function renderOptions(controller) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ExecutionModeOptions, { controller, onSelect() {} })));
}

function renderChip(props) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ExecutionModeSelector, props)));
}

/** Each menu item's markup, in document order. */
function items(html) {
  return [...html.matchAll(/<button type="button" role="menuitemradio"[^>]*>[\s\S]*?<\/button>/g)].map(([item]) => item);
}

test("the options are the six modes as radio items in Shift+Tab's order", () => {
  const html = renderOptions(fakeController());
  const rows = items(html);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.map((row) => /data-execution-mode="([a-z-]+)"/.exec(row)[1]), MODES);
  assert.deepEqual(rows.map((row) => /<span style="white-space:nowrap">([^<]+)<\/span>/.exec(row)[1]), LABELS);
  for (const row of rows) assert.doesNotMatch(row, /disabled/);
});

test("aria-checked marks the effective mode, one item of the six", () => {
  for (const effectiveMode of MODES) {
    const rows = items(renderOptions(fakeController({ effectiveMode, mode: "default" })));
    const checked = rows.filter((row) => /aria-checked="true"/.test(row));
    assert.equal(checked.length, 1, effectiveMode);
    assert.match(checked[0], new RegExp(`data-execution-mode="${effectiveMode}"`));
  }
});

test("plan is disabled and explains why while its command is missing", () => {
  const rows = items(renderOptions(fakeController({ planAvailable: false })));
  const disabled = rows.filter((row) => /disabled=""|disabled/.test(row));
  assert.equal(disabled.length, 1);
  assert.match(disabled[0], /data-execution-mode="plan"/);
  assert.match(disabled[0], /Needs the @narumitw\/pi-plan-mode package/);
  assert.doesNotMatch(disabled[0], /Read-only plus bash/);
});

test("the chip names the effective mode, hints the cycle, and stays closed", () => {
  const html = renderChip({ controller: fakeController({ effectiveMode: "ask" }) });
  const chip = /<button type="button" aria-haspopup="menu"[^>]*>[\s\S]*?<\/button>/.exec(html)[0];
  assert.match(chip, /aria-expanded="false"/);
  assert.match(chip, /title="Shift\+Tab cycles modes"/);
  assert.match(chip, /aria-label="Execution mode: Ask"/);
  assert.match(chip, /<span style="white-space:nowrap">Ask<\/span>/);
  assert.match(chip, /<svg/);
  assert.doesNotMatch(chip, /disabled/);
  assert.doesNotMatch(html, /role="menu"/);
  assert.doesNotMatch(html, /role="status"/);
});

test("plan-mode on under another selection adds the marker to the chip", () => {
  const marked = /<button type="button" aria-haspopup="menu"[^>]*>[\s\S]*?<\/button>/
    .exec(renderChip({ controller: fakeController({ planEnabled: true, mode: "default", effectiveMode: "plan" }) }))[0];
  assert.match(marked, /title="Plan-mode is on"/);
  assert.match(marked, /aria-label="Execution mode: Plan, Plan-mode is on"/);
  const unmarked = /<button type="button" aria-haspopup="menu"[^>]*>[\s\S]*?<\/button>/
    .exec(renderChip({ controller: fakeController({ planEnabled: true, mode: "plan", effectiveMode: "plan" }) }))[0];
  assert.doesNotMatch(unmarked, /Plan-mode is on/);
});

test("on a narrow phone the chip is its icon alone, named for assistive technology", () => {
  const html = renderChip({ controller: fakeController({ planEnabled: true }), narrow: true });
  const chip = /<button type="button" aria-haspopup="menu"[^>]*>[\s\S]*?<\/button>/.exec(html)[0];
  assert.match(chip, /aria-label="Execution mode: Default, Plan-mode is on"/);
  assert.match(chip, /<svg/);
  assert.doesNotMatch(chip, /<span/);
});

test("a switch under way disables the chip; a refused one is reported beside it", () => {
  assert.match(/<button type="button" aria-haspopup="menu"[^>]*>/.exec(renderChip({ controller: fakeController({ loading: true }) }))[0], /disabled=""/);
  const html = renderChip({ controller: fakeController({ error: "HTTP 500" }) });
  const status = /<span role="status"[^>]*>([^<]*)<\/span>/.exec(html);
  assert.equal(status[1], "Could not switch mode: HTTP 500");
});
