"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import type { Extension } from "@codemirror/state";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { defaultHighlightStyle, HighlightStyle, bracketMatching, foldGutter, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { tags } from "@lezer/highlight";
import type { useFileEditor } from "@/hooks/useFileEditor";
import type { FileEditorState } from "@/lib/harness/file-editor-state";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";

/**
 * The language support for a file, loaded on demand (each language package is
 * its own chunk); null for a file without a known extension.
 */
export function languageForPath(filePath: string): Promise<Extension> | null {
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  switch (extension) {
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true }));
    case "ts":
    case "tsx":
      return import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true, typescript: true }));
    case "json":
    case "jsonc":
      return import("@codemirror/lang-json").then((m) => m.json());
    case "md":
    case "markdown":
      return import("@codemirror/lang-markdown").then((m) => m.markdown());
    case "py":
      return import("@codemirror/lang-python").then((m) => m.python());
    case "css":
      return import("@codemirror/lang-css").then((m) => m.css());
    case "html":
    case "htm":
    case "vue":
      return import("@codemirror/lang-html").then((m) => m.html());
    case "yaml":
    case "yml":
      return import("@codemirror/lang-yaml").then((m) => m.yaml());
    default:
      return null;
  }
}

export interface FileEditorProps {
  filePath: string;
  editor: ReturnType<typeof useFileEditor>;
  /** Added to the root; the root fills its parent's height, which the parent must give it. */
  className?: string;
}

export interface FileEditorOverlayProps {
  state: FileEditorState;
  onSave(): void;
  onReload(): void;
  onDiscardDraft(): void;
  onOverwrite(): void;
  onClearError(): void;
}

/** The reducer's `reason` values to the message key suffixes (`too-large` and `non-utf8` are camelCase in the keys). */
const REASON_KEYS: Record<string, string> = { binary: "binary", "too-large": "tooLarge", "non-utf8": "nonUtf8" };

/**
 * Marks the doc replacement that mirrors the hook's text into the view, so the
 * view's listener does not echo it back to the hook as an edit.
 */
const externalChange = Annotation.define<boolean>();

/** Token colors for the dark theme; the light one is CodeMirror's default. */
const darkHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: "#c678dd" },
  { tag: [tags.string, tags.special(tags.string)], color: "#98c379" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#d19a66" },
  { tag: tags.comment, color: "#7f848e", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName), tags.local(tags.variableName)], color: "#61afef" },
  { tag: [tags.typeName, tags.className], color: "#e5c07b" },
  { tag: tags.propertyName, color: "#e06c75" },
  { tag: tags.meta, color: "#61afef" },
  { tag: tags.link, color: "#61afef", textDecoration: "underline" },
  { tag: tags.heading, fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "bold" },
]);

/** The editor's colors, all from the app's CSS variables so the theme follows the rest of the page. */
function editorTheme(dark: boolean): Extension {
  return EditorView.theme(
    {
      "&": {
        height: "100%",
        backgroundColor: "var(--bg)",
        color: "var(--text)",
        fontSize: "var(--chat-content-font-size, 14px)",
        border: "1px solid var(--border)",
      },
      ".cm-scroller": { fontFamily: "var(--font-mono-font), var(--font-mono), monospace", lineHeight: "1.5" },
      ".cm-content": { caretColor: "var(--accent)" },
      ".cm-gutters": { backgroundColor: "var(--bg-panel)", color: "var(--text-dim)", border: "none", borderRight: "1px solid var(--border)" },
      ".cm-activeLine": { backgroundColor: "var(--bg-hover)" },
      ".cm-activeLineGutter": { backgroundColor: "var(--bg-hover)", color: "var(--text)" },
      "&.cm-focused": { outline: "none" },
      "&.cm-focused .cm-cursor": { borderLeftColor: "var(--accent)" },
      ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, &::selection": { backgroundColor: "var(--bg-selected)" },
      ".cm-foldPlaceholder": { backgroundColor: "var(--bg-panel)", border: "1px solid var(--border)", color: "var(--text-muted)" },
    },
    { dark },
  );
}

