import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import planQuestionCard from "./card.ts";
import { readWebCardModule } from "../../../lib/web-plugins.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "card.ts"), "utf8");

// A minimal DOM: what the card touches. Elements keep their children in order, their
// attributes and their handler properties; `querySelectorAll` knows a tag, a class, an
// attribute (with or without a value) and the descendant combinator.
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.parentNode = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.className = "";
    this.style = {};
    this.disabled = false;
  }
  // A textarea's content height: what its auto-grow measures, one line of text here. An element
  // has a height only once it is in the page, so a detached node measures 0, as in the browser.
  get scrollHeight() {
    for (let at = this.parentNode; at; at = at.parentNode) if (at === globalThis.document?.body) return 21;
    return 0;
  }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    const add = (name) => { if (!names().includes(name)) this.className = `${this.className} ${name}`.trim(); };
    const remove = (name) => { this.className = names().filter((kept) => kept !== name).join(" "); };
    return {
      contains: (name) => names().includes(name),
      add,
      remove,
      toggle: (name, force) => {
        const on = force === undefined ? !names().includes(name) : force;
        if (on) add(name);
        else remove(name);
      },
    };
  }
  get dataset() {
    return new Proxy({}, {
      get: (_, key) => this.getAttribute(`data-${String(key)}`) ?? undefined,
      set: (_, key, value) => { this.setAttribute(`data-${String(key)}`, String(value)); return true; },
    });
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...nodes) {
    for (const node of nodes) {
      if (node instanceof Element) node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
    this.parentNode = null;
  }
  get textContent() {
    return this.childNodes.map((node) => (node instanceof Element ? node.textContent : String(node))).join("");
  }
  set textContent(text) { this.childNodes = []; this.append(String(text)); }
  get descendants() {
    const found = [];
    for (const node of this.childNodes) {
      if (node instanceof Element) {
        found.push(node);
        found.push(...node.descendants);
      }
    }
    return found;
  }
  querySelectorAll(selector) { return this.descendants.filter((node) => matches(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  focus() { document.activeElement = this; }
  blur() { document.activeElement = document.body; }
  click() { this.onclick?.({ target: this, key: "Enter", preventDefault() {} }); }
  // Enter pressed on a button: its keydown handler, before the browser would click it.
  keydown(event) { this.onkeydown?.({ preventDefault() {}, ...event }); }
}

function matchesCompound(node, compound) {
  const match = compound.match(/^([a-z]+)?((?:\.[\w-]+|\[[^\]]+\])*)$/i);
  if (!match) throw new Error(`unsupported selector: ${compound}`);
  const [, tag, rest] = match;
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  for (const part of rest.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []) {
    if (part.startsWith(".")) {
      if (!node.classList.contains(part.slice(1))) return false;
    } else {
      const [, name, value] = part.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
      const attribute = node.getAttribute(name);
      if (attribute === null || (value !== undefined && attribute !== value)) return false;
    }
  }
  return true;
}

function matches(node, selector) {
  const compounds = selector.trim().split(/\s+/);
  if (!matchesCompound(node, compounds[compounds.length - 1])) return false;
  let at = compounds.length - 2;
  for (let parent = node.parentNode; at >= 0 && parent; parent = parent.parentNode) {
    if (matchesCompound(parent, compounds[at])) at--;
  }
  return at < 0;
}

function installDom(language) {
  const body = new Element("body");
  const listeners = new Map();
  const document = {
    body,
    head: new Element("head"),
    activeElement: body,
    createElement: (tag) => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag),
    addEventListener: (type, handler) => listeners.set(type, [...(listeners.get(type) ?? []), handler]),
    removeEventListener: (type, handler) => listeners.set(type, (listeners.get(type) ?? []).filter((kept) => kept !== handler)),
    keydown: (event) => { for (const handler of listeners.get("keydown") ?? []) handler({ preventDefault() {}, ...event }); },
  };
  const window = {
    addEventListener() {},
    removeEventListener() {},
  };
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const had = { document: "document" in globalThis, window: "window" in globalThis, navigator: "navigator" in globalThis };
  const previous = { document: globalThis.document, window: globalThis.window, navigator: globalThis.navigator };
  define("document", document);
  define("window", window);
  define("navigator", { language, userAgent: "test" });
  return () => {
    for (const name of ["document", "window", "navigator"]) {
      if (had[name]) define(name, previous[name]);
      else Object.defineProperty(globalThis, name, { value: undefined, configurable: true });
    }
  };
}

const QUESTIONS = [
  { id: "q1", header: "Storage", question: "Where should the cache live?", options: [
    { label: "In memory", description: "Fast, lost on restart" },
    { label: "On disk", description: "Survives restarts" },
    { label: "Nowhere", description: "No cache" },
  ] },
  { id: "q2", header: "Limits", question: "How big may it get?", options: [
    { label: "100 MB", description: "Small" },
    { label: "1 GB", description: "Roomy" },
  ] },
];
const MULTI = { id: "m1", header: "Features", question: "Which features matter?", multiSelect: true, options: [
  { label: "Speed", description: "Fast" },
  { label: "Safety", description: "Careful" },
  { label: "Price", description: "Cheap" },
] };

function mount(t, { questions = QUESTIONS, language = "en-US", waiting = true } = {}) {
  const restore = installDom(language);
  const el = new Element("div");
  // The card's element is the page's, as the shell's `#card` is.
  document.body.append(el);
  const calls = [];
  const handle = planQuestionCard({
    el,
    tool: { toolCallId: "call-1", args: { questions }, status: "running" },
    waiting,
    done: (value) => { calls.push(["done", value]); return true; },
    cancel: () => { calls.push(["cancel"]); return true; },
  });
  t.after(() => { handle.dispose(); restore(); });
  return { el, handle, calls };
}

// Every render redraws the card, so the tests ask for each node as they go.
const rows = (el) => el.querySelectorAll(".choices [data-index]");
/** The focusable rows in order: the option buttons, then the own-answer box. */
const focusables = (el) => el.querySelectorAll("[data-index]");
const input = (el) => el.querySelector(".options textarea");
const nav = (el) => el.querySelectorAll(".pager .nav");
const count = (el) => el.querySelector(".pager .count")?.textContent ?? "";
const buttons = (el) => el.querySelectorAll(".foot .button");
const primary = (el) => el.querySelector(".foot .button.primary");
const type = (el, text) => { const field = input(el); field.value = text; field.oninput(); };
const key = (target, event) => document.keydown({ target, ...event });

/** The declarations of the stylesheet the card installed, for the rule whose selector list has this selector. */
function cssRule(selector) {
  const css = document.head.querySelector("style").textContent;
  for (const [, selectors, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors.split(",").map((part) => part.trim()).includes(selector)) return declarations;
  }
  return null;
}

test("the card is one self-contained module: no imports, erasable TypeScript, nothing old Safari cannot parse", () => {
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /\(\?<[=!]/, "no RegExp lookbehind");
  assert.doesNotMatch(source, /\bstatic\s*\{/);
  assert.doesNotMatch(source, /\?\?=/);
  assert.doesNotMatch(source, /^\s*(export\s+)?(const\s+)?enum\s/m);
  assert.doesNotMatch(source, /^\s*(export\s+)?namespace\s/m);
  assert.doesNotMatch(source, /\.(at|replaceAll)\(/);
  assert.doesNotMatch(source, /Object\.hasOwn/);
  assert.doesNotMatch(source, /structuredClone/);
  assert.equal(typeof planQuestionCard, "function");
  // The server strips the types as Node does, with no transform: a module it refuses never reaches the page.
  const loaded = readWebCardModule({ root: here, entry: join(here, "card.ts") });
  assert.equal(loaded.ok, true, loaded.error);
  assert.doesNotMatch(loaded.code, /type Card = \{/);
  assert.match(loaded.code, /export default function planQuestionCard/);
});

test("one question: a pill and the question, borderless rows with label and description on one line, the own-answer box as the last row, no pager, Submit waiting", (t) => {
  const { el, calls } = mount(t, { questions: [QUESTIONS[0]] });
  assert.equal(el.querySelector(".pill").textContent, "Storage");
  assert.equal(el.querySelector(".question").textContent, "Where should the cache live?");
  assert.equal(el.querySelector(".title").childNodes.length, 2, "the pill and the question sit in one line of text");
  assert.equal(el.querySelectorAll(".tab").length, 0, "no tab row: several questions get a pager");
  assert.equal(el.querySelectorAll(".pager").length, 0, "one question needs no pager");
  assert.equal(el.querySelector(".choices").getAttribute("role"), "listbox");
  const options = rows(el);
  assert.equal(options.length, 3, "one row per preset option");
  assert.equal(focusables(el).length, 3 + 1, "then the own-answer row");
  assert.equal(options[1].tagName, "BUTTON");
  assert.equal(options[1].getAttribute("role"), "option");
  assert.equal(options[1].getAttribute("aria-selected"), "false");
  assert.equal(options[1].querySelector(".num").textContent, "2");
  assert.match(cssRule(".num"), /width:\s*14px/);
  assert.match(cssRule(".num"), /font-family:\s*var\(--font-mono\)/);
  assert.doesNotMatch(cssRule(".num"), /font-weight/);
  // The label and its description are one line of inline text in the same box, not a stacked pair.
  const [label, description] = options[1].querySelector(".text").childNodes;
  assert.equal(label.textContent, "On disk");
  assert.equal(description.textContent, "Survives restarts");
  assert.equal(label.parentNode, description.parentNode);
  assert.doesNotMatch(cssRule(".text"), /display:\s*(flex|grid)/);
  assert.doesNotMatch(cssRule(".description"), /display:\s*block/);
  assert.match(cssRule(".description"), /margin-left:\s*6px/);
  assert.match(cssRule(".description"), /color:\s*var\(--text-muted\)/);
  // Nothing in the card is bold: like the todo panel, it tells its rows apart by colour.
  assert.doesNotMatch(cssRule(".label"), /font-weight/);
  // The rows are borderless: hover and focus tint them, a pick selects them.
  const option = cssRule(".option");
  assert.match(option, /display:\s*flex/);
  assert.match(option, /gap:\s*7px/);
  assert.match(option, /border-radius:\s*6px/);
  assert.match(option, /padding:\s*4px 8px/);
  assert.match(option, /border:\s*none/);
  assert.match(cssRule(".option:focus"), /background:\s*var\(--bg-hover\)/);
  assert.match(cssRule(".option:hover"), /background:\s*var\(--bg-hover\)/);
  // The own answer: the last row, numbered N+1, with a one-line textarea that grows.
  const field = input(el);
  assert.ok(field, "the own-answer box is in the list from the start");
  assert.equal(field.style.height, "21px", "sized on the first frame, measured once it is in the page");
  assert.equal(focusables(el)[3], field);
  assert.equal(field.getAttribute("rows"), "1");
  assert.equal(field.getAttribute("maxlength"), "2000");
  assert.equal(field.placeholder, "Enter your answer...");
  assert.equal(field.getAttribute("aria-label"), "Custom answer");
  assert.equal(field.parentNode.querySelectorAll(".num")[0].textContent, "4");
  assert.equal(field.parentNode.classList.contains("option"), true);
  assert.equal(field.parentNode.classList.contains("filled"), false);
  const box = cssRule(".input");
  assert.match(box, /border:\s*none/);
  assert.match(box, /background:\s*transparent/);
  assert.match(box, /resize:\s*none/);
  assert.match(box, /padding:\s*0/);
  assert.match(box, /font:\s*inherit/);
  assert.doesNotMatch(box, /font-weight/);
  assert.match(box, /max-height:\s*(5lh|90px)/);
  // The footer: the keys on the left, Dismiss and a Submit that waits for an answer on the right.
  assert.equal(el.querySelector(".hint").textContent, "Use Tab / ↑↓ to choose, Enter or Space to confirm");
  assert.ok(el.querySelector(".hint svg"), "the ⓘ is drawn, not typed");
  assert.match(cssRule(".hint"), /color:\s*var\(--text-muted\)/);
  const [dismiss, submit] = buttons(el);
  assert.equal(dismiss.textContent, "Dismiss");
  assert.equal(submit.textContent, "Submit");
  assert.equal(submit.disabled, true);
  const button = cssRule(".button");
  assert.match(button, /height:\s*28px/);
  assert.match(button, /padding:\s*0 10px/);
  assert.match(button, /border-radius:\s*6px/);
  assert.match(cssRule(".button.primary"), /background:\s*var\(--accent\)/);
  assert.match(cssRule(".button.primary"), /color:\s*var\(--accent-contrast\)/);
  assert.match(cssRule(".button:disabled"), /opacity:\s*0?\.5/);
  // The container: the todo panel's box and type scale (12px on an 18px line, a 7px radius, flat),
  // on the app's variables.
  const ask = cssRule(".ask");
  assert.match(ask, /border-radius:\s*7px/);
  assert.match(ask, /background:\s*var\(--bg-panel\)/);
  assert.match(ask, /padding:\s*8px 10px/);
  assert.match(ask, /gap:\s*8px/);
  assert.match(ask, /flex-direction:\s*column/);
  assert.match(ask, /max-height:\s*42rem/);
  assert.doesNotMatch(ask, /box-shadow/);
  // The scale sits on the shell's `#card`, so the states without the box are set in it too.
  const root = cssRule("#card");
  assert.match(root, /font-size:\s*12px/);
  assert.match(root, /line-height:\s*18px/);
  // The page pads its #card 10px at each side (lib/web-card-shell.ts): the ask box takes that room
  // off, so in the dock it sits on the column's edge, beside the todo and plan panels; the states a
  // tool card shows in place, with no box of their own, keep it.
  assert.match(root, /padding-left:\s*0/);
  assert.match(root, /padding-right:\s*0/);
  const inPlace = cssRule("#card > :not(.ask)");
  assert.match(inPlace, /padding-left:\s*10px/);
  assert.match(inPlace, /padding-right:\s*10px/);
  assert.match(cssRule(".pill"), /border-radius:\s*999px/);
  assert.match(cssRule(".pill"), /max-width:\s*160px/);
  assert.match(cssRule(".pill"), /font-size:\s*11px/);
  assert.match(cssRule(".pill"), /vertical-align:\s*middle/);
  assert.match(cssRule(".question"), /line-height:\s*18px/);
  assert.match(cssRule(".body"), /overflow-y:\s*auto/);
  assert.match(cssRule(".choices"), /gap:\s*4px/);
  assert.deepEqual(calls, []);
});

test("single select: a click marks its row selected and lights Submit; Submit sends the labels as Answer[]", (t) => {
  const { el, calls } = mount(t, { questions: [QUESTIONS[0]] });
  rows(el)[1].click();
  assert.equal(rows(el)[1].getAttribute("aria-selected"), "true");
  assert.equal(rows(el)[0].getAttribute("aria-selected"), "false");
  assert.match(cssRule('.option[aria-selected="true"]'), /background:\s*var\(--bg-selected\)/);
  assert.match(cssRule('.option[aria-selected="true"] .num'), /color:\s*var\(--text\)/);
  assert.match(cssRule(".num"), /color:\s*var\(--text-muted\)/);
  assert.equal(primary(el).textContent, "Submit");
  assert.equal(primary(el).disabled, false);
  assert.deepEqual(calls, [], "a pick is not the reply: Submit is");
  // Another pick replaces the first: one option at most.
  rows(el)[2].click();
  assert.equal(rows(el)[1].getAttribute("aria-selected"), "false");
  assert.equal(rows(el)[2].getAttribute("aria-selected"), "true");
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: ["Nowhere"] }]]]);
});

