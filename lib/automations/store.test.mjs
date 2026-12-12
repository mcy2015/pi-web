import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  editAutomations,
  readAutomations,
  runsOf,
  automationsPath,
  fileHasRunsInProgress,
  isSilentReply,
  reapInterruptedRuns,
  INTERRUPTED_RUN_ERROR,
  RUN_HISTORY_LIMIT,
} = await jiti.import("./store.ts");

const dir = mkdtempSync(join(tmpdir(), "pi-web-automations-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const path = automationsPath(dir);

const automation = {
  id: "a1",
  name: "Morning briefing",
  enabled: true,
  schedule: { kind: "cron", expr: "0 8 * * *", tz: "Asia/Shanghai" },
  cwd: "/work",
  prompt: "Brief me.",
  model: null,
  thinkingLevel: null,
  notify: true,
  notifyChannels: [{ type: "telegram", chatId: -1001234567890 }],
  silentWhen: "",
  archiveSession: false,
  nextDueAt: 1_000,
  lastRunAt: null,
  createdAt: 123,
};

test("empty file reads as empty; edits round-trip and keep unknown fields", async () => {
  assert.deepEqual(readAutomations(path), { automations: [], runs: [] });
  await editAutomations(() => ({
    file: { automations: [automation], runs: [] },
    changed: true,
  }), path);
  const read = readAutomations(path);
  assert.equal(read.automations.length, 1);
  assert.deepEqual(read.automations[0], automation);
  // A newer build's field survives an edit.
  const { readFileSync } = await import("node:fs");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  raw.futureField = { keep: true };
  writeFileSync(path, JSON.stringify(raw));
  await editAutomations((current) => ({
    file: { ...current, runs: [{ id: "r1", automationId: "a1", trigger: "schedule", startedAt: 5, finishedAt: 6, status: "done", sessionId: "s", sessionFile: "f", error: null }] },
    changed: true,
  }), path);
  const raw2 = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(raw2.futureField, { keep: true });
  assert.equal(raw2.runs.length, 1);
});

test("malformed automations and runs are dropped, not fatal", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  raw.automations = [automation, { id: "bad" }, "nope", null];
  raw.runs = [raw.runs[0], { id: "x" }];
  writeFileSync(path, JSON.stringify(raw));
  const read = readAutomations(path);
  assert.equal(read.automations.length, 1);
  assert.equal(read.runs.length, 1);
});

test("notify channels: kept when well-formed, dropped and deduped otherwise; absent reads empty", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const entry = raw.automations.find((candidate) => candidate.id === "a1");
  entry.notifyChannels = [
    { type: "telegram", chatId: 42 },
    { type: "telegram", chatId: 42 },            // duplicate dropped
    { type: "webhook", url: "https://x" },      // unknown type dropped
    { type: "telegram", chatId: "42" },         // non-integer id dropped
    { type: "telegram", chatId: 4.5 },           // non-integer id dropped
    null, "nope",
    { type: "telegram", chatId: -100999 },       // kept
  ];
  writeFileSync(path, JSON.stringify(raw));
  assert.deepEqual(readAutomations(path).automations[0].notifyChannels, [
    { type: "telegram", chatId: 42 },
    { type: "telegram", chatId: -100999 },
  ]);
  delete entry.notifyChannels;
  writeFileSync(path, JSON.stringify(raw));
  assert.deepEqual(readAutomations(path).automations[0].notifyChannels, []);
});

test("silentWhen: kept when a string, defaulted when absent or not a string", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const entry = raw.automations.find((candidate) => candidate.id === "a1");
  entry.silentWhen = "NO_REPLY, 无开注";
  writeFileSync(path, JSON.stringify(raw));
  assert.equal(readAutomations(path).automations[0].silentWhen, "NO_REPLY, 无开注");
  delete entry.silentWhen;
  writeFileSync(path, JSON.stringify(raw));
  assert.equal(readAutomations(path).automations[0].silentWhen, "");
  entry.silentWhen = 42;
  writeFileSync(path, JSON.stringify(raw));
  assert.equal(readAutomations(path).automations[0].silentWhen, "");
});

test("archiveSession: on only when true, so a file from before the switch keeps listing runs' sessions", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const entry = raw.automations.find((candidate) => candidate.id === "a1");
  delete entry.archiveSession;
  writeFileSync(path, JSON.stringify(raw));
  assert.equal(readAutomations(path).automations[0].archiveSession, false);
  entry.archiveSession = true;
  writeFileSync(path, JSON.stringify(raw));
  assert.equal(readAutomations(path).automations[0].archiveSession, true);
  entry.archiveSession = "yes";
  writeFileSync(path, JSON.stringify(raw));
  assert.equal(readAutomations(path).automations[0].archiveSession, false);
});

test("isSilentReply: any comma-separated keyword, case-insensitive substring", () => {
  assert.equal(isSilentReply("NO_REPLY", "NO_REPLY"), true);
  assert.equal(isSilentReply("NO_REPLY", "\u5df2\u68c0\u67e5\uff0c\u65e0\u547d\u4e2d\u3002\nNO_REPLY"), true);
  assert.equal(isSilentReply("NO_REPLY", "no_reply"), true);
  assert.equal(isSilentReply("NO_REPLY, \u65e0\u5f00\u6ce8", "\u4eca\u65e5\u65e0\u5f00\u6ce8"), true);
  assert.equal(isSilentReply("\u65e0\u5f00\u6ce8 \uff0c x", "\ud83d\udea8 PT\u5f00\u6ce8\u63d0\u9192\uff1a\u6d77\u80c6\u4e4b\u5bb6\u5f00\u6ce8\u4e2d"), false);
  assert.equal(isSilentReply("NO_REPLY", ""), false);
  assert.equal(isSilentReply("", "NO_REPLY"), false);
  assert.equal(isSilentReply(" , \uff0c ", "anything"), false);
});

