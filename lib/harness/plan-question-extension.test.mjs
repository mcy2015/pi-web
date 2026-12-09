import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const extension = await jiti.import("./plan-question-extension.ts");
const {
  PLAN_MODE_QUESTION_TOOL_NAME,
  PLAN_QUESTION_CARD_ENTRY,
  MAX_PLAN_MODE_RESPONSE_LENGTH,
  PLAN_MODE_QUESTION_PARAMS,
  createPlanQuestionExtension,
  mapCardAnswers,
  normalizePlanModeQuestionParams,
  planModeEnabled,
} = extension;
const { PLAN_QUESTION_INLINE_EXTENSION_PATH, preferPiWebPlanQuestionExtension } = await jiti.import("./plan-question-prefer.ts");
const { PlanQuestionQuestionnaire } = await jiti.import("./plan-question-questionnaire.ts");
const { WEB_CARD_CHANNEL, WEB_CLAIM_CHANNEL } = await jiti.import("../web-plugins.ts");

// Questions as the model sends them: pi-plan-mode's shape.
const STORAGE = {
  id: "storage",
  header: "Storage",
  question: "Which storage should the first release use?",
  options: [
    { label: "SQLite", description: "zero-config, a single file" },
    { label: "Postgres", description: "needs a separate service" },
  ],
};
const CACHE = {
  id: "cache",
  header: "Cache",
  question: "Add a cache layer?",
  options: [
    { label: "Yes", description: "faster reads" },
    { label: "No", description: "keep it simple" },
  ],
};
const stateEntry = (data) => ({ type: "custom", customType: "plan-mode-state", data });
const enabledBranch = [stateEntry({ enabled: true, awaitingAction: false })];
const disabledBranch = [stateEntry({ enabled: false, awaitingAction: false })];
const questionsOf = (...questions) => normalizePlanModeQuestionParams({ questions }).questions;

/** A pi stub recording what the extension registers and emits, with every emit mirrored into `log`. */
function load(log) {
  const pi = { tools: new Map(), registerTool(tool) { this.tools.set(tool.name, tool); }, events: { emit(channel, data) { log.push({ channel, data }); } } };
  createPlanQuestionExtension().factory(pi);
  return pi;
}

/** A ctx stub: ui.custom runs the factory at once, and the test answers through `ctx.answer()`. */
function ctxStub({ branch = enabledBranch, hasUI = true, log } = {}) {
  const calls = { custom: 0, component: undefined, emittedInsideFactory: [] };
  const theme = new Proxy({}, { get: () => () => "" });
  const tui = { requestRender() {} };
  let resolveCustom;
  const custom = new Promise((resolve) => { resolveCustom = resolve; });
  const ctx = {
    mode: "tui",
    hasUI,
    signal: new AbortController().signal,
    sessionManager: { getBranch: () => branch },
    calls,
    ui: {
      custom(factory) {
        calls.custom += 1;
        const before = log.length;
        calls.component = factory(tui, theme, {}, resolveCustom);
        calls.emittedInsideFactory = log.slice(before);
        return custom;
      },
    },
    answer: (value) => resolveCustom(value),
  };
  return ctx;
}

const run = (pi, params, ctx) => pi.tools.get(PLAN_MODE_QUESTION_TOOL_NAME).execute("call-1", params, ctx.signal, undefined, ctx);
const messageOf = (result) => JSON.parse(result.content[0].text).message;

test("① the parameter schema is pi-plan-mode's: 1-3 questions, each 2-4 options with a description", () => {
  assert.equal(PLAN_MODE_QUESTION_TOOL_NAME, "plan_mode_question");
  assert.deepEqual(PLAN_MODE_QUESTION_PARAMS.required, ["questions"]);
  assert.equal(PLAN_MODE_QUESTION_PARAMS.properties.questions.minItems, 1);
  assert.equal(PLAN_MODE_QUESTION_PARAMS.properties.questions.maxItems, 3);
  const option = PLAN_MODE_QUESTION_PARAMS.properties.questions.items.properties.options;
  assert.equal(option.minItems, 2);
  assert.equal(option.maxItems, 4);
  assert.deepEqual(option.items.required, ["label", "description"]);
  assert.deepEqual(PLAN_MODE_QUESTION_PARAMS.properties.questions.items.required, ["id", "header", "question", "options"]);
});

