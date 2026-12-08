import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  PLAN_QUESTION_TOOL_NAME,
  parsePlanQuestionSelect,
  hasActivePlanQuestionTool,
  createPlanQuestionTracker,
  isPlanQuestionRequest,
} = await jiti.import("./plan-question.ts");

// pi-tui-kit@0.75.0's RPC strings: " — " is U+2014 with a space each side.
const DASH = " \u2014 ";
const running = [{ start: { toolName: PLAN_QUESTION_TOOL_NAME } }];
const idle = [{ start: { toolName: "bash" } }];

// A two-preset question with the Other row, as runRpcQuestionnaire sends it.
const title = "Approach: which storage first?";
const options = [`1. SQLite${DASH}zero deploy`, `2. Postgres${DASH}needs a service`, "3. Other (free-form)"];

test("① a full question parses: header, prompt, presets without the Other row, otherIndex", () => {
  const parsed = parsePlanQuestionSelect(title, options);
  assert.deepEqual(parsed, {
    header: "Approach",
    prompt: "which storage first?",
    options: [
      { label: "SQLite", description: "zero deploy" },
      { label: "Postgres", description: "needs a service" },
    ],
    otherIndex: 2,
  });
});

test("② a question without the Other row keeps every row as a preset", () => {
  const parsed = parsePlanQuestionSelect("H: P", ["1. a", `2. b${DASH}d`]);
  assert.deepEqual(parsed, { header: "H", prompt: "P", options: [{ label: "a" }, { label: "b", description: "d" }] });
  assert.equal(parsed.otherIndex, undefined);
});

test("③ the Other row is found by its text once its number fits the row", () => {
  assert.equal(parsePlanQuestionSelect("H: P", ["1. a", "2. b", "3. c", "4. Other (free-form)"]).otherIndex, 3);
  assert.equal(parsePlanQuestionSelect("H: P", ["1. a", "2. b", "4. Other (free-form)"]), undefined);
});

test("④ a gap in the numbering is not the kit's", () => {
  assert.equal(parsePlanQuestionSelect("H: P", ["1. a", "3. b"]), undefined);
  assert.equal(parsePlanQuestionSelect("H: P", ["1. a", "2. b", "02. c"]), undefined);
});

test("⑤ a title without ': ' is not a question", () => {
  assert.equal(parsePlanQuestionSelect("Choose", ["1. a", "2. b"]), undefined);
});

test("⑥ an empty header or prompt is not a question", () => {
  assert.equal(parsePlanQuestionSelect(": P", ["1. a", "2. b"]), undefined);
  assert.equal(parsePlanQuestionSelect("   : P", ["1. a", "2. b"]), undefined);
});

test("⑦ an empty prompt is not a question", () => {
  assert.equal(parsePlanQuestionSelect("H: ", ["1. a", "2. b"]), undefined);
  assert.equal(parsePlanQuestionSelect("H", ["1. a", "2. b"]), undefined);
});

test("⑧ a label holding ' — ' splits at its first one only", () => {
  const parsed = parsePlanQuestionSelect("H: P", [`1. a${DASH}b${DASH}c`, "2. d"]);
  assert.deepEqual(parsed.options[0], { label: "a", description: `b${DASH}c` });
});

test("⑨ a single row is not a question (a preset and the Other row make two)", () => {
  assert.equal(parsePlanQuestionSelect("H: P", ["1. a"]), undefined);
  assert.equal(parsePlanQuestionSelect("H: P", []), undefined);
});

test("⑩ the Other row is only read at the end, and only with a non-empty preset before it", () => {
  assert.equal(parsePlanQuestionSelect("H: P", ["1. Other (free-form)"]), undefined);
  // Not last: an ordinary preset whose label happens to be the Other text.
  const notLast = parsePlanQuestionSelect("H: P", ["1. Other (free-form)", "2. a"]);
  assert.equal(notLast.otherIndex, undefined);
  assert.deepEqual(notLast.options, [{ label: "Other (free-form)" }, { label: "a" }]);
  assert.equal(parsePlanQuestionSelect("H: P", [`1. ${DASH}no label`, "2. Other (free-form)"]), undefined);
});

