"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import { fileVersion } from "@/lib/file-version";
import {
  EDITOR_MAX_BYTES,
  fileEditorReducer,
  initialFileEditorState,
  versionFromWatch,
} from "@/lib/harness/file-editor-state";
import type { FileEditorDraft, FileEditorEvent, FileEditorState } from "@/lib/harness/file-editor-state";
import { fetchFileBytes, fetchFileMeta, filesApiUrl, FileWriteClientError, writeFileContent } from "@/lib/harness/file-write-client";
import { pageId, trackEventSource } from "@/lib/page-debug";

export interface UseFileEditorArgs {
  /** The file to edit; null shows nothing (idle). Changing it opens the new file. */
  filePath: string | null;
  /** What was typed before this editor unmounted (a tab switch): restored over the disk content, dirty. */
  initialDraft?: FileEditorDraft | null;
}

export interface UseFileEditorResult {
  state: FileEditorState;
  setText(text: string): void;
  /** Saves the buffer against `state.version`; `force` writes over a file changed on disk (the conflict's "overwrite"). */
  save(options?: { force?: boolean }): Promise<void>;
  /** Reads the file again; the buffer is replaced by the disk content. */
  reload(): void;
  discardDraft(): void;
  clearError(): void;
}

/**
 * The reducer's state, tagged with the file it belongs to: a new file's first
 * event (`open`) starts from the initial state, so the previous file's text,
 * version and draft never show for it, and the state derived for a path the
 * snapshot is not of is the initial state.
 */
interface Snapshot {
  filePath: string | null;
  state: FileEditorState;
}

type SnapshotEvent = FileEditorEvent | { type: "open"; filePath: string | null };

function snapshotReducer(snapshot: Snapshot, event: SnapshotEvent): Snapshot {
  if (event.type === "open") {
    return { filePath: event.filePath, state: fileEditorReducer(initialFileEditorState, { type: "load-start" }) };
  }
  return { filePath: snapshot.filePath, state: fileEditorReducer(snapshot.state, event) };
}

/** A file the editor cannot edit as text: a document the viewer previews, or an image, recording or video. */
function isBinaryMeta(meta: { previewKind?: string; mime?: string }): boolean {
  if (typeof meta.previewKind === "string" && meta.previewKind) return true;
  return typeof meta.mime === "string" && /^(image|audio|video)\//.test(meta.mime);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One file in the editor: its state (`lib/harness/file-editor-state.ts`,
 * pure), the buffer's setter, save, reload and draft helpers. The hook loads
 * the file when it mounts and when `filePath` changes (meta, then bytes, then
 * a strict UTF-8 decode), saves through `POST ?type=write` with the loaded
 * version, and follows the file's watch: a change on disk while the buffer is
 * clean reloads it, while it is dirty sets `diskChanged`.
 *
 * `initialDraft` is read when the file opens: it restores what was typed
 * before the editor unmounted (FilesPage keeps it across tab switches),
 * dirty, edited against the version it was typed on so a save still meets 409
 * when the file changed meanwhile. Later changes to the argument are not
 * followed; the hook owns the buffer from then on.
 */
