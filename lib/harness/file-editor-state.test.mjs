import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Loaded through jiti: file-write.ts and the modules it imports use TypeScript
// parameter properties, which Node's type stripping refuses.
const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  EDITOR_MAX_BYTES,
  fileEditorReducer,
  initialFileEditorState,
  versionFromWatch,
} = await jiti.import("./file-editor-state.ts");
const { fileVersion } = await jiti.import("../file-version.ts");
const { EDIT_MAX_BYTES } = await jiti.import("./file-write.ts");

const DISK = "line 1\nline 2\n";
const V1 = "16:2025-01-01T00:00:00.000Z";
const V2 = "18:2025-01-02T00:00:00.000Z";

function reduce(state, ...events) {
  return events.reduce(fileEditorReducer, state);
}

function loaded() {
  return reduce(initialFileEditorState, { type: "load-start" }, { type: "load-ok", text: DISK, version: V1 });
}

function dirty() {
  return reduce(loaded(), { type: "edit", text: `${DISK}line 3\n` });
}

test("① initial state: idle, empty, not editable", () => {
  assert.deepEqual(initialFileEditorState, {
    status: "idle",
    text: "",
    savedText: "",
    version: null,
    dirty: false,
    diskChanged: false,
    conflict: null,
    error: null,
    canEdit: false,
  });
  assert.equal(initialFileEditorState.reason, undefined);
  // A reducer that returns its input leaves the initial state untouched.
  for (const event of [{ type: "save-start" }, { type: "disk-change", version: V1 }, { type: "discard-draft" }, { type: "clear-error" }]) {
    const next = fileEditorReducer(initialFileEditorState, event);
    assert.equal(next.status, "idle");
    assert.equal(next.text, "");
    assert.equal(next.dirty, false);
  }
});

test("② load-ok: ready, editable, text and version from the disk, clean", () => {
  const state = loaded();
  assert.equal(state.status, "ready");
  assert.equal(state.canEdit, true);
  assert.equal(state.text, DISK);
  assert.equal(state.savedText, DISK);
  assert.equal(state.version, V1);
  assert.equal(state.dirty, false);
  assert.equal(state.diskChanged, false);
  assert.equal(state.conflict, null);
  assert.equal(state.error, null);
  assert.equal(state.reason, undefined);
});

test("② load-start keeps the buffer on screen but makes it read-only; load-failed reports why", () => {
  const loading = fileEditorReducer(dirty(), { type: "load-start" });
  assert.equal(loading.status, "loading");
  assert.equal(loading.canEdit, false);
  assert.equal(loading.text, dirty().text);
  assert.equal(loading.dirty, true);

  const failed = reduce(loading, { type: "load-failed", code: "binary", message: "Not a text file" });
  assert.equal(failed.status, "error");
  assert.equal(failed.canEdit, false);
  assert.deepEqual(failed.error, { code: "binary", message: "Not a text file" });
  assert.equal(failed.reason, "binary");

  assert.equal(fileEditorReducer(loading, { type: "load-failed", code: "too-large", message: "big" }).reason, "too-large");
  assert.equal(fileEditorReducer(loading, { type: "load-failed", code: "decode", message: "utf8" }).reason, "non-utf8");
  assert.equal(fileEditorReducer(loading, { type: "load-failed", code: "load", message: "HTTP 500" }).reason, undefined);
  // A failed load clears the reason of an earlier failure.
  assert.equal(
    fileEditorReducer(failed, { type: "load-failed", code: "load", message: "HTTP 500" }).reason,
    undefined,
  );
});

test("② load-ok with a restored draft: the draft text on the disk's savedText, dirty, against the draft's version", () => {
  const draft = { text: `${DISK}draft\n`, version: V1 };
  const state = fileEditorReducer(initialFileEditorState, { type: "load-ok", text: DISK, version: V2, draft });
  assert.equal(state.status, "ready");
  assert.equal(state.canEdit, true);
  assert.equal(state.text, draft.text);
  assert.equal(state.savedText, DISK);
  assert.equal(state.version, V1);
  assert.equal(state.dirty, true);
  // The disk moved on since the draft was typed: said at once.
  assert.equal(state.diskChanged, true);

  const sameDisk = fileEditorReducer(initialFileEditorState, { type: "load-ok", text: DISK, version: V1, draft });
  assert.equal(sameDisk.diskChanged, false);
  assert.equal(sameDisk.version, V1);

  // A draft that equals the disk is no draft.
  const unchanged = fileEditorReducer(initialFileEditorState, { type: "load-ok", text: DISK, version: V2, draft: { text: DISK, version: V1 } });
  assert.equal(unchanged.dirty, false);
  assert.equal(unchanged.diskChanged, false);
  assert.equal(unchanged.version, V2);
  // A draft without a version is edited against the disk's.
  const noVersion = fileEditorReducer(initialFileEditorState, { type: "load-ok", text: DISK, version: V2, draft: { text: "x", version: null } });
  assert.equal(noVersion.version, V2);
  assert.equal(noVersion.diskChanged, false);
});

