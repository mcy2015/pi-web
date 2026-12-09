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
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    return { contains: (name) => names().includes(name), add: (name) => { if (!names().includes(name)) this.className = `${this.className} ${name}`.trim(); } };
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
  click() { this.onclick?.({ target: this, key: "Enter", preventDefault() {} }); }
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

function mount(t, { questions = QUESTIONS, language = "en-US", waiting = true } = {}) {
  const restore = installDom(language);
  const el = new Element("div");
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

const options = (el) => el.querySelectorAll(".options [data-index]");
const pick = (el, index) => el.querySelector(`.options [data-index="${index}"]`).click();

test("the card is one self-contained module: no imports, erasable TypeScript, nothing old Safari cannot parse", () => {
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /\(\?<[=!]/, "no RegExp lookbehind");
  assert.doesNotMatch(source, /\bstatic\s*\{/);
  assert.doesNotMatch(source, /\?\?=/);
  assert.doesNotMatch(source, /^\s*(export\s+)?(const\s+)?enum\s/m);
  assert.doesNotMatch(source, /^\s*(export\s+)?namespace\s/m);
  assert.equal(typeof planQuestionCard, "function");
  // The server strips the types as Node does, with no transform: a module it refuses never reaches the page.
  const loaded = readWebCardModule({ root: here, entry: join(here, "card.ts") });
  assert.equal(loaded.ok, true, loaded.error);
  assert.doesNotMatch(loaded.code, /type Card = \{/);
  assert.match(loaded.code, /export default function planQuestionCard/);
});

test("one question at a time: a pick answers it and moves to the next; the last pick sends every answer", (t) => {
  const { el, calls } = mount(t);
  assert.deepEqual(el.querySelectorAll(".tab").map((tab) => tab.textContent), ["Storage", "Limits"]);
  assert.equal(el.querySelector(".header").textContent, "Storage");
  assert.equal(el.querySelector(".question").textContent, "Where should the cache live?");
  // Each preset option is a button with its label and its description, then "Other".
  const buttons = options(el);
  assert.equal(buttons.length, 3 + 1);
  assert.deepEqual(buttons[1].childNodes.map((node) => node.textContent), ["On disk", "Survives restarts"]);
  assert.equal(buttons[3].textContent, "Other…");
  assert.equal(el.querySelectorAll(".editor textarea").length, 0, "the editor stays closed until asked for");
  assert.deepEqual(calls, []);

  pick(el, 1);
  assert.deepEqual(calls, [], "two questions were asked: one answer is not the whole reply");
  assert.equal(el.querySelector(".header").textContent, "Limits");
  assert.equal(options(el).length, 2 + 1);
  assert.equal(el.querySelectorAll(".tab")[0].querySelector(".tick").textContent, "✓");

  pick(el, 0);
  assert.deepEqual(calls, [["done", [{ questionId: "q1", optionIndex: 1 }, { questionId: "q2", optionIndex: 0 }]]]);
});

test("Other opens an editor whose Send stays disabled until the draft says something", (t) => {
  const { el, calls } = mount(t, { questions: [QUESTIONS[0]] });
  assert.equal(el.querySelectorAll(".tab").length, 0, "one question needs no tabs");
  pick(el, 3);
  const input = el.querySelector(".editor textarea");
  assert.ok(input, "the editor opened");
  const send = el.querySelector(".editor .button.primary");
  assert.equal(send.textContent, "Send");
  assert.equal(send.disabled, true);

  input.value = "   ";
  input.oninput();
  assert.equal(send.disabled, true, "blank is not an answer");

  input.value = "  Keep it in the browser  ";
  input.oninput();
  assert.equal(send.disabled, false);
  send.click();
  assert.deepEqual(calls, [["done", [{ questionId: "q1", text: "Keep it in the browser" }]]]);
});

test("Escape leaves the editor first and cancels second; a cancel is never an answer", (t) => {
  const { el, calls } = mount(t);
  pick(el, 3);
  assert.ok(el.querySelector(".editor textarea"));
  document.keydown({ key: "Escape", target: el.querySelector(".editor textarea") });
  assert.ok(el.querySelector(".options"), "back to the options, the draft kept");
  assert.deepEqual(calls, []);

  document.keydown({ key: "Escape", target: document.body });
  assert.deepEqual(calls, [["cancel"]]);
});

test("keys pick: a digit chooses, arrows move between options and questions", (t) => {
  const { el, calls } = mount(t);
  document.keydown({ key: "ArrowRight", target: document.body });
  assert.equal(el.querySelector(".header").textContent, "Limits", "→ is the next question");
  document.keydown({ key: "ArrowLeft", target: document.body });
  assert.equal(el.querySelector(".header").textContent, "Storage", "← wraps to the one before");
  assert.equal(document.activeElement, options(el)[0], "a redraw focuses the first option");
  document.keydown({ key: "ArrowDown", target: document.activeElement });
  assert.equal(document.activeElement, options(el)[1]);
  document.keydown({ key: "ArrowUp", target: document.activeElement });
  assert.equal(document.activeElement, options(el)[0]);

  document.keydown({ key: "3", target: document.body });
  assert.equal(el.querySelector(".header").textContent, "Limits");
  document.keydown({ key: "2", target: document.body });
  assert.deepEqual(calls, [["done", [{ questionId: "q1", optionIndex: 2 }, { questionId: "q2", optionIndex: 1 }]]]);
});

test("done: the answers as a read-only summary, a cancellation as its reason, an error as its text", (t) => {
  const { el, handle, calls } = mount(t);
  // The same call keeps its questions; only the result changes.
  const tool = (status, details, content) => ({ toolCallId: "call-1", args: { questions: QUESTIONS }, status, result: { details, content } });

  handle.update({ el, tool: tool("done", { cancelled: false, questions: QUESTIONS, answers: [
    { questionId: "q1", answer: "On disk", wasCustom: false, optionIndex: 2 },
    { questionId: "q2", answer: "Up to the disk", wasCustom: true },
  ] }), waiting: false, done: () => true, cancel: () => true });
  const summary = el.querySelector(".summary");
  assert.ok(summary, "answered: a summary");
  assert.equal(summary.querySelector("summary").textContent, "✓Storage: On disk · Limits: Up to the disk");
  assert.deepEqual(summary.querySelectorAll("dt").map((dt) => dt.textContent), QUESTIONS.map((question) => question.question));
  assert.equal(options(el).length, 0, "nothing left to click");

  handle.update({ el, tool: tool("done", { cancelled: true, reason: "cancelled", questions: QUESTIONS }), waiting: false, done: () => true, cancel: () => true });
  assert.equal(el.querySelector(".declined").textContent, "✕Declined");

  handle.update({ el, tool: tool("done", { cancelled: true, reason: "plan_mode_inactive", questions: QUESTIONS }), waiting: false, done: () => true, cancel: () => true });
  assert.equal(el.querySelector(".declined").textContent, "✕Plan mode was not on.");

  handle.update({ el, tool: tool("error", undefined, [{ type: "text", text: "plan_mode_question failed" }]), waiting: false, done: () => true, cancel: () => true });
  assert.equal(el.querySelector(".muted").textContent, "plan_mode_question failed");
  assert.deepEqual(calls, [], "a settled card sends nothing");
});

test("not waiting on this card: what is asked, read-only", (t) => {
  const { el, calls } = mount(t, { waiting: false });
  const list = el.querySelector("dl.pending");
  assert.ok(list);
  assert.deepEqual(list.querySelectorAll("dt").map((dt) => dt.textContent), QUESTIONS.map((question) => question.question));
  assert.equal(list.querySelectorAll("dd")[1].textContent, "100 MB · 1 GB");
  assert.equal(el.querySelectorAll("button").length, 0);
  assert.deepEqual(calls, []);
});

test("the wording follows the browser's language", (t) => {
  const { el } = mount(t, { questions: [QUESTIONS[0]], language: "zh-Hans-CN" });
  assert.equal(options(el)[3].textContent, "其他…");
  pick(el, 3);
  assert.equal(el.querySelector(".editor .button.primary").textContent, "发送");
  assert.equal(el.querySelector(".bar .hint").textContent, "Ctrl+↵ 发送 · Esc 返回", "the test's browser is not a Mac");
});

// args.questions missing or not a list never throws: the model's call is schema-checked, but a
// card must not be the thing that breaks on a bad one. One test per shape (each mounts its own DOM).
for (const [label, questions] of [["null", null], ["a string", "not an array"], ["a number", 42], ["an object", { questions: [] }]]) {
  test(`no questions in the tool call (${label}): the card says so and answers nothing`, (t) => {
    const { el, calls } = mount(t, { questions });
    assert.equal(el.textContent, "No questions.");
    assert.equal(el.querySelectorAll("button").length, 0);
    assert.deepEqual(calls, [], "neither done nor cancel is called");
  });
}

test("a list with malformed entries keeps the well-formed ones and degrades the rest; nothing throws", (t) => {
  // A null entry is dropped; an entry without options still offers its Other row.
  const { el, calls } = mount(t, { questions: [null, { id: "x" }, QUESTIONS[0]] });
  assert.equal(el.querySelectorAll(".tab").length, 2, "two questions keep their tabs: the null entry is gone");
  assert.equal(options(el).length, 1, "the entry without options offers its Other row only");
  assert.deepEqual(calls, []);
});
