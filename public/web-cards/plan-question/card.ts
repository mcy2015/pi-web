// plan_mode_question's web card for Pi Web (ADR 0008): the plan-question inline extension's (lib/harness/plan-question-extension.ts).
// It runs in a sandboxed frame with no network, as one self-contained module: no imports, so
// the shapes lib/harness/plan-question-extension.ts and pi-plan-mode share are copied here.
// Erasable TypeScript only, and nothing newer than old Safari (16.2) parses.

/** pi-plan-mode's schema: 1–3 questions, each with 2–4 options that each describe themselves. */
type QuestionOption = { label: string; description: string };
type Question = { id: string; header: string; question: string; options: QuestionOption[] };
/**
 * What this card answers with, one per question: a preset option by its 0-based index, or the
 * person's own text. `done(undefined)` cancels.
 */
type Answer = { questionId: string; optionIndex?: number; text?: string };
/** An answered question as pi-plan-mode's `details.answers` lists it (its index is 1-based). */
type Given = { questionId: string; answer: string; wasCustom: boolean; optionIndex?: number };
type Details = { cancelled?: boolean; reason?: string; questions?: Question[]; answers?: Given[] | null };

type Card = {
  el: HTMLElement;
  tool: {
    toolCallId: string;
    args: { questions?: Question[] } | undefined;
    status: "running" | "done" | "error";
    result?: { content?: unknown; details?: unknown };
  };
  waiting: boolean;
  done(value: unknown): boolean;
  cancel(): boolean;
};

// The app's --font-mono names web fonts the frame cannot load, and falls through to a
// proportional CJK font before any monospace one: the system's own monospace fonts come first.
const CSS = `
:root { --card-mono: ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", var(--font-mono); }
.ask { display: flex; flex-direction: column; gap: 10px; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.tab { font: inherit; font-size: 12px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border); background: none; color: var(--text-muted); cursor: pointer; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
.tab:hover { color: var(--text); }
.tab[aria-selected="true"] { border-color: var(--accent); color: var(--text); background: var(--bg-selected); }
.tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tab .tick { color: var(--success, var(--accent)); margin-left: 4px; }
.stage { display: flex; flex-direction: column; gap: 8px; animation: enter 160ms ease-out; }
@keyframes enter { from { opacity: 0; transform: translateY(3px); } }
.heading { display: grid; gap: 3px; }
.header { color: var(--accent, var(--text-muted)); font-size: 11px; font-weight: 650; overflow-wrap: anywhere; }
.question { margin: 0; color: var(--text); font-size: 14px; font-weight: 650; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
.options { display: grid; gap: 8px; }
.option { display: block; width: 100%; box-sizing: border-box; text-align: left; font: inherit; font-size: 13px; color: var(--text); padding: 9px 10px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg-panel); cursor: pointer; overflow-wrap: anywhere; scroll-margin: 14px; transition: background 140ms ease, border-color 140ms ease; }
.option:hover:not(:disabled) { background: var(--bg-hover); }
.option:focus-visible, .editor textarea:focus-visible, .button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.option[aria-checked="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg-panel)); }
.option[aria-checked="true"] .label::after { content: " ✓"; color: var(--success, var(--accent)); }
.label { display: block; font-weight: 600; }
.description { display: block; margin-top: 2px; color: var(--text-muted); }
.option.other .label { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.editor { display: grid; gap: 8px; }
.editor textarea { display: block; width: 100%; min-height: 120px; max-height: 40vh; box-sizing: border-box; padding: 10px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg-panel); color: var(--text); font: inherit; font-size: 13px; line-height: 1.55; font-family: var(--card-mono); outline: none; resize: vertical; }
.row { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.length { flex: 1; min-width: 0; font-size: 11px; color: var(--text-dim); overflow-wrap: anywhere; }
.bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.hint { color: var(--text-dim); font-size: 11px; margin-right: auto; }
.button { font: inherit; font-size: 12px; padding: 5px 14px; border-radius: 8px; border: 1px solid var(--border); background: none; color: var(--text); cursor: pointer; transition: background 140ms ease, opacity 140ms ease; }
.button:hover:not(:disabled) { background: var(--bg-hover); }
.button.primary { padding: 6px 10px; border-radius: 6px; background: var(--accent); border-color: var(--accent); color: var(--accent-contrast); }
.button.primary:hover:not(:disabled) { background: var(--accent-hover, var(--accent)); }
.button:disabled { opacity: 0.5; cursor: not-allowed; }
@media (hover: none) { .hint { display: none; } .bar .button { flex: 1; padding: 8px 14px; } }
.pending { margin: 0; }
.pending dt { color: var(--text); font-weight: 600; }
.pending dd { margin: 2px 0 8px; color: var(--text-muted); }
.pending dd.answered { color: var(--text); }
.summary summary { cursor: pointer; color: var(--text-muted); list-style: none; display: flex; gap: 8px; align-items: baseline; }
.summary summary::-webkit-details-marker { display: none; }
.summary summary .state { flex: none; color: var(--success, var(--accent)); font-weight: 600; }
.summary .answers { min-width: 0; }
.summary summary b { color: var(--text); font-weight: 500; }
.summary dl { margin: 8px 0 0; padding-left: 10px; border-left: 2px solid var(--border); animation: enter 160ms ease-out; }
.summary dt { color: var(--text-muted); font-size: 12px; }
.summary dd { margin: 0 0 6px; }
.declined { display: flex; gap: 8px; color: var(--text-muted); }
.declined .state { color: var(--text-dim); font-weight: 600; }
.muted { color: var(--text-muted); }
@media (prefers-reduced-motion: reduce) { .ask *, .summary * { animation: none !important; transition: none !important; } }
`;

