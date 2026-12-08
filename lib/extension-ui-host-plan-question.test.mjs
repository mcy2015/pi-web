// The plan question card's server side (Phase 2b T2): `ExtensionUiHost` spreads
// `createPlanQuestionTracker()`'s tag into the `extension_ui_request`s its
// `select` and `editor` build, reading the running tool calls through the
// `runningToolEvents` callback. The host reaches its session only through
// callbacks, so these tests build one directly (no `AgentSessionWrapper`) and
// drive the `active` set by hand. The protocol strings are
// @narumitw/pi-tui-kit@0.75.0's `runRpcQuestionnaire` (lib/harness/plan-question.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { ExtensionUiHost } = await jiti.import("./extension-ui-host.ts");
const { PLAN_QUESTION_TOOL_NAME, isPlanQuestionRequest } = await jiti.import("./harness/plan-question.ts");

// " — " is U+2014 with a space each side.
const DASH = " \u2014 ";
const PROMPT = "Which storage backend should the first milestone target?";
const HEADER = "Milestone 1";
const QUESTION_TITLE = `${HEADER}: ${PROMPT}`;
const QUESTION_OPTIONS = [
  `1. Local filesystem${DASH}fastest to ship, no extra services`,
  `2. S3-compatible${DASH}matches the production target`,
  "3. Other (free-form)",
];
const planQuestionRunning = () => [{ start: { toolName: PLAN_QUESTION_TOOL_NAME } }];

/** A host whose running tool calls the test sets, with its events collected. */
function setup(active = []) {
  const events = [];
  const host = new ExtensionUiHost({
    sessionId: () => "plan-question-test",
    cwd: () => "/tmp",
    emit: (event) => events.push(event),
    isAlive: () => true,
    getAllTools: () => [],
    toolNameOfCall: () => undefined,
    runningToolEvents: () => active,
    commandScope: () => undefined,
    rememberWebCards: false,
  });
  return { host, ui: host.createExtensionUiContext(), events };
}

const lastRequest = (events) => events.findLast((event) => event.type === "extension_ui_request");

test("① a questionnaire select under plan_mode_question is tagged with the parsed question, title and options kept", async () => {
  const { host, ui, events } = setup(planQuestionRunning());
  const pending = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const request = lastRequest(events);
  assert.equal(request.method, "select");
  assert.equal(request.title, QUESTION_TITLE);
  assert.deepEqual(request.options, QUESTION_OPTIONS);
  assert.deepEqual(request.planQuestion, {
    header: HEADER,
    prompt: PROMPT,
    options: [
      { label: "Local filesystem", description: "fastest to ship, no extra services" },
      { label: "S3-compatible", description: "matches the production target" },
    ],
    otherIndex: 2,
  });
  assert.equal(isPlanQuestionRequest(request), true);
  // The select resolves to the option string the page sent back, as the kit needs it: numbered, whole.
  host.resolveExtensionUiResponse({ id: request.id, value: QUESTION_OPTIONS[0] });
  assert.equal(await pending, QUESTION_OPTIONS[0]);
});

test("② a select that is not the kit's shape stays untagged while plan_mode_question runs", async () => {
  const { host, ui, events } = setup(planQuestionRunning());
  const pending = ui.select("Choose", ["A", "B"]);
  const request = lastRequest(events);
  assert.equal("planQuestion" in request, false);
  assert.equal(isPlanQuestionRequest(request), false);
  host.resolveExtensionUiResponse({ id: request.id, value: "A" });
  await pending;
});

test("③ no running tool call means no tag, even for a questionnaire-shaped select", async () => {
  const { host, ui, events } = setup([]);
  const pending = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const request = lastRequest(events);
  assert.equal("planQuestion" in request, false);
  host.resolveExtensionUiResponse({ id: request.id, value: "A" });
  await pending;
});

test("④ with bash and plan_mode_question running side by side, the question is tagged and a plain select is not", async () => {
  const { host, ui, events } = setup([
    { start: { toolName: "bash" } },
    { start: { toolName: PLAN_QUESTION_TOOL_NAME } },
  ]);
  const question = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const questionRequest = lastRequest(events);
  assert.deepEqual(questionRequest.planQuestion, {
    header: HEADER,
    prompt: PROMPT,
    options: [
      { label: "Local filesystem", description: "fastest to ship, no extra services" },
      { label: "S3-compatible", description: "matches the production target" },
    ],
    otherIndex: 2,
  });
  host.resolveExtensionUiResponse({ id: questionRequest.id, value: QUESTION_OPTIONS[0] });
  await question;

  const approve = ui.select("Approve?", ["Yes", "No"]);
  const approveRequest = lastRequest(events);
  assert.equal("planQuestion" in approveRequest, false);
  host.resolveExtensionUiResponse({ id: approveRequest.id, value: "Yes" });
  await approve;
});

