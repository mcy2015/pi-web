import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { invalidateModelRuntimeWithExtensions } = await jiti.import("../../../../lib/model-runtime.ts");
const { invalidateModelsCache } = await jiti.import("../../../../lib/models-cache.ts");
const { HARNESS_SETTINGS_VARIABLE } = await jiti.import("../../../../lib/harness/harness-settings-file.ts");
const { getProjectDefault } = await jiti.import("../../../../lib/harness/project-defaults.ts");
const { GET, PUT, DELETE } = await jiti.import("./route.ts");

const call = (method, body) => method(new Request("http://localhost/api/harness/project-defaults", {
  method: method === PUT ? "PUT" : method === DELETE ? "DELETE" : "GET",
  headers: { host: "localhost", "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}));

/**
 * A temporary agent dir with one models.json provider (`acme`, two models) and a second
 * provider (`other`), two project folders in the allowed roots, and a fresh harness
 * settings file behind the environment variable the app reads.
 */
function withFixture(t, run) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-project-defaults-route-")));
  const agentDir = join(root, "agent");
  const alpha = join(root, "alpha");
  const beta = join(root, "beta");
  const harnessPath = join(root, "pi-web-harness.json");
  for (const dir of [agentDir, alpha, beta]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      acme: {
        baseUrl: "https://example.invalid/v1",
        apiKey: "sk-test",
        api: "openai-completions",
        models: [{ id: "one", name: "Acme One" }, { id: "two", name: "Acme Two" }],
      },
      other: {
        baseUrl: "https://example.invalid/v1",
        apiKey: "sk-test",
        api: "openai-completions",
        models: [{ id: "thing", name: "Other Thing" }],
      },
    },
  }));
  const previous = {
    agentDir: process.env.PI_CODING_AGENT_DIR,
    offline: process.env.PI_OFFLINE,
    harness: process.env[HARNESS_SETTINGS_VARIABLE],
  };
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
  process.env[HARNESS_SETTINGS_VARIABLE] = harnessPath;
  invalidateModelRuntimeWithExtensions();
  invalidateModelsCache();
  t.after(() => {
    for (const [key, value] of [["PI_CODING_AGENT_DIR", previous.agentDir], ["PI_OFFLINE", previous.offline], [HARNESS_SETTINGS_VARIABLE, previous.harness]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    invalidateModelRuntimeWithExtensions();
    invalidateModelsCache();
    rmSync(root, { recursive: true, force: true });
  });
  return run({ root, agentDir, alpha, beta, harnessPath });
}

const M1 = { provider: "acme", modelId: "one" };

test("PUT saves the default, copies it into the project, and GET lists it; DELETE clears both", async (t) => withFixture(t, async ({ alpha, beta, harnessPath }) => {
  allowFileRoot(alpha);
  allowFileRoot(beta);

  const saved = await call(PUT, { cwd: alpha, model: M1, thinkingLevel: "high" });
  assert.equal(saved.status, 200);
  const { data } = await saved.json();
  assert.equal(data.entry.model.provider, "acme");
  assert.equal(data.entry.model.modelId, "one");
  assert.equal(data.entry.thinkingLevel, "high");
  assert.equal(data.sync.ok, true);
  assert.equal(data.exclude.ok, true);
  assert.equal(existsSync(join(alpha, ".pi", "settings.json")), true);
  assert.equal(JSON.parse(readFileSync(join(alpha, ".pi", "settings.json"), "utf8")).defaultModel, "one");
  assert.equal(JSON.parse(readFileSync(harnessPath, "utf8")).projectDefaults[data.key].model.modelId, "one");

  const listed = await call(GET);
  assert.equal(listed.status, 200);
  const { data: list } = await listed.json();
  assert.equal(list.projects.length, 1);
  assert.equal(list.projects[0].root, alpha);
  assert.equal(list.projects[0].projectFile, "synced");

  const cleared = await call(DELETE, { cwd: alpha });
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json()).data, { cleared: true, sync: { ok: true } });
  assert.equal(existsSync(join(alpha, ".pi")), false);
  assert.equal(getProjectDefault(alpha), undefined);
  assert.deepEqual((await (await call(DELETE, { cwd: alpha })).json()).data.cleared, false);
}));

