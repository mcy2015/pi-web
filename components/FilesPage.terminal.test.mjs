// The fork's /files route keeps its own terminal tabs, so upstream's rules for a folder's
// several terminals (#2000) have to be wired here as well as in AppShell: TerminalPanel asks
// for a new shell through `onNew`, the tab keeps its number through a restart, and the number
// survives a page reload. The wiring is component code with no headless entry point, so the
// source is read (as components/ChatColumn.test.mjs does for the chat's geometry) and the
// number rules run against the real helpers.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { newTerminalTab, nextTerminalNumber, restoreTerminalTabs, terminalTabLabel } from "./terminal-tab-state.ts";

const source = await readFile(new URL("./FilesPage.tsx", import.meta.url), "utf8");

test("the /files page answers TerminalPanel's onNew with another shell in that folder", () => {
  assert.match(
    source,
    /<TerminalPanel[\s\S]{0,400}onNew=\{\(\) => handleNewTerminal\(tab\.cwd\)\}/,
    "every mounted TerminalPanel gets onNew, like AppShell does",
  );
  // Numbered from the tabs as the update finds them, so two quick clicks differ.
  assert.match(source, /setTerminalTabs\(\(all\) => \[\.\.\.all, \{ \.\.\.tab, n: nextTerminalNumber\(all, dir\) \}\]\)/);
  assert.match(source, /setActiveTabId\(tab\.id\)/);
});

test("a restarted /files terminal keeps its own number, so two shells of a folder stay distinct", () => {
  assert.match(source, /newTerminalTab\(tab\.cwd, tab\.n\)/, "restart passes the tab's number through");
  const first = newTerminalTab("/repo");
  const second = newTerminalTab("/repo", nextTerminalNumber([first], "/repo"));
  assert.equal(second.n, 2);
  const restarted = newTerminalTab(second.cwd, second.n);
  assert.notEqual(restarted.id, second.id);
  assert.equal(restarted.n, 2);
  assert.equal(nextTerminalNumber([first, restarted], "/repo"), 3, "the free number skips the kept one");
});

test("the /files page persists a tab's number, and its label shows it from the second on", () => {
  assert.match(source, /tabs: terminalTabs\.map\(\(\{ id, cwd, n \}\) => \(\{ id, cwd, n \}\)\)/);
  assert.match(source, /label: terminalTabLabel\(tab, getFileName\(tab\.cwd\) \|\| tab\.cwd\)/);
  const saved = restoreTerminalTabs(JSON.stringify({ tabs: [{ id: newTerminalTab("/repo").id, cwd: "/repo", n: 2 }] }));
  assert.equal(saved.tabs[0].n, 2);
  assert.equal(terminalTabLabel(saved.tabs[0], "repo"), "repo (2)");
});
