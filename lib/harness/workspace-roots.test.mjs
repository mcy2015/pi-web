import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, basename } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  HARNESS_SETTINGS_VARIABLE,
  HarnessSettingsLockedError,
  readHarnessSettings,
} = await jiti.import("./harness-settings-file.ts");
const {
  allWorkspaceRoots,
  getWorkspaceRoots,
  invalidateAllowedRootsCache,
  isProjectKey,
  listWorkspaceRoots,
  removeWorkspaceRoots,
  setWorkspaceRoots,
} = await jiti.import("./workspace-roots.ts");

/** The allowed-roots set keeps forward-slash keys; on Windows the stored native form differs. */
function slashed(p) {
  return p.replace(/\\/g, "/");
}

/**
 * A fresh settings file (through the environment variable the app reads) and
 * a few existing folders per test. The two memos live on globalThis, so they
 * are cleared before and restored after each test.
 */
function withFixture(t, run) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-workspace-roots-"));
  const path = join(dir, "pi-web-harness.json");
  const previous = {
    [HARNESS_SETTINGS_VARIABLE]: process.env[HARNESS_SETTINGS_VARIABLE],
    rootsCache: globalThis.__piAllowedRootsCache,
    workspaceCache: globalThis.__piWorkspaceRootsCache,
  };
  process.env[HARNESS_SETTINGS_VARIABLE] = path;
  delete globalThis.__piAllowedRootsCache;
  delete globalThis.__piWorkspaceRootsCache;
  t.after(() => {
    if (previous[HARNESS_SETTINGS_VARIABLE] === undefined) delete process.env[HARNESS_SETTINGS_VARIABLE];
    else process.env[HARNESS_SETTINGS_VARIABLE] = previous[HARNESS_SETTINGS_VARIABLE];
    globalThis.__piAllowedRootsCache = previous.rootsCache;
    globalThis.__piWorkspaceRootsCache = previous.workspaceCache;
    rmSync(dir, { recursive: true, force: true });
  });
  const folders = {};
  for (const name of ["alpha", "beta", "gamma"]) {
    folders[name] = join(dir, name);
    mkdirSync(folders[name]);
  }
  const file = join(dir, "a-file.txt");
  writeFileSync(file, "not a folder");
  return { dir, path, folders, file, run: () => run({ dir, path, folders, file }) };
}