test("a thinkingLevel alone changes a saved entry and is refused for a folder without one", async (t) => withFixture(t, async ({ alpha, beta }) => {
  allowFileRoot(alpha);
  allowFileRoot(beta);

  const refused = await call(PUT, { cwd: beta, thinkingLevel: "low" });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /A model is required/);

  assert.equal((await call(PUT, { cwd: alpha, model: M1 })).status, 200);
  const leveled = await call(PUT, { cwd: alpha, thinkingLevel: "low" });
  assert.equal(leveled.status, 200);
  assert.deepEqual((await leveled.json()).data.entry, {
    root: alpha, model: M1, thinkingLevel: "low",
  });
  const cleared = await call(PUT, { cwd: alpha, thinkingLevel: null });
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json()).data.entry, { root: alpha, model: M1 });
}));

test("a model the folder's selector does not offer is 404, as for the global default", async (t) => withFixture(t, async ({ alpha, agentDir }) => {
  allowFileRoot(alpha);

  const unknown = await call(PUT, { cwd: alpha, model: { provider: "acme", modelId: "nope" } });
  assert.equal(unknown.status, 404);
  assert.match((await unknown.json()).error, /Model not available: acme\/nope/);

  const other = await call(PUT, { cwd: alpha, model: { provider: "other", modelId: "thing" } });
  assert.equal(other.status, 200, "a second provider's model is as good");

  // A scope that leaves the model out makes it unavailable, though it exists.
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: ["acme/one"] }));
  const scoped = await call(PUT, { cwd: alpha, model: { provider: "acme", modelId: "two" } });
  assert.equal(scoped.status, 404);
  const inScope = await call(PUT, { cwd: alpha, model: M1 });
  assert.equal(inScope.status, 200);
}));

test("bad requests are named: relative, missing, not a folder, outside the roots, wrong shapes", async (t) => withFixture(t, async ({ alpha, root }) => {
  allowFileRoot(alpha);
  writeFileSync(join(root, "a-file"), "");

  const cases = [
    [{ cwd: "relative/path" }, 400, /absolute/],
    [{ cwd: join(root, "missing") }, 400, /does not exist/],
    [{ cwd: join(root, "a-file") }, 400, /not a directory/],
    [{ model: M1 }, 400, /cwd is required/],
    [{}, 400, /cwd is required/],
    [{ cwd: alpha }, 400, /Nothing to save/],
    [{ cwd: alpha, model: { provider: "acme" } }, 400, /provider and a modelId/],
    [{ cwd: alpha, model: M1, thinkingLevel: "sideways" }, 400, /Invalid thinking level/],
  ];
  for (const [body, status, pattern] of cases) {
    const res = await call(PUT, body);
    assert.equal(res.status, status, JSON.stringify(body));
    assert.match((await res.json()).error, pattern, JSON.stringify(body));
  }

  const outside = await call(PUT, { cwd: tmpdir(), model: M1 });
  assert.equal(outside.status, 403);
  const outsideDelete = await call(DELETE, { cwd: tmpdir() });
  assert.equal(outsideDelete.status, 403);
  assert.equal(getProjectDefault(alpha), undefined);
}));

test("a project whose folder is gone can still be cleared; a relative or foreign path cannot", async (t) => withFixture(t, async ({ alpha, root }) => {
  allowFileRoot(alpha);
  assert.equal((await call(PUT, { cwd: alpha, model: M1 })).status, 200);
  rmSync(alpha, { recursive: true, force: true });

  // Still listed, as gone; the clear must not need the folder back.
  assert.equal((await (await call(GET)).json()).data.projects[0].rootExists, false);
  const cleared = await call(DELETE, { cwd: alpha });
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json()).data, { cleared: true, sync: { ok: true } });
  assert.equal((await (await call(GET)).json()).data.projects.length, 0);

  assert.equal((await call(DELETE, { cwd: join(root, "missing") })).status, 403, "a path outside the roots stays refused");
  assert.equal((await call(DELETE, { cwd: "relative/missing" })).status, 400);
}));

test("a harness settings file another process holds answers 503 and writes nothing", async (t) => withFixture(t, async ({ alpha, harnessPath }) => {
  allowFileRoot(alpha);
  // proper-lockfile's lock is a directory beside the file; a fresh one is not stale.
  mkdirSync(`${harnessPath}.lock`);
  try {
    const res = await call(PUT, { cwd: alpha, model: M1 });
    assert.equal(res.status, 503);
    assert.equal(existsSync(harnessPath), false);
  } finally {
    rmSync(`${harnessPath}.lock`, { recursive: true, force: true });
  }
  assert.equal((await call(PUT, { cwd: alpha, model: M1 })).status, 200);
}));
