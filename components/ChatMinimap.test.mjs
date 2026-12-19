import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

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
const { AssistantOutline, countToolCalls, previewText, measureTurns, turnsAbove } = await jiti.import("./ChatMinimap.tsx");

test("the card shows a reply's text without its markdown", () => {
  const markdown = String.raw`## Done

- **bold** and *italic*, __also bold__, ~~gone~~, ` + "`code_here`" + String.raw` and snake_case_name
- [a link](https://example.invalid) and ![an image](https://example.invalid/a.png)
- [x] a finished task

> quoted

` + "```js" + String.raw`
console.log('kept');
` + "```" + String.raw`

---

| Kind | Text |
| --- | --- |
| a | b |`;

  assert.equal(previewText(markdown), [
    "Done",
    "bold and italic, also bold, gone, code_here and snake_case_name",
    "a link and an image",
    "a finished task",
    "quoted",
    "console.log('kept');",
    "| Kind | Text |",
    "| --- | --- |",
    "| a | b |",
  ].join("\n"));
});

test("code keeps its marks: fenced lines that look like markdown, inline code with asterisks, and < that is not a tag", () => {
  const markdown = [
    "```sh",
    "# install deps",
    "* not a list",
    "> not a quote",
    "```",
    "",
    "Use `*args, **kwargs` and `__init__`; if x<5 and y>3 then <b>bold</b>",
    "",
    "```",
  ].join("\n");

  assert.equal(previewText(markdown), [
    "# install deps",
    "* not a list",
    "> not a quote",
    "Use *args, **kwargs and __init__; if x<5 and y>3 then bold",
  ].join("\n"));
});

test("the card's text keeps underscores inside words and math, and empty stays empty", () => {
  assert.equal(previewText("$f_{k,t+1}$ and `a_b`"), "$f_{k,t+1}$ and a_b");
  assert.equal(previewText("already plain"), "already plain");
  assert.equal(previewText(""), "");
});

test("counts tool calls per assistant reply, including replies that also answer", () => {
  // A reply can both answer and call tools, so counting text-less messages
  // would undercount this turn.
  assert.equal(countToolCalls({
    role: "assistant",
    content: [
      { type: "text", text: "Let me check that file." },
      { type: "toolCall", toolCallId: "1", toolName: "read", input: {} },
      { type: "toolCall", toolCallId: "2", toolName: "grep", input: {} },
    ],
  }), 2);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "toolCall", toolCallId: "3", toolName: "bash", input: {} }],
  }), 1);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "text", text: "Done." }],
  }), 0);
});

test("counts no tool calls for non-assistant or string-content messages", () => {
  assert.equal(countToolCalls({ role: "user", content: "run the tests" }), 0);
  assert.equal(countToolCalls({ role: "assistant", content: "plain string" }), 0);
  assert.equal(countToolCalls({ role: "assistant" }), 0);
});

// The rail's ticks: measureTurns() reads the turns off the messages on show.
const asks = (text) => ({ role: "user", content: text });
const calls = (toolCallId) => ({ type: "toolCall", toolCallId, toolName: "bash", input: {} });
/** A reply whose answer is `text`; the calls before it are its process. */
const says = (text, ...callsBefore) => ({ role: "assistant", content: [...callsBefore, { type: "text", text }], stopReason: "stop" });
const result = (toolCallId) => ({ role: "toolResult", toolCallId, toolName: "bash", content: [] });
/** A shown message at a top in the viewport; ChatWindow's refs are in the messages' order. */
const shown = (top) => ({ getBoundingClientRect: () => ({ top }) });
const notShown = null;

test("a page that opens on a turn's anchor makes one turn per anchor, each where its anchor shows", () => {
  const turns = measureTurns({
    messages: [asks("first"), says("answer 1"), asks("second"), says("answer 2")],
    turnAnchors: [true, false, true, false],
    turnsBefore: 5,
    elements: [shown(140), shown(40), shown(540), shown(440)],
    containerTop: 100,
    scrollTop: 1000,
  });
  assert.equal(turns.length, 2);
  assert.deepEqual(turns.map((turn) => turn.userMessage.content), ["first", "second"]);
  // The anchor's top, less the list's top, plus the list's scroll.
  assert.deepEqual(turns.map((turn) => turn.scrollTop), [1040, 1440]);
  assert.deepEqual(turns.map((turn) => turn.assistantPreviews.map((preview) => preview.text)), [["answer 1"], ["answer 2"]]);
});

