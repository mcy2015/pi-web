// Pi Web's `plan-question` built-in: two tools, one card. @narumitw/pi-plan-mode's
// `plan_mode_question` tool is taken over in web sessions, and a general `ask_user` —
// examples/pi-ask-user's tool, without the option preview — is registered beside it for every
// execution mode. preferPiWebPlanQuestionExtension() (lib/harness/plan-question-prefer.ts)
// drops those packages' registrations of the two tool names once this built-in has registered
// its own; the model then calls this one with the same parameters and reads the same `details`,
// so pi-plan-mode's remaining logic — which knows the tool by name only — goes on working. The
// UI is shared: an ADR 0008 web card (public/web-cards/plan-question/card.ts, resolved for
// `<inline:plan-question>`) answers the `ctx.ui.custom` request, with the pi TUI questionnaire of
// lib/harness/plan-question-questionnaire.ts as the fallback when the card cannot load. Both
// answer in pi-ask-user's shape, `Answer[] | undefined` (lib/harness/plan-question-answers.ts),
// which `plan_mode_question` maps to pi-plan-mode's `answerFor`. Nothing is imported from either
// package: `plan_mode_question`'s parameter schema, texts and result shapes below are copies of
// pi-plan-mode's 0.65.0 (dist/chunks/chunk-55CNQV3Y.ts, "src/question-tool.ts"), and `ask_user`'s
// are copies of examples/pi-ask-user/extension.ts and answers.ts — the unit test pins both against
// their source when it is there.

import { defineTool, type ExtensionFactory, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ASK_USER_TOOL_NAME } from "../tool-presets";
import { WEB_CARD_CHANNEL, WEB_CLAIM_CHANNEL } from "../web-plugins";
import { type Answer, DECLINED, formatAnswers, MAX_OTHER_CHARS, NOT_SHOWN, normalizeAnswers, type Question, prepareArguments, questionsProblem } from "./plan-question-answers";
import { PlanQuestionQuestionnaire } from "./plan-question-questionnaire";

// The name lives in lib/tool-presets.ts (a module with no pi import) so that a tool pin may
// name it — lib/session-tool-selection.ts reads the pinnable names; re-exported for callers.
export { ASK_USER_TOOL_NAME };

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

/** The built-in's card module, relative to `public/web-cards/plan-question/` (ADR 0008): both tools'. */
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
                label: {
                  type: "string",
                  description:
                    "Plain-text label (1-5 words) with no list numbers or bullets. The questionnaire adds the numbers.",
                },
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

/** What the `ask_user` result carries for renderers: the questions, and the answers or null when declined (pi-ask-user's). */
export interface AskUserDetails {
  questions: Question[];
  answers: Answer[] | null;
}

type AskUserResult = {
  content: [{ type: "text"; text: string }];
  details: AskUserDetails;
};

/**
 * `ask_user`'s parameter schema as pi-ask-user registers it (examples/pi-ask-user/extension.ts),
 * a TypeBox object, minus the option `preview` this fork does not take: 1–4 questions; each a
 * `question`, a `header`, 2–4 options of `label` + `description`, and an optional `multiSelect`.
 */
const OptionSchema = Type.Object({
  label: Type.String({ description: "The choice itself, 1 to 5 words. On the option you recommend, if any, end it with \"(Recommended)\" in the user's language" }),
  description: Type.String({ description: "What picking it means, or what it implies" }),
});

const QuestionSchema = Type.Object({
  question: Type.String({ description: "The full question, ending with a question mark" }),
  header: Type.String({ description: "A very short label for the question's tab, at most 12 characters" }),
  options: Type.Array(OptionSchema, {
    minItems: 2,
    maxItems: 4,
    description: "2 to 4 distinct choices. Do not add an \"Other\" choice: the person can always write their own answer",
  }),
  multiSelect: Type.Optional(Type.Boolean({ description: "Let the person pick several options; phrase the question so it says several may apply" })),
});

