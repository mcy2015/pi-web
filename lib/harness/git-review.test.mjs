import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

// Loaded through jiti: the module and the ones it imports use TypeScript
// parameter properties, which Node's type stripping refuses.
const jiti = createJiti(import.meta.url, { moduleCache: false });
const { GitReviewError, listHunks, resolveReviewTarget, reviewAction } = await jiti.import("./git-review.ts");
const { countHunks } = await jiti.import("../review-patch.ts");

const posix = process.platform !== "win32";

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function porcelain(cwd, ...paths) {
  return git(cwd, "status", "--porcelain", "--", ...paths).trimEnd();
}

/** A committed file, so later edits show up as worktree changes. */
function commitFile(work, name, content) {
  fs.writeFileSync(path.join(work, name), content);
  git(work, "add", "--", name);
  git(work, "commit", "--quiet", "-m", `add ${name}`);
}

/** A fresh repository in a temp folder, `t.after` removing it. The folder is
 *  spelled by its real path: on macOS the temp folder is under a link (/var,
 *  /tmp), and git reports the physical top-level. */
function tempRepository(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "pi-web-git-review-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work");
  fs.mkdirSync(work);
  execFileSync("git", ["init", "--quiet", "-b", "main", work], { stdio: "pipe" });
  git(work, "config", "user.email", "test@example.com");
  git(work, "config", "user.name", "Test");
  git(work, "config", "core.autocrlf", "false");
  git(work, "config", "commit.gpgsign", "false");
  return { dir, work, allowedRoots: new Set([dir]) };
}

// Ten lines; edits far apart make two hunks at -U3.
const ORIGINAL = "one\ntwo\nthree\nfour\nfive\nsix\nseven\teight\nnine\nten\n";
const EDITED = "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\teight\nnine\nTEN\n";
const FIRST_HUNK_GONE = "one\ntwo\nthree\nfour\nfive\nsix\nseven\teight\nnine\nTEN\n";

/** Runs `action` meant to be refused with HTTP `expected`, and returns the error. */
async function refusal(expected, action) {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof GitReviewError, `expected a GitReviewError, got ${error}`);
    assert.equal(error.status, expected);
    return error;
  }
  assert.fail(`expected a ${expected} refusal`);
}

test("resolveReviewTarget names the file relative to the repository root", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  commitFile(work, "a.txt", ORIGINAL);
  fs.mkdirSync(path.join(work, "sub"));
  commitFile(work, "sub/b.txt", "sub\n");

  const target = await resolveReviewTarget({ cwd: work, path: "a.txt", allowedRoots });
  assert.equal(target.repositoryRoot, work);
  assert.equal(target.relativePath, "a.txt");
  assert.equal(target.absolutePath, path.join(work, "a.txt"));
  assert.equal(target.exists, true);
  // An absolute path, and a cwd in a subdirectory of the repository.
  assert.deepEqual(
    await resolveReviewTarget({ cwd: work, path: path.join(work, "sub", "b.txt"), allowedRoots }),
    { repositoryRoot: work, relativePath: "sub/b.txt", absolutePath: path.join(work, "sub", "b.txt"), exists: true },
  );
  assert.equal(
    (await resolveReviewTarget({ cwd: path.join(work, "sub"), path: "b.txt", allowedRoots })).relativePath,
    "sub/b.txt",
  );
  // A deleted file is still a target: it can be unstaged or restored.
  fs.rmSync(path.join(work, "a.txt"));
  assert.equal((await resolveReviewTarget({ cwd: work, path: "a.txt", allowedRoots })).exists, false);
});