test("a page that opens inside a turn gets a leading turn for it, with no prompt to show", () => {
  // A long agent run filled the page: 109 replies and tool results, no anchor among them, and
  // the rail drew no tick for the turn the chat was showing (session 01a2599b).
  const turns = measureTurns({
    messages: [says("step one", calls("1"), calls("2")), result("1"), result("2"), says("step two", calls("3")), asks("second"), says("answer")],
    turnAnchors: [false, false, false, false, true, false],
    turnsBefore: 2,
    elements: [shown(210), shown(310), shown(510), shown(410)],
    containerTop: 200,
    scrollTop: 5000,
  });
  assert.equal(turns.length, 2);
  const [leading, second] = turns;
  assert.equal(leading.userMessage, null);
  // Where its first shown reply is, as a turn a hidden message opened does.
  assert.equal(leading.scrollTop, 5010);
  assert.equal(leading.toolCount, 3);
  assert.deepEqual(leading.assistantPreviews.map((preview) => preview.text), ["step one", "step two"]);
  assert.equal(second.userMessage.content, "second");
  assert.equal(second.scrollTop, 5310);
  assert.deepEqual(second.assistantPreviews.map((preview) => preview.text), ["answer"]);
});

test("with the whole branch on show, the replies before the first anchor are no turn", () => {
  const turns = measureTurns({
    messages: [says("step one"), says("step two"), asks("second"), says("answer")],
    turnAnchors: [false, false, true, false],
    turnsBefore: 0,
    elements: [shown(210), shown(310), shown(510), shown(410)],
    containerTop: 200,
    scrollTop: 5000,
  });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].userMessage.content, "second");
});

test("a leading turn whose first reply is not rendered opens where its first rendered reply is", () => {
  const rendered = shown(50);
  const turns = measureTurns({
    messages: [says("scrolled out"), says("rendered"), asks("second"), says("answer")],
    turnAnchors: [false, false, true, false],
    turnsBefore: 1,
    elements: [notShown, rendered, shown(150), shown(250)],
    containerTop: 0,
    scrollTop: 0,
  });
  assert.equal(turns.length, 2);
  assert.equal(turns[0].scrollTop, 50);
  assert.equal(turns[0].assistantPreviews[0].element, null);
  assert.equal(turns[0].assistantPreviews[1].element, rendered);
});

test("a turn a hidden message opened still starts where its first reply shows", () => {
  const turns = measureTurns({
    messages: [{ role: "custom", customType: "timer", display: false }, says("done"), asks("second"), says("answer")],
    turnAnchors: [true, false, true, false],
    turnsBefore: 0,
    elements: [shown(10), shown(90), shown(190)],
    containerTop: 0,
    scrollTop: 0,
  });
  assert.equal(turns.length, 2);
  assert.equal(turns[0].userMessage.customType, "timer");
  assert.equal(turns[0].scrollTop, 10);
  assert.equal(turns[1].scrollTop, 90);
});

test("the first tick's card counts the turns above it, and a turn from the page above is not one of them", () => {
  assert.equal(turnsAbove(undefined, 3), 3, "no tick: the page's own count");
  assert.equal(turnsAbove({ userMessage: asks("first") }, 3), 3, "a turn the page opens: the turns above the page");
  assert.equal(turnsAbove({ userMessage: null }, 3), 2, "the server counts the page-above turn itself");
  assert.equal(turnsAbove({ userMessage: null }, 1), 0);
  assert.equal(turnsAbove({ userMessage: null }, 0), 0, "never below zero");
});

test("the shared outline renders headings and first paragraphs as jump buttons", () => {
  const headings = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: "# Heading",
      onAnswerClick() {},
    }),
  );
  assert.match(headings, /class="heading"/);
  assert.match(headings, /data-preview-heading-index="0"/);
  const paragraph = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: "Paragraph text",
      onAnswerClick() {},
    }),
  );
  assert.match(paragraph, /class="paragraph"/);
});
