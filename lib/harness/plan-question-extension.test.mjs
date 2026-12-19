import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const extension = await jiti.import("./plan-question-extension.ts");
const {
  ASK_USER_PARAMS,
  ASK_USER_TOOL_NAME,
  PLAN_MODE_QUESTION_TOOL_NAME,
  PLAN_QUESTION_CARD_ENTRY,
  MAX_PLAN_MODE_RESPONSE_LENGTH,
  PLAN_MODE_QUESTION_PARAMS,
  createPlanQuestionExtension,
  mapCardAnswers,
  normalizePlanModeQuestionParams,
  planModeEnabled,
} = extension;
const { DECLINED, MAX_OTHER_CHARS, NOT_SHOWN, formatAnswers, normalizeAnswers, prepareArguments } = await jiti.import("./plan-question-answers.ts");
const { PLAN_QUESTION_INLINE_EXTENSION_PATH, preferPiWebPlanQuestionExtension } = await jiti.import("./plan-question-prefer.ts");
const { PlanQuestionQuestionnaire } = await jiti.import("./plan-question-questionnaire.ts");
const { WEB_CARD_CHANNEL, WEB_CLAIM_CHANNEL } = await jiti.import("../web-plugins.ts");

// Questions as the model sends them to plan_mode_question: pi-plan-mode's shape.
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
// Questions as the model sends them to ask_user: pi-ask-user's shape.
const LANGUAGE = {
  question: "Which language should the CLI be written in?",
  header: "Language",
  options: [
    { label: "TypeScript", description: "runs everywhere node does" },
    { label: "Go", description: "one static binary" },
  ],
};
const EXTRAS = {
  question: "Which extras do you want?",
  header: "Extras",
  multiSelect: true,
  options: [
    { label: "Search", description: "full-text search" },
    { label: "Export", description: "CSV export" },
    { label: "Audit", description: "an audit log" },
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
const runAsk = (pi, params, ctx) => pi.tools.get(ASK_USER_TOOL_NAME).execute("call-1", params, ctx.signal, undefined, ctx);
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
  assert.ok(log.some((entry) => entry.channel === WEB_CARD_CHANNEL && entry.data.tool === "plan_mode_question"), "the card is registered at load (㉒ has the whole list)");
  log.length = 0;
  const pending = run(pi, { questions: [STORAGE] }, ctx);
  assert.equal(ctx.calls.custom, 1);
  assert.deepEqual(ctx.calls.emittedInsideFactory, [{ channel: WEB_CLAIM_CHANNEL, data: { toolCallId: "call-1" } }]);
  assert.ok(ctx.calls.component && ctx.calls.component.constructor.name === "PlanQuestionQuestionnaire", "the factory's fallback is the TUI questionnaire");
  ctx.answer(undefined);
  await pending;
});