const rootStyle: CSSProperties = { display: "flex", flexDirection: "column", minHeight: 0, height: "100%" };
const hostStyle: CSSProperties = { flex: "1 1 0", minHeight: 0, overflow: "hidden" };
const barStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "4px 8px",
  fontSize: 12,
  color: "var(--text)",
  backgroundColor: "var(--bg-panel)",
  borderBottom: "1px solid var(--border)",
};
const statusStyle: CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "2px 8px", fontSize: 12, color: "var(--text-muted)" };
const buttonStyle: CSSProperties = {
  padding: "0 6px",
  fontSize: 12,
  lineHeight: "18px",
  border: "1px solid var(--border)",
  borderRadius: 4,
  backgroundColor: "var(--bg)",
  color: "var(--text)",
  cursor: "pointer",
};

interface Compartments {
  language: Compartment;
  editable: Compartment;
  theme: Compartment;
}

/**
 * The CodeMirror view for one file. It is mounted only while the editor has
 * something to show (not idle, not the loading placeholder), so the view is
 * made once per mount and destroyed on unmount; what changes afterwards (the
 * file, the text from the hook, editability, the theme) flows through effects.
 */
function CodeMirrorHost({ filePath, editor }: { filePath: string; editor: FileEditorProps["editor"] }) {
  const { state, setText, save } = editor;
  const { isDark } = useTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // `useRef` keeps the first value: the doc the view opens with.
  const openingText = useRef(state.text);
  const [compartments] = useState<Compartments>(() => ({
    language: new Compartment(),
    editable: new Compartment(),
    theme: new Compartment(),
  }));

  // The keymap and the listener read the hook's latest callbacks (its `save` follows `filePath`).
  const handlers = useRef({ setText, save });
  useEffect(() => {
    handlers.current = { setText, save };
  });

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: openingText.current,
        extensions: [
          lineNumbers(),
          foldGutter(),
          highlightActiveLine(),
          drawSelection(),
          bracketMatching(),
          indentOnInput(),
          highlightSelectionMatches(),
          history(),
          // `defaultKeymap` already binds Mod-]/Mod-[ (indent); Tab is left to the browser so focus can leave the editor.
          keymap.of([
            { key: "Mod-s", run: () => { void handlers.current.save(); return true; } },
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
          ]),
          compartments.language.of([]),
          compartments.editable.of([]),
          compartments.theme.of([]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalChange))) {
              handlers.current.setText(update.state.doc.toString());
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [compartments]);

  // The language follows the file; a response that comes late (the file changed or the view went away) is dropped.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const pending = languageForPath(filePath);
    if (pending === null) {
      view.dispatch({ effects: compartments.language.reconfigure([]) });
      return;
    }
    let dropped = false;
    void pending.then((language) => {
      if (!dropped) view.dispatch({ effects: compartments.language.reconfigure(language) });
    });
    return () => {
      dropped = true;
    };
  }, [filePath, compartments.language]);

  // Editable only for a text file that was loaded: read-only while loading, on a load error, or for a file that cannot be edited.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compartments.editable.reconfigure([EditorView.editable.of(state.canEdit), EditorState.readOnly.of(!state.canEdit)]),
    });
  }, [state.canEdit, compartments.editable]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: compartments.theme.reconfigure([editorTheme(isDark), syntaxHighlighting(isDark ? darkHighlight : defaultHighlightStyle)]) });
  }, [isDark, compartments.theme]);

  // The hook's text is the buffer. A change that did not come from typing (reload, a restored draft, discard) replaces the doc.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.doc.toString() !== state.text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: state.text },
        annotations: externalChange.of(true),
      });
    }
  }, [state.text]);

  return <div ref={hostRef} style={hostStyle} />;
}

/**
 * What the editor says about its state, above the editor: a load error (with
 * Reload), a save conflict (Reload / Overwrite), a change on disk under a
 * dirty buffer (Reload / Keep mine), saving, and unsaved edits (with Save).
 * Nothing when there is nothing to say.
 */
