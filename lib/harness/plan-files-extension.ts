// Pi Web's `plan-files` built-in. When plan mode is approved — the
// `plan_mode_complete` tool result — the plan Markdown is written atomically to
// `<cwd>/.pi/plans/<YYYY-MM-DD>_<sessionId>.md` behind a front-matter (session,
// date, status: ready, source: pi-web); the same session completing again
// overwrites that file. At `turn_end`, when the newest `plan-mode-state` entry of
// the branch has the plan saved or being implemented, the file's `status` is
// brought up to date — only when it differs, and in the same file, so the date in
// its name and front-matter stays. `readHarnessSettings().planDir` (an absolute
// path) replaces the folder. The Plan panel locates these files with
// findPlanFile() in lib/harness/plan-state.ts, whose protocol constants this
// module shares. Server-side (node:fs).

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { writeFileExactModeAtomicSync } from "../atomic-file";
import { errorMessage } from "../errors";
import { isRecord } from "../is-record";
import { readHarnessSettings } from "./harness-settings-file";
import {
  findPlanFile,
  PLAN_MODE_COMPLETE_TOOL_NAME,
  PLAN_MODE_STATE_TYPE,
} from "./plan-state";

/** The extension's own name; as a built-in it loads as `builtin:plan-files`. */
export const PLAN_FILES_EXTENSION_NAME = "pi-web-plan-files";

/** `ready` once approved, `saved` or `implementing` once the user acted on it. */
export type PlanFileStatus = "ready" | "saved" | "implementing";

/** A plan file is an ordinary file in the repository, readable like the code beside it. */
const PLAN_FILE_MODE = 0o644;
const PLAN_FILE_SOURCE = "pi-web";
const PLAN_STATUSES: readonly string[] = ["ready", "saved", "implementing"];
const STATUS_LINE = /^status:[ \t]*(\S+)[ \t]*$/;

function isPlanFileStatus(value: string): value is PlanFileStatus {
  return PLAN_STATUSES.includes(value);
}

/** A local date as `YYYY-MM-DD`, the day the session approved the plan. */
function localDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** `<YYYY-MM-DD>_<sessionId>.md`: one file per session and the day it was approved. */
export function planFileName(sessionId: string, date: Date): string {
  return `${localDate(date)}_${sessionId}.md`;
}

/** The plans folder: `planDir` when it is absolute, else `<cwd>/.pi/plans`, findPlanFile()'s default. */
export function planFilesDir(cwd: string, planDir?: string): string {
  return planDir && isAbsolute(planDir) ? planDir : join(cwd, ".pi", "plans");
}

export interface PlanFileArgs {
  sessionId: string;
  date: Date;
  status: PlanFileStatus;
  plan: string;
}

/** The file's text: a front-matter block, a blank line, then the plan as the model wrote it. */
export function renderPlanFile(args: PlanFileArgs): string {
  const frontMatter = [
    "---",
    `session: ${args.sessionId}`,
    `date: ${localDate(args.date)}`,
    `status: ${args.status}`,
    `source: ${PLAN_FILE_SOURCE}`,
    "---",
  ].join("\n");
  return `${frontMatter}\n\n${args.plan}`;
}

/** The file's lines with the front-matter's end: undefined when it opens with no `---` block. */
function splitFrontMatter(contents: string): { lines: string[]; end: number } | undefined {
  const lines = contents.split(/\r?\n/);
  if (lines[0] !== "---") return undefined;
  const end = lines.indexOf("---", 1);
  return end === -1 ? undefined : { lines, end };
}

/** The `status` the front-matter names, when it is one this module knows. */
export function parsePlanFileStatus(contents: string): PlanFileStatus | undefined {
  const matter = splitFrontMatter(contents);
  if (!matter) return undefined;
  for (const line of matter.lines.slice(1, matter.end)) {
    const match = STATUS_LINE.exec(line);
    if (match && isPlanFileStatus(match[1])) return match[1];
  }
  return undefined;
}

/**
 * The same text with the front-matter's `status` line replaced (one is added
 * when the block has none). Only a file with a front-matter is edited: that is
 * one this extension wrote. Everything else, the date included, is kept as is.
 */
