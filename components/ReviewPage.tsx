"use client";

import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { DiffView } from "./FileViewer";
import { useI18n } from "@/hooks/useI18n";
import { usePrismLanguage } from "@/hooks/usePrismLanguages";
import { useTheme } from "@/hooks/useTheme";
import { useReview, type ReviewState } from "@/hooks/useReview";
import { hunkActionsAllowed, reviewGroups, type ReviewGroup } from "@/lib/review-status";
import { hunkPatch, splitHunks } from "@/lib/review-patch";
import type { GitFileStatus } from "@/lib/git-types";
import { interpolateMessage } from "@/lib/i18n/format";
import type { TranslationParams } from "@/lib/i18n/types";
import { RefreshIcon } from "./SidebarIcons";
import reviewMessages from "@/lib/harness/i18n-review.json";

// The /review page: the working tree's changes in a left column, grouped as
// lib/review-status.ts groups them, and the selected file's diff on the right
// with file-level actions (stage / unstage / discard / open in the editor) and,
// for a file whose worktree change stands alone, a Discard button per hunk.
// Data and actions come from hooks/useReview.ts; the diff itself is the file
// viewer's own DiffView. Copy lives in lib/harness/i18n-review.json (fork-local:
// upstream's lib/i18n/messages is left alone); the JSON's `en` is the fallback,
// as `t()`'s.

type Translate = (key: string, params?: TranslationParams) => string;

/** The page's copy in a locale; a key the JSON lacks shows as itself. */
export function reviewMessage(locale: string, key: string, params: TranslationParams = {}): string {
  const entry = (reviewMessages as Record<string, Record<string, string>>)[key];
  return interpolateMessage(entry?.[locale] ?? entry?.en ?? key, params);
}

/** DiffView's `layout` prop (its type is module-private in FileViewer.tsx). */
type DiffLayout = "stacked" | "split";

const GROUPS: readonly ReviewGroup[] = ["staged", "unstaged", "untracked", "conflict"];
const NO_FILES: readonly GitFileStatus[] = [];
const SIDEBAR_WIDTH = 280;
const TOP_BAR_HEIGHT = 36;

const BUTTON_STYLE: CSSProperties = {
  padding: "3px 10px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-panel)",
  color: "var(--text)", fontSize: 12, lineHeight: "16px", cursor: "pointer", whiteSpace: "nowrap",
  textDecoration: "none", display: "inline-block",
};
const PRESSED_STYLE: CSSProperties = { ...BUTTON_STYLE, borderColor: "var(--accent)", color: "var(--accent)" };
const DISABLED_STYLE: CSSProperties = { ...BUTTON_STYLE, opacity: 0.5, cursor: "default" };

// The file tree's own status colors (components/FileExplorer.tsx GIT_STATUS_COLORS), so the same
// change reads the same in the tree and here.
const BADGE_COLORS: Record<string, string> = {
  A: "var(--success)", D: "var(--danger)", R: "#60a5fa", M: "#d6a84b", "?": "var(--success)", "!": "var(--danger)",
};

// Prism language ids (lib/prism-languages.ts registers them all) by file extension.
const EXTENSION_LANGUAGE: Record<string, string> = {
  ts: "typescript", tsx: "tsx", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
  json: "json", jsonc: "json", css: "css", scss: "scss", less: "less",
  html: "html", htm: "html", xml: "xml", svg: "xml", vue: "markup",
  md: "markdown", mdx: "markdown", py: "python", rb: "ruby", go: "go", rs: "rust",
  java: "java", kt: "kotlin", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp",
  cs: "csharp", php: "php", swift: "swift", sh: "bash", bash: "bash", zsh: "bash",
  yml: "yaml", yaml: "yaml", toml: "toml", sql: "sql", graphql: "graphql", gql: "graphql",
};