test("① b the check behind the schema keeps pi-plan-mode's error texts and trims as it does", () => {
  assert.ok(normalizePlanModeQuestionParams({ questions: [STORAGE] }).ok);
  assert.deepEqual(normalizePlanModeQuestionParams({}), { ok: false, error: "questions must be an array" });
  assert.deepEqual(normalizePlanModeQuestionParams({ questions: [] }), { ok: false, error: "questions must contain 1-3 items" });
  assert.deepEqual(normalizePlanModeQuestionParams({ questions: [STORAGE, CACHE, STORAGE, CACHE] }), { ok: false, error: "questions must contain 1-3 items" });
  assert.equal(normalizePlanModeQuestionParams({ questions: [{ ...STORAGE, header: "  " }] }).error, "question 1 requires non-empty id, header, and question");
  assert.equal(normalizePlanModeQuestionParams({ questions: [{ ...STORAGE, options: [STORAGE.options[0]] }] }).error, "question 1 options must contain 2-4 items");
  assert.equal(normalizePlanModeQuestionParams({ questions: [{ ...STORAGE, options: [{ label: "A" }, STORAGE.options[1]] }] }).error, "question 1 option 1 requires a description");
  assert.equal(normalizePlanModeQuestionParams({ questions: [{ ...STORAGE, options: [{ description: "d" }, STORAGE.options[1]] }] }).error, "question 1 option 1 requires a label");
  assert.equal(normalizePlanModeQuestionParams({ questions: [{ ...STORAGE, header: "  Storage  " }] }).questions[0].header, "Storage");
});

test("② Plan mode off: no UI opens, and the reply is pi-plan-mode's plan_mode_inactive", async () => {
  const log = [];
  const ctx = ctxStub({ branch: disabledBranch, log });
  const result = await run(load(log), { questions: [STORAGE] }, ctx);
  assert.equal(ctx.calls.custom, 0);
  assert.deepEqual(result.details, { cancelled: true, reason: "plan_mode_inactive", questions: [] });
  assert.equal(messageOf(result), "Error: plan_mode_question is only available while Plan mode is active.");
});

test("③ Plan mode on: the tool opens ctx.ui.custom once, and the claim is emitted inside the factory, before it returns", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pi = load(log);
  assert.deepEqual(log, [{ channel: WEB_CARD_CHANNEL, data: { tool: "plan_mode_question", entry: PLAN_QUESTION_CARD_ENTRY } }]);
  log.length = 0;
  const pending = run(pi, { questions: [STORAGE] }, ctx);
  assert.equal(ctx.calls.custom, 1);
  assert.deepEqual(ctx.calls.emittedInsideFactory, [{ channel: WEB_CLAIM_CHANNEL, data: { toolCallId: "call-1" } }]);
  assert.ok(ctx.calls.component && ctx.calls.component.constructor.name === "PlanQuestionQuestionnaire", "the factory's fallback is the TUI questionnaire");
  ctx.answer(undefined);
  await pending;
});

test("④ a preset answer comes back as pi-plan-mode's answerFor: 1-based optionIndex, the label, wasCustom false", () => {
  assert.deepEqual(mapCardAnswers(questionsOf(STORAGE), [{ questionId: "storage", optionIndex: 1 }]), [{
    id: "storage",
    header: "Storage",
    question: "Which storage should the first release use?",
    answer: "Postgres",
    wasCustom: false,
    optionIndex: 2,
  }]);
});

test("⑤ a custom answer carries the text and no option index; the result repeats the answers in content", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = run(load(log), { questions: [STORAGE] }, ctx);
  ctx.answer([{ questionId: "storage", text: "  Redis on the NAS  " }]);
  const result = await pending;
  assert.deepEqual(result.details, {
    cancelled: false,
    questions: [{ ...STORAGE }],
    answers: [{ id: "storage", header: "Storage", question: STORAGE.question, answer: "  Redis on the NAS  ", wasCustom: true }],
  });
  assert.equal(result.content[0].text, JSON.stringify({ cancelled: false, answers: result.details.answers }, null, 2));
});

