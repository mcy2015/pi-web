// Pi Web's `plan-question` built-in: @narumitw/pi-plan-mode's `plan_mode_question` tool, taken
// over in web sessions. preferPiWebPlanQuestionExtension() (lib/harness/plan-question-prefer.ts)
// drops that package's registration of the tool name once this built-in has registered its own;
// the model then calls this one with the same parameters and reads the same `details`, so the
// package's remaining logic — which knows the tool by name only — goes on working. Only the UI
// differs: an ADR 0008 web card (public/web-cards/plan-question/card.ts, resolved for
// `builtin:plan-question`) answers the `ctx.ui.custom` request, with the pi TUI questionnaire of
// lib/harness/plan-question-questionnaire.ts as the fallback when the card cannot load. Nothing
// is imported from the package: the parameter schema, the texts and the result shapes below are
// copies of its 0.59.2 (dist/chunks/chunk-MJV6WNHK.ts, "src/question-tool.ts"), which the unit
// test pins — against the installed package when there is one.

import { defineTool, type ExtensionFactory, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { WEB_CARD_CHANNEL, WEB_CLAIM_CHANNEL } from "../web-plugins";
import { PlanQuestionQuestionnaire } from "./plan-question-questionnaire";

export const PLAN_MODE_QUESTION_TOOL_NAME = "plan_mode_question";

/**
 * The extension's name among the session's inline extensions, and the path pi gives it
 * (`<inline:<name>>`, `resource-loader.js` loadExtensionFactories). An inline extension that is
 * not marked `replaceable` is left alone by pi's `omitReplacedExtensions`, which drops a
 * replaceable one — a `builtin()` — sharing a tool name with a package; so the tool is taken
 * over from here, not from a built-in.
 */
export const PLAN_QUESTION_INLINE_NAME = "plan-question";
export const PLAN_QUESTION_INLINE_PATH = `<inline:${PLAN_QUESTION_INLINE_NAME}>`;

/** The built-in's card module, relative to `public/web-cards/plan-question/` (ADR 0008). */
export const PLAN_QUESTION_CARD_ENTRY = "./card.ts";

/** pi-plan-mode's cap on a free-form answer, which its questionnaire enforces while typing. */
export const MAX_PLAN_MODE_RESPONSE_LENGTH = 4000;

export interface PlanQuestionOption {
  label: string;
  description: string;
}

/** One question as the tool's parameters carry it and its result repeats it: pi-plan-mode's shape. */
export interface PlanQuestion {
  id: string;
  header: string;
  question: string;
  options: PlanQuestionOption[];
}

/**
 * One answer as the card (or the TUI fallback) hands it back: a preset option by its 0-based
 * index, or the person's own words. `undefined` for the whole set means cancelled.
 */
export interface PlanQuestionCardAnswer {
  questionId: string;
  optionIndex?: number;
  text?: string;
}

/** One answer as pi-plan-mode records it (`answerFor`): `optionIndex` is 1-based, for a preset option only. */
export interface PlanQuestionAnswer {
  id: string;
  header: string;
  question: string;
  answer: string;
  wasCustom: boolean;
  optionIndex?: number;
  /** pi-tui-kit's questionnaire can attach one; nothing here collects notes, so it is never set. */
  note?: string;
}

export type PlanQuestionCancelReason = "plan_mode_inactive" | "invalid_input" | "ui_unavailable" | "cancelled";

/** What the result carries for renderers: the questions, and the answers or why there are none. */
export type PlanQuestionDetails =
  | { cancelled: false; questions: PlanQuestion[]; answers: PlanQuestionAnswer[] }
  | { cancelled: true; reason: PlanQuestionCancelReason; questions: PlanQuestion[] };

type PlanQuestionResult = {
  content: [{ type: "text"; text: string }];
  details: PlanQuestionDetails;
};

/**
 * pi-plan-mode's parameter schema, as it registers it: a plain JSON Schema (which is what a
 * TypeBox schema serializes to), so pi validates against, and the model sees, the very same
 * object. 1–3 questions; each needs `id`, `header`, `question` and 2–4 options, every option a
 * `label` and a `description`.
 */
export const PLAN_MODE_QUESTION_PARAMS = {
  type: "object",
  additionalProperties: false,
  required: ["questions"],
  properties: {
    questions: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      description: "Questions to show the user. Prefer 1 and do not exceed 3.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "header", "question", "options"],
        properties: {
          id: {
            type: "string",
            description: "Stable identifier for mapping answers (snake_case).",
          },
          header: {
            type: "string",
            description: "Short header label shown in the UI (12 or fewer chars).",
          },
          question: { type: "string", description: "Single-sentence prompt shown to the user." },
          options: {
            type: "array",
            minItems: 2,
            maxItems: 4,
            description: "Provide 2-4 mutually exclusive choices. Put the recommended option first when there is a clear default.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["label", "description"],
              properties: {
                label: { type: "string", description: "User-facing label (1-5 words)." },
                description: {
                  type: "string",
                  description: "One short sentence explaining impact/tradeoff if selected.",
                },
              },
            },
          },
        },
      },
    },
  },
} as const;