test("⑪ a header holding ': ' splits at the first one; nothing is trimmed", () => {
  const parsed = parsePlanQuestionSelect("Step 1: X: do it?", ["1. a", "2. Other (free-form)"]);
  assert.equal(parsed.header, "Step 1");
  assert.equal(parsed.prompt, "X: do it?");
  assert.equal(parsePlanQuestionSelect(" H : P ", ["1. a", "2. b"]).header, " H ");
});

test("⑫ hasActivePlanQuestionTool reads only a string tool name equal to the tool's", () => {
  assert.equal(hasActivePlanQuestionTool([]), false);
  assert.equal(hasActivePlanQuestionTool(new Set()), false);
  assert.equal(hasActivePlanQuestionTool([{ start: { toolName: 42 } }]), false);
  assert.equal(hasActivePlanQuestionTool([{ start: {} }]), false);
  assert.equal(hasActivePlanQuestionTool([{ start: { toolName: "plan_mode_question " } }]), false);
  assert.equal(hasActivePlanQuestionTool(idle), false);
  assert.equal(hasActivePlanQuestionTool([...idle, { start: { toolName: PLAN_QUESTION_TOOL_NAME } }]), true);
});

test("⑬ the tracker tags a select and the editor that answers its Other row", () => {
  const tracker = createPlanQuestionTracker();
  const tagged = tracker.tagSelect(title, options, running);
  assert.equal(tagged.planQuestion.header, "Approach");
  const editor = tracker.tagEditor("which storage first?", running);
  assert.deepEqual(editor, { planQuestion: { header: "Approach", prompt: "which storage first?" } });
});

test("⑭ an editor whose title is not the select's prompt tail is not tagged", () => {
  const tracker = createPlanQuestionTracker();
  tracker.tagSelect(title, options, running);
  assert.deepEqual(tracker.tagEditor("unrelated", running), {});
  assert.deepEqual(tracker.tagEditor("Approach: which storage first?", running), {});
});

test("⑮ a header holding ': ' still links the editor by the title's tail", () => {
  const tracker = createPlanQuestionTracker();
  tracker.tagSelect("Step 1: X: do it?", ["1. a", "2. Other (free-form)"], running);
  assert.deepEqual(tracker.tagEditor("do it?", running), { planQuestion: { header: "Step 1", prompt: "X: do it?" } });
});

test("⑯ the tracker's memory stays: a second editor for the same prompt is tagged again", () => {
  const tracker = createPlanQuestionTracker();
  tracker.tagSelect(title, options, running);
  tracker.tagEditor("which storage first?", running);
  assert.ok(tracker.tagEditor("which storage first?", running).planQuestion);
});

test("⑰ a new select replaces the memory", () => {
  const tracker = createPlanQuestionTracker();
  tracker.tagSelect(title, options, running);
  tracker.tagSelect("Next: and now?", ["1. a", "2. Other (free-form)"], running);
  assert.deepEqual(tracker.tagEditor("which storage first?", running), {});
  assert.equal(tracker.tagEditor("and now?", running).planQuestion.header, "Next");
});

test("⑱ nothing is tagged while the tool does not run", () => {
  const tracker = createPlanQuestionTracker();
  assert.deepEqual(tracker.tagSelect(title, options, idle), {});
  assert.deepEqual(tracker.tagSelect(title, options, []), {});
  assert.deepEqual(tracker.tagEditor("which storage first?", idle), {});
});

test("⑲ a select that is not a question is not tagged and leaves the memory alone", () => {
  const tracker = createPlanQuestionTracker();
  tracker.tagSelect(title, options, running);
  assert.deepEqual(tracker.tagSelect("Choose", ["A", "B"], running), {});
  assert.ok(tracker.tagEditor("which storage first?", running).planQuestion);
});

test("⑳ an editor before any select is not tagged", () => {
  const tracker = createPlanQuestionTracker();
  assert.deepEqual(tracker.tagEditor("which storage first?", running), {});
});