test("the own answer: typing fills the last row and lights Submit; Enter confirms and turns the page, Submit sends the words", (t) => {
  const { el, calls } = mount(t, { questions: [QUESTIONS[0]] });
  const field = input(el);
  field.value = "   ";
  field.oninput();
  assert.equal(field.parentNode.classList.contains("filled"), false, "blank is not an answer");
  assert.equal(primary(el).disabled, true);
  field.focus();
  key(field, { key: "Enter" });
  assert.equal(document.activeElement, field, "Enter on a blank box confirms nothing");
  field.value = "  Keep it in the browser  ";
  field.oninput();
  assert.equal(field.parentNode.classList.contains("filled"), true);
  assert.match(cssRule(".option.filled"), /background:\s*var\(--bg-selected\)/);
  assert.match(cssRule(".option.filled .num"), /color:\s*var\(--text\)/);
  assert.equal(field.style.height, "21px", "the box is as tall as its text");
  assert.equal(primary(el).disabled, false);
  assert.deepEqual(calls, []);
  key(field, { key: "Enter", shiftKey: true });
  assert.equal(document.activeElement, field, "Shift+Enter is a new line, not a confirm");
  key(field, { key: "Enter" });
  assert.deepEqual(calls, [], "the last question has no page to turn to: Enter confirms and reaches for Submit, which alone sends");
  assert.equal(document.activeElement, primary(el));
  assert.equal(input(el).value, "  Keep it in the browser  ", "the draft stays in its box");
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: [], other: "Keep it in the browser" }]]]);
});