// The frame has no i18n: two wordings, picked by the browser's language when a card is made.
let TEXT = wording();
function wording() {
  const zh = typeof navigator !== "undefined" && String(navigator.language).toLowerCase().startsWith("zh");
  const enterWith = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? "⌘↵" : "Ctrl+↵";
  return zh ? {
  questionN: (n: number) => `问题 ${n}`,
  other: "其他…",
  answerLabel: "你的回答",
  answerPlaceholder: "写下你的回答",
  back: "返回",
  send: "发送",
  cancel: "取消",
  lengthHint: (n: number) => `已输入 ${n} 字，过长可能被拒绝`,
  hint: "1–9 选择 · Esc 取消",
  hintMany: "1–9 选择 · ←→ 切换问题 · Esc 取消",
  hintEditor: `${enterWith} 发送 · Esc 返回`,
  noQuestions: "没有问题。",
  failed: "问题没能提出。",
  declined: "已取消",
  inactive: "当时未开启计划模式。",
} : {
  questionN: (n: number) => `Q${n}`,
  other: "Other…",
  answerLabel: "Your answer",
  answerPlaceholder: "Type your answer",
  back: "Back",
  send: "Send",
  cancel: "Cancel",
  lengthHint: (n: number) => `${n} characters — the tool may refuse very long answers`,
  hint: "1–9 pick · Esc cancel",
  hintMany: "1–9 pick · ←→ questions · Esc cancel",
  hintEditor: `${enterWith} send · Esc back`,
  noQuestions: "No questions.",
  failed: "The questions could not be asked.",
  declined: "Declined",
  inactive: "Plan mode was not on.",
};
}

/** Past this many characters the editor shows a length hint. */
const LENGTH_HINT_AFTER = 3600;
const MAX_ANSWER_LENGTH = 20000;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function questionsOf(card: Card): Question[] {
  const details = card.tool.result?.details as Details | undefined;
  const questions = details?.questions ?? card.tool.args?.questions;
  // A list with malformed entries keeps the well-formed ones; the model's call is
  // schema-checked, but the card is not the thing that breaks on a bad one.
  return Array.isArray(questions) ? questions.filter((question) => question && typeof question === "object") : [];
}

/** The options a question offers; a malformed list reads as none. */
function optionsOf(question: Question): QuestionOption[] {
  return Array.isArray(question?.options) ? question.options.filter((option) => option && typeof option.label === "string") : [];
}

function headerOf(question: Question, i: number): string {
  const header = typeof question?.header === "string" ? question.header.trim() : "";
  return header || TEXT.questionN(i + 1);
}

function textOf(question: Question): string {
  return typeof question?.question === "string" ? question.question : "";
}

