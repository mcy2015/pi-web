import assert from "node:assert/strict";
import { execFileSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { getProjectTrustStatus } = await jiti.import("../project-trust.ts");
const { HARNESS_SETTINGS_VARIABLE } = await jiti.import("./harness-settings-file.ts");
const {
  clearProjectDefault,
  excludeProjectSettingsFromGit,
  getProjectDefault,
  listProjectDefaults,
  resolveProjectDefault,
  setProjectDefault,
  syncProjectSettingsFile,
} = await jiti.import("./project-defaults.ts");

function createFixture(t) {
  // Real paths: trust.json keys folders by them, and the temp folder is a link on macOS.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-project-defaults-trust-")));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, cwd, agentDir };
}

// The reason a project default is kept in pi-web's own settings file (lib/harness/
// project-defaults.ts) and resolved by pi-web, not left to the SDK's merged read of
// `<cwd>/.pi/settings.json`: the first attempt (da0af889, reverted in f407ec53) saved
// there and new sessions kept starting on the global default.
test("why the saved default cannot rely on the SDK's merged read: writing .pi/settings.json flips the folder to untrusted", (t) => {
  const { cwd, agentDir } = createFixture(t);

  // Before the save: a folder without `.pi/` needs no trust and is trusted, so the
  // write path, built from this status, lets the project write through.
  const before = getProjectTrustStatus(cwd, agentDir);
  assert.equal(before.requiresTrust, false);
  assert.equal(before.trusted, true);

  mkdirSync(join(cwd, ".pi"));
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ defaultProvider: "p", defaultModel: "m" }));

  // After the save: `settings.json` is a trust-requiring resource and no decision is
  // recorded, so the folder is untrusted from this moment on.
  const after = getProjectTrustStatus(cwd, agentDir);
  assert.equal(after.requiresTrust, true);
  assert.equal(after.trusted, false);

  // Every reader that passes the folder's decision (`GET /api/models`, `startRpcSession`)
  // then skips the file, so the saved default reads as absent…
  const ignored = SettingsManager.create(cwd, agentDir, { projectTrusted: after.trusted });
  assert.equal(ignored.getDefaultProvider(), undefined);
  assert.equal(ignored.getDefaultModel(), undefined);
  // …while a manager built a moment earlier, from the "before" status, still sees it.
  const through = SettingsManager.create(cwd, agentDir, { projectTrusted: before.trusted });
  assert.equal(through.getDefaultProvider(), "p");
  assert.equal(through.getDefaultModel(), "m");
});

/** A fresh harness settings file behind the environment variable the app reads. */
function withHarnessFile(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-project-defaults-store-")));
  const path = join(dir, "pi-web-harness.json");
  const previous = process.env[HARNESS_SETTINGS_VARIABLE];
  process.env[HARNESS_SETTINGS_VARIABLE] = path;
  t.after(() => {
    if (previous === undefined) delete process.env[HARNESS_SETTINGS_VARIABLE];
    else process.env[HARNESS_SETTINGS_VARIABLE] = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const project = (name) => {
    const root = join(dir, name);
    mkdirSync(root);
    return root;
  };
  return { dir, path, project, harness: () => JSON.parse(readFileSync(path, "utf8")) };
}

const M1 = { provider: "zai-coding-cn", modelId: "glm-5.4" };
const M2 = { provider: "strata", modelId: "strata-a" };
const piDefault = (model, thinkingLevel) => ({
  getDefaultProvider: () => model?.provider,
  getDefaultModel: () => model?.modelId,
  getDefaultThinkingLevel: () => thinkingLevel,
});
const allOffered = () => true;

test("a saved default is kept under its project key and read back by that folder only", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  const beta = project("beta");

  const { key, entry, sync, exclude } = await setProjectDefault(alpha, { model: M1, thinkingLevel: "high" });
  assert.deepEqual(entry, { root: alpha, model: M1, thinkingLevel: "high" });
  assert.equal(sync.ok, true);
  assert.equal(exclude.ok, true);
  assert.deepEqual(getProjectDefault(alpha), entry);
  assert.equal(getProjectDefault(beta), undefined);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(alpha, ".pi", "settings.json"), "utf8"))).sort(), [
    "defaultModel",
    "defaultProvider",
    "defaultThinkingLevel",
  ]);
  assert.ok(key);
});

test("a save is partial: a field left out keeps its value, a null level removes it, and a first save needs a model", async (t) => {
  const { project, path } = withHarnessFile(t);
  const alpha = project("alpha");
  await setProjectDefault(alpha, { model: M1, thinkingLevel: "high" });
  await setProjectDefault(alpha, { model: M2 });
  assert.deepEqual(getProjectDefault(alpha), { root: alpha, model: M2, thinkingLevel: "high" });
  await setProjectDefault(alpha, { thinkingLevel: null });
  assert.deepEqual(getProjectDefault(alpha), { root: alpha, model: M2 });

  const beta = project("beta");
  await assert.rejects(setProjectDefault(beta, { thinkingLevel: "low" }), /A model is required/);
  assert.equal(getProjectDefault(beta), undefined);
  assert.equal(existsSync(join(beta, ".pi")), false);
  assert.equal(listProjectDefaults().length, 1);
  assert.equal(existsSync(path), true);
});