export const ASK_USER_PARAMS = Type.Object({
  questions: Type.Array(QuestionSchema, { minItems: 1, maxItems: 4, description: "1 to 4 questions, asked together" }),
});

/**
 * The card's (or the TUI fallback's) answer — `Answer[] | undefined`, pi-ask-user's shape, which
 * both question tools share — checked as pi-ask-user's `normalizeAnswers` checks it (one answer
 * per question, only the question's own options, at least one choice each and one at most since
 * pi-plan-mode has no multi-select), then mapped to pi-plan-mode's `answerFor`: a preset option
 * by its label and 1-based index, the person's own words as a custom answer, kept within the
 * package's limit. A set that fails is no answer, so it reads as cancelled.
 *
 * The check is done by position rather than through `normalizeAnswers` because the card hands
 * back the labels as the model wrote them (the tool's raw arguments) while these questions are
 * pi-plan-mode's trimmed copy, and because pi-plan-mode, unlike `questionsProblem`, does not
 * forbid two options with one label: `normalizeAnswers` matches by label text and would read a
 * repeated label as two picks. Each pick is matched to its question's options by exact text,
 * else trimmed, and takes the first option of that label.
 */
export function mapCardAnswers(questions: PlanQuestion[], value: Answer[] | undefined): PlanQuestionAnswer[] | undefined {
  if (!Array.isArray(value) || value.length !== questions.length) return undefined;
  const answers: PlanQuestionAnswer[] = [];
  for (const [index, question] of questions.entries()) {
    const raw = value[index];
    if (!raw || typeof raw !== "object") return undefined;
    const picked: number[] = [];
    if (raw.selected !== undefined) {
      if (!Array.isArray(raw.selected)) return undefined;
      for (const choice of raw.selected) {
        if (typeof choice !== "string") return undefined;
        const trimmed = choice.trim();
        const at = question.options.findIndex((option) => option.label === choice || option.label === trimmed);
        if (at === -1) return undefined;
        if (!picked.includes(at)) picked.push(at);
      }
    }
    // Capped at pi-ask-user's limit, which the test keeps below pi-plan-mode's 4000: one cut is enough.
    const text = typeof raw.other === "string" ? raw.other.trim().slice(0, MAX_OTHER_CHARS) : "";
    const count = picked.length + (text ? 1 : 0);
    if (count === 0 || count > 1) return undefined;
    answers.push(text
      ? answerFor(question, text, { wasCustom: true })
      : answerFor(question, question.options[picked[0]].label, { wasCustom: false, optionIndex: picked[0] + 1 }));
  }
  return answers;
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
 * parameters, then the UI), so the model reads the same reply whatever went wrong. Beside it,
 * `ask_user` — pi-ask-user's tool for every execution mode, which checks the questions, then
 * the UI, and never Plan mode. In place of pi-tui-kit's questionnaire each tool opens a
 * `ctx.ui.custom` request that Pi Web's card claims (ADR 0008), and the TUI questionnaire answers
 * when the card cannot load.
 */