export default function planQuestionCard(initial: Card) {
  TEXT = wording();
  let card = initial;
  let questions: Question[] = [];
  // Each question's answer so far: a preset option's index, or the person's own text once sent.
  let result: (Answer | undefined)[] = [];
  // The Other editor's draft per question, kept while the person goes back to the options.
  let drafts: string[] = [];
  let tab = 0;
  // The current question shows its Other editor instead of its options.
  let editing = false;
  // What to focus after a render: an option button by its index, the editor, or nothing.
  let focusTarget: number | "editor" | null = null;
  // Kept across updates, which redraw the card: an expanded summary stays expanded.
  let summaryOpen = false;
  // The question last drawn, so a redraw of the same one does not ease in again.
  let shownTab = -1;

  const style = el("style");
  style.textContent = CSS;
  document.head.append(style);

  function reset(next: Card) {
    card = next;
    questions = questionsOf(card);
    result = questions.map(() => undefined);
    drafts = questions.map(() => "");
    tab = 0;
    editing = false;
    shownTab = -1;
  }
  reset(card);

  const answered = (i: number) => result[i] !== undefined;
  const complete = () => result.every((answer) => answer !== undefined);

  function submit() {
    if (complete()) card.done(questions.map((_, i) => result[i] as Answer));
  }

  /** After an answer: the first question still open, or the answers once none is. */
  function advance() {
    const next = result.findIndex((answer) => answer === undefined);
    if (next < 0) return submit();
    tab = next;
    editing = false;
    focusTarget = 0;
    render();
  }

  function pick(index: number) {
    result[tab] = { questionId: questions[tab].id, optionIndex: index };
    drafts[tab] = "";
    editing = false;
    advance();
  }

  function sendDraft() {
    const text = drafts[tab].trim();
    if (!text) return;
    result[tab] = { questionId: questions[tab].id, text };
    editing = false;
    advance();
  }

  function startEditing() {
    editing = true;
    focusTarget = "editor";
    render();
  }

  function backToOptions() {
    editing = false;
    focusTarget = optionsOf(questions[tab]).length;
    render();
  }

  function switchTab(i: number) {
    tab = i;
    editing = false;
    focusTarget = 0;
    render();
  }

  /** The answer a question has so far, as text: for the summary lines and the pending list. */
  function answerText(i: number): string | undefined {
    const answer = result[i];
    if (!answer) return undefined;
    return answer.text ?? optionsOf(questions[i])[answer.optionIndex ?? -1]?.label;
  }

  function renderSummary() {
    const details = card.tool.result?.details as Details | undefined;
    if (card.tool.status === "error") {
      const content = card.tool.result?.content;
      const text = Array.isArray(content) ? content.map((block: { text?: string }) => block.text ?? "").join("\n") : "";
      card.el.replaceChildren(el("div", "muted", text || TEXT.failed));
      return;
    }
    const given = Array.isArray(details?.answers) ? details.answers : null;
    if (!given) {
      // Cancelled, or asked outside plan mode: pi-plan-mode reports both as cancelled, by reason.
      const declined = el("div", "declined");
      declined.append(el("span", "state", "✕"), details?.reason === "plan_mode_inactive" ? TEXT.inactive : TEXT.declined);
      card.el.replaceChildren(declined);
      return;
    }
    const box = el("details", "summary");
    box.open = summaryOpen;
    box.ontoggle = () => { summaryOpen = box.open; };
    const line = el("summary");
    const answersLine = el("span", "answers");
    questions.forEach((question, i) => {
      if (i > 0) answersLine.append(" · ");
      answersLine.append(`${headerOf(question, i)}: `, el("b", undefined, given[i]?.answer ?? "—"));
    });
    line.append(el("span", "state", "✓"), answersLine);
    const list = el("dl");
    questions.forEach((question, i) => list.append(el("dt", undefined, textOf(question)), el("dd", undefined, given[i]?.answer ?? "—")));
    box.append(line, list);
    card.el.replaceChildren(box);
  }

  /** Running, but the request is not (or no longer) this card's: show what is being asked. */
  function renderPending() {
    if (questions.length === 0) return card.el.replaceChildren(el("div", "muted", TEXT.noQuestions));
    const list = el("dl", "pending");
    questions.forEach((question, i) => {
      const answer = answerText(i);
      list.append(
        el("dt", undefined, textOf(question)),
        el("dd", answer === undefined ? undefined : "answered", answer ?? optionsOf(question).map((option) => option.label).join(" · ")),
      );
    });
    card.el.replaceChildren(list);
  }

  function renderOptions(stage: HTMLElement, question: Question, options: QuestionOption[]) {
    const current = result[tab];
    const list = el("div", "options");
    list.setAttribute("role", "radiogroup");
    list.setAttribute("aria-label", textOf(question));
    options.forEach((option, i) => {
      const button = el("button", "option");
      button.type = "button";
      button.dataset.index = String(i);
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(current?.optionIndex === i));
      button.append(el("span", "label", option.label));
      const description = typeof option.description === "string" ? option.description : "";
      if (description) button.append(el("span", "description", description));
      button.onclick = () => pick(i);
      list.append(button);
    });

    // "Other": the person's own words, always offered, never one of the model's options.
    const other = el("button", "option other");
    other.type = "button";
    other.dataset.index = String(options.length);
    other.setAttribute("role", "radio");
    other.setAttribute("aria-checked", String(current?.text !== undefined));
    other.append(el("span", "label", current?.text ?? TEXT.other));
    other.onclick = startEditing;
    list.append(other);
    stage.append(list);
  }

  function renderEditor(stage: HTMLElement) {
    const editor = el("div", "editor");
    const input = el("textarea");
    input.value = drafts[tab];
    input.placeholder = TEXT.answerPlaceholder;
    input.maxLength = MAX_ANSWER_LENGTH;
    input.setAttribute("aria-label", TEXT.answerLabel);
    const length = el("span", "length");
    const send = el("button", "button primary", TEXT.send);
    send.type = "button";
    send.onclick = sendDraft;
    const row = el("div", "row");
    row.append(length, send);
    function update() {
      const n = drafts[tab].length;
      send.disabled = drafts[tab].trim() === "";
      length.textContent = n > LENGTH_HINT_AFTER ? TEXT.lengthHint(n) : "";
    }
    input.oninput = () => { drafts[tab] = input.value; update(); };
    update();
    editor.append(input, row);
    stage.append(editor);
  }

  function render() {
    if (card.tool.result) return renderSummary();
    if (!card.waiting) return renderPending();
    if (questions.length === 0) return card.el.replaceChildren(el("div", "muted", TEXT.noQuestions));

    const question = questions[tab];
    const root = el("div", "ask");

    if (questions.length > 1) {
      const tabs = el("div", "tabs");
      tabs.setAttribute("role", "tablist");
      questions.forEach((item, i) => {
        const button = el("button", "tab", headerOf(item, i));
        button.type = "button";
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(i === tab));
        if (answered(i)) button.append(el("span", "tick", "✓"));
        button.onclick = () => switchTab(i);
        tabs.append(button);
      });
      root.append(tabs);
    }

    // The question and its options, drawn again on each render: eased in only when the question changes.
    const stage = el("div", "stage");
    if (tab === shownTab) stage.style.animation = "none";
    shownTab = tab;
    const heading = el("div", "heading");
    heading.append(el("div", "header", headerOf(question, tab)), el("p", "question", textOf(question)));
    stage.append(heading);
    if (editing) renderEditor(stage);
    else renderOptions(stage, question, optionsOf(question));
    root.append(stage);

    const bar = el("div", "bar");
    bar.append(el("span", "hint", editing ? TEXT.hintEditor : questions.length > 1 ? TEXT.hintMany : TEXT.hint));
    if (editing) {
      const back = el("button", "button", TEXT.back);
      back.type = "button";
      back.onclick = backToOptions;
      bar.append(back);
    }
    const cancel = el("button", "button", TEXT.cancel);
    cancel.type = "button";
    cancel.onclick = () => card.cancel();
    bar.append(cancel);
    root.append(bar);

    card.el.replaceChildren(root);
    if (focusTarget === "editor") root.querySelector<HTMLElement>(".editor textarea")?.focus();
    else if (focusTarget !== null) root.querySelector<HTMLElement>(`[data-index="${focusTarget}"]`)?.focus();
    focusTarget = null;
  }

  function moveFocus(step: number) {
    const rows = Array.from(card.el.querySelectorAll<HTMLElement>(".options [data-index]"));
    if (rows.length === 0) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length;
    rows[next].focus();
  }

  function onKey(event: KeyboardEvent) {
    if (!card.waiting || card.tool.result || questions.length === 0) return;
    const inEditor = (event.target as HTMLElement | null)?.tagName === "TEXTAREA";
    if (event.key === "Escape") {
      event.preventDefault();
      if (inEditor) backToOptions();
      else card.cancel();
      return;
    }
    if (inEditor) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
        event.preventDefault();
        sendDraft();
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && questions.length > 1) {
      event.preventDefault();
      switchTab((tab + (event.key === "ArrowRight" ? 1 : questions.length - 1)) % questions.length);
      return;
    }
    const digit = Number(event.key);
    const count = optionsOf(questions[tab]).length;
    if (Number.isInteger(digit) && digit >= 1 && digit <= count + 1) {
      event.preventDefault();
      if (digit <= count) pick(digit - 1);
      else startEditing();
    }
  }

  // Pi Web focuses the frame once the card is ready; a focus() made before that did not take.
  function onFrameFocus() {
    if (!card.waiting || card.tool.result || questions.length === 0 || document.activeElement !== document.body) return;
    const target = editing ? ".editor textarea" : ".options [data-index]";
    card.el.querySelector<HTMLElement>(target)?.focus();
  }

  document.addEventListener("keydown", onKey);
  window.addEventListener("focus", onFrameFocus);
  focusTarget = card.waiting ? 0 : null;
  render();

  return {
    update(next: Card) {
      const wasWaiting = card.waiting;
      if (next.tool.toolCallId !== card.tool.toolCallId) reset(next);
      else card = next;
      if (card.waiting && !wasWaiting) focusTarget = 0;
      render();
    },
    dispose() {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", onFrameFocus);
      style.remove();
    },
  };
}
