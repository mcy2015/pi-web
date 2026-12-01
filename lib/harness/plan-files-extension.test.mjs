import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  PLAN_FILES_EXTENSION_NAME,
  planFileName,
  planFilesDir,
  renderPlanFile,
  parsePlanFileStatus,
  statusFromBranch,
  createPlanFilesExtension,
} = await jiti.import("./plan-files-extension.ts");
const { PLAN_MODE_COMPLETE_TOOL_NAME, PLAN_MODE_STATE_TYPE } = await jiti.import("./plan-state.ts");

// Entry shapes as pi persists them (lib/harness/plan-state.test.mjs has the same fixtures).
function stateEntry(data) {
  return { type: "custom", customType: PLAN_MODE_STATE_TYPE, data };
}
const READY = (plan) => stateEntry({ enabled: true, awaitingAction: true, latestPlan: plan });
const SAVED = (plan) => stateEntry({ enabled: false, savedPlan: { plan, savedAt: "2026-03-05T10:00:00Z" } });
const IMPLEMENTING = (plan) => stateEntry({ enabled: false, activeImplementation: { plan, startedAt: "2026-03-05T10:05:00Z" } });

/** The `tool_result` event of an approved plan, as pi-plan-mode's tool returns it. */
function completeResult(plan, overrides = {}) {
  return {
    toolName: PLAN_MODE_COMPLETE_TOOL_NAME,
    toolCallId: "call",
    content: [{ type: "text", text: "plan recorded" }],
    details: { version: 1, source: PLAN_MODE_COMPLETE_TOOL_NAME, plan },
    isError: false,
    ...overrides,
  };
}

/**
 * A temporary project directory as `ctx.cwd`, with the harness settings file
 * redirected to one beside it (`PI_WEB_HARNESS_SETTINGS`), holding `settings`.
 */
function sandbox(t, settings = {}) {
  const root = mkdtempSync(join(tmpdir(), "pi-web-plan-files-"));
  const cwd = join(root, "project");
  mkdirSync(cwd);
  const settingsPath = join(root, "pi-web-harness.json");
  writeFileSync(settingsPath, JSON.stringify({ version: 1, ...settings }));
  const before = process.env.PI_WEB_HARNESS_SETTINGS;
  process.env.PI_WEB_HARNESS_SETTINGS = settingsPath;
  t.after(() => {
    if (before === undefined) delete process.env.PI_WEB_HARNESS_SETTINGS;
    else process.env.PI_WEB_HARNESS_SETTINGS = before;
    rmSync(root, { recursive: true, force: true });
  });
  return { root, cwd };
}

/** The extension's handlers by event name, registered as pi's loader would. */
function load() {
  const handlers = new Map();
  createPlanFilesExtension()({ on(name, handler) { handlers.set(name, handler); } });
  assert.deepEqual([...handlers.keys()], ["tool_result", "turn_end"]);
  return handlers;
}

/** An extension context whose UI records notifications; `ui` null models one without a UI. */
function ctx(cwd, sessionId, branch = [], ui = { notify() {} }) {
  const notifications = [];
  return {
    cwd,
    sessionManager: { getSessionId: () => sessionId, getBranch: () => branch },
    ...(ui ? { ui: { notify(message, type) { notifications.push({ message, type }); } } } : {}),
    notifications,
  };
}

function fire(handlers, name, event, context) {
  return handlers.get(name)(event, context);
}

test("① the names: the file name is a local date and the session; the folder is <cwd>/.pi/plans unless planDir is absolute", () => {
  assert.equal(PLAN_FILES_EXTENSION_NAME, "pi-web-plan-files");
  // A local date, from local components: no UTC shift at the day's edges.
  assert.equal(planFileName("abc", new Date(2026, 2, 5, 23, 59)), "2026-03-05_abc.md");
  assert.equal(planFileName("abc", new Date(2026, 0, 1, 0, 1)), "2026-01-01_abc.md");
  assert.equal(planFilesDir("/w"), join("/w", ".pi", "plans"));
  assert.equal(planFilesDir("/w", "/abs/plans"), "/abs/plans");
  // A relative or empty planDir is not the absolute path the settings promise: the default.
  assert.equal(planFilesDir("/w", "relative/plans"), join("/w", ".pi", "plans"));
  assert.equal(planFilesDir("/w", ""), join("/w", ".pi", "plans"));
});

