// Pi Web's `plan-question` built-in takes @narumitw/pi-plan-mode's `plan_mode_question` over in
// web sessions (lib/harness/plan-question-extension.ts). pi's rule for two extensions that
// register one tool name is first registration wins (ExtensionRunner.getAllRegisteredTools reads
// each extension's public `tools` map in load order), so the built-in comes out on top only once
// the package's registration is gone: preferPiWebPlanQuestionExtension() deletes that one entry
// and nothing else of the package's — `plan_mode_complete`, the `/plan` commands and the event
// handlers stay, and they know the tool by name only. The conflict diagnostic the loader
// recorded against whichever of the two registered second goes too. Applied like
// preferPiWebTodoExtension(), as the outermost layer of the session's extensionsOverride.

import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { PLAN_MODE_QUESTION_TOOL_NAME } from "./plan-question-extension";

/** The npm package whose tool registration this built-in replaces. */
const PLAN_MODE_PACKAGE = "@narumitw/pi-plan-mode";
const PLAN_MODE_PATH_SEGMENT = "pi-plan-mode";

/** The built-in's path as pi loads it (builtin("plan-question", …) in lib/builtin-extensions.ts). */
export const PLAN_QUESTION_BUILTIN_PATH = "builtin:plan-question";

/**
 * The npm package name of a `sourceInfo.source` pi records as `npm:<name>[@version]`. A scoped
 * package keeps its leading `@`, so a version (when present) starts at the *second* `@`.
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
 * Drop pi-plan-mode's `plan_mode_question` once the built-in registered its own, and the
 * conflict diagnostic recorded between them; every other error stays. Only when the built-in
 * is in the result: switched off in the settings or failed to load, it is not there to answer,
 * and the package keeps its own tool (Pi Web then shows its TUI questionnaire in the extension
 * panel, as before this built-in existed). A result without the pair is returned as it is.
 */
export function preferPiWebPlanQuestionExtension(base: LoadExtensionsResult): LoadExtensionsResult {
  if (!base.extensions.some((extension) => extension.path === PLAN_QUESTION_BUILTIN_PATH && extension.tools.has(PLAN_MODE_QUESTION_TOOL_NAME))) {
    return base;
  }
  const planModePaths = new Set<string>();
  for (const extension of base.extensions) {
    if (isPlanModeExtension(extension) && extension.tools.delete(PLAN_MODE_QUESTION_TOOL_NAME)) {
      planModePaths.add(extension.path);
    }
  }
  if (planModePaths.size === 0) return base;
  const participants = new Set([...planModePaths, PLAN_QUESTION_BUILTIN_PATH]);
  return {
    ...base,
    errors: base.errors.filter((error) => {
      if (!participants.has(error.path)) return true;
      const owner = /^Tool "plan_mode_question" conflicts with (.+)$/.exec(error.error)?.[1];
      return owner === undefined || !participants.has(owner);
    }),
  };
}