test("a single-select question takes the person's words instead of a preset, never both", (t) => {
  const { el, calls } = mount(t, { questions: [QUESTIONS[0]] });
  rows(el)[0].click();
  assert.equal(rows(el)[0].getAttribute("aria-selected"), "true");
  type(el, "In the browser");
  assert.equal(rows(el)[0].getAttribute("aria-selected"), "false", "the preset gives way");
  assert.equal(primary(el).disabled, false);
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: [], other: "In the browser" }]]]);
});

test("two questions: a pager, Continue once the current question is answered, Submit only once all are", (t) => {
  const { el, calls } = mount(t);
  assert.deepEqual(nav(el).map((button) => button.textContent), ["‹", "›"]);
  assert.equal(nav(el)[0].getAttribute("aria-label"), "Previous");
  assert.equal(nav(el)[1].getAttribute("aria-label"), "Next");
  assert.equal(count(el), "1 / 2");
  assert.equal(nav(el)[0].disabled, true, "no question before the first");
  assert.equal(nav(el)[1].disabled, false);
  assert.match(cssRule(".count"), /min-width:\s*32px/);
  assert.match(cssRule(".count"), /font-family:\s*var\(--font-mono\)/);
  assert.match(cssRule(".count"), /tabular-nums/);
  assert.match(cssRule(".count"), /color:\s*var\(--text-dim\)/);
  assert.match(cssRule(".nav"), /border:\s*none/);
  assert.equal(primary(el).textContent, "Continue");
  assert.equal(primary(el).disabled, true, "the first question is not answered");
  assert.deepEqual(calls, []);

  rows(el)[1].click();
  assert.equal(count(el), "1 / 2", "a click picks the row; Continue turns the page");
  assert.equal(primary(el).disabled, false);
  primary(el).click();
  assert.equal(count(el), "2 / 2");
  assert.equal(el.querySelector(".pill").textContent, "Limits");
  assert.equal(rows(el).length, 2);
  assert.equal(focusables(el).length, 2 + 1, "its own-answer box is the last row");
  assert.equal(nav(el)[0].disabled, false);
  assert.equal(nav(el)[1].disabled, true, "no question after the last");
  assert.equal(primary(el).textContent, "Submit");
  assert.equal(primary(el).disabled, true, "the second question is not answered");

  // Back with ‹: the first answer is kept, and Continue returns.
  nav(el)[0].click();
  assert.equal(count(el), "1 / 2");
  assert.equal(rows(el)[1].getAttribute("aria-selected"), "true");
  assert.equal(primary(el).textContent, "Continue");
  assert.equal(primary(el).disabled, false);
  primary(el).click();
  assert.equal(count(el), "2 / 2");
  rows(el)[0].click();
  assert.equal(primary(el).disabled, false, "every question has an answer");
  assert.deepEqual(calls, [], "nothing is sent before Submit");
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: ["On disk"] }, { selected: ["100 MB"] }]]]);
});

