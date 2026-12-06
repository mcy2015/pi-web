/**
 * The Diff review page's git actions (fork-local): the hunks of one file, and
 * staging, unstaging or discarding it, as a whole or one hunk at a time.
 *
 * Every command runs as `git --no-pager --literal-pathspecs -C <repository>
 * …` with the path relative to the repository root, after
 * `resolveReviewTarget` has authorized the cwd, the path and the file the
 * way `/api/git/diff` does. A refusal is a `GitReviewError` whose status is
 * the HTTP status the route answers.
 */
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { isExistingFilePathAllowed, isFilePathAllowed } from "../file-access";
import { isGitName } from "../file-upload";
import { projectGitEnvironment, readOnlyGitEnvironment } from "../git-environment";
import { classifyGitStatus, parseGitPorcelainV1 } from "../git-status";
import { hasParentDirectorySegment } from "../path-security";
import { hunkPatch, splitHunks } from "../review-patch";
import { hunkActionsAllowed, type ReviewFileStatus } from "../review-status";

// Status and diffs stay quick, like lib/git-commit.ts.
const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

export class GitReviewError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "GitReviewError";
  }
}

export type ReviewAction = "stage" | "unstage" | "discard" | "discardHunk";

export interface ReviewPathInput {
  cwd: string;
  path: string;
  allowedRoots: Set<string>;
}

export interface ReviewActionInput extends ReviewPathInput {
  action: ReviewAction;
  hunkIndex?: number;
  confirm?: boolean;
}

export interface ReviewTarget {
  /** The work tree's top-level folder, as git spells it (links resolved). */
  repositoryRoot: string;
  /** The file relative to the repository root, "/"-separated: what every git command gets. */
  relativePath: string;
  absolutePath: string;
  /** False for a deleted file: it can still be unstaged or restored. */
  exists: boolean;
}

interface GitOutput {
  stdout: Buffer;
  stderr: Buffer;
}

function firstLine(chunks: Buffer[]): string {
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/, 1)[0].trim();
}

/**
 * Runs git in `directory`, `input` on its stdin when given (the only way
 * `execFile`'s promisified form cannot feed a patch). A non-zero exit is a
 * `GitReviewError` naming stderr's first line; a timeout or an output past
 * the buffer is a plain error, since nothing was answered. `env` is the
 * write-capable project environment unless a listing (`diff`, `status`,
 * `rev-parse`) passes `readOnlyGitEnvironment()`, as upstream's listings do:
 * a read then never holds `.git/index.lock` that an agent's own git waits for.
 */
function runGit(
  directory: string,
  args: string[],
  input?: string,
  env: NodeJS.ProcessEnv = projectGitEnvironment(),
): Promise<GitOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["--no-pager", "--literal-pathspecs", "-C", directory, ...args], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let failure: Error | undefined;
    const stop = (error: Error) => {
      failure ??= error;
      child.kill();
    };
    const timer = setTimeout(
      () => stop(new Error(`git ${args[0]} timed out after ${GIT_TIMEOUT_MS} ms`)),
      GIT_TIMEOUT_MS,
    );
    const collect = (chunks: Buffer[], chunk: Buffer) => {
      chunks.push(chunk);
      bytes += chunk.length;
      if (bytes > GIT_MAX_BUFFER) stop(new Error(`git ${args[0]} output exceeded ${GIT_MAX_BUFFER} bytes`));
    };
    child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
    // git shuts its stdin when it rejects a patch early; the exit status says why.
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (code !== 0) {
        return reject(new GitReviewError(409, firstLine(stderr) || `git ${args[0]} failed with exit code ${code}`));
      }
      resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
    });
    child.stdin.end(input);
  });
}

async function git(
  directory: string,
  args: string[],
  input?: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const { stdout } = await runGit(directory, args, input, env);
  return stdout.toString("utf8");
}

async function findRepositoryRoot(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ["rev-parse", "--show-toplevel"], undefined, readOnlyGitEnvironment())).replace(/\r?\n$/, "") || null;
  } catch (error) {
    // Not a repository, or inside its .git folder. A timeout is not an answer.
    if (error instanceof GitReviewError) return null;
    throw error;
  }
}

