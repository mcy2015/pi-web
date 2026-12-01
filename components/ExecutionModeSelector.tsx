"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactElement, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { EXECUTION_MODE_CYCLE, type ExecutionModeController } from "@/hooks/useExecutionMode";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile, useIsNarrowMobile } from "@/hooks/useIsMobile";
import type { ExecutionMode } from "@/lib/harness/execution-mode-state";

/**
 * The composer's execution-mode chip (docs/agents/harness.md): the mode in force, the
 * plan-mode marker, and a menu of the six modes. The controller (hooks/useExecutionMode)
 * owns the state and the `/plan start` a switch may need; this only shows it and calls
 * `setMode`.
 *
 * On a desktop the menu is absolute, opening upward beside the chip like the tool
 * preset's. On a narrow phone (≤480px) the chip is its icon alone and the menu is a
 * bottom sheet portaled to `document.body` with the sidebar's sheet classes: the
 * composer's controls carry a `backdrop-filter`, which would make a `position: fixed`
 * menu inside them fixed to the composer instead of the screen.
 */

export interface ExecutionModeSelectorProps {
  controller: ExecutionModeController;
  /** SSR/测试覆盖口：强制窄屏形态 */
  narrow?: boolean;
}

export interface ExecutionModeOptionsProps {
  controller: ExecutionModeController;
  onSelect: (mode: ExecutionMode) => void;
  /** Rows sized for the phone sheet. */
  narrow?: boolean;
}

const MODE_LABEL_KEY = "harness.executionMode.mode";
const MODE_DESC_KEY = "harness.executionMode.desc";

/** A shield: the chip's icon, and all it shows on a phone. */
function ShieldIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <polyline points="1.5 5 4 7.5 8.5 2.5" />
    </svg>
  );
}

/**
 * The six modes as radio menu items, in Shift+Tab's order. `plan` is disabled while its
 * command is missing and says so in place of its description.
 */