test("Enter in the own-answer box confirms the question and turns to the next; an input method's Enter only closes its composition", (t) => {
  const { el, calls } = mount(t);
  type(el, "In the browser");
  assert.equal(primary(el).disabled, false);
  key(input(el), { key: "Enter", isComposing: true });
  assert.equal(count(el), "1 / 2", "not while composing");
  key(input(el), { key: "Enter", keyCode: 229 });
  assert.equal(count(el), "1 / 2", "Safari's composing Enter");
  key(input(el), { key: "Enter" });
  assert.equal(count(el), "2 / 2");
  assert.equal(el.querySelector(".pill").textContent, "Limits");
  assert.equal(primary(el).textContent, "Submit");
  assert.equal(primary(el).disabled, true, "the second question is still open");
  // Back with ‹: the draft is kept in the box.
  nav(el)[0].click();
  assert.equal(input(el).value, "In the browser");
  assert.equal(input(el).parentNode.classList.contains("filled"), true);
  assert.deepEqual(calls, []);
});

test("a multi-select question: checkbox rows that a click, Space or Enter toggle; Submit sends the labels in their options' order", (t) => {
  const { el, calls } = mount(t, { questions: [MULTI] });
  assert.equal(el.querySelector(".choices").getAttribute("role"), "group");
  const options = rows(el);
  assert.deepEqual(options.map((row) => row.getAttribute("role")), ["checkbox", "checkbox", "checkbox"]);
  assert.equal(options[0].querySelector(".num"), null, "the number gives way to a checkbox");
  assert.equal(options[0].querySelector(".mark").textContent, "");
  assert.match(cssRule(".mark"), /width:\s*14px/);
  assert.match(cssRule(".mark"), /height:\s*14px/);
  assert.match(cssRule(".mark"), /border-radius:\s*4px/);
  assert.match(cssRule(".mark"), /border:\s*1px solid var\(--border\)/);
  assert.match(cssRule('.option[aria-checked="true"] .mark'), /background:\s*var\(--accent\)/);
  assert.match(cssRule('.option[aria-checked="true"] .mark'), /border-color:\s*var\(--accent\)/);
  assert.match(cssRule('.option[aria-checked="true"] .mark'), /color:\s*var\(--accent-contrast\)/);
  assert.equal(primary(el).textContent, "Submit");
  assert.equal(primary(el).disabled, true);

  rows(el)[2].click();
  assert.equal(rows(el)[2].getAttribute("aria-checked"), "true");
  assert.equal(rows(el)[2].querySelector(".mark").textContent, "✓");
  assert.equal(count(el), "", "one question, no pager: a toggle never turns a page");
  assert.equal(primary(el).disabled, false);
  rows(el)[0].keydown({ key: "Enter" });
  assert.equal(rows(el)[0].getAttribute("aria-checked"), "true", "Enter toggles too");
  rows(el)[1].click();
  assert.equal(rows(el)[1].getAttribute("aria-checked"), "true");
  rows(el)[1].click();
  assert.equal(rows(el)[1].getAttribute("aria-checked"), "false", "and back");
  assert.equal(rows(el)[1].querySelector(".mark").textContent, "");
  assert.equal(document.activeElement, rows(el)[1], "focus stays on the toggled row");
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: ["Speed", "Price"] }]]], "in the options' order, whatever the clicking order");
});