function withPlanFileStatus(contents: string, status: PlanFileStatus): string | undefined {
  const matter = splitFrontMatter(contents);
  if (!matter) return undefined;
  const { lines, end } = matter;
  const eol = contents.includes("\r\n") ? "\r\n" : "\n";
  const at = lines.findIndex((line, index) => index > 0 && index < end && STATUS_LINE.test(line));
  if (at === -1) lines.splice(end, 0, `status: ${status}`);
  else lines[at] = `status: ${status}`;
  return lines.join(eol);
}

/** A plan text that counts: a non-empty string. */
function planText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * What the branch's newest `plan-mode-state` entry means for the plan file:
 * `saved` once plan mode is off with a saved plan, `implementing` once it is off
 * with an active implementation. Undefined while plan mode is still on (the plan
 * is being written or awaits the user's action: nothing to change), when nothing
 * is kept, and for an entry this module cannot read.
 */
export function statusFromBranch(branch: readonly unknown[]): PlanFileStatus | undefined {
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== PLAN_MODE_STATE_TYPE) continue;
    const data: unknown = entry.data;
    if (!isRecord(data) || data.enabled !== false) return undefined;
    if (isRecord(data.savedPlan) && planText(data.savedPlan.plan) !== undefined) return "saved";
    if (isRecord(data.activeImplementation) && planText(data.activeImplementation.plan) !== undefined) return "implementing";
    return undefined;
  }
  return undefined;
}

/** The plan of an approved `plan_mode_complete` result: pi-plan-mode's `{ version: 1, plan }` envelope. */
function approvedPlan(event: { toolName?: string; isError?: boolean; details?: unknown }): string | undefined {
  if (event.toolName !== PLAN_MODE_COMPLETE_TOOL_NAME || event.isError) return undefined;
  const details = event.details;
  if (!isRecord(details) || details.version !== 1 || typeof details.plan !== "string") return undefined;
  return details.plan.trim() ? details.plan : undefined;
}

/** The plans folder as the harness settings name it, read at each use like the other settings readers. */
function planDirFor(cwd: string): string {
  return planFilesDir(cwd, readHarnessSettings().planDir);
}

function reportWriteFailure(ctx: { ui?: { notify(message: string, type?: "error"): void } }, error: unknown): void {
  ctx.ui?.notify(`Could not write the plan file: ${errorMessage(error)}`, "error");
}

/**
 * The `builtin:plan-files` extension's code, wrapped by builtin("plan-files", …)
 * in lib/builtin-extensions.ts as the CLI's built-ins are. Registers no tools:
 * it writes the plan file when plan mode is approved and keeps its status current
 * at the end of a turn. A write that fails is reported to the user, never thrown.
 */
export function createPlanFilesExtension(): ExtensionFactory {
  return (pi) => {
    pi.on("tool_result", (event, ctx) => {
      const plan = approvedPlan(event);
      if (plan === undefined) return;
      const sessionId = ctx.sessionManager.getSessionId();
      if (!sessionId || !ctx.cwd) return;
      const date = new Date();
      try {
        const path = join(planDirFor(ctx.cwd), planFileName(sessionId, date));
        mkdirSync(dirname(path), { recursive: true });
        writeFileExactModeAtomicSync(path, renderPlanFile({ sessionId, date, status: "ready", plan }), PLAN_FILE_MODE);
      } catch (error) {
        reportWriteFailure(ctx, error);
      }
    });

    pi.on("turn_end", (_event, ctx) => {
      const status = statusFromBranch(ctx.sessionManager.getBranch() ?? []);
      if (status === undefined) return;
      const sessionId = ctx.sessionManager.getSessionId();
      if (!sessionId || !ctx.cwd) return;
      // The session's newest plan file, as the Plan panel finds it; none means the plan was
      // approved elsewhere (another cwd, before this extension) and there is nothing to update.
      const path = findPlanFile(ctx.cwd, sessionId, planDirFor(ctx.cwd));
      if (path === undefined) return;
      let contents: string;
      let updated: string | undefined;
      try {
        contents = readFileSync(path, "utf8");
        if (parsePlanFileStatus(contents) === status) return;
        updated = withPlanFileStatus(contents, status);
      } catch {
        return;
      }
      if (updated === undefined) return;
      try {
        writeFileExactModeAtomicSync(path, updated, PLAN_FILE_MODE);
      } catch (error) {
        reportWriteFailure(ctx, error);
      }
    });
  };
}