export function ExecutionModeOptions({ controller, onSelect, narrow = false }: ExecutionModeOptionsProps): ReactElement {
  const { t } = useI18n();
  const { effectiveMode, planAvailable } = controller;
  return (
    <>
      {EXECUTION_MODE_CYCLE.map((candidate) => {
        const checked = candidate === effectiveMode;
        const disabled = candidate === "plan" && !planAvailable;
        const description = disabled ? t("harness.executionMode.planUnavailable") : t(`${MODE_DESC_KEY}.${candidate}`);
        return (
          <button
            key={candidate}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            disabled={disabled}
            title={description}
            data-execution-mode={candidate}
            onClick={() => onSelect(candidate)}
            style={{
              display: "flex", flexDirection: "column", alignItems: "stretch", gap: 2,
              width: "100%", padding: narrow ? "8px 16px" : "7px 12px",
              background: checked ? "var(--bg-selected)" : "none",
              border: "none",
              color: checked ? "var(--text)" : "var(--text-muted)",
              cursor: disabled ? "not-allowed" : "pointer",
              fontSize: narrow ? 15 : 12, textAlign: "left",
              fontWeight: checked ? 600 : 400,
              opacity: disabled ? 0.55 : 1,
              fontFamily: "inherit",
            }}
            onMouseEnter={(event) => { if (!checked) event.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(event) => { if (!checked) event.currentTarget.style.background = "none"; }}
          >
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 10, height: 10, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                {checked ? <CheckIcon /> : null}
              </span>
              <span style={{ whiteSpace: "nowrap" }}>{t(`${MODE_LABEL_KEY}.${candidate}`)}</span>
            </span>
            <span style={{ fontSize: narrow ? 12 : 11, color: "var(--text-dim)", paddingLeft: 18, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {description}
            </span>
          </button>
        );
      })}
    </>
  );
}

/**
 * The portal is outside the composer in the page, but React still bubbles its events to
 * the composer: a tap on the sheet would reach its handlers underneath. Events stop at
 * the sheet.
 */
function stopReactPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

function stopContextMenu(event: SyntheticEvent) {
  event.preventDefault();
  event.stopPropagation();
}

const isolateEvents = {
  onClick: stopReactPropagation,
  onMouseDown: stopReactPropagation,
  onPointerDown: stopReactPropagation,
  onKeyDown: stopReactPropagation,
  onKeyUp: stopReactPropagation,
  onContextMenu: stopContextMenu,
};

export function ExecutionModeSelector({ controller, narrow }: ExecutionModeSelectorProps): ReactElement | null {
  const { t } = useI18n();
  const isNarrowMobile = useIsNarrowMobile();
  const isNarrow = narrow ?? isNarrowMobile;
  const isMobile = useIsMobile();
  const controlSize = isMobile ? 44 : 32;
  const [open, setOpen] = useState(false);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  const { mode, effectiveMode, planEnabled, loading, error } = controller;
  const label = t("harness.executionMode.label");
  const cycleHint = t("harness.executionMode.cycleHint");
  const planActive = t("harness.executionMode.planActive");
  const modeLabel = t(`${MODE_LABEL_KEY}.${effectiveMode}`);
  // Plan-mode on while another mode is selected: the chip says so beside its text.
  const showMarker = planEnabled && mode !== "plan";
  const accessibleName = [`${label}: ${modeLabel}`, showMarker ? planActive : ""].filter(Boolean).join(", ");
  const switchFailed = error ? t("harness.executionMode.switchFailed", { error }) : "";

  /** Closes the menu; focus goes back to the chip when the menu had it (Esc, a pick). */
  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) chipRef.current?.focus({ preventScroll: true });
  }, []);

  const select = (next: ExecutionMode) => {
    close(true);
    // Always switched: the server also runs the `/plan start` a re-picked plan needs.
    void controller.setMode(next);
  };

  // Keys, captured on `document` so they come before the composer's shortcuts; the
  // Escape that stops a running agent (hooks/useKeyboardShortcuts.ts) skips one marked handled.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const inMenu = menuRef.current?.contains(target) === true;
      const onChip = chipRef.current?.contains(target) === true;
      if (!inMenu && !onChip) return;
      // Tab out of the menu (or back from the chip) closes it; Tab from the chip goes on into it.
      if (event.key === "Tab" && (inMenu || event.shiftKey)) {
        close(false);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]:not(:disabled)") ?? []);
      if (items.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const current = items.findIndex((item) => item === document.activeElement);
      const checked = items.findIndex((item) => item.getAttribute("aria-checked") === "true");
      let next: number;
      if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      else if (current < 0) next = event.key === "ArrowDown" ? Math.max(checked, 0) : Math.max(checked, items.length - 1);
      else if (event.key === "ArrowDown") next = (current + 1) % items.length;
      else next = (current - 1 + items.length) % items.length;
      items[next].focus({ preventScroll: false });
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, close]);

  // A press anywhere else closes the desktop menu (the sheet's backdrop closes the sheet).
  // A press on the chip is left to its click, which toggles: closing here would reopen it.
  useEffect(() => {
    if (!open || isNarrow) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || chipRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, isNarrow, close]);

  const chip = (
    <button
      ref={chipRef}
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      aria-label={accessibleName}
      title={cycleHint}
      disabled={loading}
      data-execution-mode-chip={effectiveMode}
      onClick={() => setOpen((value) => !value)}
      style={{
        display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
        padding: isNarrow ? 0 : isMobile ? "0 10px" : "8px 12px",
        width: isNarrow ? controlSize : undefined,
        height: controlSize,
        background: open ? "var(--bg-hover)" : "none",
        border: "none",
        borderRadius: 9,
        color: "var(--text-muted)",
        cursor: loading ? "not-allowed" : "pointer",
        fontSize: 12,
        opacity: loading ? 0.5 : 1,
        transition: "background 0.12s, color 0.12s",
        fontFamily: "inherit",
      }}
      onMouseEnter={(event) => {
        if (loading) return;
        event.currentTarget.style.background = "var(--bg-hover)";
        event.currentTarget.style.color = "var(--text)";
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.background = open ? "var(--bg-hover)" : "none";
        event.currentTarget.style.color = "var(--text-muted)";
      }}
    >
      <ShieldIcon size={isNarrow ? 15 : 12} />
      {!isNarrow && <span style={{ whiteSpace: "nowrap" }}>{modeLabel}</span>}
      {!isNarrow && showMarker && (
        <span title={planActive} style={{ width: 6, height: 6, borderRadius: 3, background: "var(--accent)", flexShrink: 0 }} />
      )}
    </button>
  );

  const menuStyle = {
    position: "absolute" as const,
    bottom: "calc(100% + 6px)",
    right: 0,
    zIndex: 100,
    minWidth: 220,
    maxWidth: "min(320px, calc(100vw - 16px))",
    padding: "4px 0",
    background: "var(--bg-panel)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
    overflow: "hidden",
  };

  return (
    <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 6 }}>
      {chip}
      {switchFailed && (
        <span
          role="status"
          title={switchFailed}
          style={{ fontSize: 11, color: "var(--text-muted)", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {switchFailed}
        </span>
      )}
      {open && !isNarrow && (
        <div ref={menuRef} id={menuId} role="menu" aria-label={label} style={menuStyle}>
          <ExecutionModeOptions controller={controller} onSelect={select} />
        </div>
      )}
      {open && isNarrow && portalTarget && createPortal(
        <div className="sidebar-sheet-layer" {...isolateEvents}>
          <div className="sidebar-sheet-backdrop" aria-hidden="true" onClick={() => close(false)} />
          <div ref={menuRef} id={menuId} className="sidebar-sheet" role="dialog" aria-modal="true" aria-label={label}>
            <div className="sidebar-sheet-title">{label}</div>
            <div className="sidebar-sheet-body" role="menu" aria-label={label}>
              <ExecutionModeOptions controller={controller} onSelect={select} narrow />
            </div>
            <button type="button" className="sidebar-sheet-cancel" onClick={() => close(false)}>
              {t("sidebar.cancel")}
            </button>
          </div>
        </div>,
        portalTarget,
      )}
    </div>
  );
}