test("⑥ undefined from the UI is a cancel with pi-plan-mode's text and the questions kept", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = run(load(log), { questions: [STORAGE] }, ctx);
  ctx.answer(undefined);
  const result = await pending;
  assert.deepEqual(result.details, { cancelled: true, reason: "cancelled", questions: [{ ...STORAGE }] });
  assert.equal(messageOf(result), "User cancelled the Plan-mode question prompt.");
});

test("⑦ two questions answered together come back in order, one preset and one custom", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = run(load(log), { questions: [STORAGE, CACHE] }, ctx);
  ctx.answer([{ questionId: "cache", optionIndex: 0 }, { questionId: "storage", text: "Flat files" }]);
  const result = await pending;
  assert.equal(result.details.answers.length, 2);
  assert.equal(result.details.answers[0].answer, "Flat files");
  assert.equal(result.details.answers[0].wasCustom, true);
  assert.equal(result.details.answers[1].answer, "Yes");
  assert.deepEqual([result.details.answers[1].optionIndex, result.details.answers[1].wasCustom], [1, false]);
});

test("⑧ invalid parameters are refused with pi-plan-mode's text, after the Plan mode check, without opening the UI", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const result = await run(load(log), { questions: [{ ...STORAGE, options: [] }] }, ctx);
  assert.equal(ctx.calls.custom, 0);
  assert.deepEqual(result.details, { cancelled: true, reason: "invalid_input", questions: [] });
  assert.equal(messageOf(result), "Error: question 1 options must contain 2-4 items");
});

test("⑧ b Plan mode switched off while the question was open cancels it with the package's later text", async () => {
  const log = [];
  let branch = enabledBranch;
  const ctx = ctxStub({ log, branch });
  ctx.sessionManager.getBranch = () => branch;
  const pending = run(load(log), { questions: [STORAGE] }, ctx);
  branch = disabledBranch;
  ctx.answer([{ questionId: "storage", optionIndex: 0 }]);
  const result = await pending;
  assert.deepEqual(result.details, { cancelled: true, reason: "plan_mode_inactive", questions: [{ ...STORAGE }] });
  assert.equal(messageOf(result), "Plan-mode question cancelled because Plan mode is no longer active.");
});

test("⑨ mapCardAnswers keeps the package's checks and limits", () => {
  const questions = questionsOf(STORAGE, CACHE);
  assert.throws(() => mapCardAnswers(questions, [{ questionId: "storage", optionIndex: 0 }]), /incomplete answer set/u);
  assert.throws(() => mapCardAnswers(questions, [{ questionId: "nope", optionIndex: 0 }, { questionId: "cache", optionIndex: 0 }]), /unknown question/u);
  assert.throws(() => mapCardAnswers(questions, [{ questionId: "storage", optionIndex: 0 }, { questionId: "storage", optionIndex: 1 }]), /duplicate answers/u);
  assert.throws(() => mapCardAnswers(questions, [{ questionId: "storage", text: "x", optionIndex: 0 }, { questionId: "cache", optionIndex: 0 }]), /custom answer with an option index/u);
  assert.throws(() => mapCardAnswers(questions, [{ questionId: "storage", optionIndex: 2 }, { questionId: "cache", optionIndex: 0 }]), /invalid selected option/u);
  assert.throws(() => mapCardAnswers(questions, [{ questionId: "storage", optionIndex: 0 }]), /incomplete answer set/u);
  // A blank custom answer is no answer: the set reads as cancelled. A long one is cut at the package's limit.
  assert.equal(mapCardAnswers(questions, [{ questionId: "storage", text: "   " }, { questionId: "cache", optionIndex: 0 }]), undefined);
  const long = mapCardAnswers(questions, [{ questionId: "storage", text: "x".repeat(MAX_PLAN_MODE_RESPONSE_LENGTH + 50) }, { questionId: "cache", optionIndex: 0 }]);
  assert.equal(long[0].answer.length, MAX_PLAN_MODE_RESPONSE_LENGTH);
});