function languageForPath(filePath: string): string {
  const name = filePath.slice(Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "text";
  return EXTENSION_LANGUAGE[name.slice(dot + 1).toLowerCase()] ?? "text";
}

function groupFiles(files: readonly GitFileStatus[]): Record<ReviewGroup, GitFileStatus[]> {
  const groups: Record<ReviewGroup, GitFileStatus[]> = { staged: [], unstaged: [], untracked: [], conflict: [] };
  for (const file of files) {
    for (const group of reviewGroups(file)) groups[group].push(file);
  }
  return groups;
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

/** A status path as the list shows it: relative to the cwd when it lies under it. */
function displayPath(filePath: string, cwd: string): string {
  return filePath.startsWith(`${cwd}/`) ? filePath.slice(cwd.length + 1) : filePath;
}

/** The list's status badge: Git's code, `?` for an untracked file and `!` for a conflict. */
function badgeOf(file: GitFileStatus): string {
  if (file.status === "untracked") return "?";
  if (file.status === "conflict") return "!";
  return file.code;
}

/** The first line of a hunk, its `@@ -a,b +c,d @@ …` header, without the line break. */
function hunkHeader(hunk: string): string {
  const end = hunk.indexOf("\n");
  return (end === -1 ? hunk : hunk.slice(0, end)).trimEnd();
}

export function ReviewPage() {
  const { locale, t } = useI18n();
  const cwd = useSearchParams().get("cwd");
  if (!cwd || !isAbsolutePath(cwd)) {
    return (
      <div style={{ height: "100dvh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, padding: 24, textAlign: "center" }}>
        <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 14 }}>{reviewMessage(locale, "harness.review.noCwd")}</p>
        <Link href="/" style={{ fontSize: 13, color: "var(--accent)", textDecoration: "none" }}>
          {t("files.backToChat")}
        </Link>
      </div>
    );
  }
  return <ReviewWorkspace cwd={cwd} />;
}

function ReviewWorkspace({ cwd }: { cwd: string }) {
  const review = useReview(cwd);
  return <ReviewView cwd={cwd} review={review} />;
}

/** The page for one cwd and the hook's state; pure, so tests render it with fixed data. */
export function ReviewView({ cwd, review }: { cwd: string; review: ReviewState }) {
  const { locale } = useI18n();
  const tr = useCallback<Translate>((key, params) => reviewMessage(locale, key, params), [locale]);
  const status = review.status;
  const groups = useMemo(() => groupFiles(status?.files ?? NO_FILES), [status]);
  const files = status?.files ?? NO_FILES;

  if (review.error && !status) {
    return <FullScreen>{tr("harness.review.loadFailed", { error: review.error })}</FullScreen>;
  }
  if (status && !status.isGitRepository) {
    return <FullScreen>{tr("harness.review.notRepo")}</FullScreen>;
  }
  if (status && files.length === 0 && !review.error) {
    return <FullScreen>{tr("harness.review.empty")}</FullScreen>;
  }

  return (
    <div style={{ height: "100dvh", display: "flex", flexDirection: "column", background: "var(--bg)" }}>
      <header
        style={{
          display: "flex", alignItems: "center", gap: 4, flexShrink: 0,
          height: `calc(${TOP_BAR_HEIGHT}px + env(safe-area-inset-top))`,
          padding: "env(safe-area-inset-top) 8px 0 4px",
          background: "var(--bg-panel)", borderBottom: "1px solid var(--border)",
        }}
      >
        <Link
          href="/"
          title={tr("harness.review.title")}
          aria-label={tr("harness.review.title")}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: 28, height: 28, borderRadius: 7, flexShrink: 0,
            color: "var(--text-muted)", textDecoration: "none", cursor: "pointer",
            fontSize: 15, lineHeight: 1, transition: "background 0.12s, color 0.12s",
          }}
          onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.background = "none"; event.currentTarget.style.color = "var(--text-muted)"; }}
        >
          ←
        </Link>
        <span
          title={cwd}
          style={{
            flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-muted)", padding: "0 6px",
          }}
        >
          {cwd}
        </span>
        {status && files.length > 0 && (
          <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 12, padding: "0 6px" }}>
            <span style={{ color: "var(--success)" }}>+{status.additions}</span>
            {" "}
            <span style={{ color: "var(--danger)" }}>−{status.deletions}</span>
          </span>
        )}
        <button
          type="button"
          onClick={() => void review.refresh()}
          disabled={review.loading}
          title={tr("harness.review.refresh")}
          aria-label={tr("harness.review.refresh")}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: 28, height: 28, borderRadius: 7, flexShrink: 0, padding: 0,
            background: "none", border: "none", color: review.loading ? "var(--text-dim)" : "var(--text-muted)", cursor: "pointer",
            transition: "background 0.12s, color 0.12s",
          }}
          onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.background = "none"; event.currentTarget.style.color = review.loading ? "var(--text-dim)" : "var(--text-muted)"; }}
        >
          <RefreshIcon size={16} />
        </button>
      </header>
      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        <nav
          aria-label={tr("harness.review.title")}
          style={{ width: SIDEBAR_WIDTH, flexShrink: 0, overflowY: "auto", background: "var(--bg-panel)", borderRight: "1px solid var(--border)" }}
        >
          {review.error && (
            <Notice alert style={{ margin: "8px 8px 0" }}>{tr("harness.review.loadFailed", { error: review.error })}</Notice>
          )}
          {GROUPS.map((group) => groups[group].length === 0 ? null : (
            <section key={group} data-review-group={group}>
              <h3 style={{ margin: 0, padding: "8px 12px 2px", fontSize: 12, fontWeight: 600, color: "var(--text-muted)" }}>
                {tr(`harness.review.groups.${group}`)}
                {" "}
                <span style={{ fontWeight: 400, color: "var(--text-dim)" }}>{groups[group].length}</span>
              </h3>
              {groups[group].map((file) => (
                <FileRow
                  key={file.filePath}
                  file={file}
                  cwd={cwd}
                  selected={file.filePath === review.selected}
                  onSelect={() => review.select(file.filePath)}
                />
              ))}
            </section>
          ))}
        </nav>
        <main style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          {review.selectedFile && (
            <FilePanel cwd={cwd} file={review.selectedFile} review={review} tr={tr} />
          )}
        </main>
      </div>
    </div>
  );
}

