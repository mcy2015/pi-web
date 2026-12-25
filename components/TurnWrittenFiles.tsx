"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useGitFileStats } from "@/hooks/useGitFileStats";
import { copyText } from "@/lib/clipboard";
import { getFileName } from "@/lib/file-paths";
import type { WrittenFile } from "@/lib/turn-written-files";
import { getFileIcon } from "./FileIcons";
import { CheckIcon, CopyIcon } from "./SidebarIcons";

/**
 * Lists the files a turn actually wrote, as chips that open each one in the
 * preview pane, each with a button that copies its absolute path. Entries come
 * from the turn's successful `write`/`edit` tool calls — the reply text is
 * never scanned for paths. In a git repository each chip carries the file's
 * working-tree `+n −m` line counts while they are uncommitted (a committed or
 * reverted file simply shows none).
 */
export function TurnWrittenFiles({ files, onOpenFile, onOpenAllChanges, cwd }: {
  files: WrittenFile[];
  onOpenFile?: (filePath: string) => void;
  /** Opens the working tree's full change list (the /files page); absent where there is none. */
  onOpenAllChanges?: () => void;
  cwd?: string;
}) {
  const { t } = useI18n();
  const gitStats = useGitFileStats(files.length > 0 ? cwd : undefined);
  if (files.length === 0) return null;

  return (
    <div aria-label={t("chat.filesWritten")} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 6 }}>
      {files.map(({ filePath }) => {
        const name = getFileName(filePath);
        const stats = gitStats?.get(filePath);
        return (
          <span
            key={filePath}
            style={{
              display: "inline-flex",
              alignItems: "stretch",
              fontSize: 12,
              fontFamily: "var(--font-mono)",
              color: "var(--text)",
              background: "var(--bg-subtle)",
              border: "1px solid var(--border)",
              borderRadius: 6,
            }}
          >
            <button
              type="button"
              title={filePath}
              aria-label={t("chat.openWrittenFile", { name })}
              onClick={() => onOpenFile?.(filePath)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "2px 6px 2px 8px",
                fontFamily: "inherit",
                fontSize: "inherit",
                lineHeight: "inherit",
                color: "inherit",
                background: "none",
                border: "none",
                borderRadius: "5px 0 0 5px",
                cursor: "pointer",
              }}
            >
              {getFileIcon(name, 12)}
              <span>{name}</span>
              {stats && (stats.additions > 0 || stats.deletions > 0) && (
                <span aria-hidden="true" style={{ fontSize: 11, whiteSpace: "nowrap", color: "var(--text-dim)" }}>
                  <span style={{ color: "#3fb950" }}>+{stats.additions}</span>{" "}
                  <span style={{ color: "#f85149" }}>−{stats.deletions}</span>
                </span>
              )}
            </button>
            <WrittenFileCopyButton filePath={filePath} name={name} />
          </span>
        );
      })}
      {onOpenAllChanges && (
        <button
          type="button"
          onClick={onOpenAllChanges}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: "2px 8px",
            fontSize: 11,
            color: "var(--text-muted)",
            background: "transparent",
            border: "1px solid var(--border)",
            borderRadius: 6,
            cursor: "pointer",
          }}
        >
          {t("files.viewAllChanges")}
        </button>
      )}
    </div>
  );
}

/** Copies a written file's absolute path; the native title alone cannot be selected. */
function WrittenFileCopyButton({ filePath, name }: { filePath: string; name: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);
  const copy = () => {
    // A refused copy is silent: no "Copied", and the rejection is handled
    // so it never surfaces as an unhandled one (lib/clipboard.ts).
    copyText(filePath).then(() => {
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <button
      type="button"
      onClick={copy}
      title={copied ? t("files.copiedPath") : t("files.copyPath")}
      aria-label={copied ? t("files.copiedPath") : t("chat.copyWrittenFilePath", { name })}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 22,
        padding: 0,
        background: "none",
        border: "none",
        borderInlineStart: "1px solid var(--border)",
        borderRadius: "0 5px 5px 0",
        color: copied ? "var(--accent)" : "var(--text-dim)",
        cursor: "pointer",
        transition: "color 0.12s",
      }}
      onMouseEnter={(event) => { if (!copied) event.currentTarget.style.color = "var(--accent)"; }}
      onMouseLeave={(event) => { if (!copied) event.currentTarget.style.color = "var(--text-dim)"; }}
    >
      {copied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
    </button>
  );
}