test("clearing removes the entry, its copy's three keys, and an emptied file and folder", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  const beta = project("beta");
  // A project file the user wrote themselves, with keys of their own.
  mkdirSync(join(beta, ".pi"));
  writeFileSync(join(beta, ".pi", "settings.json"), JSON.stringify({ packages: ["npm:x"], defaultProvider: "old", defaultModel: "one" }));
  await setProjectDefault(alpha, { model: M1 });
  await setProjectDefault(beta, { model: M2 });
  assert.equal(JSON.parse(readFileSync(join(beta, ".pi", "settings.json"), "utf8")).packages[0], "npm:x");

  const clearedA = await clearProjectDefault(alpha);
  assert.deepEqual(clearedA, { cleared: true, sync: { ok: true } });
  assert.equal(existsSync(join(alpha, ".pi")), false, "the folder pi-web created goes with its empty file");
  const clearedB = await clearProjectDefault(beta);
  assert.equal(clearedB.cleared, true);
  assert.deepEqual(JSON.parse(readFileSync(join(beta, ".pi", "settings.json"), "utf8")), { packages: ["npm:x"] });

  assert.deepEqual(await clearProjectDefault(alpha), { cleared: false, sync: { ok: true } });
  assert.equal(existsSync(join(alpha, ".pi")), false, "clearing a folder without a copy creates nothing");
  assert.deepEqual(listProjectDefaults(), []);
});

test("listProjectDefaults reports a gone folder and a copy that drifted", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  const beta = project("beta");
  await setProjectDefault(alpha, { model: M1 });
  await setProjectDefault(beta, { model: M2 });
  writeFileSync(join(beta, ".pi", "settings.json"), JSON.stringify({ defaultProvider: "other", defaultModel: "thing" }));
  rmSync(alpha, { recursive: true, force: true });

  const listed = listProjectDefaults();
  assert.equal(listed.length, 2);
  assert.deepEqual(listed.find((entry) => entry.root === alpha), {
    key: listed.find((entry) => entry.root === alpha).key, root: alpha, model: M1, rootExists: false, projectFile: "missing",
  });
  assert.equal(listed.find((entry) => entry.root === beta).projectFile, "differs");
});

test("a save re-syncs a copy that drifted, and never replaces a file it cannot parse", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  const beta = project("beta");
  await setProjectDefault(alpha, { model: M1 });
  writeFileSync(join(alpha, ".pi", "settings.json"), JSON.stringify({ defaultProvider: "other", defaultModel: "thing", keep: 1 }));
  await setProjectDefault(alpha, { model: M1 });
  assert.deepEqual(JSON.parse(readFileSync(join(alpha, ".pi", "settings.json"), "utf8")), {
    defaultProvider: M1.provider, defaultModel: M1.modelId, keep: 1,
  });
  assert.equal(listProjectDefaults()[0].projectFile, "synced");

  mkdirSync(join(beta, ".pi"));
  writeFileSync(join(beta, ".pi", "settings.json"), "{not json");
  const saved = await setProjectDefault(beta, { model: M2 });
  assert.equal(saved.sync.ok, false);
  assert.match(saved.sync.error, /cannot be parsed/);
  assert.equal(readFileSync(join(beta, ".pi", "settings.json"), "utf8"), "{not json");
  assert.deepEqual(getProjectDefault(beta)?.model, M2, "the default itself is saved regardless");
});

test("syncProjectSettingsFile writes nothing when the keys already match", (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  const entry = { root: alpha, model: M1 };
  syncProjectSettingsFile(alpha, entry);
  const first = statSync(join(alpha, ".pi", "settings.json")).mtimeMs;
  // The same content again: the file is not rewritten (an atomic rewrite would bump mtime).
  const result = syncProjectSettingsFile(alpha, entry);
  assert.deepEqual(result, { ok: true });
  assert.equal(statSync(join(alpha, ".pi", "settings.json")).mtimeMs, first);
});

test("a project settings file another process holds fails fast without touching the file", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  mkdirSync(join(alpha, ".pi"));
  const path = join(alpha, ".pi", "settings.json");
  // proper-lockfile's lock is a directory beside the file; a fresh one is not stale.
  mkdirSync(`${path}.lock`);
  assert.match(syncProjectSettingsFile(alpha, { root: alpha, model: M1 }).error ?? "", /busy/);
  assert.equal(existsSync(path), false);

  const saved = await setProjectDefault(alpha, { model: M1 });
  assert.equal(saved.sync.ok, false, "a held copy is a failed copy, not a failed save");
  assert.deepEqual(getProjectDefault(alpha)?.model, M1);
  assert.equal(existsSync(path), false);
  rmSync(`${path}.lock`, { recursive: true, force: true });
  assert.equal((await setProjectDefault(alpha, { model: M1 })).sync.ok, true, "the next save syncs it");
  assert.equal(existsSync(path), true);
});

