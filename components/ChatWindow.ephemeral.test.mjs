import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("ephemeral transcript rows do not offer Fork", async () => {
  const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
  assert.match(source, /bashRunning \|\| isNew \|\| sessionEphemeral \? undefined : forkFromMessage/); // fork: ephemeral sessions
});
