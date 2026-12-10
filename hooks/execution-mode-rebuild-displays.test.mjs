// A mode switch that crosses the Chat-only boundary rebuilds the wrapper, and the fork's
// `handleExecutionModeSwitched` then has to do for that wrapper exactly what upstream's
// `set_tools` does: drop the extension displays (no event carries the old wrapper's closure)
// and read them back from `get_state`, since a reopened stream replays only footer and header
// (lib/agent-event-stream.ts). Both live in one hook with no headless entry point, so the two
// callbacks are cut out of the source and compared.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./useAgentSession.ts", import.meta.url), "utf8");

/** One `const <name> = useCallback(` body: its text up to the next top-level `const `. */
function callbackBody(name) {
  const start = source.indexOf(`const ${name} = useCallback(`);
  assert.notEqual(start, -1, `${name} is there`);
  const next = source.indexOf("\n  const ", start + name.length);
  return source.slice(start, next === -1 ? source.length : next);
}

const CLEAR = "applyExtensionDisplays({ extensionStatuses: [], extensionWidgets: [], extensionFooter: null, extensionHeader: null });";
const READ_BACK = "applyExtensionDisplays(state);";

test("the mode switch rebuilds the way set_tools does: displays dropped, then read from the state", () => {
  const setTools = callbackBody("handleToolPresetChange");
  const modeSwitch = callbackBody("handleExecutionModeSwitched");
  for (const [name, body] of [["set_tools", setTools], ["the mode switch", modeSwitch]]) {
    assert.ok(body.includes(CLEAR), `${name} clears statuses, widgets, footer and header`);
    assert.ok(body.includes(READ_BACK), `${name} reads them back from get_state (a reopened stream replays only footer and header)`);
  }
});