test("the copy stays out of git status through info/exclude, once, and a folder outside a repository needs nothing", async (t) => {
  const { project } = withHarnessFile(t);
  const repo = project("repo");
  execFileSync("git", ["init", "-q", repo]);
  const exclude = join(repo, ".git", "info", "exclude");
  writeFileSync(exclude, "# my excludes\n/build");

  await setProjectDefault(repo, { model: M1 });
  assert.equal(readFileSync(exclude, "utf8"), "# my excludes\n/build\n/.pi/settings.json\n");
  assert.equal(execFileSync("git", ["-C", repo, "status", "--short", "--untracked-files=all"], { encoding: "utf8" }), "");
  await setProjectDefault(repo, { model: M2 });
  assert.equal(readFileSync(exclude, "utf8").split("/.pi/settings.json").length, 2, "not appended twice");

  const plain = project("plain");
  assert.deepEqual(await excludeProjectSettingsFromGit(plain), { ok: true });

  // A default saved for a subfolder writes its copy there, but the anchored pattern
  // would not match it, so the excludes are left alone and the result says why.
  const sub = join(repo, "packages", "core");
  mkdirSync(sub, { recursive: true });
  const inSub = await setProjectDefault(sub, { model: M1 });
  assert.equal(inSub.exclude.ok, true);
  assert.equal(inSub.exclude.note, "subfolder");
  assert.equal(readFileSync(exclude, "utf8").split("/.pi/settings.json").length, 2);
  assert.equal(existsSync(join(sub, ".pi", "settings.json")), true);
});

test("a folder reached through a link or spelled with another case is the same project", async (t) => {
  const { dir, project } = withHarnessFile(t);
  const alpha = project("alpha");
  const link = join(dir, "link-to-alpha");
  symlinkSync(alpha, link);
  await setProjectDefault(alpha, { model: M1 });
  assert.deepEqual(getProjectDefault(link), getProjectDefault(alpha));
  assert.deepEqual(resolveProjectDefault(link, { offered: allOffered, settings: piDefault(M2) }), {
    source: "project", model: M1,
  });
  // The key is real-path based, so clearing through the link clears the same entry.
  assert.equal((await clearProjectDefault(link)).cleared, true);
  assert.equal(getProjectDefault(alpha), undefined);
});

test("a save that replaces values the user had written themselves names them", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  mkdirSync(join(alpha, ".pi"));
  writeFileSync(join(alpha, ".pi", "settings.json"), JSON.stringify({ defaultProvider: "old", defaultModel: "one", defaultThinkingLevel: "low", keep: 1 }));
  const first = await setProjectDefault(alpha, { model: M1 });
  // The saved entry has no level, so the hand-written one goes too, and is named with the rest.
  assert.deepEqual(first.sync.replaced, ["defaultProvider", "defaultModel", "defaultThinkingLevel"]);
  assert.deepEqual(JSON.parse(readFileSync(join(alpha, ".pi", "settings.json"), "utf8")), {
    defaultProvider: M1.provider, defaultModel: M1.modelId, keep: 1,
  });
  const again = await setProjectDefault(alpha, { model: M1 });
  assert.equal(again.sync.replaced, undefined, "nothing is replaced the second time");
});

test("resolveProjectDefault answers the saved default for that folder exactly, else pi's own", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  const sub = join(alpha, "web");
  mkdirSync(sub);
  await setProjectDefault(alpha, { model: M1, thinkingLevel: "high" });

  assert.deepEqual(resolveProjectDefault(alpha, { offered: allOffered, settings: piDefault(M2) }), {
    source: "project", model: M1, thinkingLevel: "high",
  });
  assert.deepEqual(resolveProjectDefault(`${alpha}/`, { offered: allOffered, settings: piDefault(M2) }), {
    source: "project", model: M1, thinkingLevel: "high",
  }, "a trailing separator is the same folder");
  assert.deepEqual(resolveProjectDefault(sub, { offered: allOffered, settings: piDefault(M2, "low") }), {
    source: "settings", model: M2, thinkingLevel: "low",
  }, "a subfolder keeps pi's default");
});

test("a saved model nothing offers in the folder falls back to pi's default and says so", async (t) => {
  const { project } = withHarnessFile(t);
  const alpha = project("alpha");
  const beta = project("beta");
  await setProjectDefault(alpha, { model: M1, thinkingLevel: "high" });

  assert.deepEqual(resolveProjectDefault(alpha, { offered: (model) => model.modelId !== M1.modelId, settings: piDefault(M2, "low") }), {
    source: "settings", model: M2, thinkingLevel: "low", unavailableProjectModel: M1,
  });
  assert.deepEqual(resolveProjectDefault(beta, { offered: allOffered, settings: piDefault(undefined) }), { source: "settings" });
});
