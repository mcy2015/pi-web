// The Automations ticker singleton: one 30-second ticker per process that
// fires due automations, kept in step with the store through
// syncAutomationsRuntime (boot and every Settings change). A fire creates an
// isolated pi session (named "task · time"), sends the prompt, waits for the
// turn's prompt_done — the lesson the Telegram channel paid for — records the
// run, pushes a browser notification, and announces the outcome (with the
// full final reply) to the automation's notify channels, and archives the
// run's session when the automation asks for that. A run is skipped when the
// same automation is still running (OpenClaw's policy); any "running" record
// left behind by a previous server process is marked failed on startup so a
// restart mid-run never locks a task out; time missed while the server was
// down is not made up: nextDueAt is recomputed from now.

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { getRpcSession, startRpcSession, type AgentSessionWrapper } from "@/lib/rpc-manager";
import { notifySessionComplete } from "@/lib/web-push";
import { allowFileRoot } from "@/lib/file-access";
import { invalidateSessionListCache } from "@/lib/session-reader";
import {
  editAutomations,
  fileHasRunsInProgress,
  isSilentReply,
  readAutomations,
  reapInterruptedRuns,
  type AutomationsFile,
  type AutomationModel,
  type AutomationRun,
} from "./store";
import { nextDueTime, scheduleProblem } from "./cron-schedule";
import { pushRunOutcome } from "./notify";
import { archiveAutomationSession } from "./archive";
import { agentMessageText } from "../telegram/message-text";

const TICK_MS = 30_000;

interface RuntimeGlobal {
  ticker: ReturnType<typeof setInterval> | null;
  /** Runs currently executing in this process (runId -> automationId). */
  activeRuns: Map<string, string>;
  recovered: boolean;
  reapPromise: Promise<void> | null;
}
const STORE_KEY: symbol = Symbol.for("pi-web:automations-runtime");
function runtime(): RuntimeGlobal {
  const store = globalThis as Record<symbol, Partial<RuntimeGlobal> | undefined>;
  const state = (store[STORE_KEY] ??= {});
  state.ticker ??= null;
  state.activeRuns ??= new Map();
  state.recovered ??= false;
  state.reapPromise ??= null;
  return state as RuntimeGlobal;
}

/** Reap any stale "running" records left by a previous server process once. */
function ensureRecovered(): Promise<void> {
  const state = runtime();
  if (state.recovered) return Promise.resolve();
  if (state.reapPromise !== null) return state.reapPromise;
  const promise = reapInterruptedRuns({ activeRunIds: state.activeRuns })
    .then((reaped) => {
      state.recovered = true;
      if (reaped > 0) {
        console.warn(`[pi-web] automations: marked ${reaped} interrupted run(s) as failed`);
      }
    })
    .catch((error) => {
      console.warn(`[pi-web] automations startup recovery failed: ${error instanceof Error ? error.message : String(error)}`);
    })
    .finally(() => {
      if (state.reapPromise === promise) state.reapPromise = null;
    });
  state.reapPromise = promise;
  return promise;
}

/** Wait for startup recovery of interrupted runs before inspecting run state. */
export function awaitAutomationsRecovery(): Promise<void> {
  return ensureRecovered();
}

/** Whether an automation currently has a run in flight in memory or on disk. */
export function isAutomationRunning(automationId: string, file: AutomationsFile = readAutomations()): boolean {
  for (const activeAutomationId of runtime().activeRuns.values()) {
    if (activeAutomationId === automationId) return true;
  }
  return fileHasRunsInProgress(file, automationId);
}

