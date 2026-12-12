import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "pi-web-automations-route-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = dir;

const jiti = createJiti(import.meta.url, { alias: { "@": repoRoot } });
const { GET, POST } = await jiti.import("./route.ts");
const {
  editAutomations,
  automationsPath,
  INTERRUPTED_RUN_ERROR,
} = await jiti.import("../../../lib/automations/store.ts");
const {
  awaitAutomationsRecovery,
  resetAutomationsRuntimeForTests,
} = await jiti.import("../../../lib/automations/runner.ts");

const storeFile = automationsPath(dir);

const automation = {
  id: "auto-1",
  name: "Evening briefing",
  enabled: true,
  schedule: { kind: "cron", expr: "0 20 * * *", tz: "Asia/Shanghai" },
  cwd: dir,
  prompt: "Brief me.",
  model: null,
  thinkingLevel: null,
  notify: false,
  notifyChannels: [],
  silentWhen: "",
  archiveSession: false,
  nextDueAt: Date.now() + 60_000,
  lastRunAt: null,
  createdAt: 100,
};

test.after(() => {
  resetAutomationsRuntimeForTests();
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(dir, { recursive: true, force: true });
});

function post(body) {
  return POST(new Request("http://localhost/api/automations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}

test("GET recovers stale running runs before replying", async () => {
  resetAutomationsRuntimeForTests();
  await editAutomations(() => ({
    file: {
      automations: [automation],
      runs: [
        {
          id: "orphan-1",
          automationId: automation.id,
          trigger: "schedule",
          startedAt: 1_000,
          finishedAt: null,
          status: "running",
          sessionId: "sess-1",
          sessionFile: "/sess-1.jsonl",
          error: null,
        },
      ],
    },
    changed: true,
  }), storeFile);

  const res = await GET();
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.runs[0]?.id, "orphan-1");
  assert.equal(payload.runs[0]?.status, "failed");
  assert.equal(payload.runs[0]?.error, INTERRUPTED_RUN_ERROR);
  assert.equal(payload.runs[0]?.sessionId, "sess-1");
});

test("POST run-now returns 409 when a post-recovery run is still running", async () => {
  resetAutomationsRuntimeForTests();
  await editAutomations(() => ({
    file: { automations: [automation], runs: [] },
    changed: true,
  }), storeFile);
  await awaitAutomationsRecovery();

  await editAutomations((current) => ({
    file: {
      ...current,
      runs: [
        {
          id: "live-1",
          automationId: automation.id,
          trigger: "manual",
          startedAt: Date.now(),
          finishedAt: null,
          status: "running",
          sessionId: null,
          sessionFile: null,
          error: null,
        },
      ],
    },
    changed: true,
  }), storeFile);

  const res = await post({ action: "run-now", id: automation.id });
  assert.equal(res.status, 409);
  const payload = await res.json();
  assert.match(payload.error, /still going/i);
});
