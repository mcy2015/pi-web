import assert from "node:assert/strict";
import test from "node:test";

import {
  clearDraft,
  editorSaved,
  filesPageLineRange,
  getDraft,
  parseFilesPageLine,
  parseFilesPageUrl,
  restoreFilesPageTabs,
  setDraft,
} from "./files-page-state.ts";

test("restores tabs with their viewer state", () => {
  const raw = JSON.stringify({
    tabs: [
      {
        id: "file:/repo/a.ts",
        label: "a.ts",
        filePath: "/repo/a.ts",
        viewerState: { displayMode: "preview", wrapLines: true, scrollTop: 240, scrollLeft: 16 },
      },
      { id: "file:/repo/b.md", label: "b.md", filePath: "/repo/b.md", page: 3 },
    ],
    activeId: "file:/repo/b.md",
  });
  const { tabs, activeTabId } = restoreFilesPageTabs(raw);
  assert.equal(tabs.length, 2);
  assert.deepEqual(tabs[0].viewerState, {
    displayMode: "preview",
    wrapLines: true,
    scrollTop: 240,
    scrollLeft: 16,
  });
  assert.equal(tabs[0].viewerRevision, 0);
  assert.equal(tabs[1].page, 3);
  assert.equal(activeTabId, "file:/repo/b.md");
});

test("drops malformed entries instead of throwing", () => {
  const raw = JSON.stringify({
    tabs: [
      null,
      "not-an-object",
      { id: "", label: "a", filePath: "/a" },
      { id: "file:/a", label: "", filePath: "/a" },
      { id: "file:/a", label: "a", filePath: "  " },
      { id: "file:/bad", label: "bad", filePath: "/bad", viewerState: { displayMode: "nonsense" } },
      { id: "file:/ok", label: "ok", filePath: "/ok", page: -2 },
    ],
    activeId: "file:/gone",
  });
  const { tabs, activeTabId } = restoreFilesPageTabs(raw);
  // "file:/bad" survives: a broken viewerState is dropped, not the tab.
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0].id, "file:/bad");
  assert.equal(tabs[0].viewerState, undefined);
  assert.equal(tabs[1].id, "file:/ok");
  assert.equal(tabs[1].page, undefined);
  assert.equal(tabs[1].viewerState, undefined);
  assert.equal(activeTabId, null);
});

test("keeps only the first of duplicate ids or paths", () => {
  const raw = JSON.stringify({
    tabs: [
      { id: "file:/repo/a.ts", label: "a.ts", filePath: "/repo/a.ts" },
      { id: "file:/repo/a.ts", label: "again", filePath: "/repo/other.ts" },
      { id: "file:/repo/other.ts", label: "other.ts", filePath: "/repo/a.ts" },
    ],
    activeId: null,
  });
  const { tabs } = restoreFilesPageTabs(raw);
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].label, "a.ts");
});

test("returns empty state for null, invalid JSON or wrong shapes", () => {
  for (const raw of [null, "", "{oops", '"string"', "42", JSON.stringify({ tabs: "no" })]) {
    assert.deepEqual(restoreFilesPageTabs(raw), { tabs: [], activeTabId: null });
  }
});

test("parses the URL: cwd, path, ?edit=1 and a 1-based line", () => {
  assert.deepEqual(
    parseFilesPageUrl({ cwd: "/repo", path: "/repo/a.ts", edit: "1", line: "10" }),
    { cwd: "/repo", path: "/repo/a.ts", edit: true, line: 10 },
  );
  assert.deepEqual(parseFilesPageUrl({}), { cwd: null, path: null, edit: false, line: null });
  assert.deepEqual(parseFilesPageUrl({ cwd: "", path: "" }), { cwd: "", path: "", edit: false, line: null });
  // Only the literal `1` asks for edit mode.
  for (const edit of [null, "", "0", "true", "yes"]) {
    assert.equal(parseFilesPageUrl({ edit }).edit, false, String(edit));
  }
  // `#L10` stands in for `?line=10`; an explicit `?line=` wins.
  assert.equal(parseFilesPageUrl({ hash: "#L42" }).line, 42);
  assert.equal(parseFilesPageUrl({ line: "7", hash: "#L42" }).line, 7);
  assert.equal(parseFilesPageUrl({ hash: "#L0" }).line, null);
  assert.equal(parseFilesPageUrl({ hash: "#section" }).line, null);
  assert.deepEqual(filesPageLineRange(10), { start: 10, end: 10 });
  assert.equal(filesPageLineRange(null), undefined);
});

test("a line that is not a positive integer is null", () => {
  for (const raw of [null, "", "0", "-1", "1.5", "abc", " 1", "1 ", "1e3", "99999999999999999999"]) {
    assert.equal(parseFilesPageLine(raw), null, String(raw));
  }
  assert.equal(parseFilesPageLine("1"), 1);
  assert.equal(parseFilesPageLine("42"), 42);
});

test("drafts are kept per tab until cleared", () => {
  const drafts = new Map();
  assert.equal(getDraft(drafts, "file:/a"), null);
  assert.equal(clearDraft(drafts, "file:/a"), false);
  setDraft(drafts, "file:/a", { text: "hi", version: "3:1700000000000" });
  setDraft(drafts, "file:/b", { text: "other", version: null });
  assert.deepEqual(getDraft(drafts, "file:/a"), { text: "hi", version: "3:1700000000000" });
  assert.deepEqual(getDraft(drafts, "file:/b"), { text: "other", version: null });
  // A later draft replaces the earlier one.
  setDraft(drafts, "file:/a", { text: "hi!", version: "3:1700000000000" });
  assert.equal(getDraft(drafts, "file:/a").text, "hi!");
  assert.equal(clearDraft(drafts, "file:/a"), true);
  assert.equal(getDraft(drafts, "file:/a"), null);
  assert.equal(drafts.size, 1);
});

test("a save that wrote the file is told apart from a 409, a failed write and an edit", () => {
  // The editor's ready state with a dirty buffer (lib/harness/file-editor-state.ts; inlined: that module needs the path aliases).
  const ready = {
    status: "ready", text: "a", savedText: "", version: "3:1", dirty: true,
    diskChanged: false, conflict: null, error: null, canEdit: true,
  };
  const saving = { ...ready, status: "saving" };
  assert.equal(editorSaved(saving, { ...ready, savedText: "a", dirty: false }), true);
  // Kept typing under way: still written, those keystrokes stay dirty.
  assert.equal(editorSaved(saving, { ...ready, savedText: "a", dirty: true }), true);
  assert.equal(editorSaved(saving, { ...ready, conflict: { currentVersion: "4:1" } }), false);
  assert.equal(editorSaved(saving, { ...ready, error: { code: "save", message: "nope" } }), false);
  assert.equal(editorSaved(ready, { ...ready, savedText: "a", dirty: false }), false);
  assert.equal(editorSaved(saving, { ...ready, status: "loading" }), false);
});
