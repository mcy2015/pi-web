"use client";

import { useCallback, useState, type CSSProperties, type ReactNode } from "react";
import type { FileLinkTarget } from "@/lib/file-links";
import { useI18n } from "@/hooks/useI18n";
import { usePlanState, type PlanPanelState } from "@/hooks/usePlanState";
import { sendAgentCommand } from "@/lib/agent-client";
import { errorMessage } from "@/lib/errors";
import { getPlanPanelCollapsed, setPlanPanelCollapsed } from "@/lib/plan-panel-prefs";
import type { PlanStatus } from "@/lib/harness/plan-state";
import planMessages from "@/lib/harness/i18n-plan.json";
import { MarkdownBody } from "./MarkdownBody";

// The Plan panel above the composer, beside TodoPanel: the session's plan-mode
// status (hooks/usePlanState) as a one-line bar that folds, with the plan
// text and the plan-mode extension's commands under it. The commands go out
// as `/plan …` prompts, exactly as the user would type them, so the
// extension's own dialogs (a fresh plan's menu) and entries stay the
// protocol. Copy lives in lib/harness/i18n-plan.json (fork-local: upstream's
// lib/i18n/messages is left alone); the JSON's `en` is the fallback, as `t()`'s.

/** The panel's copy in a locale; a key the JSON lacks shows as itself. */
export function planMessage(locale: string, key: string): string {
	const entry = (planMessages as Record<string, Record<string, string>>)[key];
	return entry?.[locale] ?? entry?.en ?? key;
}

interface PlanAction {
	id: string;
	/** The prompt sent, as the composer would. */
	command: string;
	/** Per-session command text, when the action names a file. */
	commandFor?: (sessionId: string) => string;
	label: string;
	/** Asked before sending (Phase 1: window.confirm): a message key. */
	confirm?: string;
}

const FINALIZE: PlanAction = { id: "finalize", command: "/plan finalize", label: "harness.plan.action.finalize" };
const EXIT: PlanAction = { id: "exit", command: "/plan exit", label: "harness.plan.action.exit" };
const SAVE: PlanAction = { id: "save", command: "/plan save", label: "harness.plan.action.save" };
const IMPLEMENT: PlanAction = { id: "implement", command: "/plan implement", label: "harness.plan.action.implement" };
// A concrete file: the extension resolves a bare folder to a file named after it, and
// never overwrites, so the name carries the session and an -export suffix (the built-in
// plan-files extension owns <date>_<sessionId>.md).
const EXPORT: PlanAction = {
	id: "export",
	command: "/plan export",
	commandFor: (sessionId) => `/plan export .pi/plans/${planExportFileName(sessionId)}`,
	label: "harness.plan.action.export",
};
const FRESH: PlanAction = { id: "fresh", command: "/plan", label: "harness.plan.action.fresh" };
const SHOW: PlanAction = { id: "show", command: "/plan show", label: "harness.plan.action.show" };
// `/plan exit` drops a kept plan, so it asks first; exporting a ready plan leaves plan mode too.
const EXIT_READY: PlanAction = { ...EXIT, id: "exit-ready", confirm: "harness.plan.confirm.exit" };
const DISCARD: PlanAction = { id: "discard", command: "/plan exit", label: "harness.plan.action.discard", confirm: "harness.plan.confirm.discard" };
const EXPORT_READY: PlanAction = { ...EXPORT, id: "export-ready", confirm: "harness.plan.confirm.exportReady" };

/** `<YYYY-MM-DD local>_<sessionId>-export.md`. */
export function planExportFileName(sessionId: string, date: Date = new Date()): string {
	const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
	return `${day}_${sessionId}-export.md`;
}

/** What the panel offers per status, in order; off and unknown offer nothing. */
export function planActions(status: PlanStatus): PlanAction[] {
	switch (status) {
		case "planning":
			return [FINALIZE, EXIT];
		case "ready":
			return [SAVE, IMPLEMENT, EXPORT_READY, FRESH, EXIT_READY];
		case "saved":
			return [IMPLEMENT, EXPORT, SHOW, DISCARD];
		case "implementing":
			return [SHOW];
		default:
			return [];
	}
}

/** The status badge's color: the accent while the plan is live, muted once kept. */
const STATUS_COLOR: Record<PlanStatus, string> = {
	planning: "var(--accent)",
	ready: "var(--accent)",
	saved: "var(--text-muted)",
	implementing: "var(--text-muted)",
	off: "var(--text-dim)",
	unknown: "var(--text-dim)",
};