test("㉑ isPlanQuestionRequest accepts well-shaped select and editor requests", () => {
  const select = {
    type: "extension_ui_request",
    id: "s1",
    method: "select",
    title,
    options,
    planQuestion: { header: "Approach", prompt: "which storage first?", options: [{ label: "SQLite", description: "x" }], otherIndex: 2 },
  };
  assert.equal(isPlanQuestionRequest(select), true);
  const editor = { type: "extension_ui_request", id: "e1", method: "editor", title, planQuestion: { header: "Approach", prompt: "which storage first?" } };
  assert.equal(isPlanQuestionRequest(editor), true);
});

test("㉒ isPlanQuestionRequest refuses a missing or ill-shaped planQuestion", () => {
  const base = { type: "extension_ui_request", id: "x", method: "select", title, options };
  assert.equal(isPlanQuestionRequest(base), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: undefined }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: "x" }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { header: 1, prompt: "p" } }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { header: "h", prompt: "p", options: "no" } }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { header: "h", prompt: "p", options: [{ label: 1 }] } }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { header: "h", prompt: "p", options: [{ label: "l", description: 2 }] } }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { header: "h", prompt: "p", options: [{ label: "l" }], otherIndex: "2" } }), false);
});

test("㉓ isPlanQuestionRequest refuses the field on a method that is neither select nor editor", () => {
  const confirm = { type: "extension_ui_request", id: "c", method: "confirm", title, message: "m", planQuestion: { header: "h", prompt: "p" } };
  assert.equal(isPlanQuestionRequest(confirm), false);
  const input = { type: "extension_ui_request", id: "i", method: "input", title, planQuestion: { header: "h", prompt: "p" } };
  assert.equal(isPlanQuestionRequest(input), false);
});

test("㉔ the module stays client-safe: no node:* import, no RegExp lookbehind", () => {
  const source = readFileSync(new URL("./plan-question.ts", import.meta.url), "utf8");
  assert.equal(/from\s+["']node:/u.test(source), false);
  assert.equal(source.includes("(?<="), false);
  assert.equal(source.includes("(?<!"), false);
});

test("㉕ a title or row that is not a string reads as not the kit's, and nothing throws", () => {
  // Another extension's ctx.ui.select passes through the same tagging while the tool runs.
  assert.equal(parsePlanQuestionSelect(undefined, ["1. a", "2. b"]), undefined);
  assert.equal(parsePlanQuestionSelect(42, ["1. a", "2. b"]), undefined);
  assert.equal(parsePlanQuestionSelect("H: P", undefined), undefined);
  assert.equal(parsePlanQuestionSelect("H: P", "1. a"), undefined);
  assert.equal(parsePlanQuestionSelect("H: P", ["1. a", { label: "b" }]), undefined);
  assert.equal(parsePlanQuestionSelect("H: P", ["1. a", null]), undefined);
  const tracker = createPlanQuestionTracker();
  assert.deepEqual(tracker.tagSelect(undefined, undefined, running), {});
  assert.deepEqual(tracker.tagSelect("H: P", ["1. a", {}], running), {});
});

test("㉖ isPlanQuestionRequest cross-checks the parsed options and otherIndex against request.options", () => {
  const base = { type: "extension_ui_request", id: "x", method: "select", title, options };
  const parsed = parsePlanQuestionSelect(title, options);
  assert.ok(parsed);
  // The presets fit and the Other row is where it says: accepted.
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: parsed }), true);
  // More presets than rows: a button would answer with undefined.
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { ...parsed, otherIndex: undefined, options: [...parsed.options, { label: "extra" }, { label: "extra 2" }] } }), false);
  // otherIndex past the rows, negative, or not a whole number: request.options[2.5] is undefined.
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { ...parsed, otherIndex: options.length } }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { ...parsed, otherIndex: 2.5 } }), false);
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { ...parsed, otherIndex: -1 } }), false);
  // Without otherIndex, every parsed preset maps to a row.
  assert.equal(isPlanQuestionRequest({ ...base, planQuestion: { ...parsed, otherIndex: undefined } }), true);
});
