import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  EXECUTION_MODE_CYCLE,
  parseStoredExecutionMode,
  nextExecutionMode,
  isPlanAvailable,
  shouldAutoStartPlan,
  markPlanStartPending,
  isPlanStartPending,
  consumePlanStartPending,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./useExecutionMode.ts");

test("Shift+Tab cycles the six modes in order and skips plan while its command is missing", () => {
  assert.deepEqual([...EXECUTION_MODE_CYCLE], ["default", "ask", "plan", "confirm", "auto-edit", "full"]);
  for (const [index, mode] of EXECUTION_MODE_CYCLE.entries()) {
    assert.equal(nextExecutionMode(mode, true), EXECUTION_MODE_CYCLE[(index + 1) % EXECUTION_MODE_CYCLE.length]);
  }
  // Plan is passed over from its neighbours, and the cycle still closes at both ends.
  assert.equal(nextExecutionMode("ask", false), "confirm");
  assert.equal(nextExecutionMode("full", false), "default");
  const visited = [];
  let mode = nextExecutionMode("default", false);
  while (mode !== "default") {
    visited.push(mode);
    mode = nextExecutionMode(mode, false);
  }
  assert.deepEqual(visited, ["ask", "confirm", "auto-edit", "full"]);
});

test("a stored preference is a mode or the default: absent, misspelt, wrong type", () => {
  assert.equal(parseStoredExecutionMode(null), "default");
  assert.equal(parseStoredExecutionMode(""), "default");
  assert.equal(parseStoredExecutionMode("bogus"), "default");
  assert.equal(parseStoredExecutionMode("PLAN"), "default");
  for (const mode of EXECUTION_MODE_CYCLE) assert.equal(parseStoredExecutionMode(mode), mode);
});

test("plan is available only when the session has a plan command", () => {
  assert.equal(isPlanAvailable(undefined), false);
  assert.equal(isPlanAvailable([]), false);
  assert.equal(isPlanAvailable([{ name: "plans" }, { name: "exit" }]), false);
  assert.equal(isPlanAvailable([{ name: "plan" }]), true);
  assert.equal(isPlanAvailable([{ name: "compact" }, { name: "plan" }]), true);
});

test("only a session created as plan is started, once, while plan-mode is off and the command exists", () => {
  const on = { pending: true, mode: "plan", planEnabled: false, planAvailable: true };
  assert.equal(shouldAutoStartPlan(on), true);
  assert.equal(shouldAutoStartPlan({ ...on, pending: false }), false);
  assert.equal(shouldAutoStartPlan({ ...on, mode: "default" }), false);
  assert.equal(shouldAutoStartPlan({ ...on, planEnabled: true }), false);
  assert.equal(shouldAutoStartPlan({ ...on, planAvailable: false }), false);
});

test("the plan-start mark is per session and taken once", () => {
  assert.equal(isPlanStartPending("s-once"), false);
  assert.equal(consumePlanStartPending("s-once"), false);
  markPlanStartPending("s-once");
  markPlanStartPending("s-once");
  assert.equal(isPlanStartPending("s-once"), true);
  assert.equal(isPlanStartPending("s-other"), false);
  assert.equal(consumePlanStartPending("s-once"), true);
  assert.equal(isPlanStartPending("s-once"), false);
  assert.equal(consumePlanStartPending("s-once"), false);
});