test("a multi-select question takes picks and the person's words together", (t) => {
  const { el, calls } = mount(t, { questions: [MULTI] });
  rows(el)[1].click();
  type(el, "Also offline mode");
  assert.equal(rows(el)[1].getAttribute("aria-checked"), "true", "the pick stays: several may be chosen");
  assert.equal(input(el).parentNode.classList.contains("filled"), true);
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: ["Safety"], other: "Also offline mode" }]]]);
});

test("Dismiss cancels and never answers", (t) => {
  const { el, calls } = mount(t);
  rows(el)[1].click();
  buttons(el)[0].click();
  assert.deepEqual(calls, [["cancel"]]);
  assert.equal(buttons(el)[0].textContent, "Dismiss");
  assert.match(cssRule(".button"), /background:\s*transparent/);
  assert.match(cssRule(".button"), /color:\s*var\(--text\)/);
});

test("keys: ↑↓ walk the rows and the own-answer box, Enter on a row picks and turns the page, Esc goes back a question or dismisses, digits pick", (t) => {
  const { el, calls } = mount(t);
  assert.equal(document.activeElement, focusables(el)[0], "the first row is focused when the card appears");
  key(document.activeElement, { key: "ArrowDown" });
  assert.equal(document.activeElement, focusables(el)[1]);
  key(document.activeElement, { key: "ArrowDown" });
  assert.equal(document.activeElement, focusables(el)[2]);
  key(document.activeElement, { key: "ArrowDown" });
  assert.equal(document.activeElement, input(el), "the own-answer box is the last row");
  key(document.activeElement, { key: "ArrowDown" });
  assert.equal(document.activeElement, input(el), "inside it, the arrows are the textarea's own");
  key(document.body, { key: "ArrowDown" });
  assert.equal(document.activeElement, focusables(el)[0], "from anywhere else, the first row");
  key(document.activeElement, { key: "ArrowUp" });
  assert.equal(document.activeElement, input(el), "↑ from the first row wraps to the last");
  key(document.body, { key: "ArrowUp" });
  assert.equal(document.activeElement, focusables(el)[2], "and on up the row before it");

  // Enter picks the focused row and turns to the next question.
  rows(el)[2].keydown({ key: "Enter" });
  assert.equal(count(el), "2 / 2");
  assert.equal(primary(el).textContent, "Submit");
  // Esc on a later question is the one before, its answer kept.
  key(document.body, { key: "Escape" });
  assert.equal(count(el), "1 / 2");
  assert.equal(rows(el)[2].getAttribute("aria-selected"), "true");
  assert.deepEqual(calls, []);
  // Digits: 1–N pick a row (and turn the page), N+1 goes to the own-answer box.
  key(document.body, { key: "1" });
  assert.equal(count(el), "2 / 2");
  nav(el)[0].click();
  assert.equal(rows(el)[0].getAttribute("aria-selected"), "true", "the digit replaced the earlier pick");
  key(document.body, { key: "4" });
  assert.equal(document.activeElement, input(el));
  // Esc in the own-answer box leaves it for the row above, then the footer; the draft stays.
  type(el, "Somewhere else");
  key(input(el), { key: "Escape" });
  assert.equal(document.activeElement, focusables(el)[2]);
  assert.equal(input(el).value, "Somewhere else");
  // Esc on the first question dismisses.
  key(document.body, { key: "Escape" });
  assert.deepEqual(calls, [["cancel"]]);
});

