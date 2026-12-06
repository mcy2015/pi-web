import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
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
const { countToolCalls, previewText } = await jiti.import("./ChatMinimap.tsx");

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
