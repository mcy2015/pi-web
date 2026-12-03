import { fileVersion } from "../file-version";

/**
 * The largest file the editor loads. The same number as `EDIT_MAX_BYTES` in
 * `lib/harness/file-write.ts`, which reads the disk and is server-only: this
 * copy keeps the client bundle free of node imports, and the test asserts the
 * two stay equal.
 */
export const EDITOR_MAX_BYTES = 2 * 1024 * 1024;

export type EditorStatus = "idle" | "loading" | "ready" | "saving" | "error";

export type FileEditorLoadErrorCode = "load" | "decode" | "binary" | "too-large";
export type FileEditorErrorCode = FileEditorLoadErrorCode | "save" | "watch";

export interface FileEditorState {
  status: EditorStatus;
  /** The buffer: what the editor shows. */
  text: string;
  /** The content of the version last read from or written to the disk. */
  savedText: string;
  /** The version (`size:mtime`) `text` is based on; what a save sends as `expectedVersion`. */
  version: string | null;
  /** `text !== savedText`. */
  dirty: boolean;
  /** The disk holds another version than `version`, while the buffer is dirty. */
  diskChanged: boolean;
  /** A save refused with 409: the file changed on disk since `version`. */
  conflict: { currentVersion: string } | null;
  error: { message: string; code: FileEditorErrorCode } | null;
  /** A text file was loaded; the buffer can be edited. */
  canEdit: boolean;
  /** Why the file cannot be edited, when `error.code` says so: an i18n key (`"binary"`, `"too-large"`, `"non-utf8"`), shown instead of `error.message`. */
  reason?: string;
}

export interface FileEditorDraft {
  text: string;
  version: string | null;
}

export type FileEditorEvent =
  | { type: "load-start" }
  | { type: "load-ok"; text: string; version: string; draft?: FileEditorDraft }
  | { type: "load-failed"; code: FileEditorLoadErrorCode; message: string }
  | { type: "edit"; text: string }
  | { type: "save-start" }
  | { type: "save-ok"; version: string; text?: string }
  | { type: "save-conflict"; currentVersion: string }
  | { type: "save-failed"; message: string }
  | { type: "disk-change"; version: string }
  | { type: "reload" }
  | { type: "discard-draft" }
  | { type: "clear-error" };

export const initialFileEditorState: FileEditorState = {
  status: "idle",
  text: "",
  savedText: "",
  version: null,
  dirty: false,
  diskChanged: false,
  conflict: null,
  error: null,
  canEdit: false,
};

/**
 * The version a watch `change` event reports (`{mtime, size}` from
 * `/api/files?type=watch`), in the same `size:mtime` form as the meta read, so
 * the two compare. Null when either field is missing.
 */
export function versionFromWatch(event: { mtime?: unknown; size?: unknown }): string | null {
  return fileVersion(event);
}

function loadFailureReason(code: FileEditorLoadErrorCode): FileEditorState["reason"] {
  if (code === "binary") return "binary";
  if (code === "too-large") return "too-large";
  if (code === "decode") return "non-utf8";
  return undefined;
}

/**
 * The editor's state for one file. A load (`load-start` → `load-ok` /
 * `load-failed`) is driven by the hook, as is the reload a `disk-change` on a
 * clean buffer asks for; everything here is a pure function of the previous
 * state and one event.
 */
export function fileEditorReducer(state: FileEditorState, event: FileEditorEvent): FileEditorState {
  switch (event.type) {
    case "load-start":
    case "reload":
      // The buffer stays on screen while the new content is read.
      return { ...state, status: "loading", canEdit: false, conflict: null, error: null, reason: undefined };

    case "load-ok": {
      // A draft restored over the disk content is edited against the version it
      // was typed on, so a save still meets 409 when the file changed meanwhile.
      const draft = event.draft && event.draft.text !== event.text ? event.draft : null;
      const version = draft && draft.version !== null ? draft.version : event.version;
      return {
        status: "ready",
        text: draft ? draft.text : event.text,
        savedText: event.text,
        version,
        dirty: draft !== null,
        diskChanged: draft !== null && version !== event.version,
        conflict: null,
        error: null,
        canEdit: true,
      };
    }

    case "load-failed":
      return {
        ...state,
        status: "error",
        canEdit: false,
        conflict: null,
        error: { code: event.code, message: event.message },
        reason: loadFailureReason(event.code),
      };

    case "edit":
      return { ...state, text: event.text, dirty: event.text !== state.savedText, error: null };

    case "save-start":
      if (state.status !== "ready" || !state.dirty) return state;
      return { ...state, status: "saving" };

    case "save-ok": {
      // The content that was written, which is not `state.text` when the user
      // kept typing under way: those keystrokes stay dirty.
      const saved = event.text ?? state.text;
      return {
        ...state,
        status: "ready",
        version: event.version,
        savedText: saved,
        dirty: state.text !== saved,
        diskChanged: false,
        conflict: null,
        error: null,
      };
    }

    case "save-conflict":
      return { ...state, status: "ready", conflict: { currentVersion: event.currentVersion } };

    case "save-failed":
      return { ...state, status: "ready", error: { code: "save", message: event.message } };

    case "disk-change": {
      // The editor's own write fires the watch too, and that event can land
      // before the POST's response: a change under a save in way is the save.
      if (state.status === "saving") return state;
      if (event.version === state.version) return state;
      // A clean buffer takes the new content through the hook's reload; nothing to flag.
      if (!state.dirty) return state;
      if (state.diskChanged) return state;
      return { ...state, diskChanged: true };
    }

    case "discard-draft":
      return { ...state, text: state.savedText, dirty: false, diskChanged: false, conflict: null, error: null };

    case "clear-error":
      // A load failure is the whole status; dismissed, the editor is back to nothing loaded.
      return { ...state, error: null, status: state.status === "error" ? "idle" : state.status };
  }
}
