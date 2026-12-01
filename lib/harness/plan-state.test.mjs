import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  PLAN_MODE_STATE_TYPE,
  PLAN_MODE_TRANSITION_TYPE,
  PLAN_MODE_COMPLETE_TOOL_NAME,
  derivePlanState,
  findPlanFile,
} = await jiti.import("./plan-state.ts");

// Entry shapes as pi persists them; state field names are pi-plan-mode's
// PlanModeState (src/state.ts).
function stateEntry(data) {
  return { type: "custom", customType: PLAN_MODE_STATE_TYPE, data };
}

function completeResult(plan, overrides = {}) {
  return {
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "call",
      toolName: PLAN_MODE_COMPLETE_TOOL_NAME,
      content: [{ type: "text", text: "plan recorded" }],
      details: { version: 1, source: PLAN_MODE_COMPLETE_TOOL_NAME, plan },
      isError: false,
      ...overrides,
    },
  };
}

function transitionEntry(mode, overrides = {}) {
  return {
    type: "custom_message",
    customType: PLAN_MODE_TRANSITION_TYPE,
    content: "[PI PLAN MODE CONTRACT v1]",
    display: false,
    details: { version: 1, mode },
    ...overrides,
  };
}

test("constants follow pi-plan-mode's protocol", () => {
  assert.equal(PLAN_MODE_STATE_TYPE, "plan-mode-state");
  assert.equal(PLAN_MODE_TRANSITION_TYPE, "plan-mode-transition");
  assert.equal(PLAN_MODE_COMPLETE_TOOL_NAME, "plan_mode_complete");
});

test("① no entries, or no state entry, is off", () => {
  assert.deepEqual(derivePlanState([]), { status: "off" });
  assert.deepEqual(derivePlanState([completeResult("# Plan")]), { status: "off" });
  // Disabled without a kept plan: plan mode is over and nothing was saved.
  assert.deepEqual(derivePlanState([stateEntry({ enabled: false, awaitingAction: false })]), { status: "off" });
});

test("② enabled without a plan is planning", () => {
  const state = derivePlanState([stateEntry({ enabled: true, awaitingAction: false })]);
  assert.deepEqual(state, { status: "planning" });
  // Awaiting a plan while disabled is still off, not ready.
  assert.deepEqual(derivePlanState([stateEntry({ enabled: false, awaitingAction: true })]), { status: "off" });
});

test("③ enabled with a plan awaiting the user is ready, carrying latestPlan", () => {
  const state = derivePlanState([
    completeResult("# Plan"),
    stateEntry({ enabled: true, latestPlan: "# Plan", latestPlanSource: "plan_mode_complete", awaitingAction: true }),
  ]);
  assert.deepEqual(state, { status: "ready", planMarkdown: "# Plan" });
});

test("④ disabled with a saved plan is saved", () => {
  const state = derivePlanState([
    stateEntry({ enabled: false, awaitingAction: false, savedPlan: { plan: "# Saved", source: "plan_mode_complete" } }),
  ]);
  assert.deepEqual(state, { status: "saved", planMarkdown: "# Saved" });
  // A saved plan whose text is empty does not count.
  assert.deepEqual(derivePlanState([
    stateEntry({ enabled: false, awaitingAction: false, savedPlan: { plan: "", source: "plan_mode_complete" } }),
  ]), { status: "off" });
});

test("⑤ disabled with an active implementation is implementing", () => {
  const state = derivePlanState([
    stateEntry({
      enabled: false,
      awaitingAction: false,
      activeImplementation: { id: "impl-1", plan: "# Implementing", source: "plan_mode_complete", startedAt: 1764547200000 },
    }),
  ]);
  assert.deepEqual(state, { status: "implementing", planMarkdown: "# Implementing" });
});

test("saved wins over implementing when a state entry carries both", () => {
  const state = derivePlanState([
    stateEntry({
      enabled: false,
      awaitingAction: false,
      savedPlan: { plan: "# Saved", source: "plan_mode_complete" },
      activeImplementation: { id: "impl-1", plan: "# Implementing", source: "plan_mode_complete", startedAt: 1 },
    }),
  ]);
  assert.deepEqual(state, { status: "saved", planMarkdown: "# Saved" });
});