function stored(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("isProjectKey accepts a minted key and refuses blank or oversized ones", () => {
  assert.equal(isProjectKey("/Users/me/proj"), true);
  assert.equal(isProjectKey("d:\\proj"), true);
  assert.equal(isProjectKey(""), false);
  assert.equal(isProjectKey("   "), false);
  assert.equal(isProjectKey(undefined), false);
  assert.equal(isProjectKey("x".repeat(512)), true);
  assert.equal(isProjectKey("x".repeat(513)), false);
});

test("set validates every root before writing: missing, relative, and file paths are refused", (t) => {
  withFixture(t, ({ path, folders, file }) => {
    assert.throws(() => setWorkspaceRoots("k", [join(path, "..", "nope")]), /Directory does not exist/);
    assert.throws(() => setWorkspaceRoots("k", ["relative/paths"]), /must be an absolute path/);
    assert.throws(() => setWorkspaceRoots("k", [""]), /Workspace root is required/);
    assert.throws(() => setWorkspaceRoots("k", [file]), /is not a directory/);
    assert.throws(() => setWorkspaceRoots("k", [folders.alpha, "relative"]), /must be an absolute path/);
    assert.throws(() => setWorkspaceRoots("k", "not-an-array"), /must be an array/);
    assert.throws(() => setWorkspaceRoots("", [folders.alpha]), /projectKey is required/);
    assert.throws(() => setWorkspaceRoots("x".repeat(513), [folders.alpha]), /projectKey is required/);
    // Nothing was written by any of the refused calls.
    assert.equal(existsSync(path), false);
  });
});

test("set normalizes and de-duplicates, keeping the first spelling of a folder", (t) => {
  withFixture(t, ({ folders }) => {
    const sep = process.platform === "win32" ? "\\" : "/";
    const roots = setWorkspaceRoots("k", [
      folders.alpha,
      `${folders.alpha}${sep}`, // trailing separator
      `${folders.beta}${sep}.${sep}..${sep}beta`, // dot segments
      folders.beta,
    ]);
    assert.deepEqual(roots, [folders.alpha, folders.beta]);
    assert.deepEqual(getWorkspaceRoots("k"), roots);
  });
});

test("`~` expands to the home folder, as the workspace picker expands it", (t) => {
  withFixture(t, () => {
    const [root] = setWorkspaceRoots("home", ["~"]);
    assert.equal(root, homedir());
  });
});

// Same helper the picker uses (lib/directory-browser.ts isHomeRelative, upstream #1979): a
// Windows user typing `~\projects` in Settings means the home folder's child, not the server's.
test("on Windows, `~\\x` expands under home too", { skip: process.platform !== "win32" }, (t) => {
  withFixture(t, () => {
    const inside = mkdtempSync(join(homedir(), "pi-web-workspace-root-"));
    t.after(() => rmSync(inside, { recursive: true, force: true }));
    const [root] = setWorkspaceRoots("home", [`~\\${basename(inside)}`]);
    assert.equal(root, inside);
  });
});

test("get, list and remove round-trip per project key", (t) => {
  withFixture(t, ({ path, folders }) => {
    assert.deepEqual(getWorkspaceRoots("p1"), []);
    assert.deepEqual(listWorkspaceRoots(), {});

    setWorkspaceRoots("p1", [folders.alpha, folders.beta]);
    setWorkspaceRoots("p2", [folders.gamma]);
    assert.deepEqual(getWorkspaceRoots("p1"), [folders.alpha, folders.beta]);
    assert.deepEqual(getWorkspaceRoots("p2"), [folders.gamma]);
    assert.deepEqual(getWorkspaceRoots("p3"), []);
    assert.deepEqual(listWorkspaceRoots(), { p1: [folders.alpha, folders.beta], p2: [folders.gamma] });
    assert.deepEqual(stored(path), { version: 1, workspaceRoots: { p1: [folders.alpha, folders.beta], p2: [folders.gamma] } });

    removeWorkspaceRoots("p1");
    assert.deepEqual(getWorkspaceRoots("p1"), []);
    assert.deepEqual(listWorkspaceRoots(), { p2: [folders.gamma] });
    // Removing the last key drops the empty workspaceRoots object, leaving only the version.
    removeWorkspaceRoots("p2");
    assert.deepEqual(listWorkspaceRoots(), {});
    assert.deepEqual(stored(path), { version: 1 });

    // Removing a key that has no roots is harmless.
    removeWorkspaceRoots("p2");
    assert.deepEqual(stored(path), { version: 1 });
  });
});

test("setting an empty list removes the entry", (t) => {
  withFixture(t, ({ folders }) => {
    setWorkspaceRoots("p1", [folders.alpha]);
    assert.deepEqual(setWorkspaceRoots("p1", []), []);
    assert.deepEqual(listWorkspaceRoots(), {});
  });
});

test("a hand-edited file is read leniently and its other entries are kept on write", (t) => {
  withFixture(t, ({ path, folders }) => {
    writeFileSync(path, JSON.stringify({
      version: 1,
      planDir: "/plans",
      workspaceRoots: { good: [folders.alpha, "", 7], bad: "garbage", empty: [] },
    }), { mode: 0o600 });
    assert.deepEqual(getWorkspaceRoots("good"), [folders.alpha]);
    assert.deepEqual(getWorkspaceRoots("bad"), []);
    assert.deepEqual(listWorkspaceRoots(), { good: [folders.alpha] });

    setWorkspaceRoots("new", [folders.beta]);
    const after = readHarnessSettings();
    assert.equal(after.planDir, "/plans");
    // Only the edited key changed: the malformed entries are left for a person to look at.
    assert.deepEqual(after.workspaceRoots, { good: [folders.alpha, "", 7], bad: "garbage", empty: [], new: [folders.beta] });

    removeWorkspaceRoots("new");
    assert.deepEqual(readHarnessSettings().workspaceRoots, { good: [folders.alpha, "", 7], bad: "garbage", empty: [] });
  });
});

test("allWorkspaceRoots is the union of every project's roots in the allowed-roots slash form", (t) => {
  withFixture(t, ({ folders }) => {
    setWorkspaceRoots("p1", [folders.alpha, folders.beta]);
    setWorkspaceRoots("p2", [folders.beta, folders.gamma]);
    assert.deepEqual(
      [...allWorkspaceRoots()].sort(),
      [folders.alpha, folders.beta, folders.gamma].map(slashed).sort(),
    );
    for (const root of allWorkspaceRoots()) assert.equal(root.includes("\\"), false);
  });
});

test("allWorkspaceRoots remembers the settings for 5 s, and a set is visible at once", (t) => {
  withFixture(t, ({ path, folders }) => {
    setWorkspaceRoots("p1", [folders.alpha]);
    assert.deepEqual([...allWorkspaceRoots()], [slashed(folders.alpha)]);

    // A file written behind the module's back is not seen while the memo lives.
    writeFileSync(path, JSON.stringify({ version: 1, workspaceRoots: { p2: [folders.beta] } }), { mode: 0o600 });
    assert.deepEqual([...allWorkspaceRoots()], [slashed(folders.alpha)]);

    // Once the memo has expired, the file is read again.
    globalThis.__piWorkspaceRootsCache.expiresAt = Date.now() - 1;
    assert.deepEqual([...allWorkspaceRoots()], [slashed(folders.beta)]);

    // A set drops the memo: no 5 s wait for this process's own write.
    setWorkspaceRoots("p3", [folders.gamma]);
    assert.deepEqual(
      [...allWorkspaceRoots()].sort(),
      [folders.beta, folders.gamma].map(slashed).sort(),
    );

    // So does a remove.
    removeWorkspaceRoots("p2");
    assert.deepEqual([...allWorkspaceRoots()], [slashed(folders.gamma)]);
  });
});

test("invalidateAllowedRootsCache clears the allowed-roots memo on globalThis, as set and remove do", (t) => {
  withFixture(t, ({ folders }) => {
    globalThis.__piAllowedRootsCache = { roots: new Set(["/stale"]), expiresAt: Date.now() + 60_000 };
    invalidateAllowedRootsCache();
    assert.equal(globalThis.__piAllowedRootsCache, undefined);

    globalThis.__piAllowedRootsCache = { roots: new Set(["/stale"]), expiresAt: Date.now() + 60_000 };
    setWorkspaceRoots("p1", [folders.alpha]);
    assert.equal(globalThis.__piAllowedRootsCache, undefined);

    globalThis.__piAllowedRootsCache = { roots: new Set(["/stale"]), expiresAt: Date.now() + 60_000 };
    removeWorkspaceRoots("p1");
    assert.equal(globalThis.__piAllowedRootsCache, undefined);
  });
});

test("a refused write leaves the stored roots and the memos alone", (t) => {
  withFixture(t, ({ path, folders }) => {
    setWorkspaceRoots("p1", [folders.alpha]);
    allWorkspaceRoots();
    globalThis.__piAllowedRootsCache = { roots: new Set(["/kept"]), expiresAt: Date.now() + 60_000 };
    const before = readFileSync(path, "utf8");

    assert.throws(() => setWorkspaceRoots("p1", [folders.beta, "relative"]), /must be an absolute path/);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.deepEqual([...allWorkspaceRoots()], [slashed(folders.alpha)]);
    assert.deepEqual([...globalThis.__piAllowedRootsCache.roots], ["/kept"]);

    // A locked settings file surfaces as HarnessSettingsLockedError, with the memo still valid.
    mkdirSync(`${path}.lock`);
    t.after(() => rmSync(`${path}.lock`, { recursive: true, force: true }));
    assert.throws(() => setWorkspaceRoots("p1", [folders.beta]), HarnessSettingsLockedError);
    assert.equal(readFileSync(path, "utf8"), before);
  });
});