test("resolveReviewTarget refuses what the authorization chain refuses", async (t) => {
  const { dir, work, allowedRoots } = tempRepository(t);
  fs.mkdirSync(path.join(dir, "elsewhere"));
  commitFile(work, "a.txt", ORIGINAL);
  fs.mkdirSync(path.join(work, "sub"));
  commitFile(work, "sub/b.txt", "sub\n");
  const sub = path.join(work, "sub");

  // ① A cwd outside the allowed roots, one with `..`, or a relative one.
  await refusal(403, () => resolveReviewTarget({ cwd: work, path: "a.txt", allowedRoots: new Set([path.join(dir, "elsewhere")]) }));
  // (Spelled by hand: path.join would normalize `..` away.)
  await refusal(403, () => resolveReviewTarget({ cwd: `${sub}${path.sep}..`, path: "a.txt", allowedRoots }));
  await refusal(403, () => resolveReviewTarget({ cwd: "relative/cwd", path: "a.txt", allowedRoots }));

  // ③ `path` may not leave the cwd, by `..` or by an absolute path outside of it.
  await refusal(403, () => resolveReviewTarget({ cwd: sub, path: "../a.txt", allowedRoots }));
  await refusal(403, () => resolveReviewTarget({ cwd: sub, path: path.join(work, "a.txt"), allowedRoots }));
  await refusal(403, () => resolveReviewTarget({ cwd: sub, path: path.join(dir, "elsewhere", "x.txt"), allowedRoots }));
  // Nor touch .git, in any spelling.
  await refusal(403, () => resolveReviewTarget({ cwd: work, path: ".git/config", allowedRoots }));
  await refusal(403, () => resolveReviewTarget({ cwd: work, path: ".GIT/config", allowedRoots }));
  await refusal(403, () => resolveReviewTarget({ cwd: work, path: path.join(work, ".git", "HEAD"), allowedRoots }));

  // ④ A link inside the tree to a file outside the roots.
  if (posix) {
    fs.symlinkSync("/etc/hosts", path.join(work, "link.txt"));
    await refusal(403, () => resolveReviewTarget({ cwd: work, path: "link.txt", allowedRoots }));
    // ⑤ A link to a file inside is still not a regular file.
    fs.symlinkSync(path.join(work, "a.txt"), path.join(work, "alias.txt"));
    const notRegular = await refusal(403, () => resolveReviewTarget({ cwd: work, path: "alias.txt", allowedRoots }));
    assert.equal(notRegular.message, "Not a regular file");
  }
  // ⑤ A folder is not a regular file either.
  await refusal(403, () => resolveReviewTarget({ cwd: work, path: "sub", allowedRoots }));
});

test("outside a git repository every entry point answers 404", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "pi-web-git-review-plain-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "a.txt"), ORIGINAL);
  const allowedRoots = new Set([dir]);
  const error = await refusal(404, () => resolveReviewTarget({ cwd: dir, path: "a.txt", allowedRoots }));
  assert.equal(error.message, "Not a git repository");
  await refusal(404, () => listHunks({ cwd: dir, path: "a.txt", allowedRoots }));
  await refusal(404, () => reviewAction({ cwd: dir, path: "a.txt", action: "stage", allowedRoots }));
});

test("listHunks splits the file's `git diff -U3` into hunks", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  commitFile(work, "a.txt", ORIGINAL);
  fs.writeFileSync(path.join(work, "a.txt"), EDITED);

  const { patch, hunks } = await listHunks({ cwd: work, path: "a.txt", allowedRoots });
  const raw = git(work, "--no-pager", "diff", "--no-color", "--no-ext-diff", "-U3", "--", "a.txt");
  assert.equal(patch, raw);
  assert.equal(hunks.length, (raw.match(/^@@ /gm) ?? []).length);
  assert.equal(hunks.length, 2);
  assert.equal(hunks.length, countHunks(raw));
  assert.ok(patch.startsWith("diff --git a/a.txt b/a.txt\n"));
  assert.ok(hunks.every((hunk) => hunk.startsWith("@@ ")));
  // The header is in the patch, not in a hunk.
  assert.ok(hunks.every((hunk) => !hunk.includes("diff --git")));

  // A clean file has an empty patch and no hunks; a cwd in a subdirectory works too.
  commitFile(work, "clean.txt", "same\n");
  assert.deepEqual(await listHunks({ cwd: work, path: "clean.txt", allowedRoots }), { patch: "", hunks: [] });
  fs.mkdirSync(path.join(work, "sub"));
  commitFile(work, "sub/crlf.txt", "l1\r\nl2\r\n");
  fs.writeFileSync(path.join(work, "sub/crlf.txt"), "l1\r\nL2\r\n");
  const crlf = await listHunks({ cwd: path.join(work, "sub"), path: "crlf.txt", allowedRoots });
  assert.equal(crlf.hunks.length, 1);
  assert.ok(crlf.hunks[0].includes("-l2\r\n"), "the \r of CRLF content stays in the hunk");
});