test("⑩ the TUI fallback is a pi-tui component: it renders the question and Enter answers with the focused preset", () => {
  const questions = questionsOf(STORAGE);
  // Every theme method (fg / bg / bold / …) gives its last argument back unstyled, so the
  // text reaches the lines whatever it is wrapped in.
  const theme = new Proxy({}, { get: () => (...args) => String(args.at(-1) ?? "") });
  let answer;
  const component = new PlanQuestionQuestionnaire(questions, theme, () => {}, (value) => { answer = value; });
  const lines = component.render(60);
  assert.ok(Array.isArray(lines) && lines.length > 0);
  assert.ok(lines.some((line) => line.includes("Which storage should the first release use?")), "the prompt is on screen");
  assert.ok(lines.some((line) => line.includes("SQLite")), "the first option is on screen");
  // handleInput returns void and answers through done: Enter picks the focused preset.
  component.handleInput("\r");
  assert.deepEqual(answer, [{ questionId: "storage", optionIndex: 0 }]);
  // Escape cancels the whole questionnaire: done(undefined).
  let cancelled; let called = false;
  const second = new PlanQuestionQuestionnaire(questions, theme, () => {}, (value) => { cancelled = value; called = true; });
  second.handleInput("\x1b");
  assert.equal(called, true);
  assert.equal(cancelled, undefined);
  // Arrow down then Enter picks the second preset.
  let moved;
  const third = new PlanQuestionQuestionnaire(questions, theme, () => {}, (value) => { moved = value; });
  third.handleInput("\x1b[B");
  third.handleInput("\r");
  assert.deepEqual(moved, [{ questionId: "storage", optionIndex: 1 }]);
});

test("⑪ preferPiWebPlanQuestionExtension drops only pi-plan-mode's registration of the tool, and the conflict diagnostic", () => {
  const planMode = {
    path: "/x/node_modules/@narumitw/pi-plan-mode/dist/index.ts",
    sourceInfo: { source: "npm:@narumitw/pi-plan-mode@0.59.2" },
    tools: new Map([["plan_mode_question", {}], ["plan_mode_complete", {}]]),
  };
  const base = {
    extensions: [
      { path: PLAN_QUESTION_INLINE_EXTENSION_PATH, tools: new Map([["plan_mode_question", {}]]) },
      { path: "/y/other.ts", tools: new Map([["other", {}]]) },
      planMode,
    ],
    errors: [
      { path: planMode.path, error: `Tool "plan_mode_question" conflicts with ${PLAN_QUESTION_INLINE_EXTENSION_PATH}` },
      { path: "/y/other.ts", error: 'Tool "other" conflicts with /z/other.ts' },
      { path: planMode.path, error: "Flag --verbose conflicts with /y/other.ts" },
    ],
    warnings: [],
    runtime: {},
  };
  const result = preferPiWebPlanQuestionExtension(base);
  assert.equal(result.extensions.length, 3);
  assert.equal(result.extensions[2], planMode, "the package's extension itself stays");
  assert.equal(planMode.tools.has("plan_mode_question"), false);
  assert.equal(planMode.tools.has("plan_mode_complete"), true);
  assert.deepEqual(result.errors.map((e) => e.error), ['Tool "other" conflicts with /z/other.ts', "Flag --verbose conflicts with /y/other.ts"]);
  // The diagnostic recorded the other way round (the built-in second) goes too — on a fresh
  // fixture, since the first call already emptied the shared tools map.
  const planModeAgain = { ...planMode, tools: new Map([["plan_mode_question", {}], ["plan_mode_complete", {}]]) };
  const reversed = { ...base, extensions: [base.extensions[0], base.extensions[1], planModeAgain], errors: [{ path: PLAN_QUESTION_INLINE_EXTENSION_PATH, error: `Tool "plan_mode_question" conflicts with ${planMode.path}` }] };
  assert.deepEqual(preferPiWebPlanQuestionExtension(reversed).errors, []);
  assert.equal(planModeAgain.tools.has("plan_mode_question"), false);
});

test("⑪ b without the built-in carrying the tool, the package keeps its own and the result is the same object", () => {
  const planMode = { path: "/x/@narumitw/pi-plan-mode/index.ts", tools: new Map([["plan_mode_question", {}]]) };
  const base = { extensions: [{ path: "/y/other.ts", tools: new Map() }, planMode], errors: [], warnings: [], runtime: {} };
  assert.equal(preferPiWebPlanQuestionExtension(base), base);
  assert.equal(planMode.tools.has("plan_mode_question"), true);
  const idle = { ...base, extensions: [{ path: PLAN_QUESTION_INLINE_EXTENSION_PATH, tools: new Map() }, planMode] };
  assert.equal(preferPiWebPlanQuestionExtension(idle), idle);
  assert.equal(planMode.tools.has("plan_mode_question"), true);
});

