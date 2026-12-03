import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const { splitHunks, hunkPatch, countHunks } = await createJiti(import.meta.url).import("./review-patch.ts");

const HEADER = "--- a/f.txt\n+++ b/f.txt\n";
const HUNK_0 = "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n";
const HUNK_1 = "@@ -10,3 +10,3 @@\n ten\n-eleven\n+ELEVEN\n twelve\n";
const TWO_HUNKS = HEADER + HUNK_0 + HUNK_1;

const BINARY = "diff --git a/x.bin b/x.bin\nindex 3e2f1ab..9b1c4d2 100644\nBinary files a/x.bin and b/x.bin differ\n";
const NO_NEWLINE = "\\ No newline at end of file\n";

test("splits a patch into its header and hunks verbatim", () => {
  assert.deepEqual(splitHunks(TWO_HUNKS), { header: HEADER, hunks: [HUNK_0, HUNK_1] });
  assert.equal(countHunks(TWO_HUNKS), 2);
  assert.equal(hunkPatch(TWO_HUNKS, 0), HEADER + HUNK_0);
  assert.equal(hunkPatch(TWO_HUNKS, 1), HEADER + HUNK_1);
  assert.ok(!hunkPatch(TWO_HUNKS, 1).includes("-two\n"));
});

test("hunkPatch rejects an index outside the patch", () => {
  for (const index of [2, -1, 0.5, NaN]) {
    assert.throws(() => hunkPatch(TWO_HUNKS, index), RangeError, `index ${index}`);
  }
  // A binary diff has no hunk to pick.
  assert.throws(() => hunkPatch(BINARY, 0), RangeError);
  assert.throws(() => hunkPatch("", 0), RangeError);
});

test("terminates an unterminated last line", () => {
  assert.deepEqual(splitHunks(`${HEADER}@@ -1 +1 @@\n-a\n+b`), {
    header: HEADER,
    hunks: ["@@ -1 +1 @@\n-a\n+b\n"],
  });
});

test("keeps the CR of CRLF content lines", () => {
  // git emits the header and @@ lines with LF even when the content is CRLF.
  const header = "diff --git a/c.txt b/c.txt\nindex 1111111..2222222 100644\n--- a/c.txt\n+++ b/c.txt\n";
  const text = `${header}@@ -1,2 +1,2 @@\n alpha\r\n-old beta\r\n+new beta\r\n`;
  assert.deepEqual(splitHunks(text), {
    header,
    hunks: ["@@ -1,2 +1,2 @@\n alpha\r\n-old beta\r\n+new beta\r\n"],
  });
  assert.equal(hunkPatch(text, 0), text);
});

test("'\\ No newline at end of file' stays with the hunk before it", () => {
  assert.deepEqual(
    splitHunks(`${HEADER}@@ -1,1 +1,1 @@\n-a\n${NO_NEWLINE}+A\n${NO_NEWLINE}@@ -5,1 +5,1 @@\n-b\n+B\n${NO_NEWLINE}`).hunks,
    [`@@ -1,1 +1,1 @@\n-a\n${NO_NEWLINE}+A\n${NO_NEWLINE}`, `@@ -5,1 +5,1 @@\n-b\n+B\n${NO_NEWLINE}`],
  );
});

test("a binary diff has no hunks and is all header", () => {
  assert.deepEqual(splitHunks(BINARY), { header: BINARY, hunks: [] });
  assert.equal(countHunks(BINARY), 0);
});

test("empty input splits into nothing", () => {
  assert.deepEqual(splitHunks(""), { header: "", hunks: [] });
  assert.equal(countHunks(""), 0);
});

const CHANGED_LINES = [3, 15, 27];

/** A repository in a temp folder with a committed 30-line file whose lines 3,
 *  15 and 27 are modified in the worktree: three changes far enough apart to
 *  land in three separate -U3 hunks, each replacing one line so the other
 *  hunks' text stays identical when one of them is discarded. */
function setupRepository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-patch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { cwd: repo, stdio: "pipe", encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  git("config", "color.ui", "never");

  const file = "lines.txt";
  const committed = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(repo, file), `${committed.join("\n")}\n`);
  git("add", "--", file);
  git("commit", "-q", "-m", "initial");

  const modified = committed.map((text, i) => (CHANGED_LINES.includes(i + 1) ? `changed ${i + 1}` : text));
  fs.writeFileSync(path.join(repo, file), `${modified.join("\n")}\n`);
  return { dir, repo, file, git };
}

for (const index of [1, 0]) {
  test(`git apply -R on hunkPatch(…, ${index}) discards exactly that hunk of a real diff`, (t) => {
    const { dir, repo, file, git } = setupRepository(t);
    const patch = git("diff", "-U3", "--", file);
    const before = splitHunks(patch).hunks;
    assert.ok(countHunks(patch) >= 3, `expected at least 3 hunks, got ${countHunks(patch)}`);
    assert.equal(before.length, countHunks(patch));

    const patchFile = path.join(dir, "discard.patch");
    fs.writeFileSync(patchFile, hunkPatch(patch, index));
    git("apply", "-R", "--recount", "--whitespace=nowarn", patchFile);

    const after = splitHunks(git("diff", "-U3", "--", file)).hunks;
    assert.equal(after.length, before.length - 1);
    assert.deepEqual(after, before.filter((_, i) => i !== index));
    const content = fs.readFileSync(path.join(repo, file), "utf8").split("\n");
    for (const lineNo of CHANGED_LINES) {
      assert.equal(content[lineNo - 1], lineNo === CHANGED_LINES[index] ? `line ${lineNo}` : `changed ${lineNo}`);
    }
  });
}
