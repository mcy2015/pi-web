import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { getBrowserStorage } from "@/lib/browser-storage";
import { errorMessage } from "@/lib/errors";
import { parseExecutionMode, type ExecutionMode } from "@/lib/harness/execution-mode-state";

/**
 * The fork's execution modes in the composer (docs/agents/harness.md): the chip beside the tool
 * preset, Shift+Tab's cycle and the default mode of new sessions. The server owns the state
 * (`GET`/`PUT /api/sessions/[id]/mode`, `mode` on `/api/agent/new`); the hook reads it per session,
 * switches it, and starts plan-mode for a session created as `plan`.
 */

export const EXECUTION_MODE_STORAGE_KEY = "pi-web:execution-mode";

/** Shift+Tab's order; the menu lists the same. */
export const EXECUTION_MODE_CYCLE: readonly ExecutionMode[] = ["default", "ask", "plan", "confirm", "auto-edit", "full"];

export const PLAN_COMMANDS = { start: "/plan start", exit: "/plan exit" } as const;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** A stored preference, `default` for anything else (absent, misspelt, wrong type). */
export function parseStoredExecutionMode(raw: string | null): ExecutionMode {
  return parseExecutionMode(raw) ?? "default";
}

/** The mode new sessions start in, `default` where nothing (or garbage) is stored. */
export function getPreferredExecutionMode(storage: StorageLike | null = getBrowserStorage()): ExecutionMode {
  if (!storage) return "default";
  try {
    return parseStoredExecutionMode(storage.getItem(EXECUTION_MODE_STORAGE_KEY));
  } catch {
    return "default";
  }
}

export function setPreferredExecutionMode(mode: ExecutionMode, storage: StorageLike | null = getBrowserStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(EXECUTION_MODE_STORAGE_KEY, mode);
  } catch {
    // Browser storage is best-effort.
  }
}

/** The next mode after `current` in the cycle; `plan` is skipped while its command is missing. */
export function nextExecutionMode(current: ExecutionMode, planAvailable: boolean): ExecutionMode {
  const start = EXECUTION_MODE_CYCLE.indexOf(current);
  for (let step = 1; step <= EXECUTION_MODE_CYCLE.length; step += 1) {
    const candidate = EXECUTION_MODE_CYCLE[(start + step) % EXECUTION_MODE_CYCLE.length];
    if (candidate === "plan" && !planAvailable) continue;
    return candidate;
  }
  return current;
}

/** The session's `/plan` command exists: `@narumitw/pi-plan-mode` is installed. */
export function isPlanAvailable(slashCommands: readonly { name: string }[] | undefined): boolean {
  return Boolean(slashCommands?.some((command) => command.name === "plan"));
}

export interface ExecutionModeSessionState {
  mode: ExecutionMode;
  effectiveMode: ExecutionMode;
  planEnabled: boolean;
}

/** A switch's reply: what `PUT /api/sessions/[id]/mode` did. */
export interface ExecutionModeSwitchResult extends ExecutionModeSessionState {
  /** The session to talk to afterwards; a rebuilt wrapper can come back under a new id. */
  sessionId: string;
  /** The pin rebuilt the session wrapper (the Chat-only boundary): the client reopens its stream, as after `set_tools`. */
  recreated: boolean;
  /** The `/plan` command the switch called for, absent when none was needed. */
  planCommand?: "start" | "exit";
  /** False when the command is left to the client: it is only sent to a live session. */
  planCommandSent: boolean;
}

// The sessions a fresh composer created with `mode: "plan"`: each gets one `/plan start` once
// the `plan` command is known to exist. Module-level because the composer that created the
// session is replaced (AppShell keys ChatWindow by session) before the new one's hook can send.
const planStartPending = new Set<string>();

/** Called by useAgentSession's new-session fetch for a session it created as `plan`. */
export function markPlanStartPending(sessionId: string): void {
  planStartPending.add(sessionId);
}

export function isPlanStartPending(sessionId: string): boolean {
  return planStartPending.has(sessionId);
}

/** Takes the mark: the caller is about to send the command, so it is sent once. */
export function consumePlanStartPending(sessionId: string): boolean {
  return planStartPending.delete(sessionId);
}

/**
 * Whether the hook sends `/plan start` for a session: only one created as `plan` (one whose plan
 * the user exited by hand is never restarted), while plan-mode is off and the `plan` command
 * exists (an unknown command would reach the model as plain text).
 */
export function shouldAutoStartPlan(state: {
  pending: boolean;
  mode: ExecutionMode;
  planEnabled: boolean;
  planAvailable: boolean;
}): boolean {
  return state.pending && state.mode === "plan" && !state.planEnabled && state.planAvailable;
}

export interface ExecutionModeController {
  /** The user's selection; a fresh composer's preference until its session exists. */
  mode: ExecutionMode;
  /** What is in force: `plan` while plan-mode is on, whatever the selection says. */
  effectiveMode: ExecutionMode;
  planEnabled: boolean;
  /** The session's `/plan` command exists. */
  planAvailable: boolean;
  /** Switch the session (PUT), or in a fresh composer only save the preference for new sessions. */
  setMode(mode: ExecutionMode): Promise<void>;
  /** The next mode of `EXECUTION_MODE_CYCLE`, skipping `plan` while unavailable. */
  cycleMode(): Promise<void>;
  /** A read or a switch is under way. */
  loading: boolean;
  /** The last refused read or switch. */
  error?: string;
}

