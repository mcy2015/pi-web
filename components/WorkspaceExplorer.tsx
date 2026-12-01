"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { FileExplorer, type FileExplorerHandle } from "./FileExplorer";
import { ChevronIcon } from "./SidebarIcons";
import { getFileName } from "@/lib/file-paths";
import { getBrowserStorage } from "@/lib/browser-storage";

/**
 * The /files page's tree: the project root's FileExplorer, and below it one
 * collapsible FileExplorer per extra workspace root the project has
 * (Settings → workspace roots, served by /api/harness/workspace-roots).
 * Without extra roots it renders the single FileExplorer exactly as the page
 * did before.
 */

/** The extra roots folded shut last time, as a JSON array of absolute paths. */
const COLLAPSED_ROOTS_STORAGE_KEY = "pi-web:workspace-explorer-collapsed";

const COLLAPSE_TITLE = "Hide this folder";
const EXPAND_TITLE = "Show this folder";

/** What a tree asks its owner to open (the shape FileExplorer's own `OpenFileOptions` has). */
export interface WorkspaceOpenFileOptions {
  sourceSessionId?: string | null;
  modeHint?: "diff";
}

/** Uploads and new folders always go to the project root's tree (the same two methods as a FileExplorer's). */
export type WorkspaceExplorerHandle = FileExplorerHandle;

export interface WorkspaceExplorerProps {
  cwd: string;
  onOpenFile: (filePath: string, fileName: string, options?: WorkspaceOpenFileOptions) => void;
  refreshKey?: number;
  changesCollapsed: boolean;
  /** Only the project root's changes are reported; the extra roots' trees do not add to it. */
  onChangesCountChange?: (count: number) => void;
  fileSearchOpen?: boolean;
  onFileSearchOpenChange?: (open: boolean) => void;
  showHidden?: boolean;
}

function loadCollapsedRoots(): string[] {
  const storage = getBrowserStorage();
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(COLLAPSED_ROOTS_STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((root): root is string => typeof root === "string") : [];
  } catch {
    return [];
  }
}

function saveCollapsedRoots(roots: string[]) {
  const storage = getBrowserStorage();
  if (!storage) return;
  try {
    storage.setItem(COLLAPSED_ROOTS_STORAGE_KEY, JSON.stringify(roots));
  } catch {
    // Best-effort, like the other sidebar memories: without storage the fold just lasts the page.
  }
}

export const WorkspaceExplorer = forwardRef<WorkspaceExplorerHandle, WorkspaceExplorerProps>(function WorkspaceExplorer({
  cwd,
  onOpenFile,
  refreshKey,
  changesCollapsed,
  onChangesCountChange,
  fileSearchOpen,
  onFileSearchOpenChange,
  showHidden,
}, ref) {
  const mainRef = useRef<FileExplorerHandle>(null);
  const [extraRoots, setExtraRoots] = useState<string[]>([]);
  const [collapsedRoots, setCollapsedRoots] = useState<Set<string>>(() => new Set(loadCollapsedRoots()));

  useImperativeHandle(ref, () => ({
    openUploadPicker: (kind) => mainRef.current?.openUploadPicker(kind),
    createFolder: () => mainRef.current?.createFolder(),
  }), []);

  // The project's extra roots. A failure (no harness, a folder outside the
  // allowed roots) leaves just the project tree, as before.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/harness/workspace-roots?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.json();
        const roots: unknown = body?.data?.roots;
        return Array.isArray(roots) ? roots.filter((root): root is string => typeof root === "string" && root.length > 0) : [];
      })
      .then((roots) => {
        if (!cancelled) setExtraRoots(roots);
      })
      .catch((error) => {
        console.warn(`[WorkspaceExplorer] extra workspace roots for ${cwd} unavailable; showing the project root only:`, error);
        if (!cancelled) setExtraRoots([]);
      });
    return () => {
      cancelled = true;
    };
  }, [cwd]);

  const toggleRoot = useCallback((root: string) => {
    const next = new Set(collapsedRoots);
    if (next.has(root)) next.delete(root);
    else next.add(root);
    setCollapsedRoots(next);
    saveCollapsedRoots([...next]);
  }, [collapsedRoots]);

  // Every tree gets what the page passes; only the project root reports its changes count.
  const passthrough = { onOpenFile, refreshKey, changesCollapsed, fileSearchOpen, onFileSearchOpenChange, showHidden };
  // The same folder written with or without a trailing slash is one tree, not two.
  const sameFolder = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
  const roots = extraRoots.filter((root) => !sameFolder(root, cwd));

  if (roots.length === 0) {
    return <FileExplorer ref={mainRef} cwd={cwd} onChangesCountChange={onChangesCountChange} {...passthrough} />;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <FileExplorer ref={mainRef} cwd={cwd} onChangesCountChange={onChangesCountChange} {...passthrough} />
      {roots.map((root) => {
        const collapsed = collapsedRoots.has(root);
        return (
          <div key={root} style={{ borderTop: "1px solid var(--border)" }}>
            <button
              type="button"
              title={collapsed ? EXPAND_TITLE : COLLAPSE_TITLE}
              aria-expanded={!collapsed}
              onClick={() => toggleRoot(root)}
              style={{
                display: "flex", alignItems: "center", gap: 6,
                width: "100%", padding: "6px 8px",
                background: "none", border: "none", cursor: "pointer",
                color: "var(--text)", textAlign: "left", fontSize: 12, fontWeight: 600,
              }}
            >
              <span
                aria-hidden="true"
                style={{ display: "flex", flexShrink: 0, transform: collapsed ? undefined : "rotate(90deg)", transition: "transform 0.12s" }}
              >
                <ChevronIcon size={12} strokeWidth={3} />
              </span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{getFileName(root) || root}</span>
              <span
                title={root}
                style={{
                  fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-muted)",
                  overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                }}
              >
                {root}
              </span>
            </button>
            {!collapsed && <FileExplorer cwd={root} {...passthrough} />}
          </div>
        );
      })}
    </div>
  );
});
