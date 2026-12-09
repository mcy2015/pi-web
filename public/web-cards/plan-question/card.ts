// The web card of plan_mode_question and ask_user for Pi Web (ADR 0008): the plan-question inline
// extension's (lib/harness/plan-question-extension.ts). It runs in a sandboxed frame with no
// network, as one self-contained module: no imports, so the shapes the extension and
// examples/pi-ask-user share are copied here. Erasable TypeScript only, and nothing newer than
// old Safari (16.2) parses.
//
// The layout is ZCode's elicitation dialog: the question's header as a pill beside the question
// and a pager when there is more than one question, borderless rows with the person's own answer
// as the last one, and a footer with Dismiss and Continue / Submit. Its type scale is the todo
// panel's (components/TodoPanel.tsx), which sits above the same composer: 12px text on an 18px
// line, a 7px radius, a flat box, and monospaced marks.

/** What both tools ask: plan_mode_question's `id` and ask_user's `multiSelect` are the extras either may carry. */
type QuestionOption = { label: string; description?: string };
type Question = { question: string; header?: string; options: QuestionOption[]; multiSelect?: boolean };
/**
 * What this card answers with, one per question: the option labels picked, in their options'
 * order, and the person's own words. `cancel()` declines the whole set.
 */
type Answer = { selected: string[]; other?: string };
/** An answered question as pi-plan-mode's `details.answers` lists it (its index is 1-based), for the summary. */
type Given = { id: string; answer: string; wasCustom: boolean; optionIndex?: number };
type Details = { cancelled?: boolean; reason?: string; questions?: Question[]; answers?: Answer[] | Given[] | null };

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