test("⑤ after the Other answer, the editor for that prompt is tagged with the select's header; another editor is not", async () => {
  const { host, ui, events } = setup(planQuestionRunning());
  const question = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const questionRequest = lastRequest(events);
  assert.ok(questionRequest.planQuestion);
  host.resolveExtensionUiResponse({ id: questionRequest.id, value: QUESTION_OPTIONS[2] });
  assert.equal(await question, "3. Other (free-form)");

  // The kit asks the Other answer with the prompt alone as the editor title.
  const other = ui.editor(PROMPT);
  const otherRequest = lastRequest(events);
  assert.equal(otherRequest.method, "editor");
  assert.equal(otherRequest.title, PROMPT);
  assert.deepEqual(otherRequest.planQuestion, { header: HEADER, prompt: PROMPT });
  assert.equal(isPlanQuestionRequest(otherRequest), true);
  host.resolveExtensionUiResponse({ id: otherRequest.id, value: "SQLite on the NAS" });
  await other;

  const unrelated = ui.editor("unrelated");
  const unrelatedRequest = lastRequest(events);
  assert.equal("planQuestion" in unrelatedRequest, false);
  host.resolveExtensionUiResponse({ id: unrelatedRequest.id, value: "text" });
  await unrelated;
});

test("⑥ a cancelled answer resolves the tagged select to undefined and closes it", async () => {
  const { host, ui, events } = setup(planQuestionRunning());
  const pending = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const request = lastRequest(events);
  assert.ok(request.planQuestion);
  host.resolveExtensionUiResponse({ id: request.id, cancelled: true });
  assert.equal(await pending, undefined);
  assert.deepEqual(events.at(-1), { type: "extension_ui_closed", id: request.id });
  assert.equal(host.pendingUiRequests.size, 0);
  assert.equal(host.pendingUiResponses.size, 0);
});

test("⑦ a tagged request sits in pendingUiRequests for the SSE replay, with its planQuestion", async () => {
  const { host, ui } = setup(planQuestionRunning());
  const pending = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const [id, request] = Array.from(host.pendingUiRequests.entries())[0];
  assert.equal(request.id, id);
  assert.equal(request.planQuestion.header, HEADER);
  assert.equal(request.planQuestion.otherIndex, 2);
  host.resolveExtensionUiResponse({ id, cancelled: true });
  assert.equal(await pending, undefined);
  assert.equal(host.pendingUiRequests.size, 0);
});

test("⑧ shutdown (cancelExtensionUi) resolves a tagged select to undefined, emits extension_ui_closed and clears it", async () => {
  const { host, ui, events } = setup(planQuestionRunning());
  const pending = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const request = lastRequest(events);
  assert.ok(request.planQuestion);
  host.cancelExtensionUi();
  assert.equal(await pending, undefined);
  assert.deepEqual(events.at(-1), { type: "extension_ui_closed", id: request.id });
  assert.equal(host.pendingUiRequests.size, 0);
  assert.equal(host.pendingUiResponses.size, 0);
});

test("⑨ the wrapper hands its own activeToolEvents to the host's runningToolEvents", () => {
  const source = readFileSync(new URL("./agent-session-wrapper.ts", import.meta.url), "utf8");
  assert.match(
    source,
    /runningToolEvents:\s*\(\)\s*=>\s*this\.activeToolEvents\.values\(\),\s*\/\/ fork: plan-question-card/,
  );
  // And the host's tagging reads the callback, not a field of its own.
  const hostSource = readFileSync(new URL("./extension-ui-host.ts", import.meta.url), "utf8");
  assert.match(hostSource, /tagSelect\(title, options, this\.options\.runningToolEvents\(\)\)/);
  assert.match(hostSource, /tagEditor\(title, this\.options\.runningToolEvents\(\)\)/);
});

test("⑩ Stop (stopExtensionUi) rejects a tagged select with the Stop reason, emits extension_ui_closed and clears it", async () => {
  const { host, ui, events } = setup(planQuestionRunning());
  const pending = ui.select(QUESTION_TITLE, QUESTION_OPTIONS);
  const request = lastRequest(events);
  assert.ok(request.planQuestion);
  const reason = new DOMException("Extension UI cancelled by Stop", "AbortError");
  host.stopExtensionUi(reason);
  await assert.rejects(pending, (error) => error === reason);
  // The page still hears the close, so the card unmounts as on shutdown.
  assert.deepEqual(events.at(-1), { type: "extension_ui_closed", id: request.id });
  assert.equal(host.pendingUiRequests.size, 0);
  assert.equal(host.pendingUiResponses.size, 0);
});