export function useFileEditor(args: UseFileEditorArgs): UseFileEditorResult {
  const { filePath, initialDraft } = args;
  const [snapshot, dispatch] = useReducer(snapshotReducer, { filePath: null, state: initialFileEditorState });
  const state: FileEditorState = snapshot.filePath === filePath ? snapshot.state : initialFileEditorState;

  // What save and the watch read: the rendered state, after the effects of its render ran.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Each load takes the next number; a response that comes back after a newer load started is dropped.
  const loadSeq = useRef(0);

  const load = useCallback(async (path: string, draft: FileEditorDraft | null): Promise<void> => {
    const seq = ++loadSeq.current;
    try {
      const meta = await fetchFileMeta(path);
      if (seq !== loadSeq.current) return;
      if (isBinaryMeta(meta)) {
        dispatch({ type: "load-failed", code: "binary", message: "This file is not a text file and cannot be edited here." });
        return;
      }
      if (meta.size > EDITOR_MAX_BYTES) {
        dispatch({ type: "load-failed", code: "too-large", message: `This file is larger than ${EDITOR_MAX_BYTES / 1024 / 1024} MB and cannot be edited here.` });
        return;
      }
      const bytes = await fetchFileBytes(path);
      if (seq !== loadSeq.current) return;
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        dispatch({ type: "load-failed", code: "decode", message: "This file is not UTF-8 text and cannot be edited here." });
        return;
      }
      if (text.includes("\0")) {
        dispatch({ type: "load-failed", code: "binary", message: "This file is not a text file and cannot be edited here." });
        return;
      }
      const version = fileVersion(meta) ?? `${meta.size}:${meta.mtime}`;
      dispatch(
        draft
          ? { type: "load-ok", text, version, draft: { text: draft.text, version: draft.version } }
          : { type: "load-ok", text, version },
      );
    } catch (error) {
      if (seq !== loadSeq.current) return;
      dispatch({ type: "load-failed", code: "load", message: errorMessage(error) });
    }
  }, []);

  // Open the file: a new state, then its load.
  useEffect(() => {
    if (filePath === null) {
      // Whatever was under way belongs to the previous file.
      loadSeq.current += 1;
      return;
    }
    dispatch({ type: "open", filePath });
    void load(filePath, initialDraft ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the draft is the one this file opens with; a later draft object is not a new open
  }, [filePath, load]);

  const setText = useCallback((text: string) => {
    dispatch({ type: "edit", text });
  }, []);

  const save = useCallback(async (options?: { force?: boolean }) => {
    const current = stateRef.current;
    if (filePath === null || current.status !== "ready" || !current.dirty) return;
    const seq = loadSeq.current;
    dispatch({ type: "save-start" });
    try {
      const result = await writeFileContent(filePath, current.text, options?.force ? undefined : (current.version ?? undefined));
      if (seq !== loadSeq.current) return;
      dispatch({ type: "save-ok", version: result.version, text: current.text });
    } catch (error) {
      if (seq !== loadSeq.current) return;
      if (error instanceof FileWriteClientError && error.status === 409) {
        dispatch({ type: "save-conflict", currentVersion: error.currentVersion ?? "" });
      } else {
        dispatch({ type: "save-failed", message: errorMessage(error) });
      }
    }
  }, [filePath]);

  const reload = useCallback(() => {
    if (filePath === null) return;
    dispatch({ type: "reload" });
    void load(filePath, null);
  }, [filePath, load]);

  const discardDraft = useCallback(() => {
    dispatch({ type: "discard-draft" });
  }, []);

  const clearError = useCallback(() => {
    dispatch({ type: "clear-error" });
  }, []);

  // The file's watch. A change's version goes through the reducer (flagged
  // when dirty, ignored while saving or for the version shown); a clean buffer
  // takes the new content at once. `connected` closes the gap of a
  // reconnect: the server's watcher exists only then, so a change made while
  // the stream was down is read from meta now.
  useEffect(() => {
    if (filePath === null) return;

    const onVersion = (version: string) => {
      dispatch({ type: "disk-change", version });
      const current = stateRef.current;
      if (current.status === "ready" && !current.dirty && current.version !== version) void load(filePath, null);
    };

    const source = trackEventSource("file-watch", new EventSource(filesApiUrl(filePath, "watch", { holder: pageId() })), filePath);
    source.addEventListener("change", (event) => {
      let version: string | null = null;
      try {
        version = versionFromWatch(JSON.parse((event as MessageEvent).data as string));
      } catch {
        // Not a change event this editor understands.
      }
      if (version !== null) onVersion(version);
    });
    source.addEventListener("connected", () => {
      const current = stateRef.current;
      if (current.status !== "ready") return;
      void fetchFileMeta(filePath)
        .then((meta) => {
          const version = fileVersion(meta);
          if (version !== null) onVersion(version);
        })
        .catch(() => {
          // The watch is up; the next change event still comes.
        });
    });

    return () => {
      source.close();
    };
  }, [filePath, load]);

  return { state, setText, save, reload, discardDraft, clearError };
}