test("Esc in an own-answer box with no row above goes to the footer", (t) => {
  const { el, calls } = mount(t, { questions: [{ id: "x", header: "Anything", question: "Say something.", options: [] }] });
  assert.equal(document.activeElement, input(el), "the box is the only row");
  key(input(el), { key: "Escape" });
  assert.equal(document.activeElement, buttons(el)[0]);
  assert.deepEqual(calls, []);
});

test("done: a read-only summary in either tool's answer shape, a dismissal, an error as its text", (t) => {
  const { el, handle, calls } = mount(t);
  // The same call keeps its questions; only the result changes.
  const tool = (status, details, content) => ({ toolCallId: "call-1", args: { questions: QUESTIONS }, status, result: { details, content } });
  const settled = { el, waiting: false, done: () => true, cancel: () => true };

  handle.update({ ...settled, tool: tool("done", { questions: QUESTIONS, answers: [{ selected: ["On disk"] }, { selected: ["100 MB"], other: "soft limit" }] }) });
  const summary = el.querySelector(".summary");
  assert.ok(summary, "answered: a summary");
  assert.equal(summary.querySelector("summary").textContent, "✓Storage: On disk · Limits: 100 MB, “soft limit”");
  assert.deepEqual(summary.querySelectorAll("dt").map((dt) => dt.textContent), QUESTIONS.map((question) => question.question));
  assert.deepEqual(summary.querySelectorAll("dd").map((dd) => dd.textContent), ["On disk", "100 MB, “soft limit”"]);
  assert.equal(focusables(el).length, 0, "nothing left to answer");
  assert.equal(el.querySelectorAll("button").length, 0);
  // Back in the transcript the card has no box of its own; its marks are the todo panel's monospaced
  // ones, and its text is not bold.
  assert.match(cssRule(".summary summary .state"), /font-family:\s*var\(--font-mono\)/);
  assert.doesNotMatch(cssRule(".summary summary .state"), /font-weight/);
  assert.doesNotMatch(cssRule(".declined .state"), /font-weight/);
  assert.match(cssRule(".summary summary b"), /font-weight:\s*400/);
  assert.doesNotMatch(cssRule(".pending dt"), /font-weight/);

  // plan_mode_question settles with pi-plan-mode's answerFor instead.
  handle.update({ ...settled, tool: tool("done", { cancelled: false, questions: QUESTIONS, answers: [
    { id: "q1", answer: "On disk", wasCustom: false, optionIndex: 2 },
    { id: "q2", answer: "Up to the disk", wasCustom: true },
  ] }) });
  assert.equal(el.querySelector(".summary summary").textContent, "✓Storage: On disk · Limits: Up to the disk");

  handle.update({ ...settled, tool: tool("done", { questions: QUESTIONS, answers: null }) });
  assert.equal(el.querySelector(".declined").textContent, "✕Declined");
  handle.update({ ...settled, tool: tool("done", { cancelled: true, reason: "cancelled", questions: QUESTIONS }) });
  assert.equal(el.querySelector(".declined").textContent, "✕Declined");
  handle.update({ ...settled, tool: tool("done", { cancelled: true, reason: "plan_mode_inactive", questions: QUESTIONS }) });
  assert.equal(el.querySelector(".declined").textContent, "✕Plan mode was not on.");
  handle.update({ ...settled, tool: tool("error", undefined, [{ type: "text", text: "ask_user failed" }]) });
  assert.equal(el.querySelector(".muted").textContent, "ask_user failed");
  handle.update({ ...settled, tool: tool("error", undefined, undefined) });
  assert.equal(el.querySelector(".muted").textContent, "The questions could not be asked.");
  assert.deepEqual(calls, [], "a settled card sends nothing");
});

