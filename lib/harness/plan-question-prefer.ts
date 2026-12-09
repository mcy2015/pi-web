// Pi Web's `plan-question` inline extension takes @narumitw/pi-plan-mode's `plan_mode_question` over
// in web sessions (lib/harness/plan-question-extension.ts). pi's rule for two extensions that
// register one tool name is first registration wins (ExtensionRunner.getAllRegisteredTools reads
// each extension's public `tools` map in load order), and the packages come before the inline
// factories, so the inline one comes out on top only once the package's registration is gone:
// preferPiWebPlanQuestionExtension() deletes that one entry and nothing else of the package's —
// `plan_mode_complete`, the `/plan` commands and the event handlers stay, and they know the
// tool by name only. The conflict diagnostic the loader recorded against whichever of the two
// registered second goes too. Applied like preferPiWebTodoExtension(), as the outermost layer of
// the session's extensionsOverride.
//
// Not a built-in: pi's omitReplacedExtensions (resource-loader.js) drops a `replaceable`
// extension — what builtin() makes — that shares a tool name with a package, before
// extensionsOverride runs, so a built-in never reaches this function. An inline extension that
// is not `replaceable` is left alone.

import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { PLAN_MODE_QUESTION_TOOL_NAME, PLAN_QUESTION_INLINE_PATH } from "./plan-question-extension";

/** The npm package whose tool registration this inline extension replaces. */
const PLAN_MODE_PACKAGE = "@narumitw/pi-plan-mode";
const PLAN_MODE_PATH_SEGMENT = "pi-plan-mode";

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

/**
 * Drop pi-plan-mode's `plan_mode_question` once the inline extension registered its own, and
 * the conflict diagnostic recorded between them; every other error stays. Only when the inline
 * extension is in the result: it is not there in a chat-only or side-chat session, and then the
 * package keeps its own tool (Pi Web then shows its TUI questionnaire in the extension panel,
 * as before this extension existed). A result without the pair is returned as it is.
 */
export function preferPiWebPlanQuestionExtension(base: LoadExtensionsResult): LoadExtensionsResult {
  if (!base.extensions.some((extension) => extension.path === PLAN_QUESTION_INLINE_EXTENSION_PATH && extension.tools.has(PLAN_MODE_QUESTION_TOOL_NAME))) {
    return base;
  }
  const planModePaths = new Set<string>();
  for (const extension of base.extensions) {
    if (isPlanModeExtension(extension) && extension.tools.delete(PLAN_MODE_QUESTION_TOOL_NAME)) {
      planModePaths.add(extension.path);
    }
  }
  if (planModePaths.size === 0) return base;
  const participants = new Set([...planModePaths, PLAN_QUESTION_INLINE_EXTENSION_PATH]);
  return {
    ...base,
    errors: base.errors.filter((error) => {
      if (!participants.has(error.path)) return true;
      const owner = /^Tool "plan_mode_question" conflicts with (.+)$/.exec(error.error)?.[1];
      return owner === undefined || !participants.has(owner);
    }),
  };
}
