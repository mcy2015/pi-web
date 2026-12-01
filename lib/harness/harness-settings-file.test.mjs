import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  HARNESS_SETTINGS_VARIABLE,
  HarnessSettingsLockedError,
  harnessSettingsPath,
  readHarnessSettings,
  updateHarnessSettings,
} = await jiti.import("./harness-settings-file.ts");

/** A fresh settings file per test, selected through the environment variable the way the app selects it. */
function withSettingsFile(t, run) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-harness-settings-"));
  const path = join(dir, "pi-web-harness.json");
  const previous = { [HARNESS_SETTINGS_VARIABLE]: process.env[HARNESS_SETTINGS_VARIABLE] };
  process.env[HARNESS_SETTINGS_VARIABLE] = path;
  t.after(() => {
    if (previous[HARNESS_SETTINGS_VARIABLE] === undefined) delete process.env[HARNESS_SETTINGS_VARIABLE];
    else process.env[HARNESS_SETTINGS_VARIABLE] = previous[HARNESS_SETTINGS_VARIABLE];
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, path, run: () => run({ dir, path }) };
}

function fileMode(path) {
  return statSync(path).mode & 0o777;
}

test("the path is the environment variable's, else <agentDir>/pi-web-harness.json", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-harness-settings-"));
  const previous = {
    [HARNESS_SETTINGS_VARIABLE]: process.env[HARNESS_SETTINGS_VARIABLE],
    PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  };
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  delete process.env[HARNESS_SETTINGS_VARIABLE];
  process.env.PI_CODING_AGENT_DIR = dir;
  assert.equal(harnessSettingsPath(), join(dir, "pi-web-harness.json"));

  const override = join(dir, "elsewhere", "harness.json");
  process.env[HARNESS_SETTINGS_VARIABLE] = `  ${override}  `;
  assert.equal(harnessSettingsPath(), override);
});

test("a missing file reads as the defaults and is not created", (t) => {
  withSettingsFile(t, ({ path }) => {
    assert.deepEqual(readHarnessSettings(), { version: 1 });
    assert.equal(existsSync(path), false);
  });
});

test("update writes what mutate produced, reads it back, and creates the folder with mode 0600", (t) => {
  withSettingsFile(t, ({ path }) => {
    const written = updateHarnessSettings((draft) => {
      draft.planDir = "/tmp/plans";
      draft.trustedChecks = ["npm test"];
      draft.workspaceRoots = { "/proj": ["/a", "/b"] };
      draft.custom = { nested: true };
    });
    assert.deepEqual(written, {
      version: 1,
      planDir: "/tmp/plans",
      trustedChecks: ["npm test"],
      workspaceRoots: { "/proj": ["/a", "/b"] },
      custom: { nested: true },
    });
    assert.deepEqual(readHarnessSettings(), written);
    // Pretty-printed JSON with a trailing newline, readable by the owner only.
    assert.equal(readFileSync(path, "utf8"), `${JSON.stringify(written, null, 2)}\n`);
    assert.equal(fileMode(path), 0o600);
  });
});

test("an update to a nested folder creates it, and the file is private there too", (t) => {
  withSettingsFile(t, ({ dir }) => {
    const nested = join(dir, "nested", "deeper", "pi-web-harness.json");
    process.env[HARNESS_SETTINGS_VARIABLE] = nested;
    updateHarnessSettings((draft) => { draft.planDir = "/tmp/plans"; }, nested);
    assert.equal(fileMode(nested), 0o600);
    assert.deepEqual(readHarnessSettings(nested), { version: 1, planDir: "/tmp/plans" });
  });
});

test("unknown keys of a valid file survive an update", (t) => {
  withSettingsFile(t, ({ path }) => {
    writeFileSync(path, JSON.stringify({ version: 1, futureThing: { a: 1 }, planDir: "/old" }), { mode: 0o600 });
    const written = updateHarnessSettings((draft) => { draft.planDir = "/new"; });
    assert.deepEqual(written, { version: 1, futureThing: { a: 1 }, planDir: "/new" });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), written);
  });
});

test("a file with a byte-order mark is read, not set aside", (t) => {
  withSettingsFile(t, ({ dir, path }) => {
    writeFileSync(path, `\uFEFF${JSON.stringify({ version: 1, planDir: "/plans" })}`, { mode: 0o600 });
    assert.deepEqual(readHarnessSettings(), { version: 1, planDir: "/plans" });
    assert.equal(readdirSync(dir).some((name) => name.includes(".corrupt-")), false);
  });
});

test("an unparsable file is set aside, reads as the defaults, and the next write starts fresh", (t) => {
  withSettingsFile(t, ({ dir, path }) => {
    writeFileSync(path, "{ not json", { mode: 0o600 });
    assert.deepEqual(readHarnessSettings(), { version: 1 });
    const backup = readdirSync(dir).find((name) => name.startsWith("pi-web-harness.json.corrupt-"));
    assert.ok(backup, "a corrupt backup was created beside the file");
    assert.equal(readFileSync(join(dir, backup), "utf8"), "{ not json");
    assert.equal(existsSync(path), false);

    const written = updateHarnessSettings((draft) => { draft.planDir = "/plans"; });
    assert.deepEqual(written, { version: 1, planDir: "/plans" });
    assert.deepEqual(readHarnessSettings(), { version: 1, planDir: "/plans" });
    // Reading it again does not move the fresh file: only the one bad file was set aside.
    assert.equal(readdirSync(dir).filter((name) => name.includes(".corrupt-")).length, 1);
  });
});

test("a file whose root is not an object is treated as corrupt", (t) => {
  for (const text of ["[1, 2]", "\"settings\"", "null", "42"]) {
    withSettingsFile(t, ({ dir, path }) => {
      writeFileSync(path, text, { mode: 0o600 });
      assert.deepEqual(readHarnessSettings(), { version: 1 }, text);
      assert.ok(readdirSync(dir).some((name) => name.startsWith("pi-web-harness.json.corrupt-")), text);
      assert.equal(existsSync(path), false, text);
    });
  }
});

test("a mutate that throws writes nothing and releases the lock", (t) => {
  withSettingsFile(t, ({ path }) => {
    updateHarnessSettings((draft) => { draft.planDir = "/keep"; });
    const before = readFileSync(path, "utf8");
    assert.throws(() => updateHarnessSettings(() => { throw new Error("nope"); }), /nope/);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.equal(existsSync(`${path}.lock`), false);
  });
});

test("a lock another process holds fails fast without touching the file", (t) => {
  withSettingsFile(t, ({ path }) => {
    updateHarnessSettings((draft) => { draft.planDir = "/keep"; });
    const before = readFileSync(path, "utf8");
    // proper-lockfile's lock is a directory beside the file; a fresh one is not stale.
    mkdirSync(`${path}.lock`);
    t.after(() => rmSync(`${path}.lock`, { recursive: true, force: true }));
    assert.throws(() => updateHarnessSettings((draft) => { draft.planDir = "/other"; }), HarnessSettingsLockedError);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.equal(readHarnessSettings().planDir, "/keep");
  });
});
