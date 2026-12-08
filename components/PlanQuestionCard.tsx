"use client";

import { useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import type {
  PlanQuestionEditorRequest,
  PlanQuestionRequest,
  PlanQuestionSelectRequest,
} from "@/lib/harness/plan-question";

export { isPlanQuestionRequest } from "@/lib/harness/plan-question";

// The content of the Plan question card (fork-local): what ExtensionDialog shows in
// its shell instead of its generic select or editor once the server has tagged an
// extension_ui_request as a `plan_mode_question` prompt (lib/harness/plan-question.ts).
// Three rules of the kit's protocol shape it (docs/agents/harness.md):
// - A button answers with the request's own `options[i]` string, number prefix and
//   " — description" included: the kit finds the chosen row by that whole string. The
//   parsed label and description are for display only, and the Other button shows a
//   translated word while answering with the kit's row.
// - The Other answer goes out as typed, and never empty: pi-plan-mode reads an empty
//   answer as cancelling the whole questionnaire, so Send stays disabled until the
//   draft has a non-blank character. Cancel and Escape keep their cancel meaning.
// - The shell unmounts a request the moment it is answered and mounts the next one
//   (the Other editor, the next question) fresh, so a draft needs no reset: the parent
//   keys this body by the request id.
// The arrow-key navigation is the shell's own (ChatWindow.tsx, the select branch),
// copied so the shell gets no further fork touchpoint; re-check it after an upstream
// merge. Client-safe: no node import, no RegExp lookbehind (old Safari 16.2).

/** What the card answers through the shell's `onRespond`: a value, or a cancel. */
export type PlanQuestionResponse = { value: string } | { confirmed: boolean } | { cancelled: true };
export type PlanQuestionRespond = (request: PlanQuestionRequest, response: PlanQuestionResponse) => void;

/** Past this many characters the editor shows a length hint: the kit reopens the
 *  editor with a warning past its own limit, which the hint leaves unnamed. */
const LENGTH_HINT_AFTER = 3600;

/** The string option `index` answers with: the request's own row, which the kit
 *  looks the selection up by. Parsed labels never go back. */
export function planQuestionOptionValue(request: PlanQuestionSelectRequest, index: number): string {
  return request.options[index];
}

/** The card's heading: the header as a small accent label, the prompt as the text. */
export function PlanQuestionTitle({ request }: { request: PlanQuestionRequest }) {
  return (
    <div style={{ display: "grid", gap: 3 }}>
      <div style={{ color: "var(--accent)", fontSize: 11, fontWeight: 650, overflowWrap: "anywhere" }}>
        {request.planQuestion.header.trim()}
      </div>
      <div style={{ color: "var(--text)", fontSize: 14, fontWeight: 650, lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {request.planQuestion.prompt}
      </div>
    </div>
  );
}

export function PlanQuestionBody({ request, onRespond }: { request: PlanQuestionRequest; onRespond: PlanQuestionRespond }) {
  return request.method === "editor"
    ? <PlanQuestionEditor request={request} onRespond={onRespond} />
    : <PlanQuestionOptions request={request} onRespond={onRespond} />;
}

const optionStyle: CSSProperties = {
  width: "100%",
  padding: "9px 10px",
  borderRadius: 7,
  border: "1px solid var(--border)",
  background: "var(--bg-panel)",
  color: "var(--text)",
  cursor: "pointer",
  textAlign: "left",
  fontSize: 13,
  overflowWrap: "anywhere",
  // Match the shell's scroller padding so keyboard navigation never parks the option
  // flush against the edge, where whole-pixel scroll snapping and overflow clipping
  // cut off its focus ring.
  scrollMargin: 14,
};

function PlanQuestionOptions({ request, onRespond }: { request: PlanQuestionSelectRequest; onRespond: PlanQuestionRespond }) {
  const { t } = useI18n();
  const { options, otherIndex } = request.planQuestion;
  return (
    <div
      data-plan-question="select"
      onKeyDown={(event) => {
        if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-extension-option]"));
        const index = buttons.indexOf(event.target as HTMLElement);
        if (index < 0) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0
          : event.key === "End" ? buttons.length - 1
          : (index + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus({ preventScroll: true });
        buttons[next].scrollIntoView({ block: "nearest" });
      }}
      style={{ display: "grid", gap: 8 }}
    >
      {options.map((option, index) => (
        <PlanOptionButton
          key={request.options[index]}
          request={request}
          index={index}
          label={option.label}
          description={option.description}
          autoFocus={index === 0}
          onRespond={onRespond}
        />
      ))}
      {otherIndex !== undefined && (
        <PlanOptionButton
          key={request.options[otherIndex]}
          request={request}
          index={otherIndex}
          label={t("harness.planQuestion.other")}
          autoFocus={false}
          onRespond={onRespond}
        />
      )}
    </div>
  );
}

function PlanOptionButton({
  request,
  index,
  label,
  description,
  autoFocus,
  onRespond,
}: {
  request: PlanQuestionSelectRequest;
  /** The row's index in the request's own `options`: what the button answers with. */
  index: number;
  label: string;
  description?: string;
  autoFocus: boolean;
  onRespond: PlanQuestionRespond;
}) {
  return (
    <button
      type="button"
      data-extension-option
      data-plan-option={index}
      autoFocus={autoFocus}
      onClick={() => onRespond(request, { value: planQuestionOptionValue(request, index) })}
      style={optionStyle}
    >
      <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
      {description && <div style={{ marginTop: 2, fontSize: 13, color: "var(--text-muted)" }}>{description}</div>}
    </button>
  );
}

function PlanQuestionEditor({ request, onRespond }: { request: PlanQuestionEditorRequest; onRespond: PlanQuestionRespond }) {
  const { t } = useI18n();
  // The kit reopens the editor with the over-long answer as the draft, so a prefill is
  // the user's own text to shorten, not a default to clear.
  const [draft, setDraft] = useState(request.prefill ?? "");
  const send = () => {
    if (!draft.trim()) return;
    onRespond(request, { value: draft });
  };
  return (
    <div data-plan-question="editor" style={{ display: "grid", gap: 8 }}>
      <textarea
        autoFocus
        aria-label={t("harness.planQuestion.customAnswer")}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) send();
        }}
        style={{
          width: "100%",
          // Shorter than the shell's editor so that a phone's keyboard leaves it on screen.
          minHeight: 120,
          maxHeight: "40vh",
          padding: 10,
          borderRadius: 7,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          color: "var(--text)",
          outline: "none",
          resize: "vertical",
          fontSize: 13,
          lineHeight: 1.55,
          fontFamily: "var(--font-mono)",
        }}
      />
      <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
        {draft.length > LENGTH_HINT_AFTER && (
          <span style={{ flex: 1, minWidth: 0, fontSize: 11, color: "var(--text-dim)", overflowWrap: "anywhere" }}>
            {t("harness.planQuestion.lengthHint", { count: draft.length })}
          </span>
        )}
        <button
          type="button"
          disabled={!draft.trim()}
          onClick={send}
          style={{
            padding: "6px 10px",
            borderRadius: 6,
            border: "1px solid var(--accent)",
            background: "var(--accent)",
            color: "var(--accent-contrast)",
            cursor: draft.trim() ? "pointer" : "not-allowed",
            opacity: draft.trim() ? 1 : 0.5,
          }}
        >
          {t("harness.planQuestion.send")}
        </button>
      </div>
    </div>
  );
}
