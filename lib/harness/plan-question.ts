// The `plan_mode_question` tool's questionnaire as the Plan question card
// reads it. It follows @narumitw/pi-tui-kit@0.75.0's `runRpcQuestionnaire`
// (read only; nothing is imported from that package): in RPC mode the kit
// asks each question through `ctx.ui.select` with `title`
// `${sanitizeTerminalText(header)}: ${sanitizeTerminalText(prompt)}` and
// `options[i]` `${i + 1}. ${label}${description ? ` — ${description}` : ""}`
// (U+2014 with a space each side), plus a last row
// `${options.length + 1}. Other (free-form)` when custom answers are
// allowed, and takes the Other answer through `ctx.ui.editor` with `title`
// `sanitizeTerminalText(prompt)` alone. Header and prompt are the model's
// text, checked non-empty only, so a header may hold ": "; the split is at
// the first one, nothing here is trimmed before it is handed on (the card
// trims for display), and a wrong split is display-only since the card
// always sends back the original option string. A shape this module does
// not know reads as `undefined` or `false`; nothing here throws.
// Client-safe (no node:* import, no RegExp lookbehind): the server tags
// `extension_ui_request`s with the tracker, the client narrows them with
// `isPlanQuestionRequest`. Cancellation is not here: the server's
// parseResponse maps `{ cancelled: true }` to `undefined`, the kit's "back".

import type { ExtensionUiRequest } from "../types";

export const PLAN_QUESTION_TOOL_NAME = "plan_mode_question";

export interface PlanQuestionOption {
  label: string;
  description?: string;
}

/** A tagged select's `title` and `options` parsed: `options` leaves the Other
 *  row out, `otherIndex` points at it in the request's own `options`. */
export interface PlanQuestionSelect {
  header: string;
  prompt: string;
  options: PlanQuestionOption[];
  otherIndex?: number;
}

/** A tagged editor (the Other answer): the header is the select's. */
export interface PlanQuestionCustom {
  header: string;
  prompt: string;
}

/** The slice of a running tool call the tagging reads. */
export interface ActiveToolEventsLike {
  start: { toolName?: unknown };
}

/** A tagged request: the upstream variant with the server's `planQuestion`.
 *  The card takes only these two; until `lib/types.ts` lists the field the
 *  intersection adds it. */
export type PlanQuestionSelectRequest = Extract<ExtensionUiRequest, { method: "select" }> & {
  planQuestion: PlanQuestionSelect;
};
export type PlanQuestionEditorRequest = Extract<ExtensionUiRequest, { method: "editor" }> & {
  planQuestion: PlanQuestionCustom;
};
export type PlanQuestionRequest = PlanQuestionSelectRequest | PlanQuestionEditorRequest;

export interface PlanQuestionTracker {
  /** Tags a select: `{ planQuestion }` when `plan_mode_question` runs and the
   *  strings read as one of its questions, `{}` otherwise. A hit is
   *  remembered for the editor that may follow. */
  tagSelect(title: string, options: readonly string[], active: Iterable<ActiveToolEventsLike>): { planQuestion?: PlanQuestionSelect };
  /** Tags an editor: `{ planQuestion: { header, prompt } }` when the tool
   *  still runs and `title` is the remembered select's prompt, `{}`
   *  otherwise. The memory stays: the kit reopens the editor over its
   *  length limit, and the next select replaces it. */
  tagEditor(title: string, active: Iterable<ActiveToolEventsLike>): { planQuestion?: PlanQuestionCustom };
}

/** The kit's Other row, numbered or not: the number is the row's own
 *  `${index + 1}. ` prefix, checked before this. */
const OTHER_ROW = /^\d+\. Other \(free-form\)$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The question a select's `title` and `options` encode, or undefined when
 * they are not the kit's: `title` split at its first ": " into a header and
 * a prompt that both trim to something (kept as they are), at least two
 * options numbered `1. `, `2. `, … from the first, each split at its first
 * " — " into a label that trims to something and a description. A last row
 * matching the Other row is left out of `options` and named by
 * `otherIndex`. A title or a row that is not a string reads as not the kit's:
 * the server calls this for every select while `plan_mode_question` runs, and
 * another extension's call is not typed here.
 */