// The frame is as tall as its card (lib/web-card-shell.ts measures it; the page caps it at 720px),
// so a viewport unit in here would feed back into the card's own height: the cap is in rem only.
// The scale sits on the shell's `#card` (the page's own element, sized at 13px there), so the
// states without the box — the summary, a declined or a pending list — are set in it as well.
// The page also pads that element 10px at each side (lib/web-card-shell.ts). The ask box is the
// card's own edge where it waits, in the dock above the composer beside the todo and plan panels,
// so the card takes that room off and lines up with them; the states a tool card shows in place
// have no box of their own and keep it as their inset.
const CSS = `
#card { font-size: 12px; line-height: 18px; padding-left: 0; padding-right: 0; }
#card > :not(.ask) { padding-left: 10px; padding-right: 10px; }
.ask { display: flex; flex-direction: column; gap: 8px; box-sizing: border-box; max-height: 42rem; padding: 8px 10px; overflow: hidden; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-panel); }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex: none; }
.title { flex: 1; min-width: 0; line-height: 18px; }
.pill { display: inline-block; box-sizing: border-box; max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; margin-right: 6px; padding: 0 6px; border: 1px solid var(--border); border-radius: 999px; font-size: 11px; line-height: 16px; color: var(--text-muted); }
.question { line-height: 18px; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
.pager { display: flex; align-items: center; gap: 2px; flex: none; margin: -3px 0; }
.nav { appearance: none; width: 24px; height: 24px; padding: 0; border: none; border-radius: 6px; background: transparent; color: var(--text); font: inherit; font-size: 16px; line-height: 1; cursor: pointer; }
.nav:hover:not(:disabled) { background: var(--bg-hover); }
.nav:disabled { opacity: 0.4; cursor: default; }
.nav:focus-visible, .button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.count { min-width: 32px; text-align: center; font-family: var(--font-mono); font-size: 11px; font-variant-numeric: tabular-nums; color: var(--text-dim); }
.body { flex: 1 1 auto; min-height: 0; overflow-y: auto; animation: enter 160ms ease-out; }
@keyframes enter { from { opacity: 0; transform: translateY(3px); } }
.options, .choices { display: grid; gap: 4px; }
.option { appearance: none; display: flex; align-items: center; gap: 7px; width: 100%; box-sizing: border-box; margin: 0; padding: 4px 8px; border: none; border-radius: 6px; background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer; overflow-wrap: anywhere; transition: background 150ms ease; }
.option:hover, .option:focus, .option.custom:focus-within:not(.filled) { background: var(--bg-hover); }
.option:focus { outline: none; }
.option[aria-selected="true"]:focus, .option[aria-checked="true"]:focus { box-shadow: inset 0 0 0 1px var(--accent); }
.option[aria-selected="true"], .option[aria-checked="true"], .option.filled { background: var(--bg-selected); }
.num { flex: none; width: 14px; font-family: var(--font-mono); line-height: 18px; color: var(--text-muted); }
.option[aria-selected="true"] .num, .option.filled .num { color: var(--text); }
.mark { flex: none; display: grid; place-items: center; width: 14px; height: 14px; box-sizing: border-box; border: 1px solid var(--border); border-radius: 4px; font-size: 10px; line-height: 1; }
.option[aria-checked="true"] .mark { background: var(--accent); border-color: var(--accent); color: var(--accent-contrast); }
.text { display: block; flex: 1; min-width: 0; }
.label { color: var(--text); }
.description { margin-left: 6px; color: var(--text-muted); }
.option.custom { align-items: flex-start; cursor: text; }
.input { display: block; flex: 1; min-width: 0; margin: 0; padding: 0; border: none; background: transparent; color: var(--text); font: inherit; line-height: 18px; resize: none; outline: none; overflow-y: auto; max-height: 90px; }
@supports (height: 5lh) { .input { max-height: 5lh; } }
.input::placeholder { color: var(--text-dim); }
.foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 0 2px; flex: none; }
.hint { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 11px; color: var(--text-muted); }
.hint svg { flex: none; }
.actions { display: flex; align-items: center; gap: 8px; flex: none; }
.button { appearance: none; height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--border); background: transparent; color: var(--text); font: inherit; white-space: nowrap; cursor: pointer; transition: background 150ms ease, opacity 150ms ease; }
.button:hover:not(:disabled) { background: var(--bg-hover); }
.button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-contrast); }
.button.primary:hover:not(:disabled) { background: var(--accent-hover, var(--accent)); }
.button:disabled { opacity: 0.5; cursor: not-allowed; }
/* A finger needs more row than a pointer does: the touch layout keeps the rows and buttons tall. */
@media (hover: none) { .hint { display: none; } .option { padding-top: 8px; padding-bottom: 8px; } .button { height: 32px; } }
.pending { margin: 0; }
.pending dt { color: var(--text); }
.pending dd { margin: 1px 0 6px; color: var(--text-muted); }
.pending dd.answered { color: var(--text); }
.summary summary { cursor: pointer; color: var(--text-muted); list-style: none; display: flex; gap: 8px; align-items: baseline; }
.summary summary::-webkit-details-marker { display: none; }
.summary summary .state { flex: none; font-family: var(--font-mono); color: var(--success, var(--accent)); }
.summary .answers { min-width: 0; }
.summary summary b { color: var(--text); font-weight: 400; }
.summary dl { margin: 8px 0 0; padding-left: 10px; border-left: 2px solid var(--border); animation: enter 160ms ease-out; }
.summary dt { color: var(--text-muted); font-size: 11px; }
.summary dd { margin: 0 0 6px; }
.declined { display: flex; gap: 8px; color: var(--text-muted); }
.declined .state { font-family: var(--font-mono); color: var(--text-dim); }
.muted { color: var(--text-muted); }
@media (prefers-reduced-motion: reduce) { .ask *, .summary * { animation: none !important; transition: none !important; } }
`;

// The frame has no i18n: two wordings, picked by the browser's language when a card is made.
let TEXT = wording();
function wording() {
  const zh = typeof navigator !== "undefined" && String(navigator.language).toLowerCase().startsWith("zh");
  return zh ? {
    questionN: (n: number) => `问题 ${n}`,
    custom: "自定义回答",
    answerPlaceholder: "输入你的回答...",
    hint: "使用 Tab / 上下键选择，回车或空格选中",
    dismiss: "忽略",
    next: "继续",
    submit: "提交",
    previous: "上一题",
    nextQuestion: "下一题",
    noQuestions: "没有问题。",
    failed: "问题没能提出。",
    declined: "已拒绝",
    inactive: "当时未开启计划模式。",
  } : {
    questionN: (n: number) => `Q${n}`,
    custom: "Custom answer",
    answerPlaceholder: "Enter your answer...",
    hint: "Use Tab / ↑↓ to choose, Enter or Space to confirm",
    dismiss: "Dismiss",
    next: "Continue",
    submit: "Submit",
    previous: "Previous",
    nextQuestion: "Next",
    noQuestions: "No questions.",
    failed: "The questions could not be asked.",
    declined: "Declined",
    inactive: "Plan mode was not on.",
  };
}

