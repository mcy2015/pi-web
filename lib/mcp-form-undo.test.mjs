import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const {
  MCP_FORM_UNDO_MAX_RECORDS,
  MCP_FORM_UNDO_TTL_MS,
  heldEditedCount,
  holdEditedEntry,
  returnEditedEntry,
  takeEditedEntry,
} = await jiti.import("./mcp-form-undo.ts");
const { heldRemovalCount } = await jiti.import("./mcp-undo.ts");

const edit = (name = "api") => ({
  scope: "global",
  name,
  path: "/agent/mcp.json",
  entry: { url: "https://api.example.com/mcp" },
  index: 2,
  newName: name,
});

test("an edit is held for the TTL under a token that takes it once", () => {
  const now = 1_000_000;
  const { token, expiresAt } = holdEditedEntry(edit(), { now, ttlMs: 1000 });
  assert.equal(expiresAt, now + 1000);
  assert.equal(typeof token, "string");
  assert.equal(heldEditedCount(), 1);
  const taken = takeEditedEntry(token, now + 500);
  assert.deepEqual(taken, { ...edit(), token, expiresAt }, "the edit as held, with its token so a failed restore can hand it back");
  assert.equal(taken.token, token);
  assert.equal(takeEditedEntry(token, now + 500), undefined, "once");
  assert.equal(heldEditedCount(), 0);
});

test("the default TTL is a removal's", () => {
  assert.equal(MCP_FORM_UNDO_TTL_MS, 60_000);
  assert.equal(MCP_FORM_UNDO_MAX_RECORDS, 100);
  const now = Date.now();
  const { token, expiresAt } = holdEditedEntry(edit());
  assert.ok(expiresAt >= now + 60_000 - 1 && expiresAt <= Date.now() + 60_000);
  assert.ok(takeEditedEntry(token, now), "taken here, so the next case starts with nothing held");
});

test("an expired edit is not taken, and one handed back past its expiry is not held again", () => {
  const { token } = holdEditedEntry(edit(), { now: 0, ttlMs: 10 });
  assert.equal(takeEditedEntry(token, 11), undefined);
  assert.equal(heldEditedCount(), 0);
  const second = holdEditedEntry(edit("second"), { now: 0, ttlMs: 10 });
  const taken = takeEditedEntry(second.token, 5);
  returnEditedEntry(taken, 11);
  assert.equal(heldEditedCount(), 0, "nothing of its time was left");
  assert.equal(takeEditedEntry(second.token, 5), undefined);
});

test("an edit a failed undo took is handed back under the same token, for the time it had left", () => {
  const { token, expiresAt } = holdEditedEntry(edit(), { now: 100, ttlMs: 1000 });
  const taken = takeEditedEntry(token, 200);
  returnEditedEntry(taken, 300);
  returnEditedEntry(taken, 300);
  assert.equal(heldEditedCount(), 1, "a record that is held again is not added a second time");
  assert.deepEqual(takeEditedEntry(token, 400), { ...taken, expiresAt }, "the same expiry, not a fresh minute");
  assert.equal(heldEditedCount(), 0);
});

test("an edit without its token cannot be put back, since nothing could find it again", () => {
  const { token } = holdEditedEntry(edit(), { now: 0, ttlMs: 1000 });
  const taken = takeEditedEntry(token, 1);
  const { token: _omitted, ...withoutToken } = taken;
  void _omitted;
  returnEditedEntry(withoutToken, 2);
  assert.equal(heldEditedCount(), 0);
});

test("at most 100 edits are held; the oldest goes first", () => {
  assert.equal(heldEditedCount(), 0, "the cases before this one left nothing held");
  const tokens = [];
  for (let count = 0; count < MCP_FORM_UNDO_MAX_RECORDS; count += 1) {
    tokens.push(holdEditedEntry(edit(`api-${count}`), { now: 0, ttlMs: 60_000 }).token);
  }
  assert.equal(heldEditedCount(), MCP_FORM_UNDO_MAX_RECORDS);
  tokens.push(holdEditedEntry(edit("api-overflow"), { now: 0, ttlMs: 60_000 }).token);
  assert.equal(heldEditedCount(), MCP_FORM_UNDO_MAX_RECORDS);
  assert.equal(takeEditedEntry(tokens[0], 1), undefined, "the oldest was dropped");
  assert.equal(takeEditedEntry(tokens[100], 1)?.name, "api-overflow");
  for (const token of tokens.slice(1, 100)) takeEditedEntry(token, 1);
  assert.equal(heldEditedCount(), 0);
});

test("an edit's hold is a removal's apart: the two never take each other's tokens", async () => {
  const { holdRemovedEntry, takeRemovedEntry } = await jiti.import("./mcp-undo.ts");
  const removal = holdRemovedEntry({ scope: "global", name: "removed", path: "/agent/mcp.json", entry: { command: "x" }, index: 0 }, { now: 0 });
  const { token } = holdEditedEntry(edit(), { now: 0, ttlMs: 1000 });
  assert.equal(takeRemovedEntry(token, 1), undefined);
  assert.equal(takeEditedEntry(removal.token, 1), undefined);
  assert.equal(heldEditedCount(), 1);
  takeRemovedEntry(removal.token, 1);
  assert.equal(heldRemovalCount(), 0);
});
