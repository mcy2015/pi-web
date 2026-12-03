import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { hunkActionsAllowed, reviewGroups } = await jiti.import("./review-status.ts");

/** A `GitFileStatus` row as `/api/git/status` reports it. */
function file(indexStatus, worktreeStatus, status) {
  return { indexStatus, worktreeStatus, status };
}

test("reviewGroups lists a file by its index and worktree change", () => {
  assert.deepEqual(reviewGroups(file("M", " ", "modified")), ["staged"]);
  assert.deepEqual(reviewGroups(file(" ", "M", "modified")), ["unstaged"]);
  // Both sides changed: in both groups.
  assert.deepEqual(reviewGroups(file("M", "M", "modified")), ["staged", "unstaged"]);
  assert.deepEqual(reviewGroups(file("A", "M", "added")), ["staged", "unstaged"]);
  assert.deepEqual(reviewGroups(file("A", " ", "added")), ["staged"]);
  assert.deepEqual(reviewGroups(file("D", " ", "deleted")), ["staged"]);
  assert.deepEqual(reviewGroups(file(" ", "D", "deleted")), ["unstaged"]);
  assert.deepEqual(reviewGroups(file("R", " ", "renamed")), ["staged"]);
  // Nothing to stage or unstage.
  assert.deepEqual(reviewGroups(file(" ", " ", "modified")), []);
});

test("reviewGroups keeps untracked and conflicted files to their own group", () => {
  assert.deepEqual(reviewGroups(file("?", "?", "untracked")), ["untracked"]);
  assert.deepEqual(reviewGroups(file("U", "U", "conflict")), ["conflict"]);
  assert.deepEqual(reviewGroups(file("A", "U", "conflict")), ["conflict"]);
  assert.deepEqual(reviewGroups(file("D", "D", "conflict")), ["conflict"]);
});

test("hunkActionsAllowed only for a worktree-only change of a modified file", () => {
  assert.equal(hunkActionsAllowed(file(" ", "M", "modified")), true);
  // A staged change: the diff against the index is not what the page shows.
  assert.equal(hunkActionsAllowed(file("M", " ", "modified")), false);
  assert.equal(hunkActionsAllowed(file("M", "M", "modified")), false);
  assert.equal(hunkActionsAllowed(file("A", "M", "added")), false);
  // No worktree change.
  assert.equal(hunkActionsAllowed(file(" ", " ", "modified")), false);
  assert.equal(hunkActionsAllowed(file(" ", "?", "untracked")), false);
  // Statuses the page shows read-only.
  assert.equal(hunkActionsAllowed(file("?", "?", "untracked")), false);
  assert.equal(hunkActionsAllowed(file("U", "U", "conflict")), false);
  assert.equal(hunkActionsAllowed(file("R", " ", "renamed")), false);
  assert.equal(hunkActionsAllowed(file(" ", "D", "deleted")), false);
  // The classified status decides over the codes.
  assert.equal(hunkActionsAllowed(file(" ", "M", "untracked")), false);
});
