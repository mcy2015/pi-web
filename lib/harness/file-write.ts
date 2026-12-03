import fs from "fs";
import path from "path";
import { writeFileExactModeAtomicSync } from "../atomic-file";
import { FileManageError, resolveManagedDirectory } from "../file-manage";
import { isGitName } from "../file-upload";
import { fileVersion } from "../file-version";

/** The largest file the editor writes back; a larger body is refused before it touches the disk. */
export const EDIT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * A refused write. `status` is the HTTP status; `currentVersion` is the version
 * on disk when a stale `expectedVersion` is what refused it (409). The folder
 * checks `resolveManagedDirectory` makes (403 outside the roots or in `.git`,
 * 404 for a missing folder) are surfaced as this class with the same status.
 */
export class FileWriteError extends Error {
  constructor(readonly status: number, message: string, readonly currentVersion?: string) {
    super(message);
  }
}

export interface WriteFileContentInput {
  path: string;
  content: string;
  /** The version `/api/files` meta last reported; a mismatch refuses the write (409). */
  expectedVersion?: string;
  allowedRoots: Set<string>;
}

export interface WriteFileContentResult {
  version: string;
  size: number;
}

/** The version `/api/files` meta and watch `change` events report for this file. */
function statVersion(stat: fs.Stats): string {
  const version = fileVersion({ size: stat.size, mtime: stat.mtime.toISOString() });
  if (version === null) throw new Error("size and mtime are always present on a stat");
  return version;
}

/**
 * Replaces an existing regular file inside the allowed roots with `content`,
 * atomically: a sibling temp file is renamed onto it, so a process killed
 * mid-write leaves the old file whole. The mode is kept, but a hard link keeps
 * the old bytes, the owner becomes the server's user and extended attributes
 * are lost. A link is never written through (the entry is looked up by name in
 * its real parent and must be a regular file), `.git` is never touched, and a
 * stale `expectedVersion` refuses the write so two editors cannot silently
 * overwrite each other.
 */
export function writeFileContent(input: WriteFileContentInput): WriteFileContentResult {
  const name = path.basename(input.path);
  let parent: string;
  try {
    parent = resolveManagedDirectory(path.dirname(input.path), input.allowedRoots);
  } catch (error) {
    if (error instanceof FileManageError) throw new FileWriteError(error.status, error.message);
    throw error;
  }
  const target = path.join(parent, name);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    throw new FileWriteError(404, "File not found");
  }
  if (!stat.isFile()) throw new FileWriteError(403, "Not a regular file");
  if (target.split(path.sep).some(isGitName)) throw new FileWriteError(403, "Cannot change .git");
  if (Buffer.byteLength(input.content) > EDIT_MAX_BYTES) throw new FileWriteError(413, "File too large to edit");
  const current = statVersion(stat);
  if (input.expectedVersion !== undefined && input.expectedVersion !== current) {
    throw new FileWriteError(409, "File changed on disk", current);
  }
  writeFileExactModeAtomicSync(target, input.content, stat.mode & 0o777);
  const written = fs.statSync(target);
  return { version: statVersion(written), size: written.size };
}