test("① renderPlanFile: front-matter fields, a blank line, then the plan verbatim", () => {
  const text = renderPlanFile({ sessionId: "s1", date: new Date(2026, 2, 5, 12), status: "ready", plan: "# Plan\n\n1. Do it\n" });
  assert.equal(text, [
    "---",
    "session: s1",
    "date: 2026-03-05",
    "status: ready",
    "source: pi-web",
    "---",
    "",
    "# Plan",
    "",
    "1. Do it",
    "",
  ].join("\n"));
  // A plan without a trailing newline is written without one.
  assert.equal(renderPlanFile({ sessionId: "s1", date: new Date(2026, 2, 5), status: "saved", plan: "# Plan" }).endsWith("# Plan"), true);
});

test("① parsePlanFileStatus reads the front-matter's status, and only a known one there", () => {
  for (const status of ["ready", "saved", "implementing"]) {
    const text = renderPlanFile({ sessionId: "s1", date: new Date(2026, 2, 5), status, plan: "# Plan" });
    assert.equal(parsePlanFileStatus(text), status);
  }
  assert.equal(parsePlanFileStatus("---\r\nstatus: saved\r\n---\r\n\r\n# Plan\r\n"), "saved");
  assert.equal(parsePlanFileStatus("---\nstatus:    implementing  \n---\n"), "implementing");
  assert.equal(parsePlanFileStatus("---\nstatus: unknown\n---\n"), undefined);
  assert.equal(parsePlanFileStatus("---\nsession: s1\n---\nstatus: ready"), undefined);
  assert.equal(parsePlanFileStatus("---\nstatus: ready"), undefined);
  assert.equal(parsePlanFileStatus("# No front-matter\nstatus: ready"), undefined);
  assert.equal(parsePlanFileStatus(""), undefined);
});

test("① statusFromBranch: the newest plan-mode-state entry decides", () => {
  const plan = "# Plan";
  assert.equal(statusFromBranch([]), undefined);
  assert.equal(statusFromBranch([READY(plan)]), undefined);
  assert.equal(statusFromBranch([SAVED(plan)]), "saved");
  assert.equal(statusFromBranch([IMPLEMENTING(plan)]), "implementing");
  assert.equal(statusFromBranch([stateEntry({ enabled: false, awaitingAction: false })]), undefined);
  // An entry this module cannot read, or one without a plan text, names no status.
  assert.equal(statusFromBranch([stateEntry({ enabled: "yes" })]), undefined);
  assert.equal(statusFromBranch([stateEntry({ enabled: false, savedPlan: { plan: "" } })]), undefined);
  assert.equal(statusFromBranch([stateEntry({ enabled: false, savedPlan: "no" })]), undefined);
  assert.equal(statusFromBranch([stateEntry({ enabled: false, savedPlan: { plan: 42 } })]), undefined);
  // A saved plan comes first; an empty one does not count.
  assert.equal(statusFromBranch([stateEntry({ enabled: false, savedPlan: { plan: "" }, activeImplementation: { plan } })]), "implementing");
  assert.equal(statusFromBranch([stateEntry({ enabled: false, savedPlan: { plan }, activeImplementation: { plan } })]), "saved");
  // Newest wins: plan mode back on, or an unreadable newer entry, leaves nothing to change.
  assert.equal(statusFromBranch([READY(plan), SAVED(plan)]), "saved");
  assert.equal(statusFromBranch([SAVED(plan), READY(plan)]), undefined);
  assert.equal(statusFromBranch([SAVED(plan), stateEntry({ enabled: "yes" })]), undefined);
  // Other entries are walked past.
  assert.equal(statusFromBranch([null, "x", { type: "message" }, { type: "custom", customType: "other" }, SAVED(plan), completeResult(plan)]), "saved");
});

test("② an approved plan_mode_complete writes the plan file; a second approval overwrites the same file", async (t) => {
  const { cwd } = sandbox(t);
  const handlers = load();
  const sessionId = "approve-twice";

  await fire(handlers, "tool_result", completeResult("# Plan A\n\n- first"), ctx(cwd, sessionId));

  const dir = join(cwd, ".pi", "plans");
  const [name, ...rest] = readdirSync(dir);
  assert.deepEqual(rest, []);
  assert.equal(name, planFileName(sessionId, new Date()));
  assert.match(name, /^\d{4}-\d{2}-\d{2}_approve-twice\.md$/);
  const path = join(dir, name);
  const text = readFileSync(path, "utf8");
  assert.equal(text, renderPlanFile({ sessionId, date: new Date(), status: "ready", plan: "# Plan A\n\n- first" }));
  assert.equal(parsePlanFileStatus(text), "ready");
  // An ordinary file in the repository, not a private one.
  assert.equal(statSync(path).mode & 0o777, 0o644);

  await fire(handlers, "tool_result", completeResult("# Plan B"), ctx(cwd, sessionId));
  assert.deepEqual(readdirSync(dir), [name]);
  assert.equal(readFileSync(path, "utf8"), renderPlanFile({ sessionId, date: new Date(), status: "ready", plan: "# Plan B" }));
});

