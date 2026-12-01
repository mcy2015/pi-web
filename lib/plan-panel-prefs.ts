/**
 * Per-browser preference for the Plan panel above the composer: whether the
 * user folded it to its one-line bar. Collapsed is the default; only an
 * explicit save opens it again. Best-effort localStorage, like the todo
 * panel's (lib/todo-panel-prefs.ts): privacy mode or quota errors fall back
 * to the default. The key is the plan panel's own, so the two panels fold
 * independently.
 */

const PLAN_PANEL_COLLAPSED_STORAGE_KEY = "pi-web:plan-panel-collapsed";

interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem?(key: string): void;
}

function getBrowserStorage(): StorageLike | null {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

/** The Plan panel starts folded; a browser that saved it expanded opens it. */
export function getPlanPanelCollapsed(storage: StorageLike | null = getBrowserStorage()): boolean {
	if (!storage) return true;
	try {
		return storage.getItem(PLAN_PANEL_COLLAPSED_STORAGE_KEY) !== "false";
	} catch {
		return true;
	}
}

export function setPlanPanelCollapsed(
	collapsed: boolean,
	storage: StorageLike | null = getBrowserStorage(),
): void {
	if (!storage) return;
	try {
		storage.setItem(PLAN_PANEL_COLLAPSED_STORAGE_KEY, String(collapsed));
	} catch {
		// Persistence is best-effort.
	}
}
