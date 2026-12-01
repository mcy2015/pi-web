import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { MAX_EXTRA_ROOT_FILES, dirName, mergeRootListings } = await jiti.import("./workspace-index.ts");

const always = () => true;

/** A listing whose files are `main-0 … main-<n-1>`. */
function listing(prefix, count, extra = {}) {
  return { files: Array.from({ length: count }, (_, i) => `${prefix}-${i}`), hardTruncated: false, ...extra };
}

test("dirName is the last segment of a path, whichever separator", () => {
  assert.equal(dirName("/work/shared"), "shared");
  assert.equal(dirName("C:\\work\\shared"), "shared");
  assert.equal(dirName("/work/shared/"), "shared");
  assert.equal(dirName("/"), "/");
});

test("without an extra root the cwd's listing is returned as it is", async () => {
  const main = listing("src", 3);
  const merged = await mergeRootListings("/work/app", [], () => main, always);
  assert.equal(merged, main);
});

test("a refused root is neither listed nor merged", async () => {
  const listed = [];
  const merged = await mergeRootListings(
    "/work/app", ["/elsewhere/shared"], (root) => { listed.push(root); return listing("a", 1); }, () => false,
  );
  assert.deepEqual(listed, ["/work/app"]);
  assert.deepEqual(merged, listing("a", 1));
});

test("extra roots follow the cwd, in order, each under its directory name", async () => {
  const byRoot = { "/work/app": listing("src", 2), "/elsewhere/shared": ["lib/a.ts", "lib/b.ts"], "/other/docs": ["readme.md"] };
  const merged = await mergeRootListings(
    "/work/app", ["/elsewhere/shared", "/other/docs"],
    (root) => { const l = byRoot[root]; return Array.isArray(l) ? { files: l, hardTruncated: false } : l; },
    always,
  );
  assert.deepEqual(merged.files, [
    "src-0", "src-1",
    "shared/lib/a.ts", "shared/lib/b.ts",
    "docs/readme.md",
  ]);
  assert.equal(merged.hardTruncated, false);
});

test("a name the cwd already answers to makes the root an absolute prefix", async () => {
  const byRoot = {
    // The cwd is /work/app; a top-level `shared/` folder here takes `shared`, while a
    // top-level file `lib.ts` does not take `lib.ts/` (nothing answers to that path).
    "/work/app": ["app/main.ts", "shared/local.ts", "lib.ts"],
    "/elsewhere/shared": ["extra.ts"],
    "/elsewhere/lib.ts": ["note.md"],
    "/elsewhere/app": ["sibling.ts"],
  };
  const merged = await mergeRootListings(
    "/work/app", Object.keys(byRoot).slice(1),
    (root) => ({ files: [...byRoot[root]], hardTruncated: false }),
    always,
  );
  assert.deepEqual(merged.files, [
    "app/main.ts", "shared/local.ts", "lib.ts",
    "/elsewhere/shared/extra.ts",
    "lib.ts/note.md",
    "/elsewhere/app/sibling.ts",
  ]);
});

test("a second root with the same name as an earlier one is absolute", async () => {
  const byRoot = { "/work/app": [], "/a/shared": ["one.ts"], "/b/shared": ["two.ts"] };
  const merged = await mergeRootListings(
    "/work/app", ["/a/shared", "/b/shared"],
    (root) => ({ files: [...byRoot[root]], hardTruncated: false }),
    always,
  );
  assert.deepEqual(merged.files, ["shared/one.ts", "/b/shared/two.ts"]);
});

test("an extra root is cut at MAX_EXTRA_ROOT_FILES and the result reports truncation", async () => {
  const extra = listing("x", MAX_EXTRA_ROOT_FILES + 5);
  const merged = await mergeRootListings(
    "/work/app", ["/elsewhere/big"], (root) => (root === "/work/app" ? listing("src", 1) : extra), always,
  );
  assert.equal(merged.files.length, 1 + MAX_EXTRA_ROOT_FILES);
  assert.equal(merged.files[0], "src-0");
  assert.equal(merged.files.at(-1), `big/x-${MAX_EXTRA_ROOT_FILES - 1}`);
  assert.equal(merged.hardTruncated, true);
});

test("a listing that was already truncated keeps reporting it", async () => {
  const merged = await mergeRootListings(
    "/work/app", ["/elsewhere/shared"],
    (root) => (root === "/work/app" ? listing("src", 1) : listing("x", 2, { hardTruncated: true })),
    always,
  );
  assert.deepEqual(merged.files, ["src-0", "shared/x-0", "shared/x-1"]);
  assert.equal(merged.hardTruncated, true);
});