function FullScreen({ children }: { children: ReactNode }) {
  return (
    <div style={{ height: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center", color: "var(--text-muted)", fontSize: 14, background: "var(--bg)" }}>
      <p style={{ margin: 0 }}>{children}</p>
    </div>
  );
}

function Notice({ children, alert, style }: { children: ReactNode; alert?: boolean; style?: CSSProperties }) {
  return (
    <div
      role={alert ? "alert" : undefined}
      style={{
        margin: 12, padding: "8px 12px", borderRadius: 8, fontSize: 13,
        border: `1px solid ${alert ? "var(--danger)" : "var(--border)"}`,
        background: "var(--bg-panel)", color: alert ? "var(--danger)" : "var(--text-muted)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

function FileRow({ file, cwd, selected, onSelect }: { file: GitFileStatus; cwd: string; selected: boolean; onSelect: () => void }) {
  const badge = badgeOf(file);
  const path = displayPath(file.filePath, cwd);
  const label = file.originalPath ? `${displayPath(file.originalPath, cwd)} → ${path}` : path;
  const additions = file.additions ?? 0;
  const deletions = file.deletions ?? 0;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      title={file.filePath}
      style={{
        display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "0 12px", height: "var(--row-height, 28px)", border: "none",
        background: selected ? "var(--bg-selected)" : "none", color: "var(--text)", cursor: "pointer", textAlign: "left", fontSize: 12,
      }}
    >
      <span aria-label={file.status} style={{ flexShrink: 0, width: 14, textAlign: "center", fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 700, color: BADGE_COLORS[badge] ?? "var(--text-muted)" }}>
        {badge}
      </span>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {label}
      </span>
      {(additions > 0 || deletions > 0) && (
        <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 11 }}>
          {additions > 0 && <span style={{ color: "var(--success)" }}>+{additions}</span>}
          {additions > 0 && deletions > 0 && " "}
          {deletions > 0 && <span style={{ color: "var(--danger)" }}>−{deletions}</span>}
        </span>
      )}
    </button>
  );
}

/** What the file-level Discard asks and sends: an untracked file is deleted, and a file with staged changes needs the server's `confirm`. */
function discardPrompt(file: GitFileStatus, tr: Translate): { message: string; confirm: boolean } {
  if (file.status === "untracked") return { message: tr("harness.review.confirm.discardUntracked"), confirm: true };
  const confirm = file.indexStatus !== " " && file.indexStatus !== "?";
  return { message: tr("harness.review.confirm.discardTracked"), confirm };
}

function FilePanel({ cwd, file, review, tr }: { cwd: string; file: GitFileStatus; review: ReviewState; tr: Translate }) {
  const [layout, setLayout] = useState<DiffLayout>("stacked");
  const language = useMemo(() => languageForPath(file.filePath), [file.filePath]);
  const prismReady = usePrismLanguage(language, language !== "text");
  const { isDark } = useTheme();
  const groups = reviewGroups(file);
  const readOnly = groups.includes("conflict");
  const canStage = !readOnly && (groups.includes("unstaged") || groups.includes("untracked"));
  const canUnstage = !readOnly && groups.includes("staged");
  const canDiscard = canStage;
  // Hunks are acted on one by one only where the server would apply them.
  const hunksPatch = review.hunks && hunkActionsAllowed(file) ? review.hunks.patch : null;
  const hunkList = useMemo(() => (hunksPatch ? splitHunks(hunksPatch).hunks : []), [hunksPatch]);
  const editorHref = `/files?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(file.filePath)}&edit=1`;

  const onDiscard = () => {
    const { message, confirm } = discardPrompt(file, tr);
    if (!window.confirm(message)) return;
    void review.act("discard", confirm ? { confirm: true } : {});
  };

  const diffView = (patch: string) => (
    <DiffView
      patch={patch}
      wrapLines={false}
      language={language}
      prismReady={prismReady}
      isDark={isDark}
      layout={layout}
    />
  );

  let body: ReactNode;
  if (review.fileError) {
    body = <Notice alert>{tr("harness.review.loadFailed", { error: review.fileError })}</Notice>;
  } else if (review.diff?.supported && review.diff.patch) {
    body = hunksPatch !== null && hunkList.length > 0
      ? hunkList.map((hunk, index) => (
          <div key={index}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 12px", background: "var(--bg-subtle)", borderBottom: "1px solid var(--border)" }}>
              <code style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-dim)" }}>
                {hunkHeader(hunk)}
              </code>
              <button
                type="button"
                disabled={review.acting}
                onClick={() => void review.act("discardHunk", { hunkIndex: index })}
                style={review.acting ? DISABLED_STYLE : BUTTON_STYLE}
              >
                {tr("harness.review.action.discardHunk")}
              </button>
            </div>
            {diffView(hunkPatch(hunksPatch, index))}
          </div>
        ))
      : diffView(review.diff.patch);
  } else if (file.status === "untracked") {
    body = <Notice>{tr("harness.review.newFile")}</Notice>;
  } else if (!review.fileLoading) {
    body = <Notice>{tr("harness.review.noDiff")}</Notice>;
  } else {
    body = null;
  }

  return (
    <>
      <div
        style={{
          display: "flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap",
          padding: "8px 12px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)",
        }}
      >
        <span title={file.filePath} style={{ flex: 1, minWidth: 120, fontFamily: "var(--font-mono)", fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {displayPath(file.filePath, cwd)}
        </span>
        {canStage && (
          <button type="button" disabled={review.acting} onClick={() => void review.act("stage")} style={review.acting ? DISABLED_STYLE : BUTTON_STYLE}>
            {tr("harness.review.action.stage")}
          </button>
        )}
        {canUnstage && (
          <button type="button" disabled={review.acting} onClick={() => void review.act("unstage")} style={review.acting ? DISABLED_STYLE : BUTTON_STYLE}>
            {tr("harness.review.action.unstage")}
          </button>
        )}
        {canDiscard && (
          <button type="button" disabled={review.acting} onClick={onDiscard} style={review.acting ? DISABLED_STYLE : BUTTON_STYLE}>
            {tr("harness.review.action.discard")}
          </button>
        )}
        <Link href={editorHref} style={BUTTON_STYLE}>
          {tr("harness.review.action.openInEditor")}
        </Link>
        <span role="group" style={{ display: "inline-flex", marginLeft: 6 }}>
          <button
            type="button"
            aria-pressed={layout === "stacked"}
            onClick={() => setLayout("stacked")}
            style={layout === "stacked" ? { ...PRESSED_STYLE, borderRadius: "6px 0 0 6px" } : { ...BUTTON_STYLE, borderRadius: "6px 0 0 6px" }}
          >
            {tr("harness.review.layout.stacked")}
          </button>
          <button
            type="button"
            aria-pressed={layout === "split"}
            onClick={() => setLayout("split")}
            style={layout === "split" ? { ...PRESSED_STYLE, borderRadius: "0 6px 6px 0", borderLeft: "none" } : { ...BUTTON_STYLE, borderRadius: "0 6px 6px 0", borderLeft: "none" }}
          >
            {tr("harness.review.layout.split")}
          </button>
        </span>
      </div>
      {review.actionError && (
        <Notice alert style={{ margin: "8px 12px 0" }}>{tr("harness.review.actionFailed", { error: review.actionError })}</Notice>
      )}
      <div style={{ flex: 1, minHeight: 0, overflow: "auto", background: "var(--bg)" }}>{body}</div>
    </>
  );
}