export function parsePlanQuestionSelect(title: string, options: readonly string[]): PlanQuestionSelect | undefined {
  if (typeof title !== "string" || !Array.isArray(options)) return undefined;
  const separator = title.indexOf(": ");
  if (separator < 0) return undefined;
  const header = title.slice(0, separator);
  const prompt = title.slice(separator + 2);
  if (header.trim() === "" || prompt.trim() === "") return undefined;
  if (options.length < 2) return undefined;
  const parsed: PlanQuestionOption[] = [];
  for (let i = 0; i < options.length; i += 1) {
    const row = options[i];
    const prefix = `${i + 1}. `;
    if (typeof row !== "string" || !row.startsWith(prefix)) return undefined;
    if (i === options.length - 1 && OTHER_ROW.test(row)) {
      return { header, prompt, options: parsed, otherIndex: i };
    }
    const text = row.slice(prefix.length);
    const dash = text.indexOf(" — ");
    const label = dash < 0 ? text : text.slice(0, dash);
    if (label.trim() === "") return undefined;
    const description = dash < 0 ? "" : text.slice(dash + 3);
    parsed.push(description ? { label, description } : { label });
  }
  return { header, prompt, options: parsed };
}

/** Whether `plan_mode_question` is among the running tool calls. The events
 *  are weakly typed on the server, so `toolName` must be a string to count. */
export function hasActivePlanQuestionTool(active: Iterable<ActiveToolEventsLike>): boolean {
  for (const item of active) {
    const toolName = item?.start?.toolName;
    if (typeof toolName === "string" && toolName === PLAN_QUESTION_TOOL_NAME) return true;
  }
  return false;
}

/**
 * The per-session tracker the server's `createExtensionUiContext` spreads
 * into its select and editor requests. It holds the last select that read as
 * a question while `plan_mode_question` ran; an editor is that question's
 * Other answer when its `title` is the tail of that select's `title` after a
 * ": " (the kit builds the one from the same sanitized prompt as the other,
 * so a header holding ": " changes nothing). A stale memory can only add a
 * tag, never block one; the next select replaces it.
 */
export function createPlanQuestionTracker(): PlanQuestionTracker {
  let lastSelectTitle: string | undefined;
  let lastParsed: PlanQuestionSelect | undefined;
  return {
    tagSelect(title, options, active) {
      if (!hasActivePlanQuestionTool(active)) return {};
      const parsed = parsePlanQuestionSelect(title, options);
      if (parsed === undefined) return {};
      lastSelectTitle = title;
      lastParsed = parsed;
      return { planQuestion: parsed };
    },
    tagEditor(title, active) {
      if (!hasActivePlanQuestionTool(active)) return {};
      if (lastSelectTitle === undefined || lastParsed === undefined) return {};
      if (!lastSelectTitle.endsWith(": " + title)) return {};
      return { planQuestion: { header: lastParsed.header, prompt: lastParsed.prompt } };
    },
  };
}

/**
 * Whether an `extension_ui_request` carries a well-shaped `planQuestion` for
 * its method: the client's guard before it draws the card instead of the
 * generic select or editor. Reads the field through a cast that narrows the
 * union's other variants away: confirm, input and custom carry no such field,
 * and the tagged select and editor carry the same shape as the named types.
 * The lengths are cross-checked against the request's own `options` so that a
 * mismatched tag can never make the card answer with `undefined`.
 */
export function isPlanQuestionRequest(request: ExtensionUiRequest): request is PlanQuestionRequest {
  const planQuestion = (request as { planQuestion?: unknown }).planQuestion;
  if (!isObject(planQuestion)) return false;
  if (typeof planQuestion.header !== "string" || typeof planQuestion.prompt !== "string") return false;
  if (request.method === "editor") return true;
  if (request.method !== "select") return false;
  if (!Array.isArray(planQuestion.options)) return false;
  for (const option of planQuestion.options) {
    if (!isObject(option) || typeof option.label !== "string") return false;
    if (option.description !== undefined && typeof option.description !== "string") return false;
  }
  // Every button answers with request.options[index]: the presets take the parsed
  // options' own indexes, the Other button takes otherIndex, so both must exist.
  if (planQuestion.options.length > request.options.length) return false;
  const otherIndex = planQuestion.otherIndex;
  if (otherIndex !== undefined) {
    if (typeof otherIndex !== "number" || !Number.isInteger(otherIndex) || otherIndex < 0 || otherIndex >= request.options.length) return false;
  }
  return true;
}
