import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

// startRpcSession() builds real SDK sessions here; keep them out of ~/.pi. The project
// defaults live in a fresh harness settings file per case, behind the variable the app reads,
// so a project's own `.pi/settings.json` (written as the CLI's copy) is the only thing that
// reaches a folder, and no trust decision is ever recorded (lib/harness/project-defaults.ts).
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const jitiSettings = await createJiti(import.meta.url).import("./harness/harness-settings-file.ts");
const HARNESS_SETTINGS_VARIABLE = jitiSettings.HARNESS_SETTINGS_VARIABLE;
const originalHarness = process.env[HARNESS_SETTINGS_VARIABLE];
const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-project-default-session-")));
process.env.HOME = root;
process.env.USERPROFILE = root;

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { setProjectDefault } = await jiti.import("./harness/project-defaults.ts");
const { startRpcSession } = await jiti.import("./rpc-manager.ts");

after(async () => {
  for (const [key, value] of [
    ["PI_CODING_AGENT_DIR", originalAgentDir],
    ["HOME", originalHome],
    ["USERPROFILE", originalUserProfile],
    [HARNESS_SETTINGS_VARIABLE, originalHarness],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
});

// Two models.json providers, both reasoning-capable, so the level a session starts on shows.
const MODELS_JSON = {
  providers: {
    local: {
      baseUrl: "http://127.0.0.1:9",
      apiKey: "dummy",
      api: "openai-completions",
      models: [
        { id: "local-model", name: "Local", reasoning: true, input: ["text"], contextWindow: 1000, maxTokens: 100 },
        { id: "local-think", name: "Local Think", reasoning: true, input: ["text"], contextWindow: 1000, maxTokens: 100 },
      ],
    },
    other: {
      baseUrl: "http://127.0.0.1:9",
      apiKey: "dummy",
      api: "openai-completions",
      models: [{ id: "other-model", name: "Other", reasoning: true, input: ["text"], contextWindow: 1000, maxTokens: 100 }],
    },
  },
};

/** An agent dir whose global default is `local/local-think`, a project folder under it, and a fresh harness file. */
async function fixture(settings = {}) {
  const dir = await mkdtemp(join(root, "case-"));
  const agentDir = join(dir, "agent");
  const project = join(dir, "project");
  const sub = join(project, "packages", "core");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env[HARNESS_SETTINGS_VARIABLE] = join(dir, "pi-web-harness.json");
  for (const folder of [agentDir, sub]) await mkdir(folder, { recursive: true });
  await writeFile(join(agentDir, "models.json"), JSON.stringify(MODELS_JSON));
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "local",
    defaultModel: "local-think",
    ...settings,
  }));
  return { dir, agentDir, project, sub };
}

async function start(t, cwd, options = {}) {
  const { session } = await startRpcSession(`__new__${randomUUID()}`, "", cwd, options);
  t.after(() => session.shutdown());
  return {
    model: `${session.inner.model?.provider}/${session.inner.model?.id}`,
    thinkingLevel: session.inner.thinkingLevel,
  };
}

const PROJECT_MODEL = { provider: "other", modelId: "other-model" };

test("a new session asking for no model starts on the project's default; a subfolder keeps pi's own", async (t) => {
  const { project, sub } = await fixture();
  await setProjectDefault(project, { model: PROJECT_MODEL });

  assert.deepEqual(await start(t, project), { model: "other/other-model", thinkingLevel: "medium" });
  assert.deepEqual(await start(t, sub), { model: "local/local-think", thinkingLevel: "medium" });
});

test("an explicit pick still wins over the project's default, and its level is not the project's", async (t) => {
  const { project } = await fixture();
  await setProjectDefault(project, { model: PROJECT_MODEL, thinkingLevel: "high" });

  const picked = await start(t, project, { initialModel: { provider: "local", modelId: "local-model" } });
  assert.equal(picked.model, "local/local-model");
  assert.equal(picked.thinkingLevel, "medium", "the project's level was saved for its model, not this one");

  const leveled = await start(t, project, { initialModel: PROJECT_MODEL, thinkingLevel: "low" });
  assert.equal(leveled.model, "other/other-model");
  assert.equal(leveled.thinkingLevel, "low", "an explicit level wins too");
});

test("the project's level applies on its model after the model's own saved level and the global default", async (t) => {
  const savedOnModel = await fixture({ modelThinkingLevels: { "other/other-model": "low" } });
  await setProjectDefault(savedOnModel.project, { model: PROJECT_MODEL, thinkingLevel: "high" });
  assert.equal((await start(t, savedOnModel.project)).thinkingLevel, "low", "modelThinkingLevels first");

  const withGlobal = await fixture({ defaultThinkingLevel: "medium" });
  await setProjectDefault(withGlobal.project, { model: PROJECT_MODEL, thinkingLevel: "high" });
  assert.equal((await start(t, withGlobal.project)).thinkingLevel, "high", "the project's level over the global default");

  const none = await fixture({ defaultThinkingLevel: "medium" });
  await setProjectDefault(none.project, { model: PROJECT_MODEL });
  assert.equal((await start(t, none.project)).thinkingLevel, "medium", "no project level: pi's own default");
});

test("a project model outside enabledModels is passed over for pi's default, never the first scoped model", async (t) => {
  // `other/other-model` exists and is signed in, but the scope leaves it out; the first scoped
  // model is `local/local-model`, pi's default `local/local-think`.
  const { project } = await fixture({ enabledModels: ["local/*"] });
  await setProjectDefault(project, { model: PROJECT_MODEL });
  assert.deepEqual(await start(t, project), { model: "local/local-think", thinkingLevel: "medium" });
});

test("the copy written for the pi CLI needs no trust decision and never reaches the session itself", async (t) => {
  const { project, agentDir } = await fixture();
  await setProjectDefault(project, { model: PROJECT_MODEL });
  assert.equal(existsSync(join(project, ".pi", "settings.json")), true);
  assert.equal(existsSync(join(agentDir, "trust.json")), false, "no trust decision is recorded");
  // With the project default cleared, the copy alone (untrusted, as pi-web sees it) starts nothing.
  const { clearProjectDefault } = await jiti.import("./harness/project-defaults.ts");
  await clearProjectDefault(project);
  assert.equal(existsSync(join(project, ".pi")), false, "the cleared copy goes with its folder");
  assert.equal((await start(t, project)).model, "local/local-think");
});
