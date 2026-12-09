import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { isSubstantiveTextBlock, blocksHaveSubstantiveText, answerStandsAlone, SUBSTANTIVE_TEXT_CHARS, SUBSTANTIVE_TEXT_LINES } =
  await jiti.import("./process-fold-substance.ts");

const text = (value) => ({ type: "text", text: value });
const narration = "再查一下量化档位对质量的影响（UD-Q4_K_XL vs IQ3_S/IQ3_XXS）：";

test("a one-line narration stays process, whatever its length under the bar", () => {
  assert.equal(isSubstantiveTextBlock(text(narration)), false);
  assert.equal(isSubstantiveTextBlock(text("Strata 是那个本地推理引擎项目，我查一下上游最新动态。")), false);
  // Just under the character bar, still one line.
  assert.equal(isSubstantiveTextBlock(text("x".repeat(SUBSTANTIVE_TEXT_CHARS - 1))), false);
});

test("a report is substance: lines or length, either alone", () => {
  const report = [
    "## 结论：在你这套部署配置下，Qwen4-35B-A3B（UD-Q4_K_XL）质量最高。",
    "",
    "分两层说（联网核查，2026-12-08）：",
    "",
    "### Qwen4 vs Qwen3.8-Flash-Next",
    "- 满血层面伯仲之间。",
  ].join("\n");
  assert.equal(isSubstantiveTextBlock(text(report)), true);

  // One long line without structure is still substance.
  assert.equal(isSubstantiveTextBlock(text("x".repeat(SUBSTANTIVE_TEXT_CHARS))), true);
  // Three non-empty lines, short ones.
  assert.equal(isSubstantiveTextBlock(text("a\nb\nc")), true);
  // One line short of the line bar, short: narration.
  const justShort = Array.from({ length: SUBSTANTIVE_TEXT_LINES - 1 }, (_, i) => `line ${i}`).join("\n");
  assert.equal(isSubstantiveTextBlock(text(justShort)), false);
});

test("whitespace-only and non-text blocks are never substance", () => {
  assert.equal(isSubstantiveTextBlock(text(" \n \n")), false);
  assert.equal(isSubstantiveTextBlock({ type: "thinking", thinking: "x".repeat(500) }), false);
  assert.equal(isSubstantiveTextBlock({ type: "toolCall", toolCallId: "t", toolName: "bash", input: {} }), false);
  assert.equal(isSubstantiveTextBlock({ type: "image", source: { type: "url", url: "https://example.com/a.png" } }), false);
});

test("blocksHaveSubstantiveText sees through a fold's mix of blocks", () => {
  // The session 01a252f4 shape: thinking, a narration line, a tool call, then the report.
  const blocks = [
    { type: "thinking", thinking: "Hmm" },
    text(narration),
    { type: "toolCall", toolCallId: "t1", toolName: "memory_write", input: {} },
  ];
  assert.equal(blocksHaveSubstantiveText(blocks), false);

  const withReport = [...blocks, text("## 结论\n\n- 一\n- 二\n- 三")];
  assert.equal(blocksHaveSubstantiveText(withReport), true);
  assert.equal(blocksHaveSubstantiveText([]), false);
});

test("answerStandsAlone: a sign-off does not, a full summary or an image does", () => {
  const answer = (content) => ({ role: "assistant", content });
  assert.equal(answerStandsAlone(null), false);
  assert.equal(answerStandsAlone(undefined), false);
  // Session 01a252f4's close: one line, ~110 chars.
  assert.equal(answerStandsAlone(answer([text("核查完毕，结论已记入 daily log。要点回顾：你本机的三个模型里 Qwen4 质量最高。")])), false);
  assert.equal(answerStandsAlone(answer([text("Done.")])), false);
  assert.equal(answerStandsAlone(answer([text(" \n ")])), false);
  // Session 01a2588e's close: 775 chars over 15 lines.
  const summary = Array.from({ length: 5 }, (_, i) => `- 第${i + 1}条已改：标题统一为「第X章」格式，补齐无空格项。`).join("\n");
  assert.equal(answerStandsAlone(answer([text(summary)])), true);
  // An image is an answer form of its own; thinking alone is not an answer at all.
  assert.equal(answerStandsAlone(answer([{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }])), true);
  assert.equal(answerStandsAlone(answer([{ type: "thinking", thinking: "x".repeat(500) }])), false);
  assert.equal(answerStandsAlone(answer([{ type: "toolCall", toolCallId: "t", toolName: "bash", input: {} }])), false);
});