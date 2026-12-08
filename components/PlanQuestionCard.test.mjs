import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  PlanQuestionBody,
  PlanQuestionTitle,
  isPlanQuestionRequest,
  planQuestionOptionValue,
} = await jiti.import("./PlanQuestionCard.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { isPlanQuestionRequest: protocolGuard, parsePlanQuestionSelect } = await jiti.import("@/lib/harness/plan-question.ts");

// The strings pi-tui-kit's runRpcQuestionnaire hands ctx.ui.select: the title is
// `${header}: ${prompt}`, each option `${n}. ${label} — ${description}`, and the last
// row is the Other one. The server parses them (T1); the card is given the result.
const SELECT_TITLE = "  Scope: Which storage engine should the first release ship with?  ";
const SELECT_OPTIONS = [
  "1. SQLite — zero-config, a single file",
  "2. Postgres — needs a separate service",
  "3. Other (free-form)",
];
const NO_DESCRIPTION_OPTIONS = ["1. Alpha", "2. Beta"];

function selectRequest(options = SELECT_OPTIONS, title = SELECT_TITLE) {
  const planQuestion = parsePlanQuestionSelect(title, options);
  assert.ok(planQuestion, "the sample must read as a plan question");
  return { type: "extension_ui_request", id: "q1", method: "select", title, options, planQuestion };
}

function editorRequest(prefill) {
  const body = { type: "extension_ui_request", id: "q1-custom", method: "editor", title: "Which storage engine should the first release ship with?", planQuestion: { header: "  Scope", prompt: "Which storage engine should the first release ship with?" } };
  return prefill === undefined ? body : { ...body, prefill };
}

const onRespond = () => {};

function render(element) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null, element));
}

function renderBody(request) {
  return render(React.createElement(PlanQuestionBody, { request, onRespond }));
}

/** Each `<button …>…</button>` of the rendered card, in document order. */
function buttons(html) {
  return html.match(/<button[^>]*>.*?<\/button>/g) ?? [];
}

test("① select 态：header 以 trim 后的小标签显示，prompt 作正文", () => {
  const html = render(React.createElement(PlanQuestionTitle, { request: selectRequest() }));

  assert.match(html, /style="[^"]*color:var\(--accent\)[^"]*">Scope<\/div>/);
  assert.doesNotMatch(html, /> {2}Scope</);
  assert.match(html, /white-space:pre-wrap[^"]*">Which storage engine should the first release ship with\? {2}<\/div>/);
  // The header and the prompt are not joined back into the kit's "header: prompt" title.
  assert.doesNotMatch(html, /Scope: Which/);
});

test("② 预设按钮不带 \"N. \" 序号前缀，label 与 description 分属两个节点", () => {
  const html = renderBody(selectRequest());

  const presets = buttons(html).slice(0, 2);
  assert.equal(presets.length, 2);
  for (const [index, button] of presets.entries()) {
    assert.ok(button.includes(`data-plan-option="${index}"`), `button ${index} carries its index`);
    assert.ok(button.includes("data-extension-option"), "the shell's arrow-key navigation finds it");
    assert.match(button, /scroll-margin:14px/);
    assert.doesNotMatch(button, new RegExp(`>${index + 1}\\. `));
    assert.doesNotMatch(button, / — /);
    // label in one div, description in the next one: never one run of text
    assert.match(button, /<div[^>]*>SQLite<\/div><div[^>]*>zero-config, a single file<\/div>|<div[^>]*>Postgres<\/div><div[^>]*>needs a separate service<\/div>/);
  }
});

test("③ Other 按钮显示本地化的「Other…」，data-plan-option 指向 otherIndex", () => {
  const request = selectRequest();
  const html = renderBody(request);
  const other = buttons(html).at(-1);

  assert.equal(buttons(html).length, 3);
  assert.match(other, /data-plan-option="2"/);
  assert.match(other, /<div[^>]*>Other…<\/div>/);
  assert.doesNotMatch(html, /Other \(free-form\)/);
});

test("④ 没有 description 的选项不渲染 description 节点，也不凭空出现 Other", () => {
  const html = renderBody(selectRequest(NO_DESCRIPTION_OPTIONS, "Scope: Pick one"));
  const rendered = buttons(html);

  assert.equal(rendered.length, 2);
  for (const button of rendered) {
    assert.equal((button.match(/<div/g) ?? []).length, 1, "only the label div");
  }
  assert.match(rendered[0], />Alpha<\/div>/);
  assert.match(rendered[1], />Beta<\/div>/);
  assert.doesNotMatch(html, /Other…/);
});

test("⑤ editor 态：渲染 textarea，prefill 为空或空白时 Send 禁用", () => {
  for (const prefill of [undefined, "", "   \n"]) {
    const html = renderBody(editorRequest(prefill));

    assert.match(html, /<textarea[^>]*aria-label="Your answer"/, String(JSON.stringify(prefill)));
    assert.match(html, /<button[^>]*disabled=""[^>]*>Send<\/button>/, String(JSON.stringify(prefill)));
    assert.doesNotMatch(html, /characters — the tool/);
  }
});

test("⑥ editor 态：prefill 非空时 textarea 含其文本，Send 可用", () => {
  const html = renderBody(editorRequest("Use SQLite for now."));

  assert.match(html, /<textarea[^>]*>Use SQLite for now\.<\/textarea>/);
  const send = buttons(html).at(-1);
  assert.match(send, />Send<\/button>/);
  assert.doesNotMatch(send, /disabled/);
  assert.doesNotMatch(html, /characters — the tool/);
});

test("⑦ 按钮回传的是 request.options[i] 原串（含序号与 description），Other 同样", () => {
  const request = selectRequest();

  assert.equal(planQuestionOptionValue(request, 0), SELECT_OPTIONS[0]);
  assert.equal(planQuestionOptionValue(request, 1), SELECT_OPTIONS[1]);
  assert.equal(request.planQuestion.otherIndex, 2);
  assert.equal(planQuestionOptionValue(request, request.planQuestion.otherIndex), "3. Other (free-form)");
  assert.equal(planQuestionOptionValue(request, 1), request.options[1]);
});

test("⑧ 超过 3600 字才出现长度提示，并插值当前字数", () => {
  const short = renderBody(editorRequest("x".repeat(3600)));
  const long = renderBody(editorRequest("x".repeat(3601)));

  assert.doesNotMatch(short, /characters — the tool/);
  assert.match(long, /3601 characters — the tool may refuse very long answers/);
  assert.doesNotMatch(long, /\{count\}/);
});

test("⑨ 转发的 isPlanQuestionRequest 就是协议模块的守卫", () => {
  assert.equal(isPlanQuestionRequest, protocolGuard);
  assert.equal(isPlanQuestionRequest(selectRequest()), true);
  assert.equal(isPlanQuestionRequest(editorRequest("")), true);
  assert.equal(isPlanQuestionRequest({ type: "extension_ui_request", id: "x", method: "select", title: "Choose", options: ["A", "B"] }), false);
});
