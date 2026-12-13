import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "pi-web-automations-runner-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = dir;

const jiti = createJiti(import.meta.url, { alias: { "@": repoRoot } });
const {
  editAutomations,
  readAutomations,
  automationsPath,
  INTERRUPTED_RUN_ERROR,
} = await jiti.import("./store.ts");
const {
  awaitAutomationsRecovery,
  isAutomationRunning,
  resetAutomationsRuntimeForTests,
  runAutomationTurn,
  runAutomationsTickForTests,
  syncAutomationsRuntime,
} = await jiti.import("./runner.ts");

const storeFile = automationsPath(dir);

const dueAutomation = {
  id: "auto-evening",
  name: "Evening briefing",
  enabled: true,
  schedule: { kind: "cron", expr: "0 20 * * *", tz: "Asia/Shanghai" },
  cwd: dir,
  prompt: "Summarize today.",
  model: null,
  thinkingLevel: null,
  notify: false,
  notifyChannels: [],
  silentWhen: "",
  archiveSession: false,
  nextDueAt: Date.now() - 60_000,
  lastRunAt: Date.now() - 86_400_000,
  createdAt: 100,
};

test.after(() => {
  resetAutomationsRuntimeForTests();
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(dir, { recursive: true, force: true });
});

function createFakeWrapper(behavior) {
  const listeners = new Set();
  let unsubscribed = false;
  const emit = (event) => {
    for (const listener of [...listeners]) listener(event);
  };
  return {
    get unsubscribed() {
      return unsubscribed;
    },
    wrapper: {
      onEvent(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          unsubscribed = true;
        };
      },
      async send(command) {
        await behavior(command, emit);
      },
    },
  };
}

test("startup recovery reaps a stale running record before the first tick fires the due task", async () => {
  resetAutomationsRuntimeForTests();
  await editAutomations(() => ({
    file: {
      automations: [dueAutomation],
      runs: [
        {
          id: "orphan-run",
          automationId: dueAutomation.id,
          trigger: "schedule",
          startedAt: Date.now() - 86_400_000,
          finishedAt: null,
          status: "running",
          sessionId: "sess-old",
          sessionFile: "/old.jsonl",
          error: null,
        },
      ],
    },
    changed: true,
  }), storeFile);

  const fired = [];
  await runAutomationsTickForTests(async (automation, trigger) => {
    fired.push({ id: automation.id, trigger });
  });

  assert.deepEqual(fired, [{ id: dueAutomation.id, trigger: "schedule" }]);
  const after = readAutomations(storeFile);
  const reaped = after.runs.find((run) => run.id === "orphan-run");
  assert.equal(reaped?.status, "failed");
  assert.equal(reaped?.error, INTERRUPTED_RUN_ERROR);
  assert.equal(reaped?.sessionId, "sess-old");
  assert.ok(typeof reaped?.finishedAt === "number");
  assert.equal(after.runs.filter((run) => run.status === "skipped").length, 0);
  assert.ok((after.automations[0].nextDueAt ?? 0) > Date.now());
});