test("⑫ planModeEnabled reads the newest plan-mode-state entry's own enabled flag, as the package does", () => {
  assert.equal(planModeEnabled(enabledBranch), true);
  assert.equal(planModeEnabled([stateEntry({ enabled: true, awaitingAction: true })]), true, "awaiting a plan is still on");
  assert.equal(planModeEnabled([stateEntry({ enabled: true, awaitingAction: true, latestPlan: "" })]), true, "an empty plan is still on");
  assert.equal(planModeEnabled(disabledBranch), false);
  assert.equal(planModeEnabled([stateEntry({ enabled: true, awaitingAction: false }), stateEntry({ enabled: false })]), false, "the newest entry wins");
  assert.equal(planModeEnabled([stateEntry({ enabled: false }), stateEntry({ enabled: true })]), true);
  assert.equal(planModeEnabled([]), false);
  assert.equal(planModeEnabled([stateEntry({})]), false, "a shape without the flag is not on");
  // The newest entry is the one that counts even when malformed: off, as the package's restore reads it — never the older entry.
  assert.equal(planModeEnabled([stateEntry({ enabled: true }), { type: "custom", customType: "plan-mode-state", data: null }]), false);
  assert.equal(planModeEnabled([stateEntry({ enabled: true }), { type: "custom", customType: "plan-mode-state" }]), false);
  assert.equal(planModeEnabled([stateEntry({ enabled: true }), { type: "custom", customType: "plan-mode-state", data: "yes" }]), false);
  // Other custom entries in between do not hide the newest plan-mode-state one.
  assert.equal(planModeEnabled([stateEntry({ enabled: false }), { type: "custom", customType: "other", data: {} }, stateEntry({ enabled: true })]), true);
});

test("⑭ the extension is a named inline one: pi lists it as <inline:plan-question>, and it is not replaceable", () => {
  // pi's omitReplacedExtensions drops a replaceable extension (a builtin()) sharing a tool name
  // with a package before extensionsOverride runs; an inline one without `replaceable` stays.
  const inline = createPlanQuestionExtension();
  assert.equal(typeof inline, "object");
  assert.equal(inline.name, "plan-question");
  assert.equal(inline.replaceable, undefined);
  assert.equal(inline.builtin, undefined);
  assert.equal(typeof inline.factory, "function");
  assert.equal(PLAN_QUESTION_INLINE_EXTENSION_PATH, "<inline:plan-question>");
});

// Pins the copies against the installed package when there is one, so an upgrade that changes
// the model-facing texts fails here first. The texts live in the question tool's chunk and in
// index.ts (the tool's entrance check), so both are read.
const installedDir = join(homedir(), ".pi/agent/npm/node_modules/@narumitw/pi-plan-mode/dist");
const installedSources = [join(installedDir, "index.ts"), join(installedDir, "chunks", "chunk-MJV6WNHK.ts")];
test("⑬ the texts are the installed pi-plan-mode's own (skipped where the package is not installed)", { skip: !existsSync(installedDir) }, () => {
  const source = installedSources.filter(existsSync).map((p) => readFileSync(p, "utf8")).join("\n");
  for (const text of [
    "plan_mode_question is only available while Plan mode is active",
    "Plan-mode question cancelled because Plan mode is no longer active",
    "User cancelled the Plan-mode question prompt",
    "Unable to ask Plan-mode questions because interactive UI is not available",
    "Questionnaire returned an incomplete answer set",
    "Questionnaire returned an answer for an unknown question",
    "Questionnaire returned duplicate answers",
    "Questionnaire returned a custom answer with an option index",
    "Questionnaire returned an invalid selected option",
    "questions must contain 1-3 items",
    "requires a description",
  ]) {
    assert.ok(source.includes(text), `installed pi-plan-mode no longer says: ${text}`);
  }
});
