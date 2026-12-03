/**
 * Hunk-level surgery on the verbatim text of `git diff -U3 -- path`, so the
 * server can hand `git apply -R --recount --whitespace=nowarn` a patch holding
 * a single hunk and discard exactly that change.
 *
 * `parseUnifiedPatch` (lib/patch.ts) is not usable for this: it drops the
 * `diff --git` / `index` / `---` / `+++` lines and the hunk line counts that
 * `git apply` needs, and it splits on /\r?\n/, which would strip the "\r" of
 * CRLF content and leave a patch that no longer matches the file. Here the text
 * is only cut at "\n" and every line is kept as written, "\r" included.
 *
 * Pure functions with no Node APIs: the review page splits the same patch text
 * client-side to render and act on hunks one by one.
 */

export interface SplitPatch {
  /** Every line before the first "@@ " line (`diff --git` / `index` / `---` / `+++`), "\n"-terminated. */
  header: string;
  /** Hunk i runs from the i-th "@@ " line to the next one or the end of the text. */
  hunks: string[];
}

const HUNK_START = "@@ ";

/** Cuts at "\n" only. `""` is no lines; a trailing "\n" adds no empty last line. */
function toLines(patchText: string): string[] {
  const lines = patchText.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Splits a patch into its header and hunks, line for line. Line endings are
 * normalized to "\n" (an unterminated last line gets one) so that `header +
 * hunk` is always a well-formed patch. A `\ No newline at end of file` marker
 * belongs to the hunk it follows. A patch without any "@@ " line (binary or
 * empty diff) has no hunks and is all header.
 */
export function splitHunks(patchText: string): SplitPatch {
  const header: string[] = [];
  const hunks: string[][] = [];
  for (const line of toLines(patchText)) {
    if (line.startsWith(HUNK_START)) hunks.push([`${line}\n`]);
    else if (hunks.length === 0) header.push(`${line}\n`);
    else hunks[hunks.length - 1].push(`${line}\n`);
  }
  return { header: header.join(""), hunks: hunks.map((hunk) => hunk.join("")) };
}

/** The same patch keeping only hunk `index`; the header stays so `git apply` knows the file. */
export function hunkPatch(patchText: string, index: number): string {
  const { header, hunks } = splitHunks(patchText);
  if (!Number.isInteger(index) || index < 0 || index >= hunks.length) {
    throw new RangeError(`hunk index ${index} is out of range for a patch with ${hunks.length} hunk(s)`);
  }
  return header + hunks[index];
}

export function countHunks(patchText: string): number {
  return splitHunks(patchText).hunks.length;
}