export function createPlanQuestionExtension(): InlineExtension {
  const factory: ExtensionFactory = (pi) => {
    pi.registerTool(defineTool({
      name: PLAN_MODE_QUESTION_TOOL_NAME,
      label: "Plan question",
      description: "Ask one to three structured questions only when the latest effective Plan contract explicitly says /plan mode is active. Tool visibility alone does not activate Plan mode. Never call for ordinary planning requests, the writing-plans skill, roadmaps, checklists, or plan-file work.",
      parameters: PLAN_MODE_QUESTION_PARAMS,
      // It waits for a person, so the model calls it and a codemode script never does: a script's
      // nested call has no card of its own to answer in (the rule examples/pi-ask-user gives its
      // tool). pi-plan-mode's own registration carries no exposure, which reads as direct, and
      // codemode's "only" mode hides every direct tool's declaration from the requests — there the
      // model could not ask at all. With "model-only" the declaration stays, as `ask_user`'s does
      // below; the fork's one departure from the package's registration.
      exposure: "model-only",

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

        const value = await ctx.ui.custom<Answer[] | undefined>((tui, theme, _keybindings, done) => {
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

    pi.registerTool(defineTool({
      name: ASK_USER_TOOL_NAME,
      label: "Ask user",
      description:
        "Ask the user up to four multiple-choice questions and wait for the answers. Use it when a request is "
        + "ambiguous or underspecified and the answer changes what you do next: unclear requirements, a choice "
        + "between approaches with real trade-offs, or a preference only the user can state. Give each question 2 to "
        + "4 concrete options with a short description of what each implies. "
        + "If one option is your recommendation, list it first and end its label with \"(Recommended)\". "
        + "Write the questions, headers and options in the language the user writes in. "
        + "Make each question stand on its own: the user may see only the questions, so name what you are asking "
        + "about in the question itself. "
        + "The user can always answer in their own words instead. "
        + "If they decline, stop and wait for them; do not ask again or guess. "
        + "Do not use it for facts you can find out yourself, for choices with a conventional default, or to ask permission for routine steps. "
        // Pi Web's own sentence (the rest is examples/pi-ask-user's): a person who says 向我提问 wants the
        // card, not the question in prose — GLM answered in prose without it.
        + "Whenever the person asks you to ask them something (\u201c向我提问\u201d, \u201c问我几个问题\u201d, \"ask me\"), use this tool "
        + "rather than writing the question in plain text, and do not restate the questions in prose around the call.",
      promptSnippet: "Ask the user multiple-choice questions when a request is ambiguous and the choice is theirs",
      promptGuidelines: [
        "Use ask_user instead of guessing when a request is ambiguous and the answer changes what you do; ask related questions together in one call.",
        "Use ask_user only for decisions that are the user's to make, not for facts you can find out with your other tools.",
        "Write ask_user's questions and options in the user's language, and mark the option you recommend, if any, as described in the tool.",
        // Pi Web's own (the first three are examples/pi-ask-user's).
        "When the person asks you to ask them a question, call ask_user; never put the questions in plain text instead or repeat them around the call.",
      ],
      parameters: ASK_USER_PARAMS,
      // It waits for a person, so the model calls it and a codemode script never does: a script's
      // nested call has no card or panel of its own to answer in (examples/pi-ask-user's rule).
      exposure: "model-only",
      prepareArguments: (args: unknown) => prepareArguments(args) as { questions: Question[] },
      async execute(toolCallId, params, _signal, _onUpdate, ctx): Promise<AskUserResult> {
        const questions: Question[] = params.questions;
        const problem = questionsProblem(questions);
        if (problem) throw new Error(problem);
        if (!ctx.hasUI) {
          return { content: [{ type: "text", text: NOT_SHOWN }], details: { questions, answers: null } };
        }

        const value = await ctx.ui.custom<Answer[] | undefined>((tui, theme, _keybindings, done) => {
          // Pi Web: its web card answers this request. Sent before the factory's first await.
          pi.events.emit(WEB_CLAIM_CHANNEL, { toolCallId });
          return new PlanQuestionQuestionnaire(questions, theme, () => tui.requestRender(), done);
        });

        // The card's answer comes from the browser: read it as the TUI's would be.
        const answers = value === undefined ? undefined : normalizeAnswers(questions, value);
        const details: AskUserDetails = { questions, answers: answers ?? null };
        return { content: [{ type: "text", text: answers ? formatAnswers(questions, answers) : DECLINED }], details };
      },
    }));

    // Pi Web: draw both tools' calls with this one card, resolved inside public/web-cards/plan-question/.
    pi.events.emit(WEB_CARD_CHANNEL, { tool: PLAN_MODE_QUESTION_TOOL_NAME, entry: PLAN_QUESTION_CARD_ENTRY });
    pi.events.emit(WEB_CARD_CHANNEL, { tool: ASK_USER_TOOL_NAME, entry: PLAN_QUESTION_CARD_ENTRY });
  };
  return { name: PLAN_QUESTION_INLINE_NAME, factory };
}
