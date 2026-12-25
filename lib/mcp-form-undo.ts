import { randomUUID } from "node:crypto";
import type { McpScope } from "./api-types";

// What an edit's Undo needs (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §5.6): the entry an edit
// replaced, with where it stood, held the way `lib/mcp-undo.ts` holds a
// removal — server-side, under a random token, for 60 seconds — in a map of
// its own, so an edit and a removal never take each other's tokens. The entry
// may hold literal secrets, so only the token reaches the browser. Route
// handlers are bundled separately and hot reload re-evaluates modules, so the
// map lives on globalThis; a server restart drops it, which only ends the undo
// early.

/** same as a removal's */
export const MCP_FORM_UNDO_TTL_MS = 60_000;
export const MCP_FORM_UNDO_MAX_RECORDS = 100;

/** The entry an edit replaced, and the edit that replaced it. */
export interface McpHeldEdit {
  scope: McpScope;
  /** The name the entry was stored under. */
  name: string;
  /** The project folder, for a project entry; undo checks its trust again. */
  cwd?: string;
  /** The configured path of the file, as the panel shows it. */
  path: string;
  /** The raw entry as it was, literal values included. Never serialized. */
  entry: unknown;
  /** Its position among the file's entries before the edit, so undo puts it back where it stood. */
  index: number;
  /** The name the edit wrote it under: `name`, or a rename's new name. */
  newName: string;
  /**
   * The `configKey` of the entry the edit wrote, as the listing gives it.
   * When set, the undo restores only while `newName` still hashes to it: an
   * entry changed again since is not silently replaced. Absent: no such check.
   */
  writtenKey?: string;
  /** When the hold ends, in this process's clock. */
  expiresAt: number;
}

/** What `takeEditedEntry()` hands back: the edit and the token that still undoes it after a `returnEditedEntry()`. */
export interface McpTakenEdit extends McpHeldEdit {
  token: string;
}

interface HeldRecord extends McpTakenEdit {
  timer: ReturnType<typeof setTimeout>;
}

const STORE_KEY: symbol = Symbol.for("pi-web:mcp-form-undo");

function records(): Map<string, HeldRecord> {
  const store = globalThis as Record<symbol, Map<string, HeldRecord> | undefined>;
  return (store[STORE_KEY] ??= new Map());
}

function forget(token: string, record: HeldRecord): void {
  clearTimeout(record.timer);
  // Only this record: the token may have been put back as a new one since.
  if (records().get(token) === record) records().delete(token);
}

function hold(record: McpTakenEdit, now: number): HeldRecord {
  const map = records();
  while (map.size >= MCP_FORM_UNDO_MAX_RECORDS) {
    const [oldestToken, oldest] = map.entries().next().value as [string, HeldRecord];
    forget(oldestToken, oldest);
  }
  const held = { ...record } as HeldRecord;
  held.timer = setTimeout(() => forget(record.token, held), Math.max(0, record.expiresAt - now));
  // A pending undo never keeps the process alive.
  held.timer.unref?.();
  map.set(record.token, held);
  return held;
}

/** Holds an edited-away entry for `ttlMs` and returns the token that can undo it. */
export function holdEditedEntry(
  edit: Omit<McpHeldEdit, "expiresAt">,
  { now = Date.now(), ttlMs = MCP_FORM_UNDO_TTL_MS }: { now?: number; ttlMs?: number } = {},
): { token: string; expiresAt: number } {
  const token = randomUUID();
  const expiresAt = now + ttlMs;
  hold({ ...edit, token, expiresAt }, now);
  return { token, expiresAt };
}

/**
 * Takes the edit a token holds, once: a second undo of the same token, an
 * expired one, or an unknown one gets undefined. The result carries the
 * token, so a caller whose restore fails hands it back as it was with
 * `returnEditedEntry()`.
 */
export function takeEditedEntry(token: string, now = Date.now()): McpHeldEdit | undefined {
  const record = records().get(token);
  if (!record) return undefined;
  forget(token, record);
  if (record.expiresAt <= now) return undefined;
  const { timer, ...edit } = record;
  void timer;
  return edit;
}

/** Puts back an edit a failed undo took, for the time it had left; one without its token cannot be found again, so it is not held. */
export function returnEditedEntry(edit: McpHeldEdit, now = Date.now()): void {
  const token = (edit as Partial<McpTakenEdit>).token;
  if (typeof token !== "string" || edit.expiresAt <= now || records().has(token)) return;
  hold({ ...edit, token }, now);
}

/** How many edits are held; for tests. */
export function heldEditedCount(): number {
  return records().size;
}