export interface UseExecutionModeArgs {
  sessionId?: string;
  /** A fresh composer: no session yet, so the stored preference is the shown mode. */
  isNew?: boolean;
  isStreaming?: boolean;
  /** The session's slash commands; `plan` is looked up among them. */
  slashCommands?: readonly { name: string }[];
  /** Loads the session's slash commands when none are known, so `plan` can be found before `/` is typed. */
  loadSlashCommands?: () => Promise<readonly { name: string }[]>;
  /** The composer's session once its first `/` or prompt created it, before the page shows it. */
  sessionIdRef?: RefObject<string | null>;
  /** A switch landed: refresh what the session runs with; `recreated` means the wrapper was rebuilt (reopen the stream as after `set_tools`). */
  onSwitched?: (mode: ExecutionMode, recreated: boolean, sessionId: string) => void;
}

interface RemoteState extends ExecutionModeSessionState {
  sessionId: string;
}

async function readSessionMode(sessionId: string, signal?: AbortSignal): Promise<ExecutionModeSessionState> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/mode`, { signal });
  const body = await res.json().catch(() => ({})) as { success?: boolean; data?: ExecutionModeSessionState; error?: string };
  if (!res.ok || !body.success || !body.data) throw new Error(body.error ?? `HTTP ${res.status}`);
  return {
    mode: parseExecutionMode(body.data.mode) ?? "default",
    effectiveMode: parseExecutionMode(body.data.effectiveMode) ?? "default",
    planEnabled: body.data.planEnabled === true,
  };
}

async function switchSessionMode(sessionId: string, mode: ExecutionMode): Promise<ExecutionModeSwitchResult> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/mode`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  const body = await res.json().catch(() => ({})) as { success?: boolean; data?: ExecutionModeSwitchResult; error?: string };
  if (!res.ok || !body.success || !body.data) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.data;
}

export function useExecutionMode(args: UseExecutionModeArgs): ExecutionModeController {
  const { sessionId, isNew, isStreaming, slashCommands, loadSlashCommands, sessionIdRef, onSwitched } = args;
  const [preferred, setPreferred] = useState<ExecutionMode>(() => getPreferredExecutionMode());
  const [remote, setRemote] = useState<RemoteState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const planAvailable = isPlanAvailable(slashCommands);

  // ① Read on session change.
  useEffect(() => {
    if (!sessionId) {
      setRemote(null);
      return;
    }
    const controller = new AbortController();
    let current = true;
    setLoading(true);
    readSessionMode(sessionId, controller.signal)
      .then((state) => {
        if (!current) return;
        setRemote({ sessionId, ...state });
        setError(undefined);
      })
      .catch((e: unknown) => {
        if (current && !controller.signal.aborted) setError(errorMessage(e));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
      controller.abort();
    };
  }, [sessionId]);

  // Plan-mode is also toggled by hand and by `plan_mode_complete`, so read again after a turn.
  const wasStreamingRef = useRef(isStreaming);
  useEffect(() => {
    const turnEnded = wasStreamingRef.current && !isStreaming;
    wasStreamingRef.current = isStreaming;
    if (!turnEnded || !sessionId) return;
    readSessionMode(sessionId)
      .then((state) => setRemote({ sessionId, ...state }))
      .catch(() => {});
  }, [isStreaming, sessionId]);

  // Ask for the commands once per session, so `plan` is not shown as missing until `/` is typed.
  const commandsRequestedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionId || planAvailable || !loadSlashCommands || commandsRequestedForRef.current === sessionId) return;
    commandsRequestedForRef.current = sessionId;
    void loadSlashCommands().catch(() => {});
  }, [sessionId, planAvailable, loadSlashCommands]);

  // ③ A session created as `plan` gets its `/plan start` once, when the command is known to exist.
  const remoteMatches = remote !== null && remote.sessionId === sessionId;
  const mode = remoteMatches ? remote.mode : preferred;
  const planEnabled = remoteMatches ? remote.planEnabled : false;
  useEffect(() => {
    if (isNew || !sessionId || !remoteMatches) return;
    if (!shouldAutoStartPlan({ pending: isPlanStartPending(sessionId), mode, planEnabled, planAvailable })) return;
    consumePlanStartPending(sessionId);
    sendAgentCommand(sessionId, { type: "prompt", message: PLAN_COMMANDS.start })
      .then(() => readSessionMode(sessionId))
      .then((state) => setRemote({ sessionId, ...state }))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [isNew, sessionId, remoteMatches, mode, planEnabled, planAvailable]);

  // ② Switch: PUT to the shown session, or to the one a fresh composer already created; with
  // neither, the pick is the preference its first prompt creates the session with.
  const setMode = useCallback(async (next: ExecutionMode) => {
    setPreferredExecutionMode(next);
    setPreferred(next);
    setError(undefined);
    const sid = sessionId ?? sessionIdRef?.current ?? undefined;
    if (!sid) return;
    setLoading(true);
    try {
      const result = await switchSessionMode(sid, next);
      const activeId = result.sessionId || sid;
      onSwitched?.(next, result.recreated, activeId);
      if (result.planCommand && !result.planCommandSent) {
        await sendAgentCommand(activeId, { type: "prompt", message: result.planCommand === "start" ? PLAN_COMMANDS.start : PLAN_COMMANDS.exit });
      }
      const state = await readSessionMode(activeId);
      setRemote({ sessionId: activeId, ...state });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [sessionId, sessionIdRef, onSwitched]);

  const cycleMode = useCallback(() => setMode(nextExecutionMode(mode, planAvailable)), [mode, planAvailable, setMode]);

  // One object per state change, not per render: the composer is memoized on its props.
  return useMemo<ExecutionModeController>(() => ({
    mode,
    effectiveMode: remoteMatches ? remote.effectiveMode : mode,
    planEnabled,
    planAvailable,
    setMode,
    cycleMode,
    loading,
    error,
  }), [mode, remoteMatches, remote, planEnabled, planAvailable, setMode, cycleMode, loading, error]);
}