test("not waiting on this card: what is asked, read-only", (t) => {
  const { el, calls } = mount(t, { waiting: false });
  const list = el.querySelector("dl.pending");
  assert.ok(list);
  assert.deepEqual(list.querySelectorAll("dt").map((dt) => dt.textContent), QUESTIONS.map((question) => question.question));
  assert.equal(list.querySelectorAll("dd")[1].textContent, "100 MB · 1 GB");
  assert.equal(el.querySelectorAll("button").length, 0);
  assert.equal(el.querySelectorAll("textarea").length, 0);
  assert.deepEqual(calls, []);
});

test("the wording follows the browser's language: Chinese", (t) => {
  const { el } = mount(t, { language: "zh-Hans-CN" });
  assert.equal(el.querySelector(".pill").textContent, "Storage");
  assert.equal(input(el).placeholder, "输入你的回答...");
  assert.equal(input(el).getAttribute("aria-label"), "自定义回答");
  assert.equal(el.querySelector(".hint").textContent, "使用 Tab / 上下键选择，回车或空格选中");
  assert.deepEqual(buttons(el).map((button) => button.textContent), ["忽略", "继续"]);
  assert.equal(nav(el)[0].getAttribute("aria-label"), "上一题");
  assert.equal(nav(el)[1].getAttribute("aria-label"), "下一题");
  nav(el)[1].click();
  assert.equal(buttons(el)[1].textContent, "提交");
});

test("one question is the last one: its wording is the last question's", (t) => {
  const zh = mount(t, { questions: [QUESTIONS[0]], language: "zh-Hant" });
  assert.deepEqual(buttons(zh.el).map((button) => button.textContent), ["忽略", "提交"]);
});