/** Starts (or keeps) the ticker. Cheap to call on every boot and API change. */
export function syncAutomationsRuntime(): void {
  const state = runtime();
  if (state.ticker !== null) return;
  void ensureRecovered();
  state.ticker = setInterval(() => {
    void tick().catch((error) => {
      console.warn(`[pi-web] automations tick failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, TICK_MS);
  console.log("[pi-web] automations ticker started");
}

async function tick(fire: (automation: AutomationModel, trigger: "schedule") => Promise<unknown> = fireAutomation): Promise<void> {
  await ensureRecovered();
  const file = readAutomations();
  for (const automation of file.automations) {
    if (!automation.enabled) continue;
    if (scheduleProblem(automation.schedule) !== null) continue;
    let nextDueAt = automation.nextDueAt;
    if (nextDueAt === null) {
      nextDueAt = nextDueTime(automation.schedule, Date.now());
      await persistAutomationPatch(automation.id, { nextDueAt });
      if (nextDueAt === null) continue;
    }
    if (nextDueAt > Date.now()) continue;
    // Due. A run still going means this fire is skipped, not queued.
    if (isAutomationRunning(automation.id, file)) {
      await recordRun({
        id: randomUUID(),
        automationId: automation.id,
        trigger: "schedule",
        startedAt: Date.now(),
        finishedAt: Date.now(),
        status: "skipped",
        sessionId: null,
        sessionFile: null,
        error: "The previous run was still going",
      });
      await persistAutomationPatch(automation.id, { nextDueAt: nextDueTime(automation.schedule, Date.now()) });
      continue;
    }
    // Fire without blocking the ticker: long turns must not delay others.
    void fire(automation, "schedule").catch((error) => {
      console.warn(`[pi-web] automation "${automation.name}" failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    // The fire's own completion recomputes nextDueAt; advance it now so the
    // next tick does not fire the same minute twice.
    await persistAutomationPatch(automation.id, { nextDueAt: nextDueTime(automation.schedule, Date.now()) });
  }
}

async function persistAutomationPatch(automationId: string, patch: Partial<Pick<AutomationModel, "nextDueAt" | "lastRunAt">>): Promise<void> {
  await editAutomations((file) => {
    let changed = false;
    const automations = file.automations.map((automation) => {
      if (automation.id !== automationId) return automation;
      changed = true;
      return { ...automation, ...patch };
    });
    return { file: { ...file, automations }, changed };
  }).catch((error) => {
    console.warn(`[pi-web] automations: persisting a patch failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

async function recordRun(run: AutomationRun): Promise<void> {
  await editAutomations((file) => ({
    file: { ...file, runs: [...file.runs.filter((existing) => existing.id !== run.id), run] },
    changed: true,
  })).catch((error) => {
    console.warn(`[pi-web] automations: recording a run failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

async function patchRun(runId: string, patch: Partial<Pick<AutomationRun, "finishedAt" | "status" | "sessionId" | "sessionFile" | "error">>): Promise<void> {
  await editAutomations((file) => ({
    file: {
      ...file,
      runs: file.runs.map((run) => run.id === runId ? { ...run, ...patch } : run),
    },
    changed: true,
  })).catch((error) => {
    console.warn(`[pi-web] automations: updating a run failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/** The run's session leaves the sidebar's main list once the run has settled,
 *  when the automation asks: after prompt_done, since the sidebar lists a
 *  family as archived only while nothing of it runs. */
async function archiveRunSession(automation: AutomationModel, sessionId: string | null): Promise<void> {
  if (!automation.archiveSession || sessionId === null) return;
  await archiveAutomationSession(sessionId);
}

function runStamp(now = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export interface AutomationTurnHandle {
  onEvent: AgentSessionWrapper["onEvent"];
  send: (command: { type: "prompt"; message: string }) => Promise<unknown>;
}

/** Send one prompt to a wrapper and wait for its turn to settle. Also settles
 *  with an error if the session shuts down before emitting prompt_done so a
 *  run cannot hang forever in "running". A turn pi's own retries gave up on
 *  still ends with prompt_done, its failure only on the last assistant message:
 *  that one settles with an error too, so a cut-off reply is never announced
 *  as the outcome. */
export async function runAutomationTurn(
  wrapper: AutomationTurnHandle,
  prompt: string,
  onAssistantText?: (text: string) => void,
): Promise<{ aborted: boolean; lastAssistantText: string }> {
  let aborted = false;
  let lastAssistantText = "";
  let lastAssistantError: string | null = null;
  let settleDone!: () => void;
  let settleFailed!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    settleDone = resolve;
    settleFailed = reject;
  });
  // Avoid unhandled rejections if `send` fails after an async failure event.
  done.catch(() => {});

  const unsubscribe = wrapper.onEvent((event) => {
    if (event.type === "message_end") {
      const message = (event as { message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string } }).message;
      if (message && message.role === "assistant") {
        lastAssistantError = message.stopReason === "error"
          ? message.errorMessage || "The model ended the turn with an error"
          : null;
        const extracted = agentMessageText(message as { role: string; content: unknown });
        if (extracted.trim() !== "") {
          lastAssistantText = extracted;
          onAssistantText?.(extracted);
        }
      }
    } else if (event.type === "prompt_done") {
      if ((event as { aborted?: boolean }).aborted) aborted = true;
      if (lastAssistantError !== null) settleFailed(new Error(`The turn ended with an error: ${lastAssistantError}`));
      else settleDone();
    } else if (event.type === "prompt_error") {
      settleFailed(new Error((event as { errorMessage?: string }).errorMessage ?? "The turn failed"));
    } else if (event.type === "session_shutdown" || event.type === "session_ended") {
      settleFailed(new Error("The session ended before the turn finished"));
    }
  });

  try {
    await wrapper.send({ type: "prompt", message: prompt });
    await done;
    return { aborted, lastAssistantText };
  } finally {
    unsubscribe();
  }
}

/** One fire of an automation: an isolated session, one turn, history, push. */
export async function fireAutomation(
  automation: AutomationModel,
  trigger: "schedule" | "manual",
): Promise<{ runId: string; sessionId: string | null; error: string | null }> {
  const runId = randomUUID();
  const runStartedAt = Date.now();
  const state = runtime();
  state.activeRuns.set(runId, automation.id);
  try {
    await recordRun({
      id: runId,
      automationId: automation.id,
      trigger,
      startedAt: runStartedAt,
      finishedAt: null,
      status: "running",
      sessionId: null,
      sessionFile: null,
      error: null,
    });
    await persistAutomationPatch(automation.id, { lastRunAt: runStartedAt });

    const fail = async (error: string): Promise<{ runId: string; sessionId: null; error: string }> => {
      await patchRun(runId, { finishedAt: Date.now(), status: "failed", error });
      if (automation.notify && trigger === "schedule") {
        await notifySessionComplete(automation.id, `${automation.name} · failed`).catch(() => {});
      }
      await pushRunOutcome(automation, {
        status: "failed",
        name: `${automation.name} · ${runStamp()}`,
        reply: "",
        error,
        sessionFile: null,
        startedAt: runStartedAt,
        durationMs: Date.now() - runStartedAt,
      }).catch(() => {});
      return { runId, sessionId: null, error };
    };

    try {
      mkdirSync(automation.cwd, { recursive: true });
    } catch (error) {
      return await fail(`The working directory could not be created: ${error instanceof Error ? error.message : String(error)}`);
    }
    allowFileRoot(automation.cwd);

    let wrapper: AgentSessionWrapper;
    let sessionId: string;
    try {
      const tempKey = `__automation__${randomUUID()}`;
      const started = await startRpcSession(tempKey, "", automation.cwd, {
        ...(automation.model ? { initialModel: automation.model } : {}),
        ...(automation.thinkingLevel ? { thinkingLevel: automation.thinkingLevel as never } : {}),
      });
      wrapper = started.session;
      sessionId = started.realSessionId;
    } catch (error) {
      return await fail(`Starting the session failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Record the session link before the turn runs so an interrupted run still
    // points to the session that started.
    await patchRun(runId, { sessionId, sessionFile: wrapper.sessionFile });

    const name = `${automation.name} · ${runStamp()}`;
    try {
      await wrapper.send({ type: "set_session_name", name });
    } catch {
      // A name is cosmetic; the run continues.
    }

    let lastAssistantText = "";
    try {
      const { aborted } = await runAutomationTurn(wrapper, automation.prompt, (text) => {
        lastAssistantText = text;
      });
      await patchRun(runId, {
        finishedAt: Date.now(),
        status: aborted ? "skipped" : "done",
        sessionId,
        sessionFile: wrapper.sessionFile,
        error: aborted ? "The turn was stopped" : null,
      });
      await archiveRunSession(automation, sessionId);
      invalidateSessionListCache();
      // A successful reply that hits the automation's silence keywords notifies
      // no one; a failed or stopped run always does.
      const silent = !aborted && isSilentReply(automation.silentWhen, lastAssistantText);
      if (automation.notify && !silent) {
        await notifySessionComplete(sessionId, name).catch(() => {});
      }
      if (!silent) {
        await pushRunOutcome(automation, {
          status: aborted ? "skipped" : "done",
          name,
          reply: lastAssistantText,
          error: aborted ? "The turn was stopped" : null,
          sessionFile: wrapper.sessionFile,
          startedAt: runStartedAt,
          durationMs: Date.now() - runStartedAt,
        }).catch(() => {});
      }
      return { runId, sessionId, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await patchRun(runId, {
        finishedAt: Date.now(),
        status: "failed",
        sessionId,
        sessionFile: wrapper.sessionFile,
        error: message,
      });
      await archiveRunSession(automation, sessionId);
      invalidateSessionListCache();
      if (automation.notify) {
        await notifySessionComplete(sessionId, `${name} · failed`).catch(() => {});
      }
      await pushRunOutcome(automation, {
        status: "failed",
        name,
        reply: lastAssistantText,
        error: message,
        sessionFile: wrapper.sessionFile,
        startedAt: runStartedAt,
        durationMs: Date.now() - runStartedAt,
      }).catch(() => {});
      return { runId, sessionId, error: message };
    }
  } finally {
    state.activeRuns.delete(runId);
  }
}

/** What Settings shows: the automations with their next due times. */
export function automationsSnapshot(): { automations: AutomationModel[]; runs: AutomationRun[] } {
  const file = readAutomations();
  return { automations: file.automations, runs: file.runs };
}

export function getAutomationRunWrapper(runSessionId: string): AgentSessionWrapper | undefined {
  return getRpcSession(runSessionId);
}

export function runAutomationsTickForTests(
  fire?: (automation: AutomationModel, trigger: "schedule") => Promise<unknown>,
): Promise<void> {
  return tick(fire);
}

export function resetAutomationsRuntimeForTests(): void {
  const state = runtime();
  if (state.ticker !== null) {
    clearInterval(state.ticker);
    state.ticker = null;
  }
  state.activeRuns.clear();
  state.recovered = false;
  state.reapPromise = null;
}
