import { execFile } from "child_process";
import { existsSync, mkdirSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { writeFileExactModeAtomicSync } from "../atomic-file";
import { isHomeRelative } from "../directory-browser";
import { errorMessage } from "../errors";
import { isRecord } from "../is-record";
import { projectIdentityKey } from "../project-identity";
import { realPathOrResolved } from "../paths";
import { PROJECT_SETTINGS_MAX_BYTES, readRegularFileText } from "../regular-file";
import { readHarnessSettings, updateHarnessSettings } from "./harness-settings-file";

// The default model (and optional reasoning level) new sessions start with in one project,
// kept per project key in the harness settings file like the workspace roots, and copied
// into the project's own `.pi/settings.json` for the pi CLI.
//
// Why pi-web keeps its own copy and resolves it itself, instead of leaving the project's
// `.pi/settings.json` to the SDK's merged read: that file is a trust-requiring resource
// (the SDK's `hasTrustRequiringProjectResources`), and a folder that needs trust is
// untrusted until a decision says otherwise. Writing it flips the folder to untrusted in
// the same breath, so every reader that passes the folder's decision (`GET /api/models`,
// `startRpcSession`) skips the file from then on. That was the failure of the first
// attempt (da0af889, reverted in f407ec53): saved and shown, never used
// (lib/harness/project-defaults.test.mjs pins it). The copy is for the pi CLI, which
// decides trust its own way; pi-web reads its own file and records no trust decision.
//
// A project is the folder sessions start in, exactly: the key is that folder's own path,
// not its repository's root, so a subfolder or a worktree keeps the global default.

export interface ProjectDefaultModel {
  provider: string;
  modelId: string;
}

/** One project's saved default, as stored under its key in the harness settings file. */
export interface ProjectDefaultEntry {
  /** The folder itself, in native form. */
  root: string;
  model: ProjectDefaultModel;
  thinkingLevel?: ThinkingLevel;
}

/** What a save changes; a field left out keeps its stored value, a `null` level removes it. */
export interface ProjectDefaultEdit {
  model?: ProjectDefaultModel;
  thinkingLevel?: ThinkingLevel | null;
}

/** Whether the project's `.pi/settings.json` carries the same three keys as the saved entry. */
export type ProjectFileState = "synced" | "differs" | "missing" | "unreadable";

export interface ProjectFileSync {
  ok: boolean;
  error?: string;
  /** Why nothing needed doing, when the copy was skipped on purpose. */
  note?: string;
  /** Keys of a hand-written file whose different values this save replaced. */
  replaced?: string[];
}

export interface ListedProjectDefault extends ProjectDefaultEntry {
  key: string;
  rootExists: boolean;
  projectFile: ProjectFileState;
}

export interface ProjectDefaultResolution {
  model?: ProjectDefaultModel;
  thinkingLevel?: ThinkingLevel;
  /** `project`: the saved project default; `settings`: pi's own default for the folder. */
  source: "project" | "settings";
  /** The saved project model when nothing offers it in this folder, so the UI can say so. */
  unavailableProjectModel?: ProjectDefaultModel;
}

const PROJECT_DEFAULT_KEYS = ["defaultProvider", "defaultModel", "defaultThinkingLevel"] as const;

// As lib/harness/harness-settings-file.ts's lock: on the path as written, so the file need
// not exist yet; a compromised lock is logged, never thrown.
const PROJECT_FILE_LOCK_OPTIONS = {
  realpath: false,
  stale: 10_000,
  onCompromised: (error: Error) => {
    console.warn(`[pi-web] a project settings lock was compromised: ${error.message}`);
  },
};

/** Only `syncProjectSettingsFile` sees this; it answers a busy file as a failed copy, never a failed save. */
class ProjectSettingsLockedError extends Error {
  constructor() {
    super("The project settings file is busy");
  }
}

/**
 * The folder a project default is for: an absolute, normalized path to an existing
 * directory. `~` expands as in Settings › General › Workspace folders; a relative path
 * is refused rather than resolved against the server process's own folder.
 */
export function normalizeProjectRoot(root: string): string {
  if (typeof root !== "string" || root.trim() === "") throw new Error("Project folder is required");
  let expanded = root.trim();
  if (expanded === "~") expanded = homedir();
  else if (isHomeRelative(expanded)) expanded = resolve(homedir(), expanded.slice(2));
  if (!isAbsolute(expanded)) throw new Error(`Project folder must be an absolute path: ${root}`);
  const normalized = resolve(expanded);
  let stat;
  try {
    stat = statSync(normalized);
  } catch {
    throw new Error(`Directory does not exist: ${normalized}`);
  }
  if (!stat.isDirectory()) throw new Error(`Path is not a directory: ${normalized}`);
  return normalized;
}

export function projectSettingsPath(root: string): string {
  return join(root, ".pi", "settings.json");
}

function entryFrom(value: unknown): ProjectDefaultEntry | undefined {
  if (!isRecord(value) || typeof value.root !== "string") return undefined;
  const model = value.model;
  if (!isRecord(model) || typeof model.provider !== "string" || typeof model.modelId !== "string") return undefined;
  const thinkingLevel = typeof value.thinkingLevel === "string" ? value.thinkingLevel as ThinkingLevel : undefined;
  return {
    root: value.root,
    model: { provider: model.provider, modelId: model.modelId },
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

/** The stored entries per key, skipping what a hand-edited file put in the wrong shape. */
function entriesByKey(settings: { projectDefaults?: unknown }): Record<string, ProjectDefaultEntry> {
  const raw = settings.projectDefaults;
  if (!isRecord(raw)) return {};
  const result: Record<string, ProjectDefaultEntry> = {};
  for (const [key, value] of Object.entries(raw)) {
    const entry = entryFrom(value);
    if (entry) result[key] = entry;
  }
  return result;
}

/**
 * The key a folder's default is stored under: its real path, normalized, as the SDK's
 * trust store keys folders — so a session opened through a link (`~/link` to a project)
 * or spelled with another case finds the same entry as the folder itself.
 */
export function projectDefaultKey(root: string): string {
  return projectIdentityKey(realPathOrResolved(root));
}

export function getProjectDefault(root: string): ProjectDefaultEntry | undefined {
  return entriesByKey(readHarnessSettings())[projectDefaultKey(root)];
}

/** Every saved default, with whether its folder still exists and whether its copy matches. */
export function listProjectDefaults(): ListedProjectDefault[] {
  const result: ListedProjectDefault[] = [];
  for (const [key, entry] of Object.entries(entriesByKey(readHarnessSettings()))) {
    let rootExists = true;
    try {
      rootExists = statSync(entry.root).isDirectory();
    } catch {
      rootExists = false;
    }
    result.push({ key, ...entry, rootExists, projectFile: rootExists ? fileStateOf(entry.root, entry) : "missing" });
  }
  return result;
}

type ProjectSettingsRead =
  | { state: "missing" }
  | { state: "unreadable" }
  | { state: "read"; settings: Record<string, unknown> };

/** What the project settings file at `path` holds; one that cannot be read or parsed is `unreadable`. */
function readProjectSettings(path: string): ProjectSettingsRead {
  let text: string | undefined;
  try {
    text = readRegularFileText(path, PROJECT_SETTINGS_MAX_BYTES);
  } catch {
    return { state: "unreadable" };
  }
  if (text === undefined) return { state: "missing" };
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isRecord(parsed) ? { state: "read", settings: parsed } : { state: "unreadable" };
  } catch {
    return { state: "unreadable" };
  }
}

function carriesEntry(settings: Record<string, unknown>, entry: ProjectDefaultEntry): boolean {
  return settings.defaultProvider === entry.model.provider
    && settings.defaultModel === entry.model.modelId
    && settings.defaultThinkingLevel === entry.thinkingLevel;
}

function fileStateOf(root: string, entry: ProjectDefaultEntry): ProjectFileState {
  const read = readProjectSettings(projectSettingsPath(root));
  if (read.state !== "read") return read.state;
  return carriesEntry(read.settings, entry) ? "synced" : "differs";
}

function withProjectSettingsLock<T>(path: string, run: () => T): T {
  let release: () => void;
  try {
    release = lockfile.lockSync(path, PROJECT_FILE_LOCK_OPTIONS);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOCKED") throw new ProjectSettingsLockedError();
    throw error;
  }
  try {
    return run();
  } finally {
    release();
  }
}

/** Removes `dir` only when nothing is left in it; a file that landed meanwhile stays. */
function removeDirIfEmpty(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {
    // Not empty, or already gone.
  }
}

/**
 * Makes the three default keys of the project's `.pi/settings.json` match `entry`, or
 * removes them (`null`), keeping every other key. A file that cannot be read or parsed
 * is left alone and reported, never replaced. Nothing is written when the keys already
 * match. A file left with no keys is removed, and so is a `.pi/` left empty with it —
 * after the lock is released, since the lock is a directory inside that `.pi/`. A file
 * another process holds is a failed copy (`ok: false`), like one that cannot be parsed.
 */
export function syncProjectSettingsFile(root: string, entry: ProjectDefaultEntry | null): ProjectFileSync {
  const path = projectSettingsPath(root);
  const dir = dirname(path);
  const hadDir = existsSync(dir);
  if (!entry && !hadDir) return { ok: true };
  if (!hadDir) mkdirSync(dir, { recursive: true });
  let removedFile = false;
  let result: ProjectFileSync;
  try {
    result = withProjectSettingsLock(path, () => {
    const read = readProjectSettings(path);
    if (read.state === "unreadable") {
      return { ok: false, error: `${path} cannot be parsed, so its default keys were left as they are` } as ProjectFileSync;
    }
    const hadFile = read.state === "read";
    const settings: Record<string, unknown> = hadFile ? read.settings : {};
    const before = hadFile ? JSON.stringify(settings) : undefined;
    const replaced: string[] = [];
    if (entry) {
      const wanted: Partial<Record<(typeof PROJECT_DEFAULT_KEYS)[number], unknown>> = {
        defaultProvider: entry.model.provider,
        defaultModel: entry.model.modelId,
        ...(entry.thinkingLevel ? { defaultThinkingLevel: entry.thinkingLevel } : {}),
      };
      for (const key of PROJECT_DEFAULT_KEYS) {
        // A value the user had written themselves, different from the saved one.
        if (hadFile && settings[key] !== undefined && settings[key] !== wanted[key]) replaced.push(key);
        if (wanted[key] !== undefined) settings[key] = wanted[key];
        else delete settings[key];
      }
    } else {
      for (const key of PROJECT_DEFAULT_KEYS) delete settings[key];
    }
    const withReplaced = (result: ProjectFileSync): ProjectFileSync => (replaced.length > 0 ? { ...result, replaced } : result);
    if (Object.keys(settings).length === 0) {
      if (hadFile) {
        unlinkSync(path);
        removedFile = true;
      }
      return withReplaced({ ok: true });
    }
    if (before === JSON.stringify(settings)) return withReplaced({ ok: true });
    writeFileExactModeAtomicSync(path, `${JSON.stringify(settings, null, 2)}\n`, 0o644);
    return withReplaced({ ok: true });
    });
  } catch (error) {
    if (!(error instanceof ProjectSettingsLockedError)) throw error;
    return { ok: false, error: error.message };
  }
  if (removedFile) removeDirIfEmpty(dir);
  return result;
}

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;
const EXCLUDED_PATH = ".pi/settings.json";
const EXCLUDE_LINE = `/${EXCLUDED_PATH}`;

/**
 * Keeps the copy out of the project's `git status` without touching a tracked file: when
 * `root` is inside a repository and nothing ignores `.pi/settings.json` yet, appends that
 * one path to the repository's local `info/exclude` (the worktree-aware path git names).
 * A folder outside a repository needs nothing. A failure is reported, not thrown: the
 * default itself is already saved.
 */
export async function excludeProjectSettingsFromGit(root: string): Promise<ProjectFileSync> {
  // One run answers both: the repository's top folder and where its local excludes live
  // (the main repository's for a worktree).
  let toplevel: string;
  let excludePath: string;
  try {
    const { stdout } = await execFileAsync("git", ["-C", root, "rev-parse", "--show-toplevel", "--git-path", "info/exclude"], { timeout: GIT_TIMEOUT_MS });
    const [top, exclude] = stdout.trim().split("\n");
    toplevel = realPathOrResolved(resolve(root, top));
    excludePath = resolve(root, exclude);
  } catch {
    // Not a repository, or no git: nothing to exclude from.
    return { ok: true };
  }
  // The pattern is anchored at the repository's top folder, so it would not match a
  // file under a subfolder the default was saved for; `git status` there shows the copy.
  if (toplevel !== realPathOrResolved(root)) return { ok: true, note: "subfolder" };
  try {
    // Read the excludes rather than ask `git check-ignore`: that does not report a file
    // that was committed since, and the line must not be appended twice.
    const current = readRegularFileText(excludePath, PROJECT_SETTINGS_MAX_BYTES) ?? "";
    if (current.split("\n").some((line) => line.trim() === EXCLUDE_LINE)) return { ok: true };
    mkdirSync(dirname(excludePath), { recursive: true });
    const next = current && !current.endsWith("\n") ? `${current}\n${EXCLUDE_LINE}\n` : `${current}${EXCLUDE_LINE}\n`;
    writeFileExactModeAtomicSync(excludePath, next, 0o644);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/**
 * Saves the default for `root` (partially: a field left out keeps its stored value) and
 * copies it into the project's settings file. The harness file is written first and is
 * the one pi-web reads, so a copy that fails leaves a saved default; the result says so.
 */
export async function setProjectDefault(
  root: string,
  edit: ProjectDefaultEdit,
): Promise<{ key: string; entry: ProjectDefaultEntry; sync: ProjectFileSync; exclude: ProjectFileSync }> {
  const key = projectDefaultKey(root);
  let entry!: ProjectDefaultEntry;
  updateHarnessSettings((draft) => {
    const byKey = entriesByKey(draft);
    const model = edit.model ?? byKey[key]?.model;
    if (!model) throw new Error("A model is required to save a project default");
    const level = edit.thinkingLevel === undefined ? byKey[key]?.thinkingLevel : edit.thinkingLevel;
    entry = { root, model: { provider: model.provider, modelId: model.modelId }, ...(level ? { thinkingLevel: level } : {}) };
    byKey[key] = entry;
    draft.projectDefaults = byKey as unknown as Record<string, unknown>;
  });
  const sync = syncProjectSettingsFile(root, entry);
  const exclude = sync.ok ? await excludeProjectSettingsFromGit(root) : { ok: true };
  return { key, entry, sync, exclude };
}

/** Removes the saved default and the three keys of its copy; a folder without one is left as it is. */
export async function clearProjectDefault(root: string): Promise<{ cleared: boolean; sync: ProjectFileSync }> {
  const key = projectDefaultKey(root);
  let cleared = false;
  updateHarnessSettings((draft) => {
    if (!isRecord(draft.projectDefaults)) return;
    cleared = delete draft.projectDefaults[key];
    if (Object.keys(draft.projectDefaults).length === 0) delete draft.projectDefaults;
  });
  if (!cleared) return { cleared, sync: { ok: true } };
  return { cleared, sync: syncProjectSettingsFile(root, null) };
}

/**
 * The reasoning level a new session on the project's model starts with when the request
 * named none: the model's own saved level if it has one, else the project's; pi then
 * falls back to the global default as for any session. Nothing when the session starts
 * on another model (an explicit pick, pi's own default): the project's level was saved
 * for its model.
 */
export function projectStartupThinkingLevel(
  startupModel: ProjectDefaultModel | undefined,
  projectDefault: ProjectDefaultResolution,
  settings: Pick<SettingsManager, "getModelThinkingLevel">,
): ThinkingLevel | undefined {
  if (!startupModel || !projectDefault.thinkingLevel || !projectDefault.model) return undefined;
  if (startupModel.provider !== projectDefault.model.provider || startupModel.modelId !== projectDefault.model.modelId) {
    return undefined;
  }
  return settings.getModelThinkingLevel(startupModel.provider, startupModel.modelId) ?? projectDefault.thinkingLevel;
}

/**
 * The model and reasoning level a new session in `cwd` starts with when nothing was
 * picked for it: the project's saved default when `offered` says this folder offers
 * that model (the caller knows what its selector lists: the models route counts the
 * providers an extension registers at session_start, a session's own runtime does not),
 * else pi's own default for the folder. A saved model nothing offers is reported, so the
 * fallback is never silent.
 */
export function resolveProjectDefault(
  cwd: string | undefined,
  options: {
    offered: (model: ProjectDefaultModel) => boolean;
    settings: Pick<SettingsManager, "getDefaultProvider" | "getDefaultModel" | "getDefaultThinkingLevel">;
  },
): ProjectDefaultResolution {
  const entry = cwd ? getProjectDefault(cwd) : undefined;
  if (entry && options.offered(entry.model)) {
    return {
      source: "project",
      model: entry.model,
      ...(entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
    };
  }
  const provider = options.settings.getDefaultProvider();
  const modelId = options.settings.getDefaultModel();
  const thinkingLevel = options.settings.getDefaultThinkingLevel();
  return {
    source: "settings",
    ...(provider && modelId ? { model: { provider, modelId } } : {}),
    ...(entry ? { unavailableProjectModel: entry.model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}