test("the wording follows the browser's language: English", (t) => {
  const { el } = mount(t, { questions: [MULTI], language: "en-GB" });
  assert.deepEqual(buttons(el).map((button) => button.textContent), ["Dismiss", "Submit"]);
  assert.equal(input(el).placeholder, "Enter your answer...");
  assert.equal(input(el).getAttribute("aria-label"), "Custom answer");
  assert.equal(el.querySelector(".hint").textContent, "Use Tab / ↑↓ to choose, Enter or Space to confirm");
  assert.equal(rows(el)[0].getAttribute("role"), "checkbox");
});

// args.questions missing or not a list never throws: the model's call is schema-checked, but a
// card must not be the thing that breaks on a bad one. One test per shape (each mounts its own DOM).
for (const [label, questions] of [["null", null], ["a string", "not an array"], ["a number", 42], ["an object", { questions: [] }]]) {
  test(`no questions in the tool call (${label}): the card says so and answers nothing`, (t) => {
    const { el, calls } = mount(t, { questions });
    assert.equal(el.textContent, "No questions.");
    assert.equal(el.querySelectorAll("button").length, 0);
    assert.deepEqual(calls, [], "neither done nor cancel is called");
    key(document.body, { key: "Escape" });
    assert.deepEqual(calls, [], "nothing to dismiss either");
  });
}

test("a list with malformed entries keeps the well-formed ones and degrades the rest; nothing throws", (t) => {
  // A null and a string entry are dropped; an entry without options still offers its own-answer row.
  const { el, calls } = mount(t, { questions: [null, { id: "x" }, "text", QUESTIONS[0]] });
  assert.equal(count(el), "1 / 2", "two questions keep their pager: the null and the string are gone");
  assert.equal(rows(el).length, 0);
  assert.equal(focusables(el).length, 1, "the entry without options offers its own-answer box only");
  assert.equal(document.activeElement, input(el), "which is focused");
  assert.equal(primary(el).textContent, "Continue");
  assert.equal(primary(el).disabled, true);
  type(el, "Anything");
  assert.equal(primary(el).disabled, false);
  primary(el).click();
  assert.equal(count(el), "2 / 2");
  assert.equal(rows(el).length, 3);
  rows(el)[0].click();
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: [], other: "Anything" }, { selected: ["In memory"] }]]]);
});

test("malformed options, descriptions and multiSelect degrade without throwing", (t) => {
  const { el, calls } = mount(t, { questions: [
    { id: "a", header: "A", question: "Options not a list?", options: "nope" },
    { id: "b", header: "B", question: "Some options malformed?", options: [null, { label: "Only" }, { label: 3 }, { label: "Undescribed", description: 7 }, "text"], multiSelect: "yes" },
    { header: "  ", question: 42, options: [{ label: "No id, no header, no question" }] },
  ] });
  assert.equal(nav(el)[0].disabled, true);
  assert.equal(focusables(el).length, 1, "not a list: no rows, only the own-answer box");
  type(el, "Free text");
  primary(el).click();
  assert.equal(count(el), "2 / 3");
  assert.equal(rows(el).length, 2, "the options without a string label are dropped");
  assert.equal(rows(el)[1].querySelector(".description"), null, "a description that is not a string is not shown");
  assert.equal(rows(el)[0].getAttribute("role"), "option", "a multiSelect that is not true is not one");
  assert.equal(rows(el)[0].querySelector(".num").textContent, "1");
  assert.equal(rows(el)[1].querySelector(".num").textContent, "2");
  key(document.body, { key: "2" });
  primary(el).click();
  assert.equal(count(el), "3 / 3");
  assert.equal(el.querySelector(".pill").textContent, "Q3", "a blank header reads as the question's number");
  assert.equal(el.querySelector(".question").textContent, "", "a question that is not a string reads as empty");
  assert.equal(primary(el).textContent, "Submit");
  assert.equal(primary(el).disabled, true);
  rows(el)[0].click();
  primary(el).click();
  assert.deepEqual(calls, [["done", [{ selected: [], other: "Free text" }, { selected: ["Undescribed"] }, { selected: ["No id, no header, no question"] }]]]);
});

test("a new call in the same card starts over", (t) => {
  const { el, handle, calls } = mount(t);
  rows(el)[1].click();
  handle.update({
    el,
    tool: { toolCallId: "call-2", args: { questions: [MULTI] }, status: "running" },
    waiting: true,
    done: (value) => { calls.push(["done", value]); return true; },
    cancel: () => { calls.push(["cancel"]); return true; },
  });
  assert.equal(el.querySelector(".pill").textContent, "Features");
  assert.equal(el.querySelectorAll(".pager").length, 0);
  assert.equal(focusables(el)[0].getAttribute("aria-checked"), "false");
  assert.equal(primary(el).textContent, "Submit");
  assert.equal(primary(el).disabled, true);
  assert.equal(document.activeElement, focusables(el)[0]);
  assert.deepEqual(calls, []);
});