test("listHunks refuses a non-UTF-8 diff", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  // Invalid UTF-8 without a NUL byte: text to git, undecodable to the page.
  commitFile(work, "latin1.txt", Buffer.from([0x61, 0xe9, 0x0a]));
  fs.writeFileSync(path.join(work, "latin1.txt"), Buffer.from([0x62, 0xe9, 0x0a]));
  const error = await refusal(409, () => listHunks({ cwd: work, path: "latin1.txt", allowedRoots }));
  assert.equal(error.message, "binary or non-UTF-8 diff");
});

test("stage and unstage move a change between the worktree and the index", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  commitFile(work, "a.txt", ORIGINAL);
  fs.writeFileSync(path.join(work, "a.txt"), EDITED);
  assert.equal(porcelain(work, "a.txt"), " M a.txt");

  assert.deepEqual(await reviewAction({ cwd: work, path: "a.txt", action: "stage", allowedRoots }), { ok: true });
  assert.equal(porcelain(work, "a.txt"), "M  a.txt");
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), EDITED);

  assert.deepEqual(await reviewAction({ cwd: work, path: "a.txt", action: "unstage", allowedRoots }), { ok: true });
  assert.equal(porcelain(work, "a.txt"), " M a.txt");
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), EDITED);

  // A new file stages; unstaging it is refused until then.
  fs.writeFileSync(path.join(work, "new.txt"), "new\n");
  const notTracked = await refusal(400, () => reviewAction({ cwd: work, path: "new.txt", action: "unstage", allowedRoots }));
  assert.equal(notTracked.message, "Not tracked");
  await reviewAction({ cwd: work, path: "new.txt", action: "stage", allowedRoots });
  assert.equal(porcelain(work, "new.txt"), "A  new.txt");
  await reviewAction({ cwd: work, path: "new.txt", action: "unstage", allowedRoots });
  assert.equal(porcelain(work, "new.txt"), "?? new.txt");

  // A staged deletion is unstaged back into the worktree.
  fs.rmSync(path.join(work, "a.txt"));
  await reviewAction({ cwd: work, path: "a.txt", action: "stage", allowedRoots });
  assert.equal(porcelain(work, "a.txt"), "D  a.txt");
  await reviewAction({ cwd: work, path: "a.txt", action: "unstage", allowedRoots });
  assert.equal(porcelain(work, "a.txt"), " D a.txt");
});

test("discard restores a tracked file from the index, with confirm when the index changed too", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  commitFile(work, "a.txt", ORIGINAL);
  fs.writeFileSync(path.join(work, "a.txt"), EDITED);

  assert.deepEqual(await reviewAction({ cwd: work, path: "a.txt", action: "discard", allowedRoots }), { ok: true });
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), ORIGINAL);
  assert.equal(porcelain(work, "a.txt"), "");

  // An unstaged deletion comes back as well.
  fs.rmSync(path.join(work, "a.txt"));
  assert.equal(porcelain(work, "a.txt"), " D a.txt");
  await reviewAction({ cwd: work, path: "a.txt", action: "discard", allowedRoots });
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), ORIGINAL);

  // Staged-only: no worktree change to discard; the page offers Unstage.
  fs.writeFileSync(path.join(work, "a.txt"), EDITED);
  await reviewAction({ cwd: work, path: "a.txt", action: "stage", allowedRoots });
  const stagedOnly = await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "discard", allowedRoots }));
  assert.equal(stagedOnly.message, "Has staged changes; unstage first or confirm");
  assert.equal(porcelain(work, "a.txt"), "M  a.txt");

  // Both sides changed (`MM`): unconfirmed, refused; confirmed, the index wins, not HEAD.
  fs.writeFileSync(path.join(work, "a.txt"), `${EDITED}extra\n`);
  assert.equal(porcelain(work, "a.txt"), "MM a.txt");
  await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "discard", allowedRoots }));
  await reviewAction({ cwd: work, path: "a.txt", action: "discard", confirm: true, allowedRoots });
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), EDITED);
  assert.equal(porcelain(work, "a.txt"), "M  a.txt");

  // An unknown action is the client's mistake; a file git never knew is git's refusal.
  await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "rebase", allowedRoots }));
  await refusal(409, () => reviewAction({ cwd: work, path: "never.txt", action: "discard", allowedRoots }));
});

test("discard deletes an untracked file only when confirmed", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  fs.writeFileSync(path.join(work, "new.txt"), "new\n");
  assert.equal(porcelain(work, "new.txt"), "?? new.txt");

  const error = await refusal(400, () => reviewAction({ cwd: work, path: "new.txt", action: "discard", allowedRoots }));
  assert.match(error.message, /[Uu]ntracked/);
  assert.ok(fs.existsSync(path.join(work, "new.txt")));

  await reviewAction({ cwd: work, path: "new.txt", action: "discard", confirm: true, allowedRoots });
  assert.equal(fs.existsSync(path.join(work, "new.txt")), false);
  assert.equal(porcelain(work, "new.txt"), "");
});