test("④ a preset answer comes back as pi-plan-mode's answerFor: 1-based optionIndex, the label, wasCustom false", () => {
  assert.deepEqual(mapCardAnswers(questionsOf(STORAGE), [{ selected: ["Postgres"] }]), [{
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
  // pi-ask-user's shape: own words in `other`, trimmed by normalizeAnswers as the TUI's would be.
  ctx.answer([{ selected: [], other: "  Redis on the NAS  " }]);
  const result = await pending;
  assert.deepEqual(result.details, {
    cancelled: false,
    questions: [{ ...STORAGE }],
    answers: [{ id: "storage", header: "Storage", question: STORAGE.question, answer: "Redis on the NAS", wasCustom: true }],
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

test("⑦ two questions answered together come back in order, one custom and one preset", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = run(load(log), { questions: [STORAGE, CACHE] }, ctx);
  ctx.answer([{ selected: [], other: "Flat files" }, { selected: ["Yes"] }]);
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
  ctx.answer([{ selected: ["SQLite"] }]);
  const result = await pending;
  assert.deepEqual(result.details, { cancelled: true, reason: "plan_mode_inactive", questions: [{ ...STORAGE }] });
  assert.equal(messageOf(result), "Plan-mode question cancelled because Plan mode is no longer active.");
});

test("⑨ mapCardAnswers reads the set through normalizeAnswers: a malformed one is no answer, so cancelled — never an error", () => {
  const questions = questionsOf(STORAGE, CACHE);
  // By position, one per question: a short set or an unanswered question is incomplete.
  assert.equal(mapCardAnswers(questions, [{ selected: ["SQLite"] }]), undefined);
  assert.equal(mapCardAnswers(questions, [{ selected: [] }, { selected: ["Yes"] }]), undefined);
  // Only the question's own option labels.
  assert.equal(mapCardAnswers(questions, [{ selected: ["nope"] }, { selected: ["Yes"] }]), undefined);
  // One at most: pi-plan-mode has no multi-select.
  assert.equal(mapCardAnswers(questions, [{ selected: ["SQLite", "Postgres"] }, { selected: ["Yes"] }]), undefined);
  assert.equal(mapCardAnswers(questions, [{ selected: ["SQLite"], other: "also" }, { selected: ["Yes"] }]), undefined);
  // The shape itself.
  assert.equal(mapCardAnswers(questions, [{ selected: "SQLite" }, { selected: ["Yes"] }]), undefined);
  assert.equal(mapCardAnswers(questions, [null, { selected: ["Yes"] }]), undefined);
  assert.equal(mapCardAnswers(questions, "SQLite"), undefined);
  assert.equal(mapCardAnswers(questions, null), undefined);
  // A pick as the model spelled it — a stray space — still lands on its trimmed label, and a
  // repeated option label counts once (pi-plan-mode does not forbid repeats).
  assert.deepEqual(mapCardAnswers(questions, [{ selected: [" SQLite "] }, { selected: [" Yes"] }]), [
    { id: "storage", header: "Storage", question: STORAGE.question, answer: "SQLite", wasCustom: false, optionIndex: 1 },
    { id: "cache", header: "Cache", question: CACHE.question, answer: "Yes", wasCustom: false, optionIndex: 1 },
  ]);
  const twin = questionsOf({ ...STORAGE, options: [STORAGE.options[0], { ...STORAGE.options[0] }] }, CACHE);
  assert.equal(mapCardAnswers(twin, [{ selected: ["SQLite", "SQLite"] }, { selected: ["Yes"] }])?.[0].optionIndex, 1);
  // What passes maps both ways; own words are trimmed and cut at pi-ask-user's cap, inside pi-plan-mode's.
  assert.deepEqual(mapCardAnswers(questions, [{ selected: ["Postgres"] }, { other: " later " }]), [
    { id: "storage", header: "Storage", question: STORAGE.question, answer: "Postgres", wasCustom: false, optionIndex: 2 },
    { id: "cache", header: "Cache", question: CACHE.question, answer: "later", wasCustom: true },
  ]);
  assert.ok(MAX_OTHER_CHARS < MAX_PLAN_MODE_RESPONSE_LENGTH, "pi-ask-user's cap is the stricter one");
  const long = mapCardAnswers(questions, [{ other: "x".repeat(MAX_OTHER_CHARS + 50) }, { selected: ["Yes"] }]);
  assert.equal(long[0].answer.length, MAX_OTHER_CHARS);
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
  // handleInput returns void and answers through done: Enter picks the focused preset, in pi-ask-user's shape.
  component.handleInput("\r");
  assert.deepEqual(answer, [{ selected: ["SQLite"] }]);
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
  assert.deepEqual(moved, [{ selected: ["Postgres"] }]);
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

test("⑭ b both tools are the model's to call, never a codemode script's: exposure \"model-only\"", () => {
  // Each waits for a person; a script's nested call has no card to answer in. Under codemode's
  // "only" mode the direct tools' declarations are hidden and these two stay declared, so the model
  // can still ask (lib/rpc-manager-side-codemode.integration.test.mjs pins the request's head).
  const pi = load([]);
  assert.equal(pi.tools.get(PLAN_MODE_QUESTION_TOOL_NAME).exposure, "model-only");
  assert.equal(pi.tools.get(ASK_USER_TOOL_NAME).exposure, "model-only");
});

// Pins the copies against the installed package when there is one, so an upgrade that changes
// the model-facing texts fails here first. The texts live in the question tool's chunk and in
// index.ts (the tool's entrance check), so both are read. A chunk is named after a content hash
// that changes with every release, so all of them are read instead of one named here.
const installedDir = join(homedir(), ".pi/agent/npm/node_modules/@narumitw/pi-plan-mode/dist");
const installedChunksDir = join(installedDir, "chunks");
const installedSources = [
  join(installedDir, "index.ts"),
  ...(existsSync(installedChunksDir)
    ? readdirSync(installedChunksDir)
        .filter((name) => name.endsWith(".ts"))
        .sort()
        .map((name) => join(installedChunksDir, name))
    : []),
];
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

// ---------------------------------------------------------------------------
// ask_user: pi-ask-user's tool, verbatim (examples/pi-ask-user), for every execution mode.
// The example is loaded here as pi loads it, so its registered tool is what ⑮ compares against.
// ---------------------------------------------------------------------------

const askUserExampleModule = await jiti.import("../../examples/pi-ask-user/extension.ts");
const askUserExample = askUserExampleModule.default ?? askUserExampleModule;
const askUserSource = await jiti.import("../../examples/pi-ask-user/answers.ts");

/** The tool examples/pi-ask-user registers, captured through a pi stub that records and nothing else. */
function exampleTool() {
  const tool = {};
  askUserExample({
    registerTool(definition) { Object.assign(tool, definition); },
    registerCommand() {},
    on() {},
    sendUserMessage() {},
    events: { emit() {} },
  });
  return tool;
}

/** A TypeBox schema as plain JSON, which is what pi validates against and the model sees. */
const plain = (value) => JSON.parse(JSON.stringify(value));
const PREVIEW_CLAUSE = ", and a preview (a code snippet or a plain-text mockup) where seeing it helps the choice";

test("⑮ ask_user is registered with pi-ask-user's name, label, description, promptSnippet, promptGuidelines and schema — all but the option preview", () => {
  assert.equal(ASK_USER_TOOL_NAME, "ask_user");
  const example = exampleTool();
  const log = [];
  const tool = load(log).tools.get(ASK_USER_TOOL_NAME);
  assert.equal(tool.name, example.name);
  assert.equal(tool.label, "Ask user");
  assert.equal(tool.label, example.label);
  // The description is the example's without the one sentence that offers a preview, plus Pi Web's own
  // closing sentence: a person who says 向我提问 wants the card, not the question in prose.
  assert.ok(example.description.includes(PREVIEW_CLAUSE), "the example still offers a preview; re-copy its description if that moved");
  const exampleDescription = example.description.replace(PREVIEW_CLAUSE, "");
  assert.ok(tool.description.startsWith(exampleDescription), "the example's description comes first, verbatim");
  assert.ok(/Whenever the person asks you to ask them something/.test(tool.description), "Pi Web's sentence follows");
  assert.equal(tool.promptSnippet, example.promptSnippet);
  assert.equal(tool.exposure, "model-only");
  // A list some models send as a JSON string is decoded again, as the example's is.
  const sentAsText = { questions: JSON.stringify([LANGUAGE]) };
  assert.deepEqual(prepareArguments(sentAsText), { questions: [LANGUAGE] });
  assert.deepEqual(prepareArguments(sentAsText), askUserSource.prepareArguments(sentAsText));
  assert.deepEqual(prepareArguments({ questions: "not json" }), { questions: "not json" }, "left for the schema");
  assert.deepEqual(tool.promptGuidelines.slice(0, -1), example.promptGuidelines);
  assert.equal(tool.promptGuidelines.length, example.promptGuidelines.length + 1);
  assert.match(tool.promptGuidelines.at(-1), /When the person asks you to ask them a question, call ask_user/);
  // The schema, field by field: 1–4 questions, each 2–4 options with a description, an optional multiSelect, no preview.
  const expected = plain(example.parameters);
  const exampleOption = expected.properties.questions.items.properties.options.items;
  assert.ok(exampleOption.properties.preview, "the example's option has a preview");
  delete exampleOption.properties.preview;
  assert.deepEqual(plain(tool.parameters), expected);
  assert.deepEqual(plain(ASK_USER_PARAMS), expected);
  const questions = plain(ASK_USER_PARAMS).properties.questions;
  assert.equal(questions.minItems, 1);
  assert.equal(questions.maxItems, 4);
  assert.deepEqual(questions.items.required, ["question", "header", "options"]);
  const options = questions.items.properties.options;
  assert.equal(options.minItems, 2);
  assert.equal(options.maxItems, 4);
  assert.deepEqual(options.items.required, ["label", "description"]);
  assert.deepEqual(Object.keys(options.items.properties), ["label", "description"]);
  assert.equal(questions.items.properties.multiSelect.type, "boolean");
  assert.equal(questions.items.required.includes("multiSelect"), false);
  // The answers module is the example's too: its functions behave the same on the same inputs.
  for (const value of [[{ selected: ["Go"] }], [{ selected: ["Go", "TypeScript"] }], [{ selected: [], other: " x " }], [{ selected: ["Nope"] }], [], null, "Go"]) {
    assert.deepEqual(normalizeAnswers([LANGUAGE], value), askUserSource.normalizeAnswers([LANGUAGE], value), JSON.stringify(value));
  }
  assert.equal(formatAnswers([LANGUAGE], [{ selected: ["Go"] }]), askUserSource.formatAnswers([LANGUAGE], [{ selected: ["Go"] }]));
  assert.equal(DECLINED, askUserSource.DECLINED);
  assert.equal(MAX_OTHER_CHARS, askUserSource.MAX_OTHER_CHARS);
});

test("⑯ ask_user never checks Plan mode: it opens the UI with Plan mode off, refuses without one, and throws the questions' problem first", async () => {
  const log = [];
  const pi = load(log);
  const ctx = ctxStub({ branch: disabledBranch, log });
  const pending = runAsk(pi, { questions: [LANGUAGE] }, ctx);
  assert.equal(ctx.calls.custom, 1, "Plan mode off does not keep the UI closed");
  assert.deepEqual(ctx.calls.emittedInsideFactory, [{ channel: WEB_CLAIM_CHANNEL, data: { toolCallId: "call-1" } }]);
  assert.ok(ctx.calls.component && ctx.calls.component.constructor.name === "PlanQuestionQuestionnaire", "the same TUI fallback");
  ctx.answer(undefined);
  await pending;
  // Without a UI: pi-ask-user's text (not a decline: the model asks in the chat), and no answer.
  const blind = ctxStub({ branch: disabledBranch, hasUI: false, log });
  const result = await runAsk(pi, { questions: [LANGUAGE] }, blind);
  assert.equal(blind.calls.custom, 0);
  assert.deepEqual(result.details, { questions: [LANGUAGE], answers: null });
  assert.equal(result.content[0].text, NOT_SHOWN);
  assert.equal(NOT_SHOWN, askUserSource.NOT_SHOWN);
  // The questions' problem is thrown for the model to fix, before any UI opens.
  const repeated = await runAsk(pi, { questions: [{ ...LANGUAGE, options: [{ label: "Go", description: "d" }, { label: "Go", description: "d" }] }] }, ctx).catch((error) => error);
  assert.match(String(repeated), /Question 1 repeats an option label\./u);
  const blank = await runAsk(pi, { questions: [{ ...LANGUAGE, options: [{ label: " ", description: "d" }, LANGUAGE.options[1]] }] }, ctx).catch((error) => error);
  assert.match(String(blank), /Question 1 has an option without a label\./u);
  assert.equal(ctx.calls.custom, 1, "neither opened the UI");
});

test("⑰ a single-choice answer: details.answers is pi-ask-user's shape and the content its text", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = runAsk(load(log), { questions: [LANGUAGE] }, ctx);
  ctx.answer([{ selected: ["Go"] }]);
  const result = await pending;
  assert.deepEqual(result.details, { questions: [LANGUAGE], answers: [{ selected: ["Go"] }] });
  assert.equal(result.content[0].text, "The user answered:\n- Which language should the CLI be written in? → Go");
  assert.deepEqual(Object.keys(result.details.answers[0]), ["selected"]);
});

test("⑱ a multi-select answer keeps every pick, in the options' order whatever the card's; questions come back in order", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = runAsk(load(log), { questions: [LANGUAGE, EXTRAS] }, ctx);
  ctx.answer([{ selected: ["TypeScript"] }, { selected: ["Audit", "Search"] }]);
  const result = await pending;
  assert.deepEqual(result.details, {
    questions: [LANGUAGE, EXTRAS],
    answers: [{ selected: ["TypeScript"] }, { selected: ["Search", "Audit"] }],
  });
  assert.equal(result.content[0].text, "The user answered:\n- Which language should the CLI be written in? → TypeScript\n- Which extras do you want? → Search; Audit");
});

test("⑲ own words: `other`, trimmed, beside the picks of a multi-select question and alone for a single one", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = runAsk(load(log), { questions: [LANGUAGE, EXTRAS] }, ctx);
  ctx.answer([{ selected: [], other: "  Rust, actually  " }, { selected: ["Export"], other: "and dark mode" }]);
  const result = await pending;
  assert.deepEqual(result.details.answers, [{ selected: [], other: "Rust, actually" }, { selected: ["Export"], other: "and dark mode" }]);
  assert.equal(result.content[0].text, 'The user answered:\n- Which language should the CLI be written in? → (own words) "Rust, actually"\n- Which extras do you want? → Export; (own words) "and dark mode"');
});

test("⑳ done(undefined) — the card's cancel, the TUI's Escape — is `answers: null` and DECLINED", async () => {
  const log = [];
  const ctx = ctxStub({ log });
  const pending = runAsk(load(log), { questions: [LANGUAGE] }, ctx);
  ctx.answer(undefined);
  const result = await pending;
  assert.deepEqual(result.details, { questions: [LANGUAGE], answers: null });
  assert.equal(result.content[0].text, DECLINED);
});

test("㉑ a malformed set from the card — wrong length, a label that is not an option, two picks on a single-choice question — is no answer", async () => {
  const malformed = [
    [{ selected: ["Go"] }, { selected: ["Search"] }],
    [],
    [{ selected: ["Rust"] }],
    [{ selected: ["Go", "TypeScript"] }],
    [{ selected: "Go" }],
    [{ selected: [] }],
    [null],
    [{ selected: ["Go"] }, null],
    { 0: { selected: ["Go"] } },
    "Go",
    null,
  ];
  for (const value of malformed) {
    const log = [];
    const ctx = ctxStub({ log });
    const pending = runAsk(load(log), { questions: [LANGUAGE] }, ctx);
    ctx.answer(value);
    const result = await pending;
    assert.deepEqual(result.details, { questions: [LANGUAGE], answers: null }, JSON.stringify(value));
    assert.equal(result.content[0].text, DECLINED, JSON.stringify(value));
  }
  // A multi-select question takes several picks and own words beside them; a single one does not.
  const ok = normalizeAnswers([EXTRAS], [{ selected: ["Audit", "Search"], other: "dark mode" }]);
  assert.deepEqual(ok, [{ selected: ["Search", "Audit"], other: "dark mode" }]);
  assert.equal(normalizeAnswers([LANGUAGE], [{ selected: ["Go"], other: "x" }]), undefined);
});

test("㉒ both tools' calls are drawn with the one card, registered at load in the extension's folder", () => {
  const log = [];
  const pi = load(log);
  assert.deepEqual([...pi.tools.keys()], ["plan_mode_question", "ask_user"]);
  assert.deepEqual(log, [
    { channel: WEB_CARD_CHANNEL, data: { tool: "plan_mode_question", entry: PLAN_QUESTION_CARD_ENTRY } },
    { channel: WEB_CARD_CHANNEL, data: { tool: "ask_user", entry: PLAN_QUESTION_CARD_ENTRY } },
  ]);
  assert.equal(PLAN_QUESTION_CARD_ENTRY, "./card.ts");
});

test("㉓ preferPiWebPlanQuestionExtension drops @agegr/pi-ask-user's ask_user too, each tool gated on the built-in carrying it", () => {
  const askUser = {
    path: "/x/node_modules/@agegr/pi-ask-user/dist/index.js",
    sourceInfo: { source: "npm:@agegr/pi-ask-user@0.1.0" },
    tools: new Map([["ask_user", {}]]),
  };
  const planMode = {
    path: "/x/node_modules/@narumitw/pi-plan-mode/dist/index.ts",
    tools: new Map([["plan_mode_question", {}], ["plan_mode_complete", {}]]),
  };
  const inline = { path: PLAN_QUESTION_INLINE_EXTENSION_PATH, tools: new Map([["plan_mode_question", {}], ["ask_user", {}]]) };
  const base = {
    extensions: [inline, askUser, planMode],
    errors: [
      { path: askUser.path, error: `Tool "ask_user" conflicts with ${PLAN_QUESTION_INLINE_EXTENSION_PATH}` },
      { path: planMode.path, error: `Tool "plan_mode_question" conflicts with ${PLAN_QUESTION_INLINE_EXTENSION_PATH}` },
      { path: askUser.path, error: "Flag --verbose conflicts with /y/other.ts" },
      { path: "/y/other.ts", error: `Tool "other" conflicts with ${PLAN_QUESTION_INLINE_EXTENSION_PATH}` },
    ],
    warnings: [],
    runtime: {},
  };
  const result = preferPiWebPlanQuestionExtension(base);
  assert.equal(askUser.tools.has("ask_user"), false);
  assert.equal(planMode.tools.has("plan_mode_question"), false);
  assert.equal(planMode.tools.has("plan_mode_complete"), true);
  assert.equal(result.extensions[1], askUser, "the package's extension itself stays");
  assert.deepEqual(result.errors.map((e) => e.error), ["Flag --verbose conflicts with /y/other.ts", `Tool "other" conflicts with ${PLAN_QUESTION_INLINE_EXTENSION_PATH}`]);
  // Gated per tool: a built-in without ask_user leaves the package's alone, and still drops plan_mode_question.
  const askUserAgain = { ...askUser, tools: new Map([["ask_user", {}]]) };
  const planModeAgain = { ...planMode, tools: new Map([["plan_mode_question", {}]]) };
  const partial = { ...base, extensions: [{ path: PLAN_QUESTION_INLINE_EXTENSION_PATH, tools: new Map([["plan_mode_question", {}]]) }, askUserAgain, planModeAgain], errors: [] };
  preferPiWebPlanQuestionExtension(partial);
  assert.equal(askUserAgain.tools.has("ask_user"), true);
  assert.equal(planModeAgain.tools.has("plan_mode_question"), false);
  const onlyAsk = { ...askUser, tools: new Map([["ask_user", {}]]) };
  const idle = { ...base, extensions: [{ path: PLAN_QUESTION_INLINE_EXTENSION_PATH, tools: new Map([["plan_mode_question", {}]]) }, onlyAsk], errors: [] };
  assert.equal(preferPiWebPlanQuestionExtension(idle), idle);
  assert.equal(onlyAsk.tools.has("ask_user"), true);
  // Found by path segment too: at that point sourceInfo still says local for a package.
  const local = { path: "/Users/x/.pi/agent/npm/node_modules/@agegr/pi-ask-user/index.js", sourceInfo: { source: "local" }, tools: new Map([["ask_user", {}]]) };
  preferPiWebPlanQuestionExtension({ ...base, extensions: [inline, local], errors: [] });
  assert.equal(local.tools.has("ask_user"), false);
  // The diagnostic recorded the other way round (the built-in second) goes too.
  const reversedPackage = { ...askUser, tools: new Map([["ask_user", {}]]) };
  const reversed = preferPiWebPlanQuestionExtension({ ...base, extensions: [inline, reversedPackage], errors: [{ path: PLAN_QUESTION_INLINE_EXTENSION_PATH, error: `Tool "ask_user" conflicts with ${askUser.path}` }] });
  assert.deepEqual(reversed.errors, []);
  // Another tool's conflict between the same pair is not ours to drop.
  const other = { ...askUser, tools: new Map([["ask_user", {}]]) };
  const kept = preferPiWebPlanQuestionExtension({ ...base, extensions: [inline, other], errors: [{ path: other.path, error: `Tool "other" conflicts with ${PLAN_QUESTION_INLINE_EXTENSION_PATH}` }] });
  assert.deepEqual(kept.errors.map((e) => e.error), [`Tool "other" conflicts with ${PLAN_QUESTION_INLINE_EXTENSION_PATH}`]);
});

test("㉔ the TUI fallback toggles a multi-select question with Space and leaves it with Enter: every pick, in the options' order", () => {
  const theme = new Proxy({}, { get: () => (...args) => String(args.at(-1) ?? "") });
  let answer;
  const component = new PlanQuestionQuestionnaire([EXTRAS], theme, () => {}, (value) => { answer = value; });
  const lines = component.render(60);
  assert.ok(lines.some((line) => line.includes("Space toggle")), "the help names the multi-select keys");
  assert.ok(lines.some((line) => line.includes("[ ]")), "the options show checkboxes");
  // Pick Audit (third row) first, then Search (first row): done reports them as the options run.
  component.handleInput("\x1b[B");
  component.handleInput("\x1b[B");
  component.handleInput(" ");
  component.handleInput("\x1b[A");
  component.handleInput("\x1b[A");
  component.handleInput(" ");
  assert.equal(answer, undefined, "Space alone does not submit");
  component.handleInput("\r");
  assert.deepEqual(answer, [{ selected: ["Search", "Audit"] }]);
  // Space again on a picked option takes it back; Enter then submits what is left.
  let second;
  const again = new PlanQuestionQuestionnaire([EXTRAS], theme, () => {}, (value) => { second = value; });
  again.handleInput(" ");
  again.handleInput("\x1b[B");
  again.handleInput(" ");
  again.handleInput(" ");
  again.handleInput("\r");
  assert.deepEqual(second, [{ selected: ["Search"] }]);
  // Other still works: a single-choice question is answered by Enter on a preset.
  let single;
  const third = new PlanQuestionQuestionnaire([LANGUAGE], theme, () => {}, (value) => { single = value; });
  third.handleInput("2");
  assert.deepEqual(single, [{ selected: ["Go"] }]);
});
