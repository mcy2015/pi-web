import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

// Loaded through jiti: the module and the ones it imports use TypeScript
// parameter properties, which Node's type stripping refuses.
const jiti = createJiti(import.meta.url, { moduleCache: false });
const { EDIT_MAX_BYTES, FileWriteError, writeFileContent } = await jiti.import("./file-write.ts");
const { fileVersion } = await jiti.import("../file-version.ts");

// A real path: on macOS the temp folder is under a link (/var), and the roots
// are compared again once links are resolved.
function tempProject(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "pi-web-file-write-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const allowed = path.join(base, "allowed");
  fs.mkdirSync(allowed);
  return { base, allowed, allowedRoots: new Set([allowed]) };
}

// What `/api/files` meta reports for the file, and so what the editor sends back.
function versionOnDisk(filePath) {
  const stat = fs.statSync(filePath);
  return fileVersion({ size: stat.size, mtime: stat.mtime.toISOString() });
}

// Runs a write meant to be refused with `status`, and returns the error.
function refusal(status, write) {
  try {
    write();
  } catch (error) {
    assert.ok(error instanceof FileWriteError, `expected a FileWriteError, got ${error}`);
    assert.equal(error.status, status);
    return error;
  }
  assert.fail(`expected a ${status} refusal`);
}

test("writes the content and reports the new version and size", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const file = path.join(allowed, "a.txt");
  fs.writeFileSync(file, "old");
  // Fixed in the past, so the new mtime cannot tie with the old one.
  const past = new Date("2020-01-01T00:00:00Z");
  fs.utimesSync(file, past, past);
  const before = versionOnDisk(file);

  const result = writeFileContent({ path: file, content: "new content", allowedRoots });

  assert.equal(fs.readFileSync(file, "utf8"), "new content");
  assert.equal(result.size, Buffer.byteLength("new content"));
  assert.notEqual(result.version, before);
  assert.equal(result.version, versionOnDisk(file));
});

test("keeps the executable mode", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const file = path.join(allowed, "run.sh");
  fs.writeFileSync(file, "old\n");
  fs.chmodSync(file, 0o755);

  writeFileContent({ path: file, content: "new\n", allowedRoots });

  assert.equal(fs.statSync(file).mode & 0o777, 0o755);
  assert.equal(fs.readFileSync(file, "utf8"), "new\n");
});

test("a stale expectedVersion is a 409 carrying the version on disk; a matching one writes", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const file = path.join(allowed, "a.txt");
  fs.writeFileSync(file, "old");
  const current = versionOnDisk(file);

  const error = refusal(409, () => writeFileContent({
    path: file, content: "new", expectedVersion: "0:1970-01-01T00:00:00.000Z", allowedRoots,
  }));
  assert.equal(error.message, "File changed on disk");
  assert.equal(error.currentVersion, current);
  assert.equal(fs.readFileSync(file, "utf8"), "old");

  const result = writeFileContent({ path: file, content: "new", expectedVersion: current, allowedRoots });
  assert.equal(fs.readFileSync(file, "utf8"), "new");
  assert.equal(result.version, versionOnDisk(file));
});

test("a symbolic link or a folder is not a regular file: 403, and nothing is written through", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const real = path.join(allowed, "real.txt");
  const link = path.join(allowed, "link.txt");
  const folder = path.join(allowed, "folder");
  fs.writeFileSync(real, "real");
  fs.symlinkSync(real, link);
  fs.mkdirSync(folder);

  const linkError = refusal(403, () => writeFileContent({ path: link, content: "through", allowedRoots }));
  refusal(403, () => writeFileContent({ path: folder, content: "folder", allowedRoots }));

  assert.equal(linkError.message, "Not a regular file");
  assert.equal(fs.readFileSync(real, "utf8"), "real");
  assert.ok(fs.lstatSync(link).isSymbolicLink());
});

test(".git is never touched: 403 for a file inside it and for a .git entry of its own", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const config = path.join(allowed, ".git", "config");
  fs.mkdirSync(path.dirname(config));
  fs.writeFileSync(config, "[core]\n");
  // A linked worktree keeps its repository pointer in a `.git` file.
  const worktreeGit = path.join(allowed, "worktree", ".git");
  fs.mkdirSync(path.dirname(worktreeGit));
  fs.writeFileSync(worktreeGit, "gitdir: ../.git/worktrees/x\n");

  refusal(403, () => writeFileContent({ path: config, content: "pwned", allowedRoots }));
  const entryError = refusal(403, () => writeFileContent({ path: worktreeGit, content: "pwned", allowedRoots }));

  assert.equal(entryError.message, "Cannot change .git");
  assert.equal(fs.readFileSync(config, "utf8"), "[core]\n");
  assert.equal(fs.readFileSync(worktreeGit, "utf8"), "gitdir: ../.git/worktrees/x\n");
});

test("content over EDIT_MAX_BYTES is a 413, counted in bytes, and the file is left alone", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const file = path.join(allowed, "a.txt");
  fs.writeFileSync(file, "old");

  const error = refusal(413, () => writeFileContent({
    path: file, content: "x".repeat(EDIT_MAX_BYTES + 1), allowedRoots,
  }));
  assert.equal(error.message, "File too large to edit");
  // Fewer characters than the limit, more bytes: `é` is two in UTF-8.
  const multibyte = "é".repeat(EDIT_MAX_BYTES / 2 + 1);
  assert.ok(multibyte.length < EDIT_MAX_BYTES);
  refusal(413, () => writeFileContent({ path: file, content: multibyte, allowedRoots }));

  assert.equal(fs.readFileSync(file, "utf8"), "old");
});

test("a folder outside the allowed roots, or reached through `..`, is a 403", (t) => {
  const { base, allowed, allowedRoots } = tempProject(t);
  const outside = path.join(base, "outside");
  fs.mkdirSync(outside);
  const file = path.join(outside, "a.txt");
  fs.writeFileSync(file, "old");

  const error = refusal(403, () => writeFileContent({ path: file, content: "new", allowedRoots }));
  assert.equal(error.message, "Access denied");
  // Not normalized away: the `..` segment reaches the check as asked.
  refusal(403, () => writeFileContent({ path: `${allowed}/../outside/a.txt`, content: "new", allowedRoots }));

  assert.equal(fs.readFileSync(file, "utf8"), "old");
});

test("a file that does not exist is a 404, and is not created", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const file = path.join(allowed, "missing.txt");

  const error = refusal(404, () => writeFileContent({ path: file, content: "new", allowedRoots }));

  assert.equal(error.message, "File not found");
  assert.equal(fs.existsSync(file), false);
});

test("no temp file is left behind, whichever way the write goes", (t) => {
  const { allowed, allowedRoots } = tempProject(t);
  const file = path.join(allowed, "a.txt");
  fs.writeFileSync(file, "old");

  writeFileContent({ path: file, content: "first", allowedRoots });
  writeFileContent({ path: file, content: "second", allowedRoots });
  refusal(409, () => writeFileContent({ path: file, content: "third", expectedVersion: "stale", allowedRoots }));

  assert.deepEqual(fs.readdirSync(allowed), ["a.txt"]);
  assert.equal(fs.readFileSync(file, "utf8"), "second");
});