const STATUS_KEY: Record<PlanStatus, string> = {
	off: "harness.plan.status.off",
	planning: "harness.plan.status.planning",
	ready: "harness.plan.status.ready",
	saved: "harness.plan.status.saved",
	implementing: "harness.plan.status.implementing",
	unknown: "harness.plan.status.unknown",
};

/** The summary line: the extension's last transition (`plan` | `normal`) as a mode name; another value as it is. */
function transitionText(locale: string, transition: string | undefined): string | null {
	if (!transition) return null;
	const key = `harness.plan.transition.${transition}`;
	const text = planMessage(locale, key);
	return text === key ? transition : text;
}

const BAR_STYLE: CSSProperties = {
	display: "flex",
	alignItems: "center",
	gap: 7,
	width: "100%",
	minWidth: 0,
	minHeight: 24,
	padding: "2px 0",
	border: "none",
	background: "transparent",
	color: "var(--text-muted)",
	cursor: "pointer",
	fontSize: 12,
	textAlign: "left",
};

const ACTION_STYLE: CSSProperties = {
	padding: "2px 9px",
	border: "1px solid var(--border)",
	borderRadius: 6,
	background: "var(--bg-panel)",
	color: "var(--text)",
	cursor: "pointer",
	fontSize: 12,
	lineHeight: "18px",
	whiteSpace: "nowrap",
};

const DISABLED_STYLE: CSSProperties = { opacity: 0.5, cursor: "not-allowed" };

const MUTED_STYLE: CSSProperties = { color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5 };

function Chevron({ collapsed }: { collapsed: boolean }) {
	return (
		<svg
			width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
			aria-hidden="true" style={{ flexShrink: 0, transform: collapsed ? "none" : "rotate(90deg)", transition: "transform 0.15s" }}
		>
			<polyline points="4 2.5 7.5 6 4 9.5" />
		</svg>
	);
}

/** The file's name for the link; the full path is its title. */
export function planFileName(planFile: string): string {
	const parts = planFile.split(/[\\/]/);
	return parts[parts.length - 1] || planFile;
}

interface PlanPanelViewProps {
	state: PlanPanelState | null;
	locale: string;
	collapsed: boolean;
	/** A command is under way: the buttons wait for it. */
	busy: boolean;
	/** The state read's failure (kept on screen with the plan). */
	error?: string;
	/** The last command's failure. */
	actionError?: string;
	cwd?: string;
	onToggle(): void;
	onAction(action: PlanAction): void;
	onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
}

/**
 * The panel as the state dictates, without the reads: nothing without a
 * state, or for an inactive plan mode without a plan file to open; else the
 * bar (badge, status, the last transition, the chevron) and, unfolded, the
 * commands, the plan text and the plan file.
 */
