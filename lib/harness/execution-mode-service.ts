import { existsSync } from "fs";
import {
  invalidateSessionListCache,
  invalidateSessionManagerCache,
  openSessionManager,
  resolveSessionPath,
} from "../session-reader";
import { getLiveRpcSession, setRpcSessionTools } from "../rpc-manager";
import { appendClearedSessionToolSelection, readSessionToolSelection } from "../session-tool-selection";
import type { SessionEntry } from "../types";
import {
  appendSessionExecutionMode,
  executionModeToolNames,
  readSessionExecutionMode,
  type ExecutionMode,
} from "./execution-mode-state";

/**
 * `@narumitw/pi-plan-mode`'s session protocol (docs/agents/harness.md): the extension persists
 * its state as a custom entry `plan-mode-state` whose data carries `enabled`. pi-web only
 * reads it; `/plan start` and `/plan exit` make the extension write it.
 */
const PLAN_MODE_STATE_TYPE = "plan-mode-state";

export type PlanTransitionCommand = "start" | "exit";

/**
 * `enabled` of the newest `plan-mode-state` entry on the branch, or undefined when there is
 * none. Latest wins and a malformed newest entry counts as none, never an older valid one:
 * that is how plan-mode itself restores its state, so this never disagrees with it.
 */
function latestPlanEnabled(entries: readonly SessionEntry[]): boolean | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type !== "custom" || entry.customType !== PLAN_MODE_STATE_TYPE) continue;
    const data = entry.data;
    return typeof data === "object" && data !== null && typeof (data as { enabled?: unknown }).enabled === "boolean"
      ? (data as { enabled: boolean }).enabled
      : undefined;
  }
  return undefined;
}

/**
 * The `/plan` command a switch to `next` needs, or undefined when plan-mode's own state
 * already matches. A session that never touched plan-mode has nothing on, so switching to
 * `plan` starts it. `/plan exit` is sent only while plan-mode is on: its handler drops the
 * saved plan and any implementation in flight, so a session that merely holds a saved plan
 * (`enabled === false`) is never exited.
 */
export function planTransitionCommand(
  entries: readonly SessionEntry[],
  next: ExecutionMode,
): PlanTransitionCommand | undefined {
  const enabled = latestPlanEnabled(entries) ?? false;
  if (next === "plan") return enabled ? undefined : "start";
  return enabled ? "exit" : undefined;
}

/** The mode the UI shows: plan-mode being on overrides whatever the user selected. */
export function effectiveMode(mode: ExecutionMode | undefined, planEnabled: boolean): ExecutionMode {
  return planEnabled && mode !== "plan" ? "plan" : mode ?? "default";
}

interface SessionEntries {
  entries: SessionEntry[];
  /** The session file, empty for an ephemeral session. */
  filePath: string | undefined;
  live: boolean;
}

/**
 * The branch's entries as the session itself sees them: a live wrapper's in-memory
 * `SessionManager`, else the file (as `app/api/sessions/[id]/route.ts` reads). Undefined
 * when there is no such session.
 */
async function readSessionEntries(sessionId: string): Promise<SessionEntries | undefined> {
  const live = getLiveRpcSession(sessionId);
  const resolvedPath = live ? null : await resolveSessionPath(sessionId);
  if (!live && !resolvedPath) return undefined;
  const sm = live?.inner.sessionManager ?? openSessionManager(resolvedPath!);
  return {
    entries: sm.getEntries() as unknown as SessionEntry[],
    filePath: live?.sessionFile || resolvedPath || undefined,
    live: live !== undefined,
  };
}

export interface SessionExecutionModeState {
  /** The user's selection; `default` when the session never made one. */
  mode: ExecutionMode;
  /** What is in force: `plan` while plan-mode is on, whatever the selection says. */
  effectiveMode: ExecutionMode;
  planEnabled: boolean;
}

/** Undefined when no session has that id. */
export async function getSessionExecutionMode(
  sessionId: string,
): Promise<SessionExecutionModeState | undefined> {
  const read = await readSessionEntries(sessionId);
  if (!read) return undefined;
  const mode = readSessionExecutionMode(read.entries);
  const planEnabled = latestPlanEnabled(read.entries) ?? false;
  return { mode: mode ?? "default", effectiveMode: effectiveMode(mode, planEnabled), planEnabled };
}

export interface SetExecutionModeResult {
  mode: ExecutionMode;
  /** The session to talk to afterwards: a rebuilt wrapper may have come back under a new id. */
  sessionId: string;
  /** True when the pin rebuilt the session wrapper (the Chat-only boundary): the client reopens its stream, as after `set_tools`. */
  recreated: boolean;
  /** The `/plan` command the switch called for, absent when none was needed. */
  planCommand?: PlanTransitionCommand;
  /** False when the command is left to the client: it is only sent to a live session. */
  planCommandSent: boolean;
}