test("after recovery, a genuinely running run still causes a due tick to skip", async () => {
  resetAutomationsRuntimeForTests();
  await editAutomations(() => ({
    file: { automations: [dueAutomation], runs: [] },
    changed: true,
  }), storeFile);

  await awaitAutomationsRecovery();

  // Simulate an active run recorded after startup recovery has already run.
  await editAutomations((current) => ({
    file: {
      ...current,
      runs: [
        {
          id: "live-run",
          automationId: dueAutomation.id,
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

  assert.equal(isAutomationRunning(dueAutomation.id), true);

  const fired = [];
  await runAutomationsTickForTests(async (automation) => {
    fired.push(automation.id);
  });

  assert.deepEqual(fired, []);
  const after = readAutomations(storeFile);
  assert.equal(after.runs.find((run) => run.id === "live-run")?.status, "running");
  const skipped = after.runs.find((run) => run.status === "skipped");
  assert.equal(skipped?.error, "The previous run was still going");
});

test("syncAutomationsRuntime triggers recovery and stops cleanly on reset", async () => {
  resetAutomationsRuntimeForTests();
  await editAutomations(() => ({
    file: {
      automations: [dueAutomation],
      runs: [
        {
          id: "stale-on-boot",
          automationId: dueAutomation.id,
          trigger: "schedule",
          startedAt: 1_000,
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

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    syncAutomationsRuntime();
    await awaitAutomationsRecovery();
  } finally {
    console.warn = originalWarn;
    resetAutomationsRuntimeForTests();
  }

  assert.equal(readAutomations(storeFile).runs[0]?.status, "failed");
  assert.equal(isAutomationRunning(dueAutomation.id), false);
  assert.ok(warnings.some((line) => line.includes("marked 1 interrupted run(s) as failed")));
});

test("recovery retries on the next call if the first attempt fails", async () => {
  resetAutomationsRuntimeForTests();
  await editAutomations(() => ({
    file: {
      automations: [dueAutomation],
      runs: [
        {
          id: "retry-orphan",
          automationId: dueAutomation.id,
          trigger: "schedule",
          startedAt: 1_000,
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

  const lockfile = (await import("proper-lockfile")).default;
  const release = await lockfile.lock(storeFile, { realpath: false });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    // First attempt hits ELOCKED and must not mark recovery as complete.
    await awaitAutomationsRecovery();
    assert.equal(readAutomations(storeFile).runs[0]?.status, "running");
    assert.ok(warnings.some((line) => line.includes("startup recovery failed")));
  } finally {
    console.warn = originalWarn;
    await release();
  }

  // Once the lock clears, the next recovery attempt succeeds and reaps the orphan.
  await awaitAutomationsRecovery();
  assert.equal(readAutomations(storeFile).runs[0]?.status, "failed");
});

test("runAutomationTurn resolves on prompt_done, tracks assistant text, and ignores later shutdown", async () => {
  const seen = [];
  const fake = createFakeWrapper(async (command, emit) => {
    assert.deepEqual(command, { type: "prompt", message: "hello" });
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "first" }] } });
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "   " }] } });
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "final answer" }] } });
    emit({ type: "prompt_done" });
    emit({ type: "session_shutdown" });
  });

  const outcome = await runAutomationTurn(fake.wrapper, "hello", (text) => seen.push(text));
  assert.deepEqual(outcome, { aborted: false, lastAssistantText: "final answer" });
  assert.deepEqual(seen, ["first", "final answer"]);
  assert.equal(fake.unsubscribed, true);
});

test("runAutomationTurn reports aborted turns", async () => {
  const fake = createFakeWrapper(async (_command, emit) => {
    emit({ type: "prompt_done", aborted: true });
  });
  const outcome = await runAutomationTurn(fake.wrapper, "hello");
  assert.deepEqual(outcome, { aborted: true, lastAssistantText: "" });
  assert.equal(fake.unsubscribed, true);
});

test("runAutomationTurn rejects on prompt_error, session_shutdown, and session_ended instead of hanging", async () => {
  for (const [event, pattern] of [
    [{ type: "prompt_error", errorMessage: "upstream boom" }, /upstream boom/],
    [{ type: "session_shutdown" }, /session ended before the turn finished/i],
    [{ type: "session_ended" }, /session ended before the turn finished/i],
  ]) {
    const seen = [];
    const fake = createFakeWrapper(async (_command, emit) => {
      emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "partial" }] } });
      emit(event);
    });
    await assert.rejects(() => runAutomationTurn(fake.wrapper, "hello", (text) => seen.push(text)), pattern);
    assert.deepEqual(seen, ["partial"]);
    assert.equal(fake.unsubscribed, true);
  }
});

test("runAutomationTurn unsubscribes cleanly when send rejects after an async failure event", async () => {
  const fake = createFakeWrapper(async (_command, emit) => {
    emit({ type: "session_shutdown" });
    throw new Error("send rejected");
  });
  await assert.rejects(() => runAutomationTurn(fake.wrapper, "hello"), /send rejected/);
  assert.equal(fake.unsubscribed, true);
});

test("runAutomationTurn rejects when the turn ends on an error message after pi's retries", async () => {
  const seen = [];
  const cutOff = {
    role: "assistant",
    content: [{ type: "text", text: "cut off mid-sentence" }],
    stopReason: "error",
    errorMessage: "Stream ended without finish_reason",
  };
  const fake = createFakeWrapper(async (_command, emit) => {
    emit({ type: "message_end", message: cutOff });
    emit({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: cutOff.errorMessage });
    emit({ type: "message_end", message: cutOff });
    emit({ type: "prompt_done" });
  });
  await assert.rejects(
    () => runAutomationTurn(fake.wrapper, "hello", (text) => seen.push(text)),
    /turn ended with an error: Stream ended without finish_reason/i,
  );
  assert.equal(fake.unsubscribed, true);
});

test("runAutomationTurn still resolves when pi's retry recovers from an error message", async () => {
  const fake = createFakeWrapper(async (_command, emit) => {
    emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "Stream ended without finish_reason" } });
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "recovered answer" }], stopReason: "stop" } });
    emit({ type: "prompt_done" });
  });
  const outcome = await runAutomationTurn(fake.wrapper, "hello");
  assert.deepEqual(outcome, { aborted: false, lastAssistantText: "recovered answer" });
  assert.equal(fake.unsubscribed, true);
});

test("runAutomationTurn falls back to a generic message for an error without one", async () => {
  const fake = createFakeWrapper(async (_command, emit) => {
    emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error" } });
    emit({ type: "prompt_done" });
  });
  await assert.rejects(() => runAutomationTurn(fake.wrapper, "hello"), /turn ended with an error: the model ended the turn with an error/i);
});