/** ask_user's cap on a custom answer; pi-plan-mode's is longer, so this one pleases both. */
const MAX_OTHER_CHARS = 2000;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The ⓘ before the keyboard hint, drawn rather than typed: no font's fallback glyph. */
function infoIcon(): SVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS(ns, "circle");
  circle.setAttribute("cx", "8");
  circle.setAttribute("cy", "8");
  circle.setAttribute("r", "6.25");
  const stem = document.createElementNS(ns, "path");
  stem.setAttribute("d", "M8 7.5v3.5");
  const dot = document.createElementNS(ns, "path");
  dot.setAttribute("d", "M8 5.2v.1");
  svg.append(circle, stem, dot);
  return svg;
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

function isMulti(question: Question): boolean {
  return question?.multiSelect === true;
}

function headerOf(question: Question, i: number): string {
  const header = typeof question?.header === "string" ? question.header.trim() : "";
  return header || TEXT.questionN(i + 1);
}

function textOf(question: Question): string {
  return typeof question?.question === "string" ? question.question : "";
}

/** An answer as the summary and the pending list show it: pi-ask-user's `Answer`, or pi-plan-mode's `answerFor`. */
function answerText(value: unknown): string {
  if (!value || typeof value !== "object") return "—";
  const answer = value as { answer?: unknown; selected?: unknown; other?: unknown };
  if (typeof answer.answer === "string") return answer.answer;
  const parts = Array.isArray(answer.selected) ? answer.selected.filter((label): label is string => typeof label === "string") : [];
  if (typeof answer.other === "string" && answer.other.trim()) parts.push(`“${answer.other.trim()}”`);
  return parts.join(", ") || "—";
}

