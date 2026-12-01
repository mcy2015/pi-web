"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
// Types only: plan-state.ts reads the session file (node:fs) on the server.
import type { PlanState, PlanStatus } from "@/lib/harness/plan-state";

// The Plan panel's read of GET /api/sessions/[id]/plan, polled like the git
// file stats (hooks/useGitFileStats.ts): `cache: "no-store"`, a short TTL so
// a remount or a quick switch back repaints the last read before the new one
// lands, and one shared request while one is under way. While a plan is being
// written the state changes every few seconds; once it waits on the user, or
// is kept as saved or under implementation, it changes only through the
// user's own actions, which the panel refreshes itself. Off stops the loop:
// the panel's `refreshKey` (the transcript growing) starts it again.

/** The route's `data`: the derived state plus the session's plan file. */
export interface PlanPanelState extends PlanState {
	planFile?: string;
}

/** Re-read while the plan is being written. */
export const PLANNING_POLL_MS = 4_000;
/** Re-read a plan that waits on the user, or is kept. */
export const SETTLED_POLL_MS = 20_000;
/** A read younger than this paints a remounted panel before its own read lands. */
const CACHE_TTL_MS = 2_000;

/** A refused read: the route's message (404: the session is gone) or `HTTP <status>`. */
export class PlanStateError extends Error {
	constructor(message: string, public readonly status: number) {
		super(message);
		this.name = "PlanStateError";
	}
}

export function planErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** 404: the session was deleted, not a momentary failure to retry. */
export function isPlanSessionNotFound(error: unknown): boolean {
	return error instanceof PlanStateError && error.status === 404;
}

/** The delay before the next read of a status; null stops polling (off, or nothing read). */
export function planPollIntervalMs(status: PlanStatus | undefined): number | null {
	if (status === "planning") return PLANNING_POLL_MS;
	if (status === "ready" || status === "saved" || status === "implementing" || status === "unknown") return SETTLED_POLL_MS;
	return null;
}

export interface PlanLoadResult {
	state: PlanPanelState | null;
	/** The read's failure: the route's message, `HTTP <status>`, or the network error. */
	error?: string;
	errorStatus?: number;
}

/**
 * A failed read's outcome. The plan stays on screen through a failed read (a
 * hiccup should not hide it) unless the session itself is gone; a failure
 * is read again at the settled pace, a gone session never.
 */
export function planReadFailure(error: unknown, previous: PlanPanelState | null): PlanLoadResult {
	return {
		state: isPlanSessionNotFound(error) ? null : previous,
		error: planErrorMessage(error),
		...(error instanceof PlanStateError ? { errorStatus: error.status } : {}),
	};
}

/** The delay before the next read, from what the last one yielded. */
export function planPollDelayMs(result: PlanLoadResult): number | null {
	if (result.error !== undefined) return result.errorStatus === 404 ? null : SETTLED_POLL_MS;
	return planPollIntervalMs(result.state?.status);
}

interface PlanStateResponse {
	success?: boolean;
	data?: PlanPanelState;
	error?: string;
}

interface CacheSlot {
	at: number;
	value: PlanPanelState;
}

const cache = new Map<string, CacheSlot>();
const inflight = new Map<string, Promise<PlanPanelState>>();

function isPlanPanelState(value: unknown): value is PlanPanelState {
	return typeof value === "object" && value !== null && typeof (value as { status?: unknown }).status === "string";
}

async function requestPlanState(sessionId: string): Promise<PlanPanelState> {
	const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/plan`, { cache: "no-store" });
	const body = (await res.json().catch(() => ({}))) as PlanStateResponse;
	if (!res.ok || !body.success || !isPlanPanelState(body.data)) {
		throw new PlanStateError(body.error || `HTTP ${res.status}`, res.status);
	}
	return body.data;
}

/**
 * The session's plan state, read now: reads under way share one request, and
 * a good read is remembered for the TTL. Rejects with a PlanStateError (404:
 * session gone; 500: the server's message) or the network error; nothing is
 * remembered for a refused one.
 */
export function loadPlanState(sessionId: string): Promise<PlanPanelState> {
	const pending = inflight.get(sessionId);
	if (pending) return pending;

	const load = requestPlanState(sessionId)
		.then((value) => {
			cache.set(sessionId, { at: Date.now(), value });
			return value;
		})
		.finally(() => {
			inflight.delete(sessionId);
		});
	inflight.set(sessionId, load);
	return load;
}

/** A read young enough to show a remounted panel at once. */
function readCachedState(sessionId: string): PlanPanelState | null {
	const cached = cache.get(sessionId);
	return cached && Date.now() - cached.at < CACHE_TTL_MS ? cached.value : null;
}

/** The last good read, whatever its age: what a failed read falls back to. */
function lastKnownState(sessionId: string): PlanPanelState | null {
	return cache.get(sessionId)?.value ?? null;
}

/**
 * The Plan panel's state of a session, polled while there is something to
 * follow. Undefined without a session. A failed read keeps the previous state
 * on screen (a deleted session's goes) and names the failure in `error`;
 * nothing here throws. `refreshKey` changing, or `refresh()`, reads again at
 * once: the panel's actions call it, and the transcript growing (off has no
 * polling of its own) is what shows a plan the user started by typing.
 */
export function usePlanState(sessionId: string | undefined, options?: { refreshKey?: unknown }): {
	state: PlanPanelState | null;
	loading: boolean;
	error?: string;
	refresh(): void;
} {
	const refreshKey = options?.refreshKey;
	const [refreshTick, setRefreshTick] = useState(0);
	// Tagged with its session: another session's last read never shows.
	const [snapshot, setSnapshot] = useState<{ sessionId: string; result: PlanLoadResult } | null>(null);

	const result = snapshot !== null && snapshot.sessionId === sessionId ? snapshot.result : null;
	const cached = useMemo(() => (sessionId ? readCachedState(sessionId) : null), [sessionId]);
	const state = result ? result.state : cached;
	// The first read of a session is under way, with nothing (not a cached read) to show for it yet.
	const loading = sessionId !== undefined && result === null && cached === null;
	const error = result?.error;

	const refresh = useCallback(() => {
		setRefreshTick((tick) => tick + 1);
	}, []);

	useEffect(() => {
		if (!sessionId) return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let lastGood: PlanPanelState | null = lastKnownState(sessionId);

		const tick = async () => {
			let next: PlanLoadResult;
			try {
				lastGood = await loadPlanState(sessionId);
				next = { state: lastGood };
			} catch (error) {
				next = planReadFailure(error, lastGood);
			}
			if (cancelled) return;
			setSnapshot({ sessionId, result: next });
			const delay = planPollDelayMs(next);
			if (delay !== null) timer = setTimeout(() => { void tick(); }, delay);
		};
		void tick();

		return () => {
			cancelled = true;
			if (timer !== undefined) clearTimeout(timer);
		};
	}, [sessionId, refreshKey, refreshTick]);

	return { state, loading, error, refresh };
}