/** `..` or an absolute result: `relative` did not stay inside its base. */
function escapes(relative: string): boolean {
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function toGitPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

/**
 * The authorization of `/api/git/diff`'s `isDiffPathAllowed`: a deleted file
 * (and its parents) may be absent, so its nearest existing entry vouches for
 * it, never past a dangling link or an access error.
 */
function isReviewPathAllowed(filePath: string, allowedRoots: Set<string>): boolean {
  if (hasParentDirectorySegment(filePath)) return false;
  let candidate = filePath;
  while (isFilePathAllowed(candidate, allowedRoots)) {
    try {
      fs.lstatSync(candidate);
      return isExistingFilePathAllowed(candidate, allowedRoots);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) return false;
    candidate = parent;
  }
  return false;
}

/**
 * Authorizes the request's cwd and path and names the file as git sees it.
 *  1. `cwd` is an existing folder inside the allowed roots.
 *  2. It is inside a repository (or is its root); a cwd under a link is
 *     compared physically, the way git reports the top-level.
 *  3. `path` names something under the cwd (the file list only shows that
 *     subtree), without `..`, and never `.git`.
 *  4. The file itself is inside the roots after its links are resolved.
 *  5. It is a regular file, or does not exist (a deleted, still listed file).
 */
export async function resolveReviewTarget(input: ReviewPathInput): Promise<ReviewTarget> {
  const { cwd, allowedRoots } = input;
  if (!path.isAbsolute(cwd) || hasParentDirectorySegment(cwd) || !isExistingFilePathAllowed(cwd, allowedRoots)) {
    throw new GitReviewError(403, "Access denied");
  }
  const repositoryRoot = await findRepositoryRoot(cwd);
  if (repositoryRoot === null) throw new GitReviewError(404, "Not a git repository");
  const cwdWithinRepository = path.relative(repositoryRoot, fs.realpathSync(cwd));
  if (escapes(cwdWithinRepository)) throw new GitReviewError(403, "Access denied");

  if (hasParentDirectorySegment(input.path)) throw new GitReviewError(403, "Access denied");
  const absolutePath = path.isAbsolute(input.path) ? path.resolve(input.path) : path.resolve(cwd, input.path);
  const withinCwd = path.relative(cwd, absolutePath);
  if (escapes(withinCwd)) throw new GitReviewError(403, "Access denied");
  if (withinCwd.split(path.sep).some(isGitName)) throw new GitReviewError(403, "Access denied");
  const relativePath = toGitPath(path.join(cwdWithinRepository, withinCwd));

  if (!isReviewPathAllowed(absolutePath, allowedRoots)) throw new GitReviewError(403, "Access denied");

  let exists = false;
  try {
    const stat = fs.lstatSync(absolutePath);
    // A link is refused even when it points inside the roots: git would act on
    // its target, which the status and the diff describe, not on the link.
    if (!stat.isFile()) throw new GitReviewError(403, "Not a regular file");
    exists = true;
  } catch (error) {
    if (error instanceof GitReviewError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new GitReviewError(403, "Not a regular file");
  }
  return { repositoryRoot, relativePath, absolutePath, exists };
}

/**
 * The file's patch of the worktree against the index (`-U3`), what
 * `git apply -R` undoes, split into hunks. Text only: a binary or non-UTF-8
 * patch cannot be handed to the page as text.
 */
export async function listHunks(input: ReviewPathInput): Promise<{ patch: string; hunks: string[] }> {
  const { repositoryRoot, relativePath } = await resolveReviewTarget(input);
  // No external diff driver: its output is not a patch `git apply` can undo.
  const { stdout } = await runGit(repositoryRoot, [
    "diff", "--no-color", "--no-ext-diff", "-U3", "--", relativePath,
  ], undefined, readOnlyGitEnvironment());
  let patch: string;
  try {
    patch = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
  } catch {
    throw new GitReviewError(409, "binary or non-UTF-8 diff");
  }
  return { patch, hunks: splitHunks(patch).hunks };
}

/** The file's own `git status --porcelain` row, or none when git lists nothing for it. */
async function statusEntry(repositoryRoot: string, relativePath: string): Promise<ReviewFileStatus | null> {
  const output = await git(repositoryRoot, [
    "status", "--porcelain", "-z", "--untracked-files=normal", "--", relativePath,
  ], undefined, readOnlyGitEnvironment());
  const entry = parseGitPorcelainV1(output).find((candidate) => candidate.path === relativePath);
  return entry ? { indexStatus: entry.indexStatus, worktreeStatus: entry.worktreeStatus, ...classifyGitStatus(entry) } : null;
}

/**
 * Runs one review action on the file. `stage`: `add`. `unstage`: `reset -q`
 * (an untracked file is not tracked, 400). `discard`: a tracked file is
 * restored from the index (`checkout --`), which needs `confirm` when the
 * index holds a change of its own; an untracked file is deleted, which always
 * needs `confirm`. `discardHunk`: the worktree-only change of a file whose
 * index matches HEAD, undone hunk by hunk with `git apply -R` on the patch
 * taken again here (the client sends only the hunk's index).
 */
export async function reviewAction(input: ReviewActionInput): Promise<{ ok: true }> {
  const { action, hunkIndex, confirm } = input;
  const { repositoryRoot, relativePath, absolutePath, exists } = await resolveReviewTarget(input);
  switch (action) {
    case "stage":
      await git(repositoryRoot, ["add", "--", relativePath]);
      break;
    case "unstage": {
      const entry = await statusEntry(repositoryRoot, relativePath);
      if (entry?.status === "untracked") throw new GitReviewError(400, "Not tracked");
      await git(repositoryRoot, ["reset", "-q", "--", relativePath]);
      break;
    }
    case "discard": {
      const entry = await statusEntry(repositoryRoot, relativePath);
      if (entry?.status === "untracked") {
        // Nothing holds this content to restore it from.
        if (confirm !== true) throw new GitReviewError(400, "Untracked file; confirm to delete it");
        if (!exists) throw new GitReviewError(404, "No such file");
        fs.unlinkSync(absolutePath);
        break;
      }
      if (entry && entry.indexStatus !== " " && confirm !== true) {
        throw new GitReviewError(400, "Has staged changes; unstage first or confirm");
      }
      await git(repositoryRoot, ["checkout", "--", relativePath]);
      break;
    }
    case "discardHunk": {
      const entry = await statusEntry(repositoryRoot, relativePath);
      if (!entry || !hunkActionsAllowed(entry)) {
        throw new GitReviewError(400, "The hunks of this file cannot be discarded");
      }
      const { patch } = await listHunks(input);
      let hunk: string;
      try {
        hunk = hunkPatch(patch, hunkIndex ?? -1);
      } catch (error) {
        if (error instanceof RangeError) throw new GitReviewError(400, "No such hunk");
        throw error;
      }
      await git(repositoryRoot, ["apply", "-R", "--recount", "--whitespace=nowarn", "-"], hunk);
      break;
    }
    default:
      throw new GitReviewError(400, `Unknown action: ${String(action)}`);
  }
  return { ok: true };
}