test("⑥ a state entry without a boolean enabled is unknown", () => {
  for (const data of [undefined, null, "plan", { awaitingAction: false }, { enabled: "yes" }, { enabled: 1 }]) {
    assert.deepEqual(derivePlanState([stateEntry(data)]), { status: "unknown" }, String(data));
  }
  // Also when an older entry was readable: only the newest state counts.
  assert.deepEqual(derivePlanState([stateEntry({ enabled: true, awaitingAction: false }), stateEntry(null)]), { status: "unknown" });
});

test("⑦ ready with an empty latestPlan falls back to the plan_mode_complete result", () => {
  for (const data of [{ enabled: true, awaitingAction: true, latestPlan: "" }, { enabled: true, awaitingAction: true }]) {
    const state = derivePlanState([completeResult("# From tool"), stateEntry(data)]);
    assert.deepEqual(state, { status: "ready", planMarkdown: "# From tool" }, JSON.stringify(data));
  }
  // The newest completion result wins, and the state's own latestPlan wins over both.
  assert.equal(derivePlanState([
    completeResult("# Older"), completeResult("# Newer"), stateEntry({ enabled: true, awaitingAction: true, latestPlan: "" }),
  ]).planMarkdown, "# Newer");
  assert.equal(derivePlanState([
    completeResult("# From tool"), stateEntry({ enabled: true, latestPlan: "# From state", awaitingAction: true }),
  ]).planMarkdown, "# From state");
});

test("ready with no plan anywhere is unknown; the fallback only reads clean v1 results", () => {
  assert.deepEqual(derivePlanState([stateEntry({ enabled: true, awaitingAction: true, latestPlan: "" })]), { status: "unknown" });
  for (const result of [
    completeResult("# Failed", { isError: true }),
    completeResult("# v2", { details: { version: 2, source: PLAN_MODE_COMPLETE_TOOL_NAME, plan: "# v2" } }),
    completeResult("# Other tool", { toolName: "write" }),
    completeResult("", { details: { version: 1, source: PLAN_MODE_COMPLETE_TOOL_NAME, plan: "" } }),
  ]) {
    assert.deepEqual(derivePlanState([result, stateEntry({ enabled: true, awaitingAction: true })]), { status: "unknown" });
  }
});

test("⑧ the newest state entry decides, as a branch replay reads it", () => {
  const planning = stateEntry({ enabled: true, awaitingAction: false });
  const off = stateEntry({ enabled: false, awaitingAction: false });
  assert.deepEqual(derivePlanState([planning, off]), { status: "off" });
  assert.deepEqual(derivePlanState([off, planning]), { status: "planning" });
  // Entries of other types in between do not matter.
  assert.deepEqual(derivePlanState([off, completeResult("# Plan"), planning]), { status: "planning" });
});

test("⑨ transition is the newest plan-mode-transition message's mode", () => {
  const state = derivePlanState([transitionEntry("plan"), stateEntry({ enabled: true, awaitingAction: false })]);
  assert.deepEqual(state, { status: "planning", transition: "plan" });
  assert.equal(derivePlanState([transitionEntry("plan"), transitionEntry("normal")]).transition, "normal");
  // A transition without a string mode is walked past, not fatal.
  for (const entry of [transitionEntry("plan", { details: null }), transitionEntry("plan", { details: { version: 1, mode: 5 } })]) {
    assert.equal(derivePlanState([transitionEntry("normal"), entry]).transition, "normal");
    assert.deepEqual(derivePlanState([entry]), { status: "off" });
  }
  assert.equal(derivePlanState([{ type: "custom_message", customType: "proposed-plan", details: { mode: "plan" } }]).transition, undefined);
});