/** The package's own `isRecord`: any non-null object, arrays included, so its error branches are taken the same way. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

/**
 * pi-plan-mode's own check behind the schema: the same 1–3 / 2–4 bounds and, field by field,
 * that the text is a non-empty string once trimmed. Its error texts are the model's to read.
 */
export function normalizePlanModeQuestionParams(input: unknown): { ok: true; questions: PlanQuestion[] } | { ok: false; error: string } {
  if (!isObject(input) || !Array.isArray(input.questions)) {
    return { ok: false, error: "questions must be an array" };
  }
  if (input.questions.length < 1 || input.questions.length > 3) {
    return { ok: false, error: "questions must contain 1-3 items" };
  }
  const questions: PlanQuestion[] = [];
  for (const [questionIndex, rawQuestion] of input.questions.entries()) {
    if (!isObject(rawQuestion)) {
      return { ok: false, error: `question ${questionIndex + 1} must be an object` };
    }
    const id = stringField(rawQuestion.id);
    const header = stringField(rawQuestion.header);
    const question = stringField(rawQuestion.question);
    if (!id || !header || !question) {
      return {
        ok: false,
        error: `question ${questionIndex + 1} requires non-empty id, header, and question`,
      };
    }
    if (!Array.isArray(rawQuestion.options)) {
      return { ok: false, error: `question ${questionIndex + 1} options must be an array` };
    }
    if (rawQuestion.options.length < 2 || rawQuestion.options.length > 4) {
      return { ok: false, error: `question ${questionIndex + 1} options must contain 2-4 items` };
    }
    const options: PlanQuestionOption[] = [];
    for (const [optionIndex, rawOption] of rawQuestion.options.entries()) {
      if (!isObject(rawOption)) {
        return {
          ok: false,
          error: `question ${questionIndex + 1} option ${optionIndex + 1} must be an object`,
        };
      }
      const label = stringField(rawOption.label);
      if (!label) {
        return {
          ok: false,
          error: `question ${questionIndex + 1} option ${optionIndex + 1} requires a label`,
        };
      }
      const description = stringField(rawOption.description);
      if (!description) {
        return {
          ok: false,
          error: `question ${questionIndex + 1} option ${optionIndex + 1} requires a description`,
        };
      }
      options.push({ label, description });
    }
    questions.push({ id, header, question, options });
  }
  return { ok: true, questions };
}

function formatPlanModeQuestionPayload(payload: unknown): string {
  return JSON.stringify(payload, null, 2);
}

/** pi-plan-mode's `answerFor`: the question repeated around the answer, the option index only for a preset option. */
function answerFor(question: PlanQuestion, answer: string, options: { wasCustom: boolean; optionIndex?: number; note?: string }): PlanQuestionAnswer {
  const result: PlanQuestionAnswer = {
    id: question.id,
    header: question.header,
    question: question.question,
    answer,
    wasCustom: options.wasCustom,
  };
  if (options.optionIndex !== undefined) result.optionIndex = options.optionIndex;
  if (options.note !== undefined) result.note = options.note;
  return result;
}

function planModeQuestionAnswered(questions: PlanQuestion[], answers: PlanQuestionAnswer[]): PlanQuestionResult {
  return {
    content: [{ type: "text", text: formatPlanModeQuestionPayload({ cancelled: false, answers }) }],
    details: { cancelled: false, questions, answers },
  };
}

function planModeQuestionCancelled(questions: PlanQuestion[], reason: PlanQuestionCancelReason, message: string): PlanQuestionResult {
  return {
    content: [{ type: "text", text: formatPlanModeQuestionPayload({ cancelled: true, reason, message }) }],
    details: { cancelled: true, reason, questions },
  };
}

/**
 * The card's answer, checked against its questions as pi-plan-mode checks its questionnaire's:
 * one answer per question, named by `questionId`; a custom answer carries text and no option
 * index, a preset one a valid index and no text. A malformed set throws the same errors the
 * package's would; a custom answer that is blank is no answer, so the set reads as cancelled.
 */
