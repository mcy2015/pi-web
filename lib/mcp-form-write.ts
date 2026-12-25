import { mcpEntryConfigKey } from "./mcp-config-key";
import {
  editMcpConfigFile,
  insertMcpServerEntry,
  ownServerEntry,
  type McpConfigEditOutcome,
  type McpConfigFileTarget,
} from "./mcp-config-file";
import type { McpHeldEdit } from "./mcp-form-undo";
import { isRecord } from "./is-record";
import type { PiSdkInternals } from "./pi-sdk-internals";

// The two writes an edit through the Settings › MCP form needs (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §5.3 step 5 and §5.6),
// over the `mcp.json` writer's generic `editMcpConfigFile()`: a replacement
// of one entry in place, under the file's lock and in one atomic write, and
// its undo. `lib/mcp-config-file.ts` has insert, remove, enable and exposure,
// but no replace: the SDK's `updateMcpServerConfig()` patches only `enabled`
// and `exposure`, and `addMcpServerConfig()` appends under a name it takes
// over, without the position or the check the edit needs.

export type McpFormWriteReason = "entry-changed" | "name-taken" | "server-missing";

const WRITE_ERROR_BRAND: unique symbol = Symbol.for("pi-web:mcp-form-write-error");

/** A refused replacement: nothing was written. `path` is the configured path, as the panel shows it. */
export class McpFormWriteError extends Error {
  readonly [WRITE_ERROR_BRAND] = true;
  readonly reason: McpFormWriteReason;
  readonly path: string;
  readonly serverName?: string;

  constructor(reason: McpFormWriteReason, path: string, message: string, serverName?: string) {
    super(message);
    this.name = "McpFormWriteError";
    this.reason = reason;
    this.path = path;
    if (serverName !== undefined) this.serverName = serverName;
  }
}

/** Tells a refused replacement by its brand, so a second copy of this module (hot reload, a test loader) still counts. */
export function isMcpFormWriteError(error: unknown): error is McpFormWriteError {
  return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[WRITE_ERROR_BRAND] === true;
}

export interface McpReplacedServer {
  path: string;
  /** The entry as it was, and where it stood, for the edit's undo. */
  previous: { name: string; entry: unknown; index: number };
  entry: Record<string, unknown>;
}

/**
 * Under the file's lock: the entry `name` must still hash to `expectedKey`,
 * `build` makes its replacement, and it is put back where it stood — under
 * `newName` when it differs (a rename: the old key removed and the new one
 * inserted at the same index in the same write). Throws McpFormWriteError;
 * `changed: false` when the replacement is JSON-identical.
 */
export async function replaceMcpServerEntry(
  target: McpConfigFileTarget,
  name: string,
  options: {
    expectedKey: string;
    newName: string;
    build: (current: Record<string, unknown>) => Record<string, unknown>;
    internals: Pick<PiSdkInternals, "validateMcpServerConfig">;
  },
): Promise<McpConfigEditOutcome<McpReplacedServer>> {
  return editMcpConfigFile(target, ({ document, servers, path }) => {
    const current = servers === undefined ? undefined : ownServerEntry(servers, name);
    if (servers === undefined || current === undefined) {
      throw new McpFormWriteError("server-missing", path, `${path} does not define MCP server "${name}"`, name);
    }
    // The key the listing gave the entry: an entry that is no longer an object cannot hash to it.
    if (!isRecord(current) || mcpEntryConfigKey(current, options.internals.validateMcpServerConfig(name, current)) !== options.expectedKey) {
      throw new McpFormWriteError("entry-changed", path, `${path}: MCP server "${name}" changed since it was read`, name);
    }
    const index = Object.keys(servers).indexOf(name);
    if (options.newName !== name && ownServerEntry(servers, options.newName) !== undefined) {
      throw new McpFormWriteError("name-taken", path, `${path} already defines MCP server "${options.newName}"`, options.newName);
    }
    const entry = options.build(current);
    const previous = { name, entry: current, index };
    // A rename is a change whatever the entry says; otherwise an identical replacement leaves the file alone.
    if (options.newName === name && JSON.stringify(entry) === JSON.stringify(current)) return { changed: false, value: { path, previous, entry } };
    // One path for a replacement and a rename: the writer's own insert rebuilds the object in
    // place, so the entry keeps its position, and writes an own property whatever the name.
    delete servers[name];
    insertMcpServerEntry(document, options.newName, entry, index);
    return { changed: true, value: { path, previous, entry } };
  });
}

/**
 * The undo of an edit, under the same lock: the entry the edit wrote
 * (`newName`, when it renamed) is removed, and `held.entry` put back under
 * `held.name` — where that name now stands if the file defines it again
 * (replacing that entry), else at `held.index`. With `held.writtenKey`, the
 * entry under `newName` must still be the one the edit wrote: it is gone
 * (`server-missing`) or was changed again since (`entry-changed`), and the
 * file is left as it is.
 */
export async function restoreMcpServerEntry(
  target: McpConfigFileTarget,
  held: McpHeldEdit,
  internals: Pick<PiSdkInternals, "validateMcpServerConfig">,
): Promise<McpConfigEditOutcome<void>> {
  return editMcpConfigFile(target, ({ document, servers, path }) => {
    if (held.writtenKey !== undefined) {
      const current = ownServerEntry(servers, held.newName);
      if (current === undefined) {
        throw new McpFormWriteError("server-missing", path, `${path} does not define MCP server "${held.newName}"`, held.newName);
      }
      // Not an object: the validator's refusal makes the key the raw value's, which cannot be the one an object got.
      if (mcpEntryConfigKey(current, internals.validateMcpServerConfig(held.newName, current)) !== held.writtenKey) {
        throw new McpFormWriteError("entry-changed", path, `${path}: MCP server "${held.newName}" changed again since the edit`, held.newName);
      }
    }
    if (servers === undefined) {
      // Nothing is defined, so the edit's entry is gone too; the held one is written into a file the writer creates.
      insertMcpServerEntry(document, held.name, held.entry);
      return { changed: true, value: undefined };
    }
    if (held.newName !== held.name && Object.hasOwn(servers, held.newName)) delete servers[held.newName];
    // The writer's insert adds at an index without replacing a key that is there, so one to be replaced goes first.
    const index = Object.hasOwn(servers, held.name) ? Object.keys(servers).indexOf(held.name) : held.index;
    if (Object.hasOwn(servers, held.name)) delete servers[held.name];
    insertMcpServerEntry(document, held.name, held.entry, index);
    return { changed: true, value: undefined };
  });
}
