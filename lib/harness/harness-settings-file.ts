import { mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { isRecord } from "../is-record";
import { readRegularFileText } from "../regular-file";

// The fork's harness settings (`pi-web-harness.json`), beside pi's own files
// in the agent dir like `pi-web-settings.json` (lib/web-settings-file.ts) and
// the shares (lib/share-store.ts): one file for every client, read when it
// governs and never cached as a module constant. A missing file reads as
// `{ version: 1 }`; a file that cannot be parsed, or whose root is not an
// object, is set aside as `<path>.corrupt-<timestamp>` and reads the same way,
// so one bad byte cannot brick the harness features — the next write starts a
// fresh file. Unknown keys of a valid file are kept on write.

/** The settings file's shape; unknown keys of a valid file are kept on write. */
export interface HarnessSettings {
  version: 1;
  workspaceRoots?: Record<string, string[]>;
  /** Per project key: the model new sessions start with there (lib/harness/project-defaults.ts). */
  projectDefaults?: Record<string, unknown>;
  planDir?: string;
  trustedChecks?: string[];
  [key: string]: unknown;
}

/** An absolute path that replaces `<agentDir>/pi-web-harness.json`, as tests redirect it. */
export const HARNESS_SETTINGS_VARIABLE = "PI_WEB_HARNESS_SETTINGS";

// A settings file is a few paths and names; anything near this size is not one.
const MAX_BYTES = 1024 * 1024;

// As lib/share-store.ts's lock: taken on the path as written (`realpath:
// false`, so the file need not exist yet), and a compromised lock is logged,
// never thrown — proper-lockfile's default throws from a timer, which would
// take the whole server down. The sync API takes no retries, so a lock another
// process holds fails at once with ELOCKED.
const LOCK_OPTIONS = {
  realpath: false,
  stale: 10_000,
  onCompromised: (error: Error) => {
    console.warn(`[pi-web] the harness settings lock was compromised: ${error.message}`);
  },
};

export class HarnessSettingsLockedError extends Error {
  constructor() {
    super("The harness settings file is busy");
  }
}

function emptySettings(): HarnessSettings {
  return { version: 1 };
}

/** `PI_WEB_HARNESS_SETTINGS` when set, else `<agentDir>/pi-web-harness.json`; read at each call, as `getAgentDir()` is. */
export function harnessSettingsPath(): string {
  const configured = process.env[HARNESS_SETTINGS_VARIABLE]?.trim();
  if (configured) return configured;
  return join(getAgentDir(), "pi-web-harness.json");
}

/** Sets an unparsable file aside beside itself; best effort. */
function backUpCorruptFile(path: string): void {
  const backup = `${path}.corrupt-${Date.now()}`;
  try {
    renameSync(path, backup);
    console.warn(`[pi-web] ${path} could not be parsed; moved it to ${backup} and started from the default harness settings`);
  } catch (error) {
    console.warn(
      `[pi-web] ${path} could not be parsed and could not be moved aside (${
        error instanceof Error ? error.message : String(error)
      }); starting from the default harness settings`,
    );
  }
}

/**
 * Reads the settings without a lock: writes replace the file atomically, so a
 * reader sees either the previous or the next complete file, never half of
 * one. A missing file reads as the defaults; an unparsable one, or one whose
 * root is not an object, is set aside and reads as the defaults too. A byte
 * order mark (Notepad, Windows PowerShell 5.1's UTF-8) is not corruption.
 */
export function readHarnessSettings(path = harnessSettingsPath()): HarnessSettings {
  const text = readRegularFileText(path, MAX_BYTES);
  if (text === undefined) return emptySettings();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    // fall through to the corrupt-file handling below
  }
  if (isRecord(parsed)) return parsed as HarnessSettings;
  backUpCorruptFile(path);
  return emptySettings();
}

/**
 * Changes the settings under the lock and writes them back with mode 0600.
 * `mutate` edits the file as just read — a fresh copy, nothing read earlier
 * is touched — and the result is what was written. The lock, read, write and
 * unlock run without an await between them, so calls in this process cannot
 * interleave; the lock is for other processes (the pi CLI, a second pi-web).
 * A `mutate` that throws writes nothing.
 */
export function updateHarnessSettings(
  mutate: (draft: HarnessSettings) => void,
  path = harnessSettingsPath(),
): HarnessSettings {
  mkdirSync(dirname(path), { recursive: true });
  let release: () => void;
  try {
    release = lockfile.lockSync(path, LOCK_OPTIONS);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOCKED") throw new HarnessSettingsLockedError();
    throw error;
  }
  try {
    const draft = readHarnessSettings(path);
    mutate(draft);
    writePrivateFileAtomicSync(path, `${JSON.stringify(draft, null, 2)}\n`);
    return draft;
  } finally {
    release();
  }
}
