// The chat's column: the transcript, the todo and plan panels, the web card
// dock, the composer and the new-session hero each hold one column (capped at
// --chat-content-max-width) inside a box of their own. They line up only while
// every box leaves as much room on its left as on its right — the chat's
// centre — and every column centres itself and adds no side room of its own.
// The boxes are inline styles, so the sources are read: each block's box and
// column are found and their style checked. The transcript's box is the one
// that differs: its padding keeps room for the floating minimap rail on each
// side, so it is read apart. Upstream's composer and hero pad 36px more on the
// right, for a minimap on the right; with this fork's rail on the left that
// split the column by 33px.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = (name) => readFile(new URL(name, import.meta.url), "utf8");
const [chatWindow, chatInput, minimap, minimapCss, todoPanel, planPanel, webCardDock, globalsCss] = await Promise.all(
  ["ChatWindow.tsx", "ChatInput.tsx", "ChatMinimap.tsx", "ChatMinimap.module.css", "TodoPanel.tsx", "PlanPanel.tsx", "WebCardDock.tsx", "../app/globals.css"].map(source),
);

/** Every inline `style={{ … }}` object of a source, in order: its text, and the opening tag it
 *  sits in (the element's `<` up to the `style`). Braces are counted, so an object holding a
 *  spread or a template string is read to its own end. */
