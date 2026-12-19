import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

// `GET /api/models` answers the default a new session starts on, which is the project's own
// when the folder has one (lib/harness/project-defaults.ts); the star keeps marking the
// global save. Real SDK runtimes, a temporary agent dir with two providers so the two
// defaults differ, and a fresh harness settings file per case.
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-models-project-default-")));
const agentDir = join(root, "agent");
const project = join(root, "project");
for (const dir of [agentDir, project]) mkdirSync(dir, { recursive: true });
writeFileSync(join(agentDir, "models.json"), JSON.stringify({
  providers: {
    local: {
      baseUrl: "https://example.invalid/v1",
      apiKey: "sk-test",
      api: "openai-completions",
      models: [{ id: "local-model", name: "Local", reasoning: true, input: ["text"], contextWindow: 1000, maxTokens: 100 }],
    },
    other: {
      baseUrl: "https://example.invalid/v1",
      apiKey: "sk-test",
      api: "openai-completions",
      models: [{ id: "other-model", name: "Other", reasoning: true, input: ["text"], contextWindow: 1000, maxTokens: 100 }],
    },
  },
}));
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "local", defaultModel: "local-model" }));

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");
const { invalidateModelsCache } = await jiti.import("../../../lib/models-cache.ts");
const { invalidateModelRuntimeWithExtensions } = await jiti.import("../../../lib/model-runtime.ts");
const { HARNESS_SETTINGS_VARIABLE } = await jiti.import("../../../lib/harness/harness-settings-file.ts");
const { clearProjectDefault, setProjectDefault } = await jiti.import("../../../lib/harness/project-defaults.ts");
const { GET } = await jiti.import("./route.ts");

const previous = {
  agentDir: process.env.PI_CODING_AGENT_DIR,
  offline: process.env.PI_OFFLINE,
  harness: process.env[HARNESS_SETTINGS_VARIABLE],
};
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_OFFLINE = "1";
process.env[HARNESS_SETTINGS_VARIABLE] = join(root, "pi-web-harness.json");
allowFileRoot(project);
invalidateModelRuntimeWithExtensions();
invalidateModelsCache();

after(() => {
  for (const [key, value] of [["PI_CODING_AGENT_DIR", previous.agentDir], ["PI_OFFLINE", previous.offline], [HARNESS_SETTINGS_VARIABLE, previous.harness]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  invalidateModelRuntimeWithExtensions();
  invalidateModelsCache();
  rmSync(root, { recursive: true, force: true });
});

async function models(cwd, scope) {
  const url = `http://localhost/api/models?cwd=${encodeURIComponent(cwd)}${scope ? `&scope=${scope}` : ""}`;
  const response = await GET(new Request(url, { headers: { host: "localhost" } }));
  assert.equal(response.status, 200);
  const body = await response.json();
  return { defaultModel: body.defaultModel, savedDefaultModel: body.savedDefaultModel, projectDefault: body.projectDefault };
}

const GLOBAL = { provider: "local", modelId: "local-model" };
const PROJECT = { provider: "other", modelId: "other-model" };

test("without a project default the resolved default is pi's own and no project entry is reported", async () => {
  assert.deepEqual(await models(project), { defaultModel: GLOBAL, savedDefaultModel: GLOBAL, projectDefault: null });
});

test("a project default becomes the resolved default while the saved global one stays what the star marks", async () => {
  await setProjectDefault(project, { model: PROJECT, thinkingLevel: "high" });
  invalidateModelsCache();
  assert.deepEqual(await models(project), {
    defaultModel: PROJECT,
    savedDefaultModel: GLOBAL,
    projectDefault: { model: PROJECT, thinkingLevel: "high", unavailable: false },
  });
  assert.deepEqual((await models(project, "all")).defaultModel, PROJECT, "the all list answers the same");
});

test("a project model the scope leaves out is reported unavailable and the default falls back to pi's", async () => {
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "local", defaultModel: "local-model", enabledModels: ["local/*"],
  }));
  invalidateModelsCache();
  try {
    assert.deepEqual(await models(project), {
      defaultModel: GLOBAL,
      savedDefaultModel: GLOBAL,
      projectDefault: { model: PROJECT, thinkingLevel: null, unavailable: true },
    });
  } finally {
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "local", defaultModel: "local-model" }));
  }
});

test("clearing the default returns to pi's own", async () => {
  await clearProjectDefault(project);
  invalidateModelsCache();
  assert.deepEqual(await models(project), { defaultModel: GLOBAL, savedDefaultModel: GLOBAL, projectDefault: null });
});
