import type { AssistantContentBlock } from "./types";

/**
 * Fork: the fold must not hide content by default (#906's own rationale, generalized).
 * Upstream collapses a turn's Process details whenever the answer under them has text or
 * an image (`collapsesProcessDetails()`); a turn whose last message is a one-line
 * sign-off ("Done.", "核查完毕…") after a full report then hides that report, because
 * the report's text block sits before a trailing tool call and so counts as process
 * (`splitFinalAssistantBlocks()`). A text block is substantive when it reads as content
 * rather than as narration between tool calls: at least three non-empty lines, or at
 * least 150 trimmed characters. Measured against session 01a252f4: the report is 16
 * non-empty lines / ~2200 chars; the two narration lines around it are 107 and 79 chars
 * on one line each, and stay inside the fold.
 */
export const SUBSTANTIVE_TEXT_LINES = 3;
export const SUBSTANTIVE_TEXT_CHARS = 150;

export function isSubstantiveTextBlock(block: AssistantContentBlock): boolean {
  if (block.type !== "text") return false;
  const text = block.text.trim();
  if (!text) return false;
  const lines = text.split("\n").filter((line) => line.trim().length > 0).length;
  return lines >= SUBSTANTIVE_TEXT_LINES || text.length >= SUBSTANTIVE_TEXT_CHARS;
}

/** Whether any of the fold's blocks is content the fold would otherwise hide. */
export function blocksHaveSubstantiveText(blocks: readonly AssistantContentBlock[]): boolean {
  return blocks.some(isSubstantiveTextBlock);
}