"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";

export const WEB_CARD_DOCK_ID = "pi-web-web-card-dock";

/** The column inside the dock, bounded like the composer; the portal target. */
export const WEB_CARD_DOCK_COLUMN = "[data-web-card-dock-column]";

/**
 * The slot above the composer where a tool call's web card floats while it waits on the person
 * (ChatWindow mounts it beside the todo and plan panels). ZCode draws its question dialog there;
 * a card inside the transcript's tool card, under a tool header, is where the eye is not.
 */
export function WebCardDockTarget() {
  const isMobile = useIsMobile();
  return (
    <div
      id={WEB_CARD_DOCK_ID}
      style={{
        flexShrink: 0,
        padding: "0 16px 8px",
        // The composer's own gutters (ChatInput's fieldset): desktop keeps 36px more on the
        // right for the chat minimap, so the card's column lines up with the composer below it.
        paddingRight: isMobile ? 16 : 52,
      }}
    >
      <div style={{ maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }} data-web-card-dock-column />
    </div>
  );
}

/**
 * A tool call's web card, placed by its state: while the card waits on an answer it is portalled
 * into the dock above the composer and the transcript's tool card keeps a one-line status; once
 * answered it is rendered in place again, read-only, like any tool card's body. The frame remounts
 * on the way back — the card reads the finished result when it comes up, so that is its summary.
 */
export function WebCardDock({ active, toolName, children }: { active: boolean; toolName: string; children: ReactNode }) {
  const { t } = useI18n();
  const [dock, setDock] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const slot = document.getElementById(WEB_CARD_DOCK_ID);
    setDock(slot?.querySelector<HTMLElement>(WEB_CARD_DOCK_COLUMN) ?? slot);
  }, [active]);
  if (!active) return <>{children}</>;
  return (
    <>
      <div
        data-web-card-dock-status={toolName}
        style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 12px", color: "var(--text-muted)", fontSize: 12 }}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
          <path d="M12 17h.01" />
        </svg>
        <span>{t("harness.webCardDock.asking")}</span>
      </div>
      {dock ? createPortal(children, dock) : null}
    </>
  );
}