/** Same set of names; the pin's order is not part of its meaning. */
function sameToolNames(current: readonly string[] | undefined, next: readonly string[] | undefined): boolean {
  if (current === undefined || next === undefined) return current === next;
  const a = [...current].sort();
  const b = [...next].sort();
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

export interface NextToolPin {
  /** Whether `setRpcSessionTools` has to run at all. */
  apply: boolean;
  /** The selection to apply when `apply` is true; `undefined` retracts the pin. */
  toolNames: string[] | undefined;
}

/**
 * The tool pin a switch applies. A mode that pins something gets its pin applied whenever
 * the session's selection differs. A mode that pins nothing (`default`, `confirm`,
 * `auto-edit`, `full`) releases only the pin the previous mode set: a preset the user
 * chose for the session stays, as it would had the mode never been touched.
 */
export function nextToolPin(
  previousMode: ExecutionMode | undefined,
  selection: readonly string[] | undefined,
  next: ExecutionMode,
): NextToolPin {
  const nextPin = executionModeToolNames(next);
  if (nextPin !== undefined) return { apply: !sameToolNames(selection, nextPin), toolNames: nextPin };
  const previousPin = previousMode === undefined ? undefined : executionModeToolNames(previousMode);
  // Phase 2d added ask_user to the ask mode: a session pinned before that holds the read-only
  // names without it, which is still this fork's pin and is released the same way. Any other
  // difference is a preset the person chose, not ours to release.
  const legacyPin = previousMode === "ask" && previousPin !== undefined ? previousPin.filter((name) => name !== "ask_user") : undefined;
  if ((previousPin !== undefined && sameToolNames(selection, previousPin)) || (legacyPin !== undefined && sameToolNames(selection, legacyPin))) {
    return { apply: true, toolNames: undefined };
  }
  return { apply: false, toolNames: undefined };
}

/** Append the entry where the session reads from: its live manager, else its file. */
function appendModeEntry(sessionId: string, mode: ExecutionMode, filePath: string | undefined): void {
  const live = getLiveRpcSession(sessionId);
  if (live) {
    appendSessionExecutionMode(live.inner.sessionManager, mode);
    return;
  }
  // As setRpcSessionTools' offline path: a mutable open bypasses the read-only cache.
  if (!filePath || !existsSync(filePath)) {
    invalidateSessionListCache();
    throw Object.assign(new Error("Session not found"), { status: 404 });
  }
  const sm = openSessionManager(filePath, { mutable: true });
  appendSessionExecutionMode(sm, mode);
  invalidateSessionManagerCache(filePath);
  invalidateSessionListCache();
}

/**
 * Switch a session's execution mode: apply the mode's tool pin through `setRpcSessionTools`
 * (only when it differs from the current selection), record the `pi-web:execution-mode`
 * entry, and send the `/plan start` / `/plan exit` the plan-mode state requires. The pin
 * goes first: it is the step that can be refused (a running session, a subagent or side chat),
 * and a refused switch must leave no entry behind. An offline session is brought up by the
 * pin as `set_tools` does; with the pin unchanged it stays offline and the entry goes to
 * its file. A `/plan` command for an offline session is returned unsent for the client.
 */
export async function setRpcSessionExecutionMode(
  sessionId: string,
  mode: ExecutionMode,
): Promise<SetExecutionModeResult> {
  const read = await readSessionEntries(sessionId);
  if (!read) throw Object.assign(new Error("Session not found"), { status: 404 });
  const planCommand = planTransitionCommand(read.entries, mode);

  let recreated = false;
  let effectiveId = sessionId;
  const pin = nextToolPin(readSessionExecutionMode(read.entries), readSessionToolSelection(read.entries), mode);
  if (pin.apply) {
    const live = getLiveRpcSession(sessionId);
    if (live?.ephemeral && pin.toolNames === undefined) {
      // An ephemeral session never rebuilds, so setRpcSessionTools keeps its tools when asked
      // to clear a pin (rpc-manager.ts); the configured defaults are applied in place instead,
      // and the cleared entry keeps the session's record honest.
      live.setActiveToolSelection(live.inner.settingsManager.getDefaultTools() ?? []);
      appendClearedSessionToolSelection(live.inner.sessionManager);
    } else {
      const applied = await setRpcSessionTools(sessionId, read.filePath, pin.toolNames);
      recreated = applied.recreated;
      effectiveId = applied.sessionId;
    }
  }

  // A rebuilt wrapper was opened afresh: its entry goes to the live manager, not the old file path.
  appendModeEntry(effectiveId, mode, recreated ? undefined : read.filePath);

  const live = getLiveRpcSession(effectiveId);
  if (!planCommand || !live) return { mode, sessionId: effectiveId, recreated, planCommand, planCommandSent: false };
  await live.send({ type: "prompt", message: planCommand === "start" ? "/plan start" : "/plan exit" });
  return { mode, sessionId: effectiveId, recreated, planCommand, planCommandSent: true };
}
