// Pi Web's `plan-question` inline extension takes two tools over from npm packages in web
// sessions (lib/harness/plan-question-extension.ts): @narumitw/pi-plan-mode's `plan_mode_question`
// and @agegr/pi-ask-user's `ask_user`. pi's rule for two extensions that register one tool name
// is first registration wins (ExtensionRunner.getAllRegisteredTools reads each extension's public
// `tools` map in load order), and the packages come before the inline factories, so the inline
// one comes out on top only once the package's registration is gone:
// preferPiWebPlanQuestionExtension() deletes those entries and nothing else of the packages' —
// `plan_mode_complete`, the `/plan` commands, the event handlers, `/ask-user-demo` stay, and
// pi-plan-mode's logic knows the tool by name only. Each tool is handled on its own, gated on the
// inline extension carrying it. The conflict diagnostic the loader recorded between whichever of
// a pair registered second goes too. Applied like preferPiWebTodoExtension(), as the outermost
// layer of the session's extensionsOverride.
//
// Not a built-in: pi's omitReplacedExtensions (resource-loader.js) drops a `replaceable`
// extension — what builtin() makes — that shares a tool name with a package, before
// extensionsOverride runs, so a built-in never reaches this function. An inline extension that
// is not `replaceable` is left alone.

import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { ASK_USER_TOOL_NAME, PLAN_MODE_QUESTION_TOOL_NAME, PLAN_QUESTION_INLINE_PATH } from "./plan-question-extension";

/** The npm package whose tool registration this inline extension replaces. */
const PLAN_MODE_PACKAGE = "@narumitw/pi-plan-mode";
const PLAN_MODE_PATH_SEGMENT = "pi-plan-mode";
/** The other one: examples/pi-ask-user as it is published. */
const ASK_USER_PACKAGE = "@agegr/pi-ask-user";
const ASK_USER_PATH_SEGMENT = "pi-ask-user";

/** The inline extension's path as pi names it (`<inline:plan-question>`, see the extension). */
export const PLAN_QUESTION_INLINE_EXTENSION_PATH = PLAN_QUESTION_INLINE_PATH;

/**
 * The npm package name of a `sourceInfo.source` pi records as `npm:<name>[@version]`. A scoped
 * package keeps its leading `@`, so a version (when present) starts at the *second* `@`. At the
 * time extensionsOverride runs, sourceInfo still says `local` for a package (pi's
 * applyExtensionSourceInfo comes after), so in practice the path segment below is what
 * identifies the package; this stays for a loader that orders the two the other way.
 */
function npmPackageName(source: string): string {
  const name = source.replace(/^npm:/, "");
  const versionAt = name.indexOf("@", 1);
  return versionAt === -1 ? name : name.slice(0, versionAt);
}

function isPlanModeExtension(extension: { path: string; sourceInfo?: { source?: string } }): boolean {
  if (npmPackageName(extension.sourceInfo?.source ?? "") === PLAN_MODE_PACKAGE) return true;
  const pathSegments = extension.path.replaceAll("\\", "/").split("/");
  return pathSegments.some((segment) => segment === PLAN_MODE_PATH_SEGMENT);
}

function isAskUserExtension(extension: { path: string; sourceInfo?: { source?: string } }): boolean {
  if (npmPackageName(extension.sourceInfo?.source ?? "") === ASK_USER_PACKAGE) return true;
  const pathSegments = extension.path.replaceAll("\\", "/").split("/");
  return pathSegments.some((segment) => segment === ASK_USER_PATH_SEGMENT);
}

/**
 * Drop the packages' `plan_mode_question` and `ask_user` once the inline extension registered
 * its own of each, and the conflict diagnostics recorded between them; every other error stays.
 * Each tool only when the inline extension carries it, and the inline extension only when it is
 * in the result: it is not there in a chat-only or side-chat session, and then the packages keep
 * their own tools (Pi Web then shows pi-plan-mode's TUI questionnaire in the extension panel, as
 * before this extension existed). A result without a pair is returned as it is.
 */
export function preferPiWebPlanQuestionExtension(base: LoadExtensionsResult): LoadExtensionsResult {
  const inline = base.extensions.find((extension) => extension.path === PLAN_QUESTION_INLINE_EXTENSION_PATH);
  if (!inline) return base;
  const replaced = new Set<string>();
  if (inline.tools.has(PLAN_MODE_QUESTION_TOOL_NAME)) {
    for (const extension of base.extensions) {
      if (isPlanModeExtension(extension) && extension.tools.delete(PLAN_MODE_QUESTION_TOOL_NAME)) replaced.add(extension.path);
    }
  }
  if (inline.tools.has(ASK_USER_TOOL_NAME)) {
    for (const extension of base.extensions) {
      if (isAskUserExtension(extension) && extension.tools.delete(ASK_USER_TOOL_NAME)) replaced.add(extension.path);
    }
  }
  if (replaced.size === 0) return base;
  const participants = new Set([...replaced, PLAN_QUESTION_INLINE_EXTENSION_PATH]);
  return {
    ...base,
    errors: base.errors.filter((error) => {
      if (!participants.has(error.path)) return true;
      const owner = /^Tool "(?:plan_mode_question|ask_user)" conflicts with (.+)$/.exec(error.error)?.[1];
      return owner === undefined || !participants.has(owner);
    }),
  };
}
