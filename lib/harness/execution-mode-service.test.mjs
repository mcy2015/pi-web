import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Only the pure functions are under test here: nothing below reaches rpc-manager, session-reader
// or the session files (the impure paths go through app/api/sessions/[id]/mode and the app).
const { effectiveMode, nextToolPin, planTransitionCommand } = await createJiti(import.meta.url).import("./execution-mode-service.ts");

const PLAN_STATE = "plan-mode-state";

const entry = (customType, data) => ({
  type: "custom",
  customType,
  data,
  id: Math.random().toString(16),
  parentId: null,
  timestamp: "2026-01-01T00:00:00.000Z",
});

const planOn = [entry(PLAN_STATE, { enabled: true, awaitingAction: false })];
const planSaved = [entry(PLAN_STATE, { enabled: false, awaitingAction: false, savedPlan: { plan: "do it" } })];
const planImplementing = [entry(PLAN_STATE, { enabled: false, awaitingAction: false, activeImplementation: { plan: "do it" } })];
const planOff = [entry(PLAN_STATE, { enabled: false, awaitingAction: false })];

test("planTransitionCommand: switching to plan", () => {
  assert.equal(planTransitionCommand([], "plan"), "start", "a session that never touched plan-mode has it off");
  assert.equal(planTransitionCommand(planOff, "plan"), "start");
  assert.equal(planTransitionCommand(planSaved, "plan"), "start", "a saved plan is not plan-mode being on");
  assert.equal(planTransitionCommand(planOn, "plan"), undefined, "already on");
});

test("planTransitionCommand: switching away from plan never exits a saved or in-flight plan", () => {
  for (const next of ["default", "ask", "confirm", "auto-edit", "full"]) {
    assert.equal(planTransitionCommand([], next), undefined, `${next}: no plan-mode entry`);
    assert.equal(planTransitionCommand(planOff, next), undefined, `${next}: already off`);
    assert.equal(planTransitionCommand(planSaved, next), undefined, `${next}: /plan exit would clear the saved plan`);
    assert.equal(planTransitionCommand(planImplementing, next), undefined, `${next}: an implementation is in flight`);
    assert.equal(planTransitionCommand(planOn, next), "exit", `${next}: plan-mode is on`);
  }
});

test("planTransitionCommand: the newest plan-mode-state entry decides", () => {
  assert.equal(planTransitionCommand([...planOn, ...planOff], "default"), undefined);
  assert.equal(planTransitionCommand([...planOff, ...planOn], "default"), "exit");
  assert.equal(planTransitionCommand([...planOn, entry("other", { enabled: true })], "default"), "exit", "other entries do not count");
});

test("planTransitionCommand: a malformed entry counts as no plan state", () => {
  for (const malformed of [
    entry(PLAN_STATE, undefined),
    entry(PLAN_STATE, null),
    entry(PLAN_STATE, "enabled"),
    entry(PLAN_STATE, { enabled: "true" }),
    entry(PLAN_STATE, { enabled: 1 }),
    entry(PLAN_STATE, {}),
    entry(PLAN_STATE, [true]),
  ]) {
    assert.equal(planTransitionCommand([malformed], "plan"), "start", JSON.stringify(malformed.data));
    assert.equal(planTransitionCommand([malformed], "default"), undefined, JSON.stringify(malformed.data));
  }
});

test("nextToolPin: a pinning mode applies its pin, an unpinned one releases only the previous mode's pin", () => {
  const readOnly = ["read", "grep", "find", "ls", "ask_user"];
  const planPin = ["read", "grep", "find", "ls", "bash"];
  const coding = ["read", "bash", "edit", "write"];
  // Into a pinning mode: applied unless the selection already is that pin (order aside).
  assert.deepEqual(nextToolPin(undefined, undefined, "ask"), { apply: true, toolNames: readOnly });
  assert.deepEqual(nextToolPin("ask", ["ask_user", "ls", "read", "grep", "find"], "ask"), { apply: false, toolNames: readOnly });
  assert.deepEqual(nextToolPin("ask", readOnly, "plan"), { apply: true, toolNames: planPin });
  // Out of a pin: released only when the session still carries that very pin.
  assert.deepEqual(nextToolPin("ask", readOnly, "default"), { apply: true, toolNames: undefined });
  assert.deepEqual(nextToolPin("plan", planPin, "confirm"), { apply: true, toolNames: undefined });
  // A preset the user chose, or no previous mode at all: left alone.
  assert.deepEqual(nextToolPin("default", coding, "full"), { apply: false, toolNames: undefined });
  assert.deepEqual(nextToolPin(undefined, coding, "default"), { apply: false, toolNames: undefined });
  assert.deepEqual(nextToolPin("ask", coding, "auto-edit"), { apply: false, toolNames: undefined }, "the pin was replaced by a preset: not ours to release");
  assert.deepEqual(nextToolPin(undefined, undefined, "confirm"), { apply: false, toolNames: undefined });
  // A session pinned into ask before Phase 2d added ask_user carries the four read-only names:
  // still this fork's pin, released the same way; three of them are not.
  assert.deepEqual(nextToolPin("ask", ["read", "grep", "find", "ls"], "default"), { apply: true, toolNames: undefined }, "the pre-2d ask pin is ours too");
  assert.deepEqual(nextToolPin("ask", ["read", "grep", "find"], "default"), { apply: false, toolNames: undefined }, "anything else is a preset");
  assert.deepEqual(nextToolPin("plan", ["read", "grep", "find", "ls"], "default"), { apply: false, toolNames: undefined }, "the legacy allowance is the ask mode's only");
});

test("planTransitionCommand: the plan-mode transition message and tool results are not state entries", () => {
  const others = [
    { type: "custom_message", customType: "plan-mode-transition", content: "", details: { mode: "plan" } },
    entry("pi-web:execution-mode", { version: 1, mode: "plan" }),
    entry("pi-web:tool-selection", { version: 1, tools: ["read"] }),
  ];
  assert.equal(planTransitionCommand(others, "plan"), "start", "no plan-mode-state entry: plan-mode is off, so it starts");
  assert.equal(planTransitionCommand(others, "default"), undefined);
});

test("effectiveMode: plan-mode on shows plan whatever the selection", () => {
  for (const mode of [undefined, "default", "ask", "plan", "confirm", "auto-edit", "full"]) {
    assert.equal(effectiveMode(mode, true), "plan", String(mode));
  }
});

test("effectiveMode: plan-mode off shows the selection, default when none", () => {
  assert.equal(effectiveMode(undefined, false), "default");
  assert.equal(effectiveMode("default", false), "default");
  assert.equal(effectiveMode("ask", false), "ask");
  assert.equal(effectiveMode("plan", false), "plan", "the selection itself is kept when plan-mode is off");
  assert.equal(effectiveMode("confirm", false), "confirm");
  assert.equal(effectiveMode("auto-edit", false), "auto-edit");
  assert.equal(effectiveMode("full", false), "full");
});