test("discardHunk undoes one hunk of a worktree-only change", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  commitFile(work, "a.txt", ORIGINAL);
  fs.writeFileSync(path.join(work, "a.txt"), EDITED);
  assert.equal(countHunks(git(work, "diff", "-U3", "--", "a.txt")), 2);

  assert.deepEqual(await reviewAction({ cwd: work, path: "a.txt", action: "discardHunk", hunkIndex: 0, allowedRoots }), { ok: true });
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), FIRST_HUNK_GONE);
  assert.equal(countHunks(git(work, "diff", "-U3", "--", "a.txt")), 1);
  assert.equal(porcelain(work, "a.txt"), " M a.txt");

  // The last hunk goes the same way, leaving a clean file.
  await reviewAction({ cwd: work, path: "a.txt", action: "discardHunk", hunkIndex: 0, allowedRoots });
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), ORIGINAL);
  assert.equal(porcelain(work, "a.txt"), "");

  // Out of range, missing, or no change left to take a hunk from.
  fs.writeFileSync(path.join(work, "a.txt"), EDITED);
  for (const hunkIndex of [2, -1, 1.5, undefined]) {
    const error = await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "discardHunk", hunkIndex, allowedRoots }));
    assert.equal(error.message, "No such hunk");
  }
  await reviewAction({ cwd: work, path: "a.txt", action: "discard", allowedRoots });
  await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "discardHunk", hunkIndex: 0, allowedRoots }));
});

test("discardHunk is refused unless the index matches HEAD for the file", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  commitFile(work, "a.txt", ORIGINAL);
  fs.writeFileSync(path.join(work, "a.txt"), EDITED);

  // Staged-only.
  await reviewAction({ cwd: work, path: "a.txt", action: "stage", allowedRoots });
  const staged = await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "discardHunk", hunkIndex: 0, allowedRoots }));
  assert.match(staged.message, /cannot be discarded/);
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), EDITED);

  // Both sides changed.
  fs.writeFileSync(path.join(work, "a.txt"), `${EDITED}extra\n`);
  await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "discardHunk", hunkIndex: 0, allowedRoots }));
  await reviewAction({ cwd: work, path: "a.txt", action: "unstage", allowedRoots });

  // Untracked, and an unstaged deletion: `git diff` shows no restorable hunks for either.
  fs.writeFileSync(path.join(work, "new.txt"), "new\n");
  await refusal(400, () => reviewAction({ cwd: work, path: "new.txt", action: "discardHunk", hunkIndex: 0, allowedRoots }));
  fs.rmSync(path.join(work, "a.txt"));
  await refusal(400, () => reviewAction({ cwd: work, path: "a.txt", action: "discardHunk", hunkIndex: 0, allowedRoots }));
});

test("a path a pathspec glob would read is taken literally", async (t) => {
  const { work, allowedRoots } = tempRepository(t);
  // `[1]` is a character class to a pathspec; the file is spelled just so.
  const name = "weird [1].txt";
  commitFile(work, name, ORIGINAL);
  fs.writeFileSync(path.join(work, name), EDITED);
  assert.equal((await listHunks({ cwd: work, path: name, allowedRoots })).hunks.length, 2);
  // Porcelain v1 quotes a path with spaces or brackets; `-z` spells it as it is.
  const statusZ = () => git(work, "status", "--porcelain", "-z", "--", name).replace(/\0$/, "");

  await reviewAction({ cwd: work, path: name, action: "discardHunk", hunkIndex: 1, allowedRoots });
  assert.equal(fs.readFileSync(path.join(work, name), "utf8"), "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\teight\nnine\nten\n");
  await reviewAction({ cwd: work, path: name, action: "stage", allowedRoots });
  assert.equal(statusZ(), "M  weird [1].txt");
  await reviewAction({ cwd: work, path: name, action: "unstage", allowedRoots });
  await reviewAction({ cwd: work, path: name, action: "discard", allowedRoots });
  assert.equal(statusZ(), "");
  assert.equal(fs.readFileSync(path.join(work, name), "utf8"), ORIGINAL);
});