test("③ anything but an approved plan writes nothing and says nothing", async (t) => {
  const { cwd } = sandbox(t);
  const handlers = load();
  const context = ctx(cwd, "skip");
  const plan = "# Plan";
  const cases = [
    [{ toolName: "bash", toolCallId: "c", content: [], details: { version: 1, source: PLAN_MODE_COMPLETE_TOOL_NAME, plan }, isError: false }],
    [{ toolName: PLAN_MODE_COMPLETE_TOOL_NAME, isError: false }],
    [completeResult(plan, { isError: true })],
    [completeResult(plan, { details: { version: 2, source: PLAN_MODE_COMPLETE_TOOL_NAME, plan } })],
    [completeResult(plan, { details: { source: PLAN_MODE_COMPLETE_TOOL_NAME, plan } })],
    [completeResult(plan, { details: undefined })],
    [completeResult(plan, { details: "plan" })],
    [completeResult("")],
    [completeResult("   \n\t")],
    [completeResult(42)],
    [completeResult(undefined)],
  ];
  for (const [event] of cases) {
    await fire(handlers, "tool_result", event, context);
    assert.equal(existsSync(join(cwd, ".pi")), false, JSON.stringify(event));
  }
  assert.deepEqual(context.notifications, []);
});

test("④ turn_end moves the existing file's status to saved and implementing in place; nothing else changes it", async (t) => {
  const { cwd } = sandbox(t);
  const handlers = load();
  const sessionId = "approve-then-act";
  const plan = "# Plan\n\n1. Do it";
  await fire(handlers, "tool_result", completeResult(plan), ctx(cwd, sessionId));
  const dir = join(cwd, ".pi", "plans");
  const [name] = readdirSync(dir);
  const path = join(dir, name);
  const written = readFileSync(path, "utf8");

  // Saved: the same file, the same name, only the status line differs.
  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [READY(plan), SAVED(plan)]));
  assert.deepEqual(readdirSync(dir), [name]);
  const saved = readFileSync(path, "utf8");
  assert.equal(parsePlanFileStatus(saved), "saved");
  assert.equal(saved.replace("status: saved", "status: ready"), written);

  // Implementing.
  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [READY(plan), SAVED(plan), IMPLEMENTING(plan)]));
  assert.equal(parsePlanFileStatus(readFileSync(path, "utf8")), "implementing");

  // The status the file already has is not written again.
  const past = new Date("2026-01-01T00:00:00Z");
  utimesSync(path, past, past);
  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [READY(plan), SAVED(plan), IMPLEMENTING(plan)]));
  assert.equal(statSync(path).mtimeMs, past.getTime());

  // Plan mode back on, or off with nothing kept: the file is left alone.
  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [IMPLEMENTING(plan), READY("# Again")]));
  assert.equal(statSync(path).mtimeMs, past.getTime());
  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [IMPLEMENTING(plan), stateEntry({ enabled: false, awaitingAction: false })]));
  assert.equal(statSync(path).mtimeMs, past.getTime());
  // Still the one file, with the plan under the front-matter.
  assert.deepEqual(readdirSync(dir), [name]);
  assert.equal(readFileSync(path, "utf8"), saved.replace("status: saved", "status: implementing"));

  // A file without a front-matter is not this extension's to edit.
  writeFileSync(path, "# Hand-written\n");
  utimesSync(path, past, past);
  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [SAVED(plan)]));
  assert.equal(readFileSync(path, "utf8"), "# Hand-written\n");
});

test("⑤ turn_end without a plan file for the session creates nothing", async (t) => {
  const { cwd } = sandbox(t);
  const handlers = load();
  await fire(handlers, "turn_end", {}, ctx(cwd, "no-file", [READY("# Plan"), SAVED("# Plan")]));
  assert.equal(existsSync(join(cwd, ".pi")), false);
  // Another session's file is not this session's.
  await fire(handlers, "tool_result", completeResult("# Other"), ctx(cwd, "other-session"));
  await fire(handlers, "turn_end", {}, ctx(cwd, "no-file", [SAVED("# Plan")]));
  assert.deepEqual(readdirSync(join(cwd, ".pi", "plans")), [planFileName("other-session", new Date())]);
  assert.equal(parsePlanFileStatus(readFileSync(join(cwd, ".pi", "plans", planFileName("other-session", new Date())), "utf8")), "ready");
});