function styleObjects(sourceText) {
  const objects = [];
  const opener = /style=\{\{/g;
  for (let match = opener.exec(sourceText); match; match = opener.exec(sourceText)) {
    const start = match.index + match[0].length;
    let depth = 2;
    let end = start;
    for (; depth > 0 && end < sourceText.length; end++) {
      if (sourceText[end] === "{") depth += 1;
      else if (sourceText[end] === "}") depth -= 1;
    }
    objects.push({ text: sourceText.slice(start, end - 1), tag: sourceText.slice(sourceText.lastIndexOf("<", match.index), match.index) });
    opener.lastIndex = end;
  }
  return objects;
}

const COLUMN_CAP = 'maxWidth: "var(--chat-content-max-width, 820px)"';
const SIDE_ROOM = /paddingLeft|paddingRight|paddingInline|marginLeft|marginRight/;
/** Tailwind's spacing utilities for one side, or for both as one value. */
const SIDE_CLASS = /(?:^|\s)(?:p|px|pl|pr|m|mx|ml|mr)-/;

/** A column: capped alike, centred by its own margins, with no side room of its own. The hero's
 *  column takes its margins from app/globals.css instead. */
function assertColumn(column, where) {
  assert.ok(column.text.includes(COLUMN_CAP), `${where}: the column is capped`);
  assert.doesNotMatch(column.text, SIDE_ROOM, `${where}: no side room on the column`);
  if (/className="new-session-hero-inner"/.test(column.tag)) {
    assert.match(globalsCss, /\.new-session-hero-inner \{\s*margin: 0 auto;\s*\}/, "the hero's column centres by its rule");
  } else {
    assert.match(column.text, /\bmargin: "0 auto"/, `${where}: the column centres itself`);
  }
}

/** A box whose side room is all in one padding shorthand, which leaves as much on the left as on
 *  the right. The composer's shorthand reads `compact ? 0 : "…"`: the quote popover's composer
 *  has no padding. */
function assertBox(box, where) {
  const shorthand = box.text.match(/\bpadding: (?:compact \? 0 : )?"([^"]+)"/);
  assert.ok(shorthand, `${where}: the box's padding is one shorthand`);
  assert.doesNotMatch(box.text, SIDE_ROOM, `${where}: no side room besides the shorthand`);
  assert.doesNotMatch(box.tag, SIDE_CLASS, `${where}: no side room through a utility class`);
  // One to four values: top, right, bottom, left — a missing side takes the one across from it.
  const values = shorthand[1].split(/\s+/).map(Number.parseFloat);
  const right = values[1] ?? values[0];
  const left = values[3] ?? values[1] ?? values[0];
  assert.equal(left, right, `${where}: as much room on the left as on the right`);
}

test("the transcript's box keeps room for the rail on each side, over a scrollbar gutter taken on both edges", () => {
  const objects = styleObjects(chatWindow);
  const list = objects.findIndex((object) => /ref=\{scrollContainerRef\}/.test(object.tag));
  assert.ok(list >= 0, "the list");
  const [scroller, box, column] = objects.slice(list, list + 3);
  assert.match(scroller.text, /\bscrollbarGutter: "stable both-edges"/);
  assert.doesNotMatch(scroller.tag, /\[scrollbar-gutter:/, "the gutter is set in one place, here");
  assert.doesNotMatch(scroller.tag, SIDE_CLASS, "the list: no side room through a utility class");
  assert.match(column.tag, /ref=\{messageContentRef\}/, "the list's box, then its column");
  assertColumn(column, "transcript");

  // Two values, so both sides read the same: the column's own padding, and on a desktop as much
  // again as the rail is wide — on the left for the rail, on the right for the centre's sake. A
  // phone has no rail.
  const kept = box.text.match(/padding: `0 \$\{(isMobile \? ([^:]+?) : ([^}]+?))\}px`/);
  assert.ok(kept, "the box's padding is two values around one expression");
  const [, expression, phone, desktop] = kept;
  const columnPadding = Number(chatWindow.match(/^const CHAT_COLUMN_PADDING = (\d+);$/m)[1]);
  const railWidth = Number(minimap.match(/^export const MINIMAP_RAIL_WIDTH = (\d+);$/m)[1]);
  assert.equal(expression, "isMobile ? CHAT_COLUMN_PADDING : CHAT_COLUMN_PADDING + MINIMAP_RAIL_WIDTH");
  assert.equal(phone.trim(), "CHAT_COLUMN_PADDING");
  assert.equal(desktop.trim(), "CHAT_COLUMN_PADDING + MINIMAP_RAIL_WIDTH");
  assert.doesNotMatch(box.text, SIDE_ROOM, "the list's box: no side room besides the shorthand");
  assert.doesNotMatch(box.tag, SIDE_CLASS, "the list's box: no side room through a utility class");
  assert.ok(columnPadding > 0 && railWidth > 0 && columnPadding + railWidth > railWidth, "the column starts past the rail");
});

test("the rail floats over the list and is as wide as the one constant", () => {
  const railRule = minimapCss.match(/\n\.rail \{([^}]*)\}/);
  assert.ok(railRule, ".rail is a rule");
  // Out of the list's row, and laid along the whole of the row's left edge, so it is as tall.
  assert.match(railRule[1], /position: absolute/);
  for (const side of ["top", "bottom", "left"]) assert.match(railRule[1], new RegExp(`${side}: 0;`), `${side}: 0`);
  assert.doesNotMatch(railRule[1], /flex-shrink|(^|\s)(width|right):/, "its width is set on the element, once");
  assert.match(minimap, /className=\{styles\.rail\}\s+style=\{\{ width: MINIMAP_RAIL_WIDTH \}\}/);
});

test("the notices' box and the scroll-to-bottom button's box span the transcript's row whole", () => {
  // The list's column centres in the transcript's row (margin: 0 auto), whose scrollbar takes a
  // gutter on both edges alike, so the row's centre is the column's. Both layers float over that
  // row, the button centred in its box and each notice at its right end: their box must be the
  // row whole. Upstream keeps 36px off the row's right edge for its right-hand minimap, which set
  // the notices and the button 18px left of the column (56px: 28px) — the one thing off it.
  const objects = styleObjects(chatWindow);
  const notices = objects.find((object) => /top: 12,\s*bottom: 12,/.test(object.text));
  assert.ok(notices, "the notices' box");
  assert.match(notices.tag, /^<div\s+$/, "the notices' box is the bare div before the list");
  assert.match(notices.text, /position: "absolute"/);
  assert.match(notices.text, /left: 0,\s*(?:\/\/[^\n]*\n\s*)*right: 0,/);
  const button = objects.find((object) => /bottom: "100%"/.test(object.text));
  assert.ok(button, "the scroll-to-bottom button's box");
  assert.match(button.text, /position: "absolute"/);
  assert.match(button.text, /left: 0,\s*(?:\/\/[^\n]*\n\s*)*right: 0,/);
  for (const [name, box] of [["notices", notices], ["button", button]]) {
    assert.doesNotMatch(box.text, /right: isMobile|CHAT_RIGHT_GUTTER|MINIMAP_RAIL_WIDTH|CHAT_COLUMN_PADDING \+/, `${name}: no room kept on one side`);
  }
  assert.doesNotMatch(chatWindow, /CHAT_RIGHT_GUTTER/);
});

test("the composer, the dock, the todo and plan panels and the hero leave as much room on the left as on the right", () => {
  // Each block: its source, the tag its box is known by, and how many style objects sit between
  // the box and its column.
  const blocks = {
    composer: [chatInput, /chat-input-shell"\}/, 2],
    dock: [webCardDock, /id=\{WEB_CARD_DOCK_ID\}/, 1],
    todo: [todoPanel, /<div\s*$/, 1],
    plan: [planPanel, /<div\s*$/, 1],
    hero: [chatWindow, /className="new-session-hero"/, 1],
  };
  for (const [name, [text, tag, toColumn]] of Object.entries(blocks)) {
    const objects = styleObjects(text);
    const at = objects.findIndex((object) => tag.test(object.tag));
    assert.ok(at >= 0, `${name}: the box`);
    assertBox(objects[at], name);
    if (toColumn === 2) assert.match(objects[at + 1].text, /display: "none"/, `${name}: only the hidden file input sits between the box and the column`);
    assertColumn(objects[at + toColumn], name);
  }
});

test("the chat's columns are these six, each capped alike and centred by its own margins", () => {
  const sources = { "ChatWindow.tsx": chatWindow, "ChatInput.tsx": chatInput, "TodoPanel.tsx": todoPanel, "PlanPanel.tsx": planPanel, "WebCardDock.tsx": webCardDock };
  const columns = Object.entries(sources).flatMap(([name, text]) => styleObjects(text)
    .filter((object) => object.text.includes("chat-content-max-width"))
    .map((object) => [`${name} at ${object.start}`, object]));
  assert.equal(columns.length, 6, "transcript, composer, dock, todo, plan, hero");
  for (const [where, column] of columns) assertColumn(column, where);
});

test("upstream's right-hand-minimap padding stays out of the fork", () => {
  // Upstream pads the composer and the new-session hero 36px more on the right
  // for a minimap mounted after the list; a merge that brings the lines back
  // splits the column again.
  assert.doesNotMatch(chatInput, /ChatMinimap alignment/);
  assert.doesNotMatch(chatWindow, /paddingRight: isMobile \? 16 : 52/);
  assert.doesNotMatch(webCardDock, /paddingRight/);
});
