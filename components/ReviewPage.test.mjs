import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// ReviewView is the page's pure half: given the hook's state it renders the
// four groups, the per-file actions the selected file's groups allow and the
// hunk blocks, so the tests hand it fixed data instead of a server.
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ReviewView, reviewMessage } = await jiti.import("./ReviewPage.tsx");

const CWD = "/repo";

const STAGED = { filePath: `${CWD}/added.ts`, status: "added", code: "A", indexStatus: "A", worktreeStatus: " ", additions: 12, deletions: 0 };
const MODIFIED = { filePath: `${CWD}/src/mod.ts`, status: "modified", code: "M", indexStatus: " ", worktreeStatus: "M", additions: 2, deletions: 1 };
const BOTH = { filePath: `${CWD}/both.ts`, status: "modified", code: "M", indexStatus: "M", worktreeStatus: "M", additions: 3, deletions: 3 };
const UNTRACKED = { filePath: `${CWD}/notes.md`, status: "untracked", code: "U", indexStatus: "?", worktreeStatus: "?", additions: 5, deletions: 0 };
const CONFLICT = { filePath: `${CWD}/conflicted.ts`, status: "conflict", code: "C", indexStatus: "U", worktreeStatus: "U" };
const FILES = [STAGED, MODIFIED, BOTH, UNTRACKED, CONFLICT];

const PATCH = [
  "diff --git a/src/mod.ts b/src/mod.ts",
  "index 1111111..2222222 100644",
  "--- a/src/mod.ts",
  "+++ b/src/mod.ts",
  "@@ -1,3 +1,4 @@",
  " line1",
  "-line2",
  "+line2 changed",
  " line3",
  "+line4",
  "@@ -10,2 +11,2 @@ function tail()",
  " line10",
  "-line11",
  "+line11 changed",
  "",
].join("\n");

function fakeReview(overrides = {}) {
  const selected = overrides.selected ?? MODIFIED.filePath;
  return {
    status: { isGitRepository: true, repositoryRoot: CWD, files: FILES, additions: 22, deletions: 4 },
    loading: false,
    error: null,
    selected,
    selectedFile: FILES.find((file) => file.filePath === selected) ?? null,
    diff: null,
    hunks: null,
    fileLoading: false,
    fileError: null,
    acting: false,
    actionError: null,
    async refresh() {},
    select() {},
    async act() { return true; },
    ...overrides,
  };
}

function render(review) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ReviewView, { cwd: CWD, review })));
}

const count = (markup, text) => markup.split(text).length - 1;

test("the four groups are listed with their titles and badges", () => {
  const markup = render(fakeReview());
  for (const group of ["staged", "unstaged", "untracked", "conflict"]) {
    assert.ok(markup.includes(`data-review-group="${group}"`), `group ${group} is rendered`);
  }
  assert.ok(markup.includes("Staged"), "staged title");
  assert.ok(markup.includes("Unstaged"), "unstaged title");
  assert.ok(markup.includes("Untracked"), "untracked title");
  assert.ok(markup.includes("Conflicts"), "conflict title");
  // A file with both an index and a worktree change is in both groups (each row carries its path twice: as title and as text).
  assert.equal(count(markup, 'title="/repo/both.ts"'), 2);
  assert.equal(count(markup, 'title="/repo/added.ts"'), 1);
  // The untracked and conflicted badges, and the counts of a modified file.
  assert.ok(/>\?</.test(markup), "untracked badge");
  assert.ok(/>!</.test(markup), "conflict badge");
  assert.ok(markup.includes("+2") && markup.includes("−1"), "per-file additions and deletions");
  assert.ok(markup.includes("+22") && markup.includes("−4"), "repository totals");
});

test("the selected worktree-only change offers Stage, Discard and one Discard button per hunk", () => {
  const markup = render(fakeReview({
    diff: { supported: true, status: "modified", patch: PATCH },
    hunks: { patch: PATCH, hunks: [PATCH.split("@@")[1], PATCH.split("@@")[3]] },
  }));
  assert.equal(count(markup, "Discard this hunk"), 2);
  assert.ok(markup.includes("@@ -1,3 +1,4 @@"), "the first hunk header");
  assert.ok(markup.includes("@@ -10,2 +11,2 @@ function tail()"), "the second hunk header");
  assert.equal(count(markup, ">Discard<"), 1, "the file-level Discard");
  assert.equal(count(markup, ">Stage<"), 1);
  assert.equal(count(markup, ">Unstage<"), 0);
  assert.ok(markup.includes(`href="/files?cwd=%2Frepo&amp;path=%2Frepo%2Fsrc%2Fmod.ts&amp;edit=1"`), "the editor link");
});