test("⑥ an absolute planDir in the harness settings replaces <cwd>/.pi/plans for both handlers", async (t) => {
  const planRoot = mkdtempSync(join(tmpdir(), "pi-web-plan-dir-"));
  t.after(() => rmSync(planRoot, { recursive: true, force: true }));
  const planDir = join(planRoot, "elsewhere", "plans");
  const { cwd } = sandbox(t, { planDir });
  const handlers = load();
  const sessionId = "custom-dir";
  const plan = "# Plan";

  await fire(handlers, "tool_result", completeResult(plan), ctx(cwd, sessionId));
  const name = planFileName(sessionId, new Date());
  assert.deepEqual(readdirSync(planDir), [name]);
  assert.equal(existsSync(join(cwd, ".pi")), false);

  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [READY(plan), SAVED(plan)]));
  assert.equal(parsePlanFileStatus(readFileSync(join(planDir, name), "utf8")), "saved");

  // A relative planDir is not an absolute path: the default folder is used.
  await fire(handlers, "tool_result", completeResult(plan), ctx(cwd, sessionId));
  assert.equal(planFilesDir(cwd, "relative/plans"), join(cwd, ".pi", "plans"));
});

test("⑥ a relative planDir in the settings leaves the file under <cwd>/.pi/plans", async (t) => {
  const { cwd } = sandbox(t, { planDir: "relative/plans" });
  const handlers = load();
  await fire(handlers, "tool_result", completeResult("# Plan"), ctx(cwd, "relative"));
  assert.deepEqual(readdirSync(join(cwd, ".pi", "plans")), [planFileName("relative", new Date())]);
});

test("⑦ a write that fails is reported to the user, never thrown, with or without a UI", async (t) => {
  const { cwd } = sandbox(t);
  // `<cwd>/.pi` as a file: no plans folder can be made under it.
  writeFileSync(join(cwd, ".pi"), "not a folder");
  const handlers = load();

  const withUi = ctx(cwd, "failing-write");
  await fire(handlers, "tool_result", completeResult("# Plan"), withUi);
  assert.equal(withUi.notifications.length, 1);
  assert.equal(withUi.notifications[0].type, "error");
  assert.match(withUi.notifications[0].message, /^Could not write the plan file: /);

  const withoutUi = ctx(cwd, "failing-write", [], null);
  assert.equal("ui" in withoutUi, false);
  await fire(handlers, "tool_result", completeResult("# Plan"), withoutUi);
  await fire(handlers, "turn_end", {}, ctx(cwd, "failing-write", [SAVED("# Plan")], null));
  assert.deepEqual(withoutUi.notifications, []);
  assert.equal(readFileSync(join(cwd, ".pi"), "utf8"), "not a folder");
});

test("⑧ with several files of one session, turn_end updates the newest by modification time", async (t) => {
  const { cwd } = sandbox(t);
  const handlers = load();
  const sessionId = "several";
  const plan = "# Plan";
  const dir = join(cwd, ".pi", "plans");
  mkdirSync(dir, { recursive: true });
  const older = join(dir, "2026-01-01_several.md");
  const newer = join(dir, "2026-01-02_several.md");
  writeFileSync(older, renderPlanFile({ sessionId, date: new Date(2026, 0, 1), status: "ready", plan }));
  writeFileSync(newer, renderPlanFile({ sessionId, date: new Date(2026, 0, 2), status: "ready", plan }));
  const early = new Date("2026-01-02T09:00:00Z");
  const late = new Date("2026-01-03T09:00:00Z");
  utimesSync(older, late, late);
  utimesSync(newer, early, early);

  await fire(handlers, "turn_end", {}, ctx(cwd, sessionId, [READY(plan), IMPLEMENTING(plan)]));
  assert.equal(parsePlanFileStatus(readFileSync(older, "utf8")), "implementing");
  assert.equal(parsePlanFileStatus(readFileSync(newer, "utf8")), "ready");
  // The date in the name and the front-matter stay what they were.
  assert.match(readFileSync(older, "utf8"), /date: 2026-01-01\n/);
});