test("a corrupt file is set aside; the next edit starts fresh", async () => {
  writeFileSync(path, "{not json");
  assert.deepEqual(readAutomations(path), { automations: [], runs: [] });
  await editAutomations(() => ({
    file: { automations: [], runs: [{ id: "r2", automationId: "z", trigger: "manual", startedAt: 9, finishedAt: null, status: "running", sessionId: null, sessionFile: null, error: null }] },
    changed: true,
  }), path);
  assert.equal(readAutomations(path).runs.length, 1);
});

test("runsOf sorts newest first; runs in progress are visible", async () => {
  await editAutomations(() => ({
    file: {
      automations: [],
      runs: [
        { id: "old", automationId: "a1", trigger: "schedule", startedAt: 1, finishedAt: 2, status: "done", sessionId: null, sessionFile: null, error: null },
        { id: "new", automationId: "a1", trigger: "manual", startedAt: 9, finishedAt: null, status: "running", sessionId: "s9", sessionFile: null, error: null },
      ],
    },
    changed: true,
  }), path);
  assert.deepEqual(runsOf(readAutomations(path)).map((run) => run.id), ["new", "old"]);
  assert.equal(fileHasRunsInProgress(readAutomations(path), "a1"), true);
  assert.equal(fileHasRunsInProgress(readAutomations(path), "other"), false);
});

test("the run history is capped on write", async () => {
  const many = Array.from({ length: RUN_HISTORY_LIMIT + 20 }, (_, index) => ({
    id: `r${index}`, automationId: "a1", trigger: "schedule", startedAt: index, finishedAt: index + 1,
    status: "done", sessionId: null, sessionFile: null, error: null,
  }));
  await editAutomations(() => ({ file: { automations: [], runs: many }, changed: true }), path);
  assert.equal(readAutomations(path).runs.length, RUN_HISTORY_LIMIT);
  // The newest survive.
  assert.ok(readAutomations(path).runs.some((run) => run.id === `r${RUN_HISTORY_LIMIT + 19}`));
});

test("reapInterruptedRuns: missing file stays absent; clean file stays untouched", async () => {
  const { existsSync, statSync } = await import("node:fs");
  const missing = join(dir, "never-created.json");
  assert.equal(await reapInterruptedRuns({ path: missing, now: 500 }), 0);
  assert.equal(existsSync(missing), false);

  const clean = join(dir, "clean.json");
  await editAutomations(() => ({
    file: {
      automations: [automation],
      runs: [
        { id: "d1", automationId: "a1", trigger: "schedule", startedAt: 10, finishedAt: 20, status: "done", sessionId: "s1", sessionFile: "/f1", error: null },
        { id: "k1", automationId: "a1", trigger: "schedule", startedAt: 30, finishedAt: 30, status: "skipped", sessionId: null, sessionFile: null, error: "The previous run was still going" },
      ],
    },
    changed: true,
  }), clean);
  const mtimeBefore = statSync(clean).mtimeMs;
  assert.equal(await reapInterruptedRuns({ path: clean, now: 500 }), 0);
  assert.equal(statSync(clean).mtimeMs, mtimeBefore);
});

test("reapInterruptedRuns: marks stale running runs failed, preserves active runs and unknown fields, and is idempotent", async () => {
  const { readFileSync } = await import("node:fs");
  const stalePath = join(dir, "stale.json");
  await editAutomations(() => ({
    file: {
      automations: [automation],
      runs: [
        { id: "stale-1", automationId: "a1", trigger: "schedule", startedAt: 100, finishedAt: null, status: "running", sessionId: "sess-1", sessionFile: "/s1.jsonl", error: null },
        { id: "active-1", automationId: "a1", trigger: "manual", startedAt: 200, finishedAt: null, status: "running", sessionId: null, sessionFile: null, error: null },
        { id: "done-1", automationId: "a1", trigger: "schedule", startedAt: 50, finishedAt: 60, status: "done", sessionId: "sess-0", sessionFile: "/s0.jsonl", error: null },
      ],
    },
    changed: true,
  }), stalePath);
  const raw = JSON.parse(readFileSync(stalePath, "utf8"));
  raw.extraKeep = "ok";
  writeFileSync(stalePath, JSON.stringify(raw));

  const reaped = await reapInterruptedRuns({
    path: stalePath,
    now: 999,
    activeRunIds: new Set(["active-1"]),
  });
  assert.equal(reaped, 1);

  const after = readAutomations(stalePath);
  assert.deepEqual(after.automations, [automation]);
  const staleRun = after.runs.find((run) => run.id === "stale-1");
  assert.deepEqual(staleRun, {
    id: "stale-1",
    automationId: "a1",
    trigger: "schedule",
    startedAt: 100,
    finishedAt: 999,
    status: "failed",
    sessionId: "sess-1",
    sessionFile: "/s1.jsonl",
    error: INTERRUPTED_RUN_ERROR,
  });
  assert.equal(after.runs.find((run) => run.id === "active-1")?.status, "running");
  assert.equal(after.runs.find((run) => run.id === "done-1")?.status, "done");
  assert.equal(JSON.parse(readFileSync(stalePath, "utf8")).extraKeep, "ok");

  // Running again with the same active set is a no-op.
  assert.equal(await reapInterruptedRuns({ path: stalePath, now: 1_234, activeRunIds: new Set(["active-1"]) }), 0);
});