/** A textarea as tall as its text, up to its max-height, past which it scrolls. */
function grow(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

export default function planQuestionCard(initial: Card) {
  TEXT = wording();
  let card = initial;
  let questions: Question[] = [];
  // Each question's picked option labels, in their options' order, and the draft of the person's own answer.
  let picked: string[][] = [];
  let other: string[] = [];
  let tab = 0;
  // What to focus after a render: a row by its data-index, the primary button, or nothing.
  let focusTarget: number | "primary" | null = null;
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
    picked = questions.map(() => []);
    other = questions.map(() => "");
    tab = 0;
    shownTab = -1;
  }
  reset(card);

  const multi = (i: number) => isMulti(questions[i]);
  const last = () => tab === questions.length - 1;
  const answered = (i: number) => picked[i].length > 0 || other[i].trim() !== "";
  const complete = () => questions.every((_, i) => answered(i));
  const answers = (): Answer[] => questions.map((_, i) => {
    const text = other[i].trim();
    return text ? { selected: picked[i].slice(), other: text } : { selected: picked[i].slice() };
  });

  function submit() {
    if (complete()) card.done(answers());
  }

  /** To another question; its first row (its own-answer box when it offers no option) is focused after the redraw. */
  function go(i: number) {
    tab = Math.max(0, Math.min(questions.length - 1, i));
    focusTarget = 0;
    render();
  }

  /**
   * A preset option chosen. By click or Space it is picked and the question stays for Continue;
   * by Enter (or a digit) a single pick also turns to the next question. A multi-select toggles.
   */
  function pick(index: number, moveOn: boolean) {
    const question = questions[tab];
    const label = optionsOf(question)[index].label;
    if (multi(tab)) {
      const at = picked[tab].indexOf(label);
      if (at >= 0) picked[tab].splice(at, 1);
      else picked[tab] = optionsOf(question).map((option) => option.label).filter((l) => l === label || picked[tab].includes(l));
      focusTarget = index;
      render();
      return;
    }
    picked[tab] = [label];
    other[tab] = "";
    if (moveOn && !last()) {
      tab += 1;
      focusTarget = 0;
    } else focusTarget = index;
    render();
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
      // Declined, or asked outside plan mode: pi-plan-mode reports that one as cancelled, by reason.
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
      answersLine.append(`${headerOf(question, i)}: `, el("b", undefined, answerText(given[i])));
    });
    line.append(el("span", "state", "✓"), answersLine);
    const list = el("dl");
    questions.forEach((question, i) => list.append(el("dt", undefined, textOf(question)), el("dd", undefined, answerText(given[i]))));
    box.append(line, list);
    card.el.replaceChildren(box);
  }

  /** Running, but the request is not (or no longer) this card's: show what is being asked. */
  function renderPending() {
    if (questions.length === 0) return card.el.replaceChildren(el("div", "muted", TEXT.noQuestions));
    const list = el("dl", "pending");
    questions.forEach((question, i) => {
      const answer = other[i].trim() ? `“${other[i].trim()}”` : picked[i].join(", ");
      const shown = answer || optionsOf(question).map((option) => option.label).join(" · ");
      list.append(el("dt", undefined, textOf(question)), el("dd", answer ? "answered" : undefined, shown));
    });
    card.el.replaceChildren(list);
  }

  function render() {
    if (card.tool.result) return renderSummary();
    if (!card.waiting) return renderPending();
    if (questions.length === 0) return card.el.replaceChildren(el("div", "muted", TEXT.noQuestions));

    const question = questions[tab];
    const many = multi(tab);
    const options = optionsOf(question);
    const state = many ? "aria-checked" : "aria-selected";
    const root = el("div", "ask");

    // The title row: the header as a pill beside the question, and the pager when there is more than one question.
    const head = el("div", "head");
    const title = el("div", "title");
    title.append(el("span", "pill", headerOf(question, tab)), el("span", "question", textOf(question)));
    head.append(title);
    if (questions.length > 1) {
      const prev = el("button", "nav", "‹");
      prev.type = "button";
      prev.setAttribute("aria-label", TEXT.previous);
      prev.disabled = tab === 0;
      prev.onclick = () => go(tab - 1);
      const next = el("button", "nav", "›");
      next.type = "button";
      next.setAttribute("aria-label", TEXT.nextQuestion);
      next.disabled = last();
      next.onclick = () => go(tab + 1);
      const pager = el("div", "pager");
      pager.append(prev, el("span", "count", `${tab + 1} / ${questions.length}`), next);
      head.append(pager);
    }

    // The rows: the options, then the person's own answer as the last one. Drawn again on each
    // render, eased in only when the question changes.
    const body = el("div", "body");
    if (tab === shownTab) body.style.animation = "none";
    shownTab = tab;
    const list = el("div", "options");
    const choices = el("div", "choices");
    choices.setAttribute("role", many ? "group" : "listbox");
    choices.setAttribute("aria-label", textOf(question));
    const rowButtons: HTMLButtonElement[] = [];
    const marks: HTMLSpanElement[] = [];
    options.forEach((option, i) => {
      const row = el("button", "option");
      row.type = "button";
      row.dataset.index = String(i);
      row.setAttribute("role", many ? "checkbox" : "option");
      // A multi-select question shows a checkbox where a single one numbers its options.
      const mark = el("span", many ? "mark" : "num", many ? undefined : String(i + 1));
      mark.setAttribute("aria-hidden", "true");
      marks.push(mark);
      const text = el("span", "text");
      text.append(el("span", "label", option.label));
      const description = typeof option.description === "string" ? option.description : "";
      if (description) text.append(el("span", "description", description));
      row.append(mark, text);
      row.onclick = () => pick(i, false);
      row.onkeydown = (event) => {
        // Enter chooses and moves on; Space is the click above. An input method's Enter only closes its composition.
        if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          pick(i, true);
        }
      };
      choices.append(row);
      rowButtons.push(row);
    });
    const custom = el("div", "option custom");
    const num = el("span", "num", String(options.length + 1));
    num.setAttribute("aria-hidden", "true");
    const input = el("textarea", "input");
    input.setAttribute("rows", "1");
    input.setAttribute("maxlength", String(MAX_OTHER_CHARS));
    input.setAttribute("aria-label", TEXT.custom);
    input.placeholder = TEXT.answerPlaceholder;
    input.value = other[tab];
    input.dataset.index = String(options.length);
    custom.onclick = () => input.focus();
    custom.append(num, input);
    list.append(choices, custom);
    body.append(list);
    root.append(head, body);

    // The footer: the keys, then Dismiss and Continue, which is Submit on the last question and
    // waits for every answer; Continue waits for the current one.
    const foot = el("div", "foot");
    const hint = el("span", "hint");
    hint.append(infoIcon(), TEXT.hint);
    const dismiss = el("button", "button", TEXT.dismiss);
    dismiss.type = "button";
    dismiss.onclick = () => card.cancel();
    const primary = el("button", "button primary", last() ? TEXT.submit : TEXT.next);
    primary.type = "button";
    primary.onclick = () => { if (last()) submit(); else go(tab + 1); };
    const actions = el("span", "actions");
    actions.append(dismiss, primary);
    foot.append(hint, actions);
    root.append(foot);

    /** What typing changes: the rows' marks and the primary button, without a redraw that would drop the caret. */
    function sync() {
      custom.classList.toggle("filled", other[tab].trim() !== "");
      rowButtons.forEach((row, i) => {
        const checked = picked[tab].includes(options[i].label);
        row.setAttribute(state, String(checked));
        if (many) marks[i].textContent = checked ? "✓" : "";
      });
      primary.disabled = !answered(tab) || (last() && !complete());
    }
    input.oninput = () => {
      // A single-select question takes the person's words instead of a preset, never both.
      if (!many && input.value.trim()) picked[tab] = [];
      other[tab] = input.value;
      sync();
      grow(input);
    };
    sync();
    card.el.replaceChildren(root);
    // Measured once the box is in the document: a detached element has no height to measure, and
    // the first frame is the only one that sizes an untouched box.
    grow(input);
    if (focusTarget === "primary") root.querySelector<HTMLElement>(".foot .primary")?.focus();
    else if (focusTarget !== null) root.querySelector<HTMLElement>(`[data-index="${focusTarget}"]`)?.focus();
    focusTarget = null;
  }

  /** The rows that take focus, in order: the option buttons, then the own-answer box. */
  function rows(): HTMLElement[] {
    return Array.from(card.el.querySelectorAll<HTMLElement>("[data-index]"));
  }

  function moveFocus(step: number) {
    const list = rows();
    if (list.length === 0) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length;
    list[next].focus();
  }

  /** Escape in the own-answer box leaves it for the row above (the footer when there is none); the draft stays. */
  function leaveInput(input: HTMLTextAreaElement) {
    const list = rows();
    const at = list.indexOf(input);
    input.blur();
    (at > 0 ? list[at - 1] : card.el.querySelector<HTMLElement>(".foot .button"))?.focus();
  }

  function onKey(event: KeyboardEvent) {
    if (!card.waiting || card.tool.result || questions.length === 0) return;
    const target = event.target as HTMLElement | null;
    const inInput = target?.tagName === "TEXTAREA";
    if (event.key === "Escape") {
      event.preventDefault();
      if (inInput) leaveInput(target as HTMLTextAreaElement);
      else if (tab > 0) go(tab - 1);
      else card.cancel();
      return;
    }
    if (inInput) {
      // Enter confirms the question and turns the page, or on the last one reaches for Submit;
      // Shift+Enter is a new line, and an input method's Enter only closes its composition.
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (!answered(tab)) return;
        if (last()) {
          // Submit is disabled until every question is answered: then back to the first row, not the body.
          focusTarget = complete() ? "primary" : 0;
          render();
        } else go(tab + 1);
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Tab and Shift+Tab walk the rows as they do every other control; digits are the keyboard's pick.
    const digit = Number(event.key);
    const count = optionsOf(questions[tab]).length;
    if (Number.isInteger(digit) && digit >= 1 && digit <= count + 1) {
      event.preventDefault();
      if (digit <= count) pick(digit - 1, true);
      else card.el.querySelector<HTMLElement>(`[data-index="${count}"]`)?.focus();
    }
  }

  // Pi Web focuses the frame once the card is ready; a focus() made before that did not take.
  function onFrameFocus() {
    if (!card.waiting || card.tool.result || questions.length === 0 || document.activeElement !== document.body) return;
    card.el.querySelector<HTMLElement>("[data-index]")?.focus();
  }

  document.addEventListener("keydown", onKey);
  window.addEventListener("focus", onFrameFocus);
  focusTarget = card.waiting ? 0 : null;
  render();

  return {
    update(next: Card) {
      const wasWaiting = card.waiting;
      if (next.tool.toolCallId !== card.tool.toolCallId) {
        // Another call in this card starts over, focused like a fresh one.
        reset(next);
        focusTarget = card.waiting ? 0 : null;
      } else card = next;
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
