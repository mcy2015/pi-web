/**
 * How the review page groups a file from `GET /api/git/status` and whether
 * its hunks may be discarded one by one. Pure functions with no imports, so
 * the client bundles them as they are; the server runs the same
 * `hunkActionsAllowed` on the status it reads itself before `git apply`.
 */

export type ReviewGroup = "staged" | "unstaged" | "untracked" | "conflict";

/** The `GitFileStatus` fields these decisions need (lib/git-types.ts). */
export interface ReviewFileStatus {
  indexStatus: string;
  worktreeStatus: string;
  status: string;
}

/**
 * The groups a file is listed in. A file with both an index and a worktree
 * change (`MM`) is in both; an untracked or conflicted file is only that,
 * since staging or unstaging it is not what those groups offer.
 */
export function reviewGroups(file: ReviewFileStatus): ReviewGroup[] {
  if (file.status === "untracked") return ["untracked"];
  if (file.status === "conflict") return ["conflict"];
  const groups: ReviewGroup[] = [];
  if (file.indexStatus !== " " && file.indexStatus !== "?") groups.push("staged");
  if (file.worktreeStatus !== " " && file.worktreeStatus !== "?") groups.push("unstaged");
  return groups;
}

const NO_HUNK_ACTIONS = new Set(["untracked", "conflict", "renamed", "deleted"]);

/**
 * Whether a hunk of this file may be discarded: the worktree change alone,
 * with the index holding the file as committed. A staged change, an untracked,
 * renamed, deleted or conflicted file has no hunks `git apply -R` could undo
 * against the index.
 */
export function hunkActionsAllowed(file: ReviewFileStatus): boolean {
  if (file.indexStatus !== " ") return false;
  if (file.worktreeStatus === " " || file.worktreeStatus === "?") return false;
  return !NO_HUNK_ACTIONS.has(file.status);
}