test("③ edit: text updates, dirty recomputed, error cleared; conflict kept", () => {
  const state = fileEditorReducer(loaded(), { type: "edit", text: `${DISK}line 3\n` });
  assert.equal(state.text, `${DISK}line 3\n`);
  assert.equal(state.savedText, DISK);
  assert.equal(state.dirty, true);
  assert.equal(state.status, "ready");
  assert.equal(state.canEdit, true);

  // Back to the saved content: clean again.
  assert.equal(fileEditorReducer(state, { type: "edit", text: DISK }).dirty, false);

  const failed = reduce(dirty(), { type: "save-start" }, { type: "save-failed", message: "boom" });
  assert.notEqual(failed.error, null);
  assert.equal(fileEditorReducer(failed, { type: "edit", text: "x" }).error, null);
  const conflicted = reduce(dirty(), { type: "save-start" }, { type: "save-conflict", currentVersion: V2 });
  assert.deepEqual(fileEditorReducer(conflicted, { type: "edit", text: "x" }).conflict, { currentVersion: V2 });
});

test("④ save-start: only from ready and dirty; saving keeps the buffer", () => {
  assert.equal(fileEditorReducer(initialFileEditorState, { type: "save-start" }), initialFileEditorState);
  const clean = loaded();
  assert.equal(fileEditorReducer(clean, { type: "save-start" }), clean);

  const loading = fileEditorReducer(dirty(), { type: "load-start" });
  assert.equal(fileEditorReducer(loading, { type: "save-start" }), loading);

  const saving = fileEditorReducer(dirty(), { type: "save-start" });
  assert.equal(saving.status, "saving");
  assert.equal(saving.dirty, true);
  assert.equal(saving.text, dirty().text);
  // Not twice.
  assert.equal(fileEditorReducer(saving, { type: "save-start" }), saving);
});

test("⑤ save-ok: new version, savedText = the text, clean, no conflict, no disk change; typing under way stays dirty", () => {
  const before = reduce(dirty(), { type: "save-conflict", currentVersion: V2 });
  const conflicted = { ...before, diskChanged: true };
  const state = reduce(conflicted, { type: "save-start" }, { type: "save-ok", version: V2 });
  assert.equal(state.status, "ready");
  assert.equal(state.version, V2);
  assert.equal(state.text, dirty().text);
  assert.equal(state.savedText, dirty().text);
  assert.equal(state.dirty, false);
  assert.equal(state.diskChanged, false);
  assert.equal(state.conflict, null);
  assert.equal(state.error, null);

  // The user kept typing while the save was under way: only what was written is saved.
  const written = dirty().text;
  const typed = reduce(dirty(), { type: "save-start" }, { type: "edit", text: `${written}more` });
  assert.equal(typed.status, "saving");
  assert.equal(typed.dirty, true);
  const after = fileEditorReducer(typed, { type: "save-ok", version: V2, text: written });
  assert.equal(after.savedText, written);
  assert.equal(after.text, `${written}more`);
  assert.equal(after.dirty, true);
  assert.equal(fileEditorReducer(typed, { type: "save-ok", version: V2 }).dirty, false);
});

test("⑥ save-conflict: conflict set, status ready, text and dirty kept", () => {
  const before = dirty();
  const state = reduce(before, { type: "save-start" }, { type: "save-conflict", currentVersion: V2 });
  assert.equal(state.status, "ready");
  assert.deepEqual(state.conflict, { currentVersion: V2 });
  assert.equal(state.text, before.text);
  assert.equal(state.savedText, before.savedText);
  assert.equal(state.version, V1);
  assert.equal(state.dirty, true);
  assert.equal(state.canEdit, true);
  // A failed save keeps the buffer and names the failure.
  const failed = reduce(before, { type: "save-start" }, { type: "save-failed", message: "HTTP 500" });
  assert.equal(failed.status, "ready");
  assert.deepEqual(failed.error, { code: "save", message: "HTTP 500" });
  assert.equal(failed.text, before.text);
  assert.equal(failed.dirty, true);
});