test("a file in both groups offers Stage, Unstage and Discard; a staged-only file only Unstage", () => {
  const both = render(fakeReview({ selected: BOTH.filePath, diff: { supported: true, patch: PATCH } }));
  assert.equal(count(both, ">Stage<"), 1);
  assert.equal(count(both, ">Unstage<"), 1);
  assert.equal(count(both, ">Discard<"), 1);
  assert.equal(count(both, "Discard this hunk"), 0, "no hunk actions with staged changes");

  const staged = render(fakeReview({ selected: STAGED.filePath, diff: { supported: true, patch: PATCH } }));
  assert.equal(count(staged, ">Stage<"), 0);
  assert.equal(count(staged, ">Unstage<"), 1);
  assert.equal(count(staged, ">Discard<"), 0);
});

test("an untracked file shows the new-file notice with Stage and Discard but no diff", () => {
  const markup = render(fakeReview({ selected: UNTRACKED.filePath, diff: { supported: false } }));
  assert.ok(markup.includes("New file"));
  assert.equal(count(markup, ">Stage<"), 1);
  assert.equal(count(markup, ">Discard<"), 1);
  assert.equal(count(markup, ">Unstage<"), 0);
  assert.equal(count(markup, "file-diff-view"), 0);
});

test("a conflicted file is read-only", () => {
  const markup = render(fakeReview({ selected: CONFLICT.filePath, diff: { supported: false } }));
  assert.equal(count(markup, ">Stage<"), 0);
  assert.equal(count(markup, ">Unstage<"), 0);
  assert.equal(count(markup, ">Discard<"), 0);
  assert.ok(markup.includes("Open in editor"));
});

test("errors show inline as alerts", () => {
  const action = render(fakeReview({ actionError: "Has staged changes; unstage first or confirm" }));
  assert.ok(action.includes('role="alert"'));
  assert.ok(action.includes("The action failed: Has staged changes; unstage first or confirm"));

  const file = render(fakeReview({ fileError: "Access denied" }));
  assert.ok(file.includes('role="alert"'));
  assert.ok(file.includes("Could not load the changes: Access denied"));
});

test("without a status, a failed load, a non-repository and an empty tree each replace the page", () => {
  assert.ok(render(fakeReview({ status: null, error: "Directory not found" })).includes("Could not load the changes: Directory not found"));
  assert.ok(!render(fakeReview({ status: null, error: "Directory not found" })).includes('data-review-group'));
  assert.ok(render(fakeReview({ status: { isGitRepository: false, repositoryRoot: null, files: [], additions: 0, deletions: 0 }, selectedFile: null })).includes("Not a Git repository"));
  assert.ok(render(fakeReview({ status: { isGitRepository: true, repositoryRoot: CWD, files: [], additions: 0, deletions: 0 }, selected: null, selectedFile: null })).includes("No changes"));
});

test("every copy key exists in all three locales", () => {
  const keys = [
    "title", "refresh", "noCwd", "notRepo", "groups.staged", "groups.unstaged", "groups.untracked", "groups.conflict",
    "action.stage", "action.unstage", "action.discard", "action.openInEditor", "action.discardHunk",
    "confirm.discardTracked", "confirm.discardUntracked", "layout.stacked", "layout.split",
    "newFile", "noDiff", "empty", "loadFailed", "actionFailed",
  ];
  for (const key of keys) {
    for (const locale of ["en", "zh-CN", "zh-TW"]) {
      const text = reviewMessage(locale, `harness.review.${key}`);
      assert.ok(text && text !== `harness.review.${key}`, `${key} has ${locale}`);
    }
  }
  assert.equal(reviewMessage("zh-CN", "harness.review.loadFailed", { error: "x" }), "加载改动失败：x");
  assert.equal(reviewMessage("zh-TW", "harness.review.unknown", { error: "x" }), "harness.review.unknown");
});