export function PlanPanelView({ state, locale, collapsed, busy, error, actionError, cwd, onToggle, onAction, onOpenFile }: PlanPanelViewProps) {
	if (state === null) return null;
	if (state.status === "off" && !state.planFile) return null;
	const { status, planMarkdown, planFile } = state;
	const actions = planActions(status);
	const statusLabel = planMessage(locale, STATUS_KEY[status]);
	const transition = transitionText(locale, state.transition);
	const hint = status === "off" ? "harness.plan.hint.off" : status === "unknown" ? "harness.plan.hint.unknown" : null;
	const openFile = planFile && onOpenFile ? () => onOpenFile(planFile) : undefined;

	const note = (text: string): ReactNode => <div style={MUTED_STYLE}>{text}</div>;

	return (
		<div style={{ padding: "0 16px", marginBottom: 8 }} data-plan-status={status}>
			<div style={{ maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }}>
				<button
					type="button"
					aria-expanded={!collapsed}
					aria-label={`${planMessage(locale, "harness.plan.title")} · ${statusLabel}`}
					title={collapsed ? planMessage(locale, "harness.plan.expand") : planMessage(locale, "harness.plan.collapse")}
					onClick={onToggle}
					style={BAR_STYLE}
				>
					<span
						aria-hidden="true"
						// Planning breathes through the dot's opacity, as an in-progress todo's glyph does.
						className={status === "planning" ? "animate-[pulse_1.5s_infinite] motion-reduce:animate-none" : undefined}
						style={{ flexShrink: 0, width: 7, height: 7, borderRadius: 999, background: STATUS_COLOR[status] }}
					/>
					<span style={{ flexShrink: 0, color: STATUS_COLOR[status], fontWeight: 500 }}>{statusLabel}</span>
					{transition && (
						<span aria-hidden="true" style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{transition}</span>
					)}
					{!transition && <span aria-hidden="true" style={{ flex: 1 }} />}
					<Chevron collapsed={collapsed} />
				</button>
				{!collapsed && (
					<div
						style={{
							margin: "4px 0 0",
							padding: "8px 10px",
							border: "1px solid var(--border)",
							borderRadius: 7,
							background: "var(--bg-panel)",
							maxHeight: "min(360px, 45dvh)",
							overflowY: "auto",
							overscrollBehavior: "contain",
							display: "flex",
							flexDirection: "column",
							gap: 8,
							minWidth: 0,
						}}
					>
						{actions.length > 0 && (
							<div role="group" aria-label={planMessage(locale, "harness.plan.title")} style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
								{actions.map((action) => (
									<button
										key={action.id}
										type="button"
										disabled={busy}
										data-plan-action={action.id}
										onClick={() => onAction(action)}
										style={busy ? { ...ACTION_STYLE, ...DISABLED_STYLE } : ACTION_STYLE}
									>
										{planMessage(locale, action.label)}
									</button>
								))}
							</div>
						)}
						{hint && note(planMessage(locale, hint))}
						{planMarkdown
							? <MarkdownBody className="plan-panel-markdown" cwd={cwd} onOpenFile={onOpenFile}>{planMarkdown}</MarkdownBody>
							: (status !== "off" && note(planMessage(locale, "harness.plan.empty")))}
						{(error || actionError) && (
							<div role="alert" style={MUTED_STYLE}>
								{planMessage(locale, error ? "harness.plan.error.load" : "harness.plan.error.action")}
								{error ? ` (${error})` : ` (${actionError})`}
							</div>
						)}
						{planFile && (
							<div style={{ ...MUTED_STYLE, display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
								{openFile ? (
									<button
										type="button"
										data-plan-file={planFile}
										title={planFile}
										onClick={openFile}
										style={{ padding: 0, border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", font: "inherit", textDecoration: "underline" }}
									>
										{planMessage(locale, "harness.plan.openFile")}
									</button>
								) : (
									<span>{planMessage(locale, "harness.plan.openFile")}</span>
								)}
								<span title={planFile} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)", color: "var(--text-dim)" }}>
									{planFileName(planFile)}
								</span>
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

interface PlanPanelProps {
	sessionId?: string;
	onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
	refreshKey?: unknown;
	/** The session's folder: the plan's relative links resolve against it. */
	cwd?: string;
}

/** The second read after a command, by which time the extension has handled it. */
const ACTION_SETTLE_MS = 1_500;

/**
 * The Plan panel of the session. Reads the state itself (nothing without a
 * session), folds per the browser's preference (lib/plan-panel-prefs.ts) and
 * sends the commands as prompts, then reads the state again at once and once
 * more shortly after. A command that drops a plan asks first (window.confirm,
 * Phase 1).
 */
export function PlanPanel({ sessionId, onOpenFile, refreshKey, cwd }: PlanPanelProps) {
	const { locale } = useI18n();
	const { state, error, refresh } = usePlanState(sessionId, { refreshKey });
	const [collapsed, setCollapsed] = useState(() => getPlanPanelCollapsed());
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | undefined>(undefined);

	const toggle = () => {
		const next = !collapsed;
		setCollapsed(next);
		setPlanPanelCollapsed(next);
	};

	const run = useCallback(async (action: PlanAction) => {
		if (!sessionId || busy) return;
		if (action.confirm && !window.confirm(planMessage(locale, action.confirm))) return;
		setBusy(true);
		setActionError(undefined);
		// The reads do not wait on the command: one the extension handles settles
		// at once, while one that starts a run (implement) answers when the run
		// ends, and the state moves long before that.
		const message = action.commandFor ? action.commandFor(sessionId) : action.command;
		const sent = sendAgentCommand(sessionId, { type: "prompt", message });
		refresh();
		window.setTimeout(refresh, ACTION_SETTLE_MS);
		try {
			await sent;
		} catch (error) {
			setActionError(errorMessage(error));
		} finally {
			setBusy(false);
		}
	}, [sessionId, busy, locale, refresh]);

	return (
		<PlanPanelView
			state={state}
			locale={locale}
			collapsed={collapsed}
			busy={busy}
			error={error}
			actionError={actionError}
			cwd={cwd}
			onToggle={toggle}
			onAction={run}
			onOpenFile={onOpenFile}
		/>
	);
}