test("⑦ disk-change: ignored while saving, ignored for the same version, nothing on a clean buffer, flagged on a dirty one", () => {
  const saving = reduce(dirty(), { type: "save-start" });
  assert.equal(fileEditorReducer(saving, { type: "disk-change", version: V2 }), saving);

  const clean = loaded();
  assert.equal(fileEditorReducer(clean, { type: "disk-change", version: V1 }), clean);
  assert.equal(fileEditorReducer(clean, { type: "disk-change", version: V2 }), clean);
  assert.equal(fileEditorReducer(initialFileEditorState, { type: "disk-change", version: V2 }), initialFileEditorState);

  const marked = fileEditorReducer(dirty(), { type: "disk-change", version: V2 });
  assert.equal(marked.diskChanged, true);
  assert.equal(marked.text, dirty().text);
  assert.equal(marked.dirty, true);
  // Flagged once is flagged; the same event again is the same state.
  assert.equal(fileEditorReducer(marked, { type: "disk-change", version: V2 }), marked);
  // The version the buffer is based on is not a change.
  assert.equal(fileEditorReducer(marked, { type: "disk-change", version: V1 }), marked);
});

test("⑧ discard-draft: back to the saved content, clean, conflict and disk change gone", () => {
  const before = reduce(dirty(), { type: "disk-change", version: V2 }, { type: "save-start" }, { type: "save-conflict", currentVersion: V2 });
  assert.equal(before.diskChanged, true);
  assert.notEqual(before.conflict, null);
  const state = fileEditorReducer(before, { type: "discard-draft" });
  assert.equal(state.text, DISK);
  assert.equal(state.savedText, DISK);
  assert.equal(state.dirty, false);
  assert.equal(state.diskChanged, false);
  assert.equal(state.conflict, null);
  assert.equal(state.error, null);
  assert.equal(state.status, "ready");
  assert.equal(state.version, V1);
});

test("⑧ reload: loading, read-only, conflict cleared, buffer kept; clear-error dismisses", () => {
  const before = reduce(dirty(), { type: "save-start" }, { type: "save-conflict", currentVersion: V2 });
  const state = fileEditorReducer(before, { type: "reload" });
  assert.equal(state.status, "loading");
  assert.equal(state.canEdit, false);
  assert.equal(state.conflict, null);
  assert.equal(state.text, before.text);
  assert.equal(state.dirty, true);

  const failed = fileEditorReducer(loaded(), { type: "load-failed", code: "load", message: "HTTP 500" });
  const dismissed = fileEditorReducer(failed, { type: "clear-error" });
  assert.equal(dismissed.error, null);
  assert.equal(dismissed.status, "idle");
  assert.equal(dismissed.canEdit, false);

  const saveFailed = reduce(dirty(), { type: "save-start" }, { type: "save-failed", message: "boom" });
  const cleared = fileEditorReducer(saveFailed, { type: "clear-error" });
  assert.equal(cleared.error, null);
  assert.equal(cleared.status, "ready");
  assert.equal(cleared.text, saveFailed.text);
  assert.equal(cleared.dirty, true);
});

test("⑨ versionFromWatch: the meta read's format; null without size or mtime", () => {
  const mtime = "2025-01-01T00:00:00.000Z";
  assert.equal(versionFromWatch({ mtime, size: 12 }), "12:2025-01-01T00:00:00.000Z");
  assert.equal(versionFromWatch({ mtime, size: 12 }), fileVersion({ mtime, size: 12 }));
  assert.equal(versionFromWatch({ mtime: "2025-01-01T00:00:00.000Z", size: 0 }), fileVersion({ mtime, size: 0 }));
  // Field order does not matter; so does extra data.
  assert.equal(versionFromWatch({ size: 7, mtime, extra: 1 }), fileVersion({ mtime, size: 7 }));
  // A watch event's version compares equal to the load's.
  const meta = { size: 16, mtime };
  const state = fileEditorReducer(loaded(), { type: "load-ok", text: DISK, version: fileVersion(meta) });
  assert.equal(fileEditorReducer(state, { type: "disk-change", version: versionFromWatch(meta) }), state);

  for (const event of [{}, { mtime }, { size: 3 }, { mtime: 1, size: 1 }, { mtime, size: "1" }, { mtime: null, size: 1 }, undefined, null]) {
    assert.equal(versionFromWatch(event), fileVersion(event));
  }
  assert.equal(versionFromWatch({}), null);
  assert.equal(versionFromWatch({ mtime }), null);
  assert.equal(versionFromWatch({ size: 3 }), null);
  assert.equal(versionFromWatch({ mtime: 1, size: 1 }), null);
  assert.equal(versionFromWatch({ mtime, size: "1" }), null);
});

test("⑩ EDITOR_MAX_BYTES equals the server's EDIT_MAX_BYTES", () => {
  assert.equal(EDITOR_MAX_BYTES, EDIT_MAX_BYTES);
  assert.equal(EDITOR_MAX_BYTES, 2 * 1024 * 1024);
});