test("⑩ malformed entries are skipped, never thrown", () => {
  const junk = [
    null, undefined, 42, "entry", [], {},
    { type: "custom" },
    { type: "custom", customType: PLAN_MODE_STATE_TYPE },
    { type: "custom", customType: PLAN_MODE_STATE_TYPE, data: null },
    { type: "custom", customType: PLAN_MODE_STATE_TYPE, data: { enabled: true, awaitingAction: true, latestPlan: 7, savedPlan: "x", activeImplementation: 3 } },
    { type: "message" },
    { type: "message", message: null },
    { type: "message", message: { role: "toolResult" } },
    { type: "message", message: { role: "toolResult", toolName: PLAN_MODE_COMPLETE_TOOL_NAME, details: "plan", isError: false } },
    { type: "message", message: { role: "toolResult", toolName: PLAN_MODE_COMPLETE_TOOL_NAME, details: { version: 1, plan: {} } } },
    { type: "custom_message", customType: PLAN_MODE_TRANSITION_TYPE, details: null },
    { type: "custom_message", customType: PLAN_MODE_TRANSITION_TYPE, details: { version: 1, mode: null } },
  ];
  assert.doesNotThrow(() => derivePlanState(junk));
  assert.deepEqual(derivePlanState(junk), { status: "unknown" });
  // Without the unknown state entry, the rest is simply off.
  assert.deepEqual(derivePlanState(junk.filter((entry) => entry?.customType !== PLAN_MODE_STATE_TYPE)), { status: "off" });
});

test("⑪ findPlanFile: the newest <date>_<sessionId>.md under <cwd>/<planDir>, or undefined", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-plan-state-"));
  try {
    const plansDir = join(dir, ".pi", "plans");
    // No folder yet: no plan.
    assert.equal(findPlanFile(dir, "abc"), undefined);

    mkdirSync(plansDir, { recursive: true });
    assert.equal(findPlanFile(dir, "abc"), undefined);

    writeFileSync(join(plansDir, "2026-12-01_abc.md"), "# Plan");
    assert.equal(findPlanFile(dir, "abc"), join(plansDir, "2026-12-01_abc.md"));
    // Another session's file does not match, nor a non-markdown or nested name.
    writeFileSync(join(plansDir, "2026-12-05_other.md"), "# Other");
    writeFileSync(join(plansDir, "2026-12-06_abc.txt"), "# Not markdown");
    mkdirSync(join(plansDir, "2026-12-07_abc.md.d"));
    assert.equal(findPlanFile(dir, "abc"), join(plansDir, "2026-12-01_abc.md"));
    assert.equal(findPlanFile(dir, "other"), join(plansDir, "2026-12-05_other.md"));
    assert.equal(findPlanFile(dir, "missing"), undefined);
    // A folder named like a plan file is not a plan file.
    mkdirSync(join(plansDir, "2026-12-08_abc.md"));
    assert.equal(findPlanFile(dir, "abc"), join(plansDir, "2026-12-01_abc.md"));
    rmSync(join(plansDir, "2026-12-08_abc.md"), { recursive: true });

    // Several files of one session: the newest by modification time, then by name.
    writeFileSync(join(plansDir, "2026-12-05_abc.md"), "# Newer");
    const older = new Date("2026-12-01T10:00:00Z");
    const newer = new Date("2026-12-05T10:00:00Z");
    utimesSync(join(plansDir, "2026-12-01_abc.md"), older, older);
    utimesSync(join(plansDir, "2026-12-05_abc.md"), newer, newer);
    assert.equal(findPlanFile(dir, "abc"), join(plansDir, "2026-12-05_abc.md"));
    utimesSync(join(plansDir, "2026-12-01_abc.md"), newer, newer);
    assert.equal(findPlanFile(dir, "abc"), join(plansDir, "2026-12-05_abc.md"));

    // A custom plan folder, absolute or relative to the cwd; missing means none.
    assert.equal(findPlanFile(dir, "abc", "plans"), undefined);
    mkdirSync(join(dir, "plans"));
    writeFileSync(join(dir, "plans", "x_abc.md"), "# Custom");
    assert.equal(findPlanFile(dir, "abc", "plans"), join(dir, "plans", "x_abc.md"));
    assert.equal(findPlanFile(dir, "abc", join(dir, "plans")), join(dir, "plans", "x_abc.md"));
    assert.equal(findPlanFile(dir, "abc", "elsewhere/plans"), undefined);
    // Without a cwd or a session there is nothing to look for.
    assert.equal(findPlanFile("", "abc"), undefined);
    assert.equal(findPlanFile(dir, ""), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