export function FileEditorOverlay({
  state,
  onSave,
  onReload,
  onDiscardDraft,
  onOverwrite,
  onClearError,
}: FileEditorOverlayProps): ReactElement | null {
  const { t } = useI18n();
  const bars: ReactElement[] = [];

  if (state.error) {
    // A failed load is the whole status and Reload reads the file again; a failed save keeps the buffer, which Reload would discard, so it only closes.
    const loadFailure = state.status === "error";
    const reasonKey = state.reason ? (REASON_KEYS[state.reason] ?? state.reason) : null;
    const message = reasonKey ? t(`harness.editor.${reasonKey}`) : state.error.message;
    bars.push(
      <div key="error" role="status" aria-live="polite" style={barStyle}>
        <span style={{ color: "var(--accent)", fontWeight: 600 }}>{t("harness.editor.error")}</span>
        <span style={{ flex: 1 }}>{message}</span>
        {loadFailure ? (
          <button type="button" style={buttonStyle} onClick={onReload}>{t("harness.editor.reload")}</button>
        ) : (
          <button type="button" style={buttonStyle} onClick={onClearError}>{t("harness.editor.dismiss")}</button>
        )}
      </div>,
    );
  }

  if (state.conflict) {
    bars.push(
      <div key="conflict" role="status" aria-live="polite" style={barStyle}>
        <span style={{ flex: 1 }}>{t("harness.editor.conflict")}</span>
        <button type="button" style={buttonStyle} onClick={onReload}>{t("harness.editor.reload")}</button>
        <button type="button" style={buttonStyle} onClick={onOverwrite}>{t("harness.editor.overwrite")}</button>
      </div>,
    );
  } else if (state.diskChanged) {
    bars.push(
      <div key="disk-changed" role="status" aria-live="polite" style={barStyle}>
        <span style={{ flex: 1 }}>{t("harness.editor.diskChanged")}</span>
        <button type="button" style={buttonStyle} onClick={onReload}>{t("harness.editor.reload")}</button>
        <button type="button" style={buttonStyle} onClick={onDiscardDraft}>{t("harness.editor.keepMine")}</button>
      </div>,
    );
  }

  if (state.status === "saving") {
    bars.push(
      <div key="saving" role="status" aria-live="polite" style={statusStyle}>{t("harness.editor.saving")}</div>,
    );
  } else if (state.dirty) {
    bars.push(
      <div key="unsaved" role="status" aria-live="polite" style={statusStyle}>
        <span>{t("harness.editor.unsaved")}</span>
        {state.status === "ready" && (
          <button type="button" style={buttonStyle} onClick={onSave}>{t("harness.editor.save")}</button>
        )}
      </div>,
    );
  }

  if (bars.length === 0) return null;
  return <div className="file-editor-overlay" style={{ display: "flex", flexDirection: "column", flexShrink: 0 }}>{bars}</div>;
}

/**
 * The file's buffer in CodeMirror 6, driven by `useFileEditor`: the hook owns
 * the state, this component renders it and forwards what the user does. It
 * needs the DOM, so it is mounted with `dynamic(() => import("./FileEditor"), { ssr: false })`.
 */
export default function FileEditor({ filePath, editor, className }: FileEditorProps): ReactElement | null {
  const { state } = editor;
  const { t } = useI18n();
  if (state.status === "idle") return null;
  // While (re)loading with nothing to show yet, a placeholder; with text kept, the read-only editor stays.
  const showEditor = state.status !== "loading" || state.text !== "";
  return (
    <div className={className ? `file-editor ${className}` : "file-editor"} style={rootStyle}>
      <FileEditorOverlay
        state={state}
        onSave={() => { void editor.save(); }}
        onReload={editor.reload}
        onDiscardDraft={editor.discardDraft}
        onOverwrite={() => { void editor.save({ force: true }); }}
        onClearError={editor.clearError}
      />
      {showEditor ? (
        <CodeMirrorHost filePath={filePath} editor={editor} />
      ) : (
        <div role="status" aria-live="polite" style={statusStyle}>{t("harness.editor.loading")}</div>
      )}
    </div>
  );
}
