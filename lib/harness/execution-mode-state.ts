import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { ASK_USER_TOOL_NAME, PRESET_READ_ONLY } from "../tool-presets";
import type { SessionEntry } from "../types";

/**
 * The fork's execution modes (docs/agents/harness.md). `default`, `confirm`, `auto-edit` and
 * `full` pin no tools: the session follows its tool selection as before, and the approval
 * gate (T2) tells them apart. `ask` and `plan` pin a read-only loadout; `ask` adds `ask_user`,
 * the plan-question built-in's general question tool; `plan` adds `bash` for plan-mode's own
 * helpers.
 */
export type ExecutionMode = "default" | "ask" | "plan" | "confirm" | "auto-edit" | "full";

export const EXECUTION_MODE_TYPE = "pi-web:execution-mode";

const EXECUTION_MODES: readonly ExecutionMode[] = ["default", "ask", "plan", "confirm", "auto-edit", "full"];

/** The session entry's data. Like every pi-web entry it carries a version. */
export interface SessionExecutionModeData {
  version: 1;
  mode: ExecutionMode;
}

export function isExecutionMode(value: unknown): value is ExecutionMode {
  return typeof value === "string" && (EXECUTION_MODES as readonly string[]).includes(value);
}

/** A valid mode name, or undefined for anything else (absent, misspelt, wrong type). */
export function parseExecutionMode(value: unknown): ExecutionMode | undefined {
  return isExecutionMode(value) ? value : undefined;
}

function parseExecutionModeData(data: unknown): ExecutionMode | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const candidate = data as { version?: unknown; mode?: unknown };
  if (candidate.version !== 1) return undefined;
  return parseExecutionMode(candidate.mode);
}

/**
 * The newest valid `pi-web:execution-mode` entry on the branch, read like
 * `readSessionToolSelection`: malformed entries are skipped, and undefined means the session
 * never chose a mode, which is the `default` mode.
 */
export function readSessionExecutionMode(entries: readonly SessionEntry[]): ExecutionMode | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type !== "custom" || entry.customType !== EXECUTION_MODE_TYPE) continue;
    const mode = parseExecutionModeData(entry.data);
    if (mode === undefined) continue;
    return mode;
  }
  return undefined;
}

export function appendSessionExecutionMode(sm: SessionManager, mode: ExecutionMode): void {
  sm.appendCustomEntry(EXECUTION_MODE_TYPE, { version: 1, mode } satisfies SessionExecutionModeData);
}

/**
 * The tool pin a mode puts on the session, or undefined when it leaves the current selection
 * alone (`default`, `confirm`, `auto-edit`, `full`). A fresh array every time: the pin is
 * persisted and the presets are shared constants.
 */
export function executionModeToolNames(mode: ExecutionMode): string[] | undefined {
  switch (mode) {
    case "ask":
      // The fork's own question tool rides along: the `ask` mode is for asking, in both directions.
      return [...PRESET_READ_ONLY, ASK_USER_TOOL_NAME];
    case "plan":
      return [...PRESET_READ_ONLY, "bash"];
    default:
      return undefined;
  }
}
