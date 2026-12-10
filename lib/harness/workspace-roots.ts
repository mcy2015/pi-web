import { statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { normalizeSlashes } from "../allowed-roots";
import { isHomeRelative } from "../directory-browser";
import { isRecord } from "../is-record";
import { projectIdentityKey } from "../project-identity";
import { readHarnessSettings, updateHarnessSettings, type HarnessSettings } from "./harness-settings-file";

// Extra folders a project may browse besides its own root, kept per project
// key in the harness settings file and joined into the allowed roots by
// lib/file-access.ts. Nothing is discovered: every root was added explicitly
// (Settings › General › Workspace folders) and was an existing directory at
// that moment. Roots are stored in native form — the form the user chose and
// the file explorer displays — and slashed only inside allWorkspaceRoots(),
// where the allowed-roots set needs its keys consistent.

// A project key is minted by lib/project-identity.ts and opaque here; this is
// only a sanity bound, not a check against the project list (a project no
// longer shown keeps its roots, like its name in the sidebar state).
const PROJECT_KEY_MAX_LENGTH = 512;

declare global {
  var __piAllowedRootsCache: { roots: Set<string>; expiresAt: number } | undefined;
  // Memo of allWorkspaceRoots(), on globalThis like lib/file-access.ts's memo
  // so Next.js hot reload keeps it; set/remove below drop it.
  var __piWorkspaceRootsCache: { roots: Set<string>; expiresAt: number } | undefined;
}

const WORKSPACE_ROOTS_TTL_MS = 5_000;

export function isProjectKey(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= PROJECT_KEY_MAX_LENGTH;
}

function assertProjectKey(projectKey: string): string {
  if (!isProjectKey(projectKey)) throw new Error("projectKey is required");
  return projectKey;
}

/** The stored roots per key, skipping what a hand-edited file put in the wrong shape. */
function rootsByKey(settings: HarnessSettings): Record<string, string[]> {
  const raw = settings.workspaceRoots;
  if (!isRecord(raw)) return {};
  const result: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const roots = list.filter((root): root is string => typeof root === "string" && root !== "");
    if (roots.length > 0) result[key] = roots;
  }
  return result;
}

/**
 * One root as stored: an absolute, normalized path to an existing directory.
 * `~` and, on Windows, `~\` expand through the picker helper (`isHomeRelative`), so a folder typed
 * in Settings behaves like one typed in the workspace picker; a relative path
 * is refused rather than resolved against the server process's own folder.
 * Throws for anything else, naming the input.
 */
function normalizeRoot(root: string): string {
  if (typeof root !== "string" || root.trim() === "") throw new Error("Workspace root is required");
  let expanded = root.trim();
  if (expanded === "~") expanded = homedir();
  else if (isHomeRelative(expanded)) expanded = resolve(homedir(), expanded.slice(2));
  if (!isAbsolute(expanded)) throw new Error(`Workspace root must be an absolute path: ${root}`);
  const normalized = resolve(expanded);
  let stat: Stats;
  try {
    stat = statSync(normalized);
  } catch {
    throw new Error(`Directory does not exist: ${normalized}`);
  }
  if (!stat.isDirectory()) throw new Error(`Path is not a directory: ${normalized}`);
  return normalized;
}

export function getWorkspaceRoots(projectKey: string): string[] {
  return rootsByKey(readHarnessSettings())[assertProjectKey(projectKey)] ?? [];
}

export function listWorkspaceRoots(): Record<string, string[]> {
  return rootsByKey(readHarnessSettings());
}

/**
 * Replaces `projectKey`'s roots with validated, de-duplicated copies (the
 * first spelling of a folder wins) and returns what was stored. An empty list
 * removes the entry. An invalid root throws before anything is written.
 */
export function setWorkspaceRoots(projectKey: string, roots: readonly string[]): string[] {
  const key = assertProjectKey(projectKey);
  if (!Array.isArray(roots)) throw new Error("roots must be an array of paths");
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const candidate = normalizeRoot(root);
    const identity = projectIdentityKey(candidate);
    if (seen.has(identity)) continue;
    seen.add(identity);
    normalized.push(candidate);
  }
  updateHarnessSettings((draft) => {
    const byKey = isRecord(draft.workspaceRoots) ? draft.workspaceRoots : {};
    if (normalized.length === 0) delete byKey[key];
    else byKey[key] = normalized;
    if (Object.keys(byKey).length === 0) delete draft.workspaceRoots;
    else draft.workspaceRoots = byKey as Record<string, string[]>;
  });
  invalidateWorkspaceRootsCache();
  invalidateAllowedRootsCache();
  return normalized;
}

/** Removes `projectKey`'s entry; the file is left without an empty `workspaceRoots`. */
export function removeWorkspaceRoots(projectKey: string): void {
  const key = assertProjectKey(projectKey);
  updateHarnessSettings((draft) => {
    if (!isRecord(draft.workspaceRoots)) return;
    delete draft.workspaceRoots[key];
    if (Object.keys(draft.workspaceRoots).length === 0) delete draft.workspaceRoots;
  });
  invalidateWorkspaceRootsCache();
  invalidateAllowedRootsCache();
}

/**
 * Every project's roots as one set, slash-normalized like the other allowed
 * roots (lib/allowed-roots.ts). Read from the settings file at most every 5 s;
 * set/remove drop the memo, so this process sees its own writes at once.
 */
export function allWorkspaceRoots(): Set<string> {
  const now = Date.now();
  const cached = globalThis.__piWorkspaceRootsCache;
  if (cached && cached.expiresAt > now) return cached.roots;
  const roots = new Set<string>();
  for (const list of Object.values(rootsByKey(readHarnessSettings()))) {
    for (const root of list) roots.add(normalizeSlashes(root));
  }
  globalThis.__piWorkspaceRootsCache = { roots, expiresAt: now + WORKSPACE_ROOTS_TTL_MS };
  return roots;
}

function invalidateWorkspaceRootsCache(): void {
  globalThis.__piWorkspaceRootsCache = undefined;
}

/** Drops lib/file-access.ts's memo of the allowed roots, so the next check rebuilds it with the current workspace roots. */
export function invalidateAllowedRootsCache(): void {
  globalThis.__piAllowedRootsCache = undefined;
}