export function mapCardAnswers(questions: PlanQuestion[], value: PlanQuestionCardAnswer[] | undefined): PlanQuestionAnswer[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length !== questions.length) {
    throw new Error("Questionnaire returned an incomplete answer set");
  }
  // Questions may share an id (nothing forbids it): each answer then takes the first of their
  // indices not taken yet, as the package maps answers by position.
  const indicesById = new Map<string, number[]>();
  for (const [index, question] of questions.entries()) {
    const indices = indicesById.get(question.id);
    if (indices) indices.push(index);
    else indicesById.set(question.id, [index]);
  }
  const choices = new Map<number, { text: string } | { optionIndex: number }>();
  for (const raw of value) {
    const indices = isObject(raw) && typeof raw.questionId === "string" ? indicesById.get(raw.questionId) : undefined;
    const index = indices?.find((candidate) => !choices.has(candidate));
    if (index === undefined) {
      throw new Error(indices ? "Questionnaire returned duplicate answers" : "Questionnaire returned an answer for an unknown question");
    }
    if (raw.text !== undefined) {
      if (typeof raw.text !== "string" || raw.optionIndex !== undefined) {
        throw new Error("Questionnaire returned a custom answer with an option index");
      }
      if (!raw.text.trim()) return undefined;
      choices.set(index, { text: raw.text.slice(0, MAX_PLAN_MODE_RESPONSE_LENGTH) });
    } else {
      const optionIndex = raw.optionIndex;
      if (typeof optionIndex !== "number" || !Number.isInteger(optionIndex) || !questions[index].options[optionIndex]) {
        throw new Error("Questionnaire returned an invalid selected option");
      }
      choices.set(index, { optionIndex });
    }
  }
  return questions.map((question, index) => {
    const choice = choices.get(index);
    if (!choice) throw new Error("Questionnaire returned an incomplete answer set");
    return "text" in choice
      ? answerFor(question, choice.text, { wasCustom: true })
      : answerFor(question, question.options[choice.optionIndex].label, { wasCustom: false, optionIndex: choice.optionIndex + 1 });
  });
}

/**
 * Whether the branch's newest `plan-mode-state` entry has Plan mode on. The package checks its
 * own state's `enabled` flag and nothing else, so this reads that flag and nothing else: the
 * five statuses derivePlanState() tells the Plan panel are for display, not for admission. The
 * newest entry is the one that counts even when its data is not a record, as the package's
 * restore reads a malformed entry as off.
 */
export function planModeEnabled(entries: readonly unknown[]): boolean {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
    if (entry?.type !== "custom" || entry.customType !== "plan-mode-state") continue;
    const data = entry.data;
    return typeof data === "object" && data !== null && (data as { enabled?: unknown }).enabled === true;
  }
  return false;
}

/**
 * The `plan-question` inline extension: named, so pi lists it as `<inline:plan-question>` and
 * preferPiWebPlanQuestionExtension (lib/harness/plan-question-prefer.ts) can find it. It
 * registers `plan_mode_question` with pi-plan-mode's name, description, schema and result
 * shapes; the order of its checks is the package's too (Plan mode off comes first, then the
 * parameters, then the UI), so the model reads the same reply whatever went wrong. In place of
 * pi-tui-kit's questionnaire the tool opens a `ctx.ui.custom` request that Pi Web's card
 * claims (ADR 0008), and the TUI questionnaire answers when the card cannot load.
 */
export function createPlanQuestionExtension(): InlineExtension {
  const factory: ExtensionFactory = (pi) => {
    pi.registerTool(defineTool({
      name: PLAN_MODE_QUESTION_TOOL_NAME,
      label: "Plan question",
      description: "Ask one to three structured questions only when the latest effective Plan contract explicitly says /plan mode is active. Tool visibility alone does not activate Plan mode. Never call for ordinary planning requests, the writing-plans skill, roadmaps, checklists, or plan-file work.",
      parameters: PLAN_MODE_QUESTION_PARAMS,

      async execute(toolCallId, params, _signal, _onUpdate, ctx) {
        const branch = () => ctx.sessionManager.getBranch();
        if (!planModeEnabled(branch())) {
          return planModeQuestionCancelled(
            [],
            "plan_mode_inactive",
            "Error: plan_mode_question is only available while Plan mode is active.",
          );
        }
        const parsed = normalizePlanModeQuestionParams(params);
        if (!parsed.ok) {
          return planModeQuestionCancelled([], "invalid_input", `Error: ${parsed.error}`);
        }
        if (!ctx.hasUI) {
          return planModeQuestionCancelled(
            parsed.questions,
            "ui_unavailable",
            "Unable to ask Plan-mode questions because interactive UI is not available.",
          );
        }

        const value = await ctx.ui.custom<PlanQuestionCardAnswer[] | undefined>((tui, theme, _keybindings, done) => {
          // Pi Web: its web card answers this request. Sent before the factory's first await.
          pi.events.emit(WEB_CLAIM_CHANNEL, { toolCallId });
          return new PlanQuestionQuestionnaire(parsed.questions, theme, () => tui.requestRender(), done);
        });

        // Plan mode may have been switched off while the question was open, as the package re-checks too.
        if (!planModeEnabled(branch())) {
          return planModeQuestionCancelled(
            parsed.questions,
            "plan_mode_inactive",
            "Plan-mode question cancelled because Plan mode is no longer active.",
          );
        }
        const answers = mapCardAnswers(parsed.questions, value);
        if (answers === undefined) {
          return planModeQuestionCancelled(parsed.questions, "cancelled", "User cancelled the Plan-mode question prompt.");
        }
        return planModeQuestionAnswered(parsed.questions, answers);
      },
    }));

    // Pi Web: draw plan_mode_question's calls with this card, resolved inside public/web-cards/plan-question/.
    pi.events.emit(WEB_CARD_CHANNEL, { tool: PLAN_MODE_QUESTION_TOOL_NAME, entry: PLAN_QUESTION_CARD_ENTRY });
  };
  return { name: PLAN_QUESTION_INLINE_NAME, factory };
}
