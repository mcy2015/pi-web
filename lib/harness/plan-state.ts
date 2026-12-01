// The session's plan-mode state as the Plan panel sees it: derived from the
// entries of the current branch, never fetched or stored on its own. It
// follows @narumitw/pi-plan-mode's session protocol (read only; nothing is
// imported from that package): the `plan-mode-state` custom entry whose data
// is its PlanModeState (`enabled`, `latestPlan`, `awaitingAction`,
// `savedPlan.plan`, `activeImplementation.plan`, …), the
// `plan-mode-transition` custom message carrying `details.mode`, and the
// `plan_mode_complete` tool result whose `details` are
// `{ version: 1, source: "plan_mode_complete", plan }`. A shape this module
// does not know reads as `unknown` and nothing here throws. Plan files are
// the `plan-files` extension's: `<cwd>/<planDir>/<date>_<sessionId>.md`.
// Server-side (node:fs): client code takes the types only.

import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SessionEntry } from "../types";

export const PLAN_MODE_STATE_TYPE = "plan-mode-state";
export const PLAN_MODE_TRANSITION_TYPE = "plan-mode-transition";
export const PLAN_MODE_COMPLETE_TOOL_NAME = "plan_mode_complete";

export type PlanStatus = "off" | "planning" | "ready" | "saved" | "implementing" | "unknown";

export interface PlanState {
  status: PlanStatus;
  planMarkdown?: string;
  transition?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value the newest well-shaped entry yields, walking the branch from its
 *  end; an entry `pick` returns nothing for is walked past. */
function newest<T>(entries: readonly unknown[], pick: (entry: Record<string, unknown>) => T | undefined): T | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!isObject(entry)) continue;
    const found = pick(entry);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A plan text that counts: a non-empty string. */
function planText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The newest `plan_mode_complete` result's plan: the fallback when the state
 *  entry names none, as the extension's own recovery reads it. */
function latestCompletionPlan(entries: readonly unknown[]): string | undefined {
  return newest(entries, (entry) => {
    if (entry.type !== "message") return undefined;
    const message = entry.message;
    if (!isObject(message) || message.role !== "toolResult") return undefined;
    if (message.toolName !== PLAN_MODE_COMPLETE_TOOL_NAME || message.isError === true) return undefined;
    const details = message.details;
    if (!isObject(details) || details.version !== 1) return undefined;
    return planText(details.plan);
  });
}

/**
 * The plan-mode status of a branch (its entries, oldest first). The newest
 * `plan-mode-state` entry decides: planning while enabled without a plan,
 * ready once a plan awaits the user's action, saved or implementing once
 * disabled with the plan kept, off otherwise. A state entry without a
 * boolean `enabled` is one this module cannot read: `unknown`. A ready state
 * whose `latestPlan` is empty falls back to the newest `plan_mode_complete`
 * result, and reads as `unknown` when there is none either. `transition` is
 * the newest `plan-mode-transition` message's mode (`plan` | `normal`).
 */
export function derivePlanState(entries: readonly SessionEntry[]): PlanState {
  const branch = entries as readonly unknown[];
  const stateEntry = newest(branch, (entry) =>
    entry.type === "custom" && entry.customType === PLAN_MODE_STATE_TYPE ? entry : undefined);
  let status: PlanStatus = "off";
  let planMarkdown: string | undefined;
  if (stateEntry) {
    const data: unknown = stateEntry.data;
    if (!isObject(data) || typeof data.enabled !== "boolean") {
      status = "unknown";
    } else if (data.enabled) {
      status = data.awaitingAction === true ? "ready" : "planning";
      if (status === "ready") planMarkdown = planText(data.latestPlan);
    } else {
      const saved = isObject(data.savedPlan) ? planText(data.savedPlan.plan) : undefined;
      const active = isObject(data.activeImplementation) ? planText(data.activeImplementation.plan) : undefined;
      if (saved !== undefined) {
        status = "saved";
        planMarkdown = saved;
      } else if (active !== undefined) {
        status = "implementing";
        planMarkdown = active;
      }
    }
  }
  if (planMarkdown === undefined && (status === "ready" || status === "saved" || status === "implementing")) {
    planMarkdown = latestCompletionPlan(branch);
    if (planMarkdown === undefined && status === "ready") status = "unknown";
  }
  const transition = newest(branch, (entry) => {
    if (entry.type !== "custom_message" || entry.customType !== PLAN_MODE_TRANSITION_TYPE) return undefined;
    const details = entry.details;
    return isObject(details) && typeof details.mode === "string" ? details.mode : undefined;
  });
  return {
    status,
    ...(planMarkdown === undefined ? {} : { planMarkdown }),
    ...(transition === undefined ? {} : { transition }),
  };
}

/**
 * The newest plan file of a session under `<cwd>/<planDir>`: an absolute path
 * to a `*_<sessionId>.md` regular file, newest by modification time and then
 * by name (the files carry a `YYYY-MM-DD_` prefix). Undefined when the
 * folder does not exist, cannot be read, or holds no such file.
 */
export function findPlanFile(cwd: string, sessionId: string, planDir = ".pi/plans"): string | undefined {
  if (!cwd || !sessionId) return undefined;
  const dir = resolve(cwd, planDir);
  const suffix = `_${sessionId}.md`;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  let newestFile: { path: string; mtimeMs: number; name: string } | undefined;
  for (const name of names) {
    if (!name.endsWith(suffix)) continue;
    const path = join(dir, name);
    let mtimeMs: number;
    // statSync rather than readdirSync's d_type: it is a full stat on every
    // filesystem, where a Dirent type can come back unknown.
    try {
      const stats = statSync(path);
      if (!stats.isFile()) continue;
      mtimeMs = stats.mtimeMs;
    } catch {
      continue;
    }
    if (newestFile === undefined || mtimeMs > newestFile.mtimeMs
      || (mtimeMs === newestFile.mtimeMs && name > newestFile.name)) {
      newestFile = { path, mtimeMs, name };
    }
  }
  return newestFile?.path;
}
