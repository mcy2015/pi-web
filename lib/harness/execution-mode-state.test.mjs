import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  EXECUTION_MODE_TYPE,
  appendSessionExecutionMode,
  executionModeToolNames,
  parseExecutionMode,
  readSessionExecutionMode,
} = await createJiti(import.meta.url).import("./execution-mode-state.ts");

const entry = (data, customType = EXECUTION_MODE_TYPE) => ({
  type: "custom",
  customType,
  data,
  id: Math.random().toString(16),
  parentId: null,
  timestamp: "2026-01-01T00:00:00.000Z",
});

test("parseExecutionMode accepts the six modes", () => {
  for (const mode of ["default", "ask", "plan", "confirm", "auto-edit", "full"]) {
    assert.equal(parseExecutionMode(mode), mode);
  }
});

test("parseExecutionMode rejects everything else", () => {
  for (const value of [undefined, null, "", " Plan ", "AUTO-EDIT", "readonly", 1, true, {}, ["plan"]]) {
    assert.equal(parseExecutionMode(value), undefined, String(value));
  }
});

test("readSessionExecutionMode: no entry means undefined (the default mode)", () => {
  assert.equal(readSessionExecutionMode([]), undefined);
  assert.equal(readSessionExecutionMode([entry({ version: 1, mode: "plan" }, "pi-web:tool-selection")]), undefined);
  assert.equal(readSessionExecutionMode([entry(undefined)]), undefined);
});

test("readSessionExecutionMode: the newest valid entry wins", () => {
  const entries = [
    entry({ version: 1, mode: "ask" }),
    entry({ version: 1, mode: "plan" }),
    entry({ version: 1, mode: "full" }),
  ];
  assert.equal(readSessionExecutionMode(entries), "full");
});

test("readSessionExecutionMode: malformed entries are skipped, not fatal", () => {
  const malformed = [
    entry({ version: 2, mode: "plan" }),
    entry({ version: 1, mode: "yolo" }),
    entry({ version: 1 }),
    entry({ version: 1, mode: ["plan"] }),
    entry("plan"),
    entry(null),
    entry(undefined),
    [1, 2, 3],
  ];
  assert.equal(readSessionExecutionMode(malformed), undefined);
  assert.equal(
    readSessionExecutionMode([entry({ version: 1, mode: "ask" }), ...malformed]),
    "ask",
    "an invalid newer entry does not hide a valid older one",
  );
});

test("readSessionExecutionMode: branch replay lets later entries override earlier ones", () => {
  const trunk = [entry({ version: 1, mode: "default" }), entry({ version: 1, mode: "plan" })];
  assert.equal(readSessionExecutionMode(trunk), "plan");
  assert.equal(readSessionExecutionMode([...trunk, entry({ version: 1, mode: "confirm" })]), "confirm");
  assert.equal(readSessionExecutionMode([...trunk, entry({ version: 1, mode: "default" })]), "default");
});

test("appendSessionExecutionMode writes a versioned custom entry", () => {
  const appended = [];
  const sm = { appendCustomEntry(type, data) { appended.push({ type, data }); } };
  appendSessionExecutionMode(sm, "auto-edit");
  assert.deepEqual(appended, [{ type: EXECUTION_MODE_TYPE, data: { version: 1, mode: "auto-edit" } }]);
});

test("appendSessionExecutionMode round-trips through readSessionExecutionMode", () => {
  let entries = [];
  const sm = { appendCustomEntry(type, data) { entries = [...entries, entry(data, type)]; } };
  assert.equal(readSessionExecutionMode(entries), undefined);
  appendSessionExecutionMode(sm, "plan");
  assert.equal(readSessionExecutionMode(entries), "plan");
  appendSessionExecutionMode(sm, "full");
  assert.equal(readSessionExecutionMode(entries), "full");
});

test("executionModeToolNames maps the six modes", () => {
  // ask = the read-only preset + the plan-question built-in's ask_user.
  assert.deepEqual(executionModeToolNames("ask"), ["read", "grep", "find", "ls", "ask_user"]);
  assert.deepEqual(executionModeToolNames("plan"), ["read", "grep", "find", "ls", "bash"]);
  assert.equal(executionModeToolNames("default"), undefined);
  assert.equal(executionModeToolNames("confirm"), undefined);
  assert.equal(executionModeToolNames("auto-edit"), undefined);
  assert.equal(executionModeToolNames("full"), undefined);
});

test("every pin a mode hands out passes the tool-selection check that applies it", async () => {
  // setRpcSessionTools / startRpcSession validate a pin against the pinnable names before it
  // reaches the session; a name outside them is a 400, which is what an ask pin with ask_user
  // was until lib/session-tool-selection.ts learned the fork's own tool (Phase 2d review B1).
  const { validateSessionToolSelection } = await createJiti(import.meta.url).import("../session-tool-selection.ts");
  for (const mode of ["ask", "plan"]) {
    const pin = executionModeToolNames(mode);
    assert.ok(pin, mode);
    assert.deepEqual(validateSessionToolSelection(pin), pin);
  }
});

test("executionModeToolNames returns a fresh array, never the shared preset", () => {
  const first = executionModeToolNames("ask");
  first.push("edit");
  assert.deepEqual(executionModeToolNames("ask"), ["read", "grep", "find", "ls", "ask_user"]);
  assert.deepEqual(executionModeToolNames("plan"), ["read", "grep", "find", "ls", "bash"]);
});
