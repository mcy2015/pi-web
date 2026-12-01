import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  createExecutionModeGateExtension,
  executionModeGateTitle,
  executionModeGateMessage,
  resolveTrustedChecks,
  EXECUTION_MODE_GATE_EXTENSION_NAME,
} = await jiti.import("./execution-mode-extension.ts");

/** A session branch that recorded `mode` (none when undefined). */
function branch(mode) {
  return mode === undefined ? [] : [{ type: "custom", customType: "pi-web:execution-mode", data: { version: 1, mode } }];
}

/** Loads the gate the way the resource loader would and hands back its tool_call handler. */
function loadGate(options = {}) {
  const { mode, tools = [], hasUI = true, trustedChecks } = options;
  // An explicit `confirmResult: undefined` must reach the gate as a dismissed dialog.
  const confirmResult = "confirmResult" in options ? options.confirmResult : true;
  const handlers = [];
  const confirms = [];
  const extension = createExecutionModeGateExtension(trustedChecks ? { trustedChecks: () => trustedChecks } : undefined);
  assert.equal(extension.name, EXECUTION_MODE_GATE_EXTENSION_NAME);
  assert.equal(extension.hidden, true);
  extension.factory({
    on(event, handler) { if (event === "tool_call") handlers.push(handler); },
    getAllTools: () => tools,
  });
  assert.equal(handlers.length, 1, "registers exactly one tool_call handler");
  const ctx = {
    sessionManager: { getBranch: () => branch(mode) },
    hasUI,
    ui: { confirm: async (title, message) => { confirms.push({ title, message }); return confirmResult; } },
  };
  return { call: (toolName, input = {}) => handlers[0]({ toolName, input }, ctx), confirms };
}

const MCP_READ = { name: "mcp__docs__read", annotations: { readOnlyHint: true } };
const MCP_WRITE = { name: "mcp__docs__write", annotations: {} };

test("default and full never ask: destructive calls pass untouched", async () => {
  for (const mode of ["default", "full"]) {
    const gate = loadGate({ mode });
    assert.equal(await gate.call("bash", { command: "rm -rf build" }), undefined, mode);
    assert.equal(await gate.call("edit", { path: "a.ts" }), undefined, mode);
    assert.equal(await gate.call("Agent", { prompt: "x" }), undefined, mode);
    assert.equal(gate.confirms.length, 0, mode);
  }
});

test("a session that recorded no mode reads as default", async () => {
  const gate = loadGate({ mode: undefined });
  assert.equal(await gate.call("bash", { command: "rm -rf build" }), undefined);
  assert.equal(gate.confirms.length, 0);
});

test("confirm mode asks for a destructive bash call and lets it through on confirm", async () => {
  const gate = loadGate({ mode: "confirm" });
  assert.equal(await gate.call("bash", { command: "rm -rf build" }), undefined);
  assert.equal(gate.confirms.length, 1);
  assert.equal(gate.confirms[0].title, "Execution mode: confirm");
  assert.ok(gate.confirms[0].message.includes("rm -rf build"), gate.confirms[0].message);
});

test("a refused or dismissed dialog blocks with a reason", async () => {
  for (const confirmResult of [false, undefined]) {
    const gate = loadGate({ mode: "confirm", confirmResult });
    const result = await gate.call("bash", { command: "rm -rf build" });
    assert.equal(result.block, true);
    assert.ok(typeof result.reason === "string" && result.reason.length > 0);
  }
});

test("without a dialog-capable UI the gate blocks without asking", async () => {
  const gate = loadGate({ mode: "confirm", hasUI: false });
  const result = await gate.call("edit", { path: "a.ts" });
  assert.equal(result.block, true);
  assert.equal(gate.confirms.length, 0);
});

test("a whitelisted command and the read-only tools pass in confirm mode", async () => {
  const gate = loadGate({ mode: "confirm" });
  assert.equal(await gate.call("bash", { command: "ls -la" }), undefined);
  assert.equal(await gate.call("bash", { command: "npm test" }), undefined);
  assert.equal(await gate.call("read", { path: "a.ts" }), undefined);
  assert.equal(gate.confirms.length, 0);
});

test("auto-edit lets edit and write through; confirm mode asks for them", async () => {
  const auto = loadGate({ mode: "auto-edit" });
  assert.equal(await auto.call("edit", { path: "a.ts" }), undefined);
  assert.equal(await auto.call("write", { path: "b.ts" }), undefined);
  assert.equal(auto.confirms.length, 0);
  const confirm = loadGate({ mode: "confirm" });
  assert.equal(await confirm.call("edit", { path: "a.ts" }), undefined);
  assert.equal(confirm.confirms.length, 1);
});

test("ask and plan ask for edit, write, bash and powershell even when the command is whitelisted", async () => {
  for (const mode of ["ask", "plan"]) {
    const gate = loadGate({ mode });
    for (const [toolName, input] of [["edit", { path: "a.ts" }], ["write", { path: "b.ts" }], ["bash", { command: "ls" }], ["powershell", { command: "Get-ChildItem" }]]) {
      await gate.call(toolName, input);
    }
    assert.equal(gate.confirms.length, 4, mode);
  }
});

test("MCP tools: readOnlyHint passes, anything else asks", async () => {
  const gate = loadGate({ mode: "confirm", tools: [MCP_READ, MCP_WRITE] });
  assert.equal(await gate.call("mcp__docs__read", { path: "x" }), undefined);
  await gate.call("mcp__docs__write", { path: "x" });
  assert.equal(gate.confirms.length, 1);
});

test("spawning a subagent asks in every gated mode; steering and reading one never does", async () => {
  for (const mode of ["ask", "plan", "confirm", "auto-edit"]) {
    const gate = loadGate({ mode });
    await gate.call("Agent", { prompt: "rm -rf build" });
    assert.equal(await gate.call("get_subagent_result", { agent_id: "x" }), undefined);
    assert.equal(await gate.call("steer_subagent", { agent_id: "x", message: "y" }), undefined);
    assert.equal(gate.confirms.length, 1, mode);
  }
});

test("trusted checks come from the option, else the settings, else the defaults", async () => {
  const gate = loadGate({ mode: "confirm", trustedChecks: ["npm run build"] });
  assert.equal(await gate.call("bash", { command: "npm run build" }), undefined);
  assert.equal(gate.confirms.length, 0);
  assert.deepEqual([...resolveTrustedChecks({ trustedChecks: () => ["x"] })], ["x"]);
  assert.ok(resolveTrustedChecks().includes("npm test"));
});

test("the dialog copy names the mode and the call", () => {
  assert.equal(executionModeGateTitle("plan"), "Execution mode: plan");
  assert.equal(executionModeGateMessage("bash", "not whitelisted", "rm -rf build\ncd /"), "bash rm -rf build: not whitelisted. Allow once?");
  assert.equal(executionModeGateMessage("edit", "edits files"), "edit: edits files. Allow once?");
});
