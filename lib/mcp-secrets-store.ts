import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { errorCode } from "./errors";
import {
  isKeychainIdentity,
  isManagedKeychainService,
  SECURITY_TOOL,
  validateSecretText,
  type SecretTextProblem,
} from "./mcp-secret-sources";

// Pi Web's safe storage for MCP secrets (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §5.4). Server-only: it
// spawns `/usr/bin/security`, and nothing the browser loads may reach it.
//
// What the macOS tool does, measured on 27.3 (plan §3) and pinned here:
// - Items are written in argv mode only: `-w <secret>`. Never `-w` as the last
//   argument, which prompts for the secret and, without a tty, wrote into the
//   login keychain whatever keychain was named.
// - An explicit keychain path is the LAST argument of every call.
// - Exit 44: no such item; 45: the item exists and `-U` (overwrite) was not given.
// - A locked login keychain makes `security` wait for the unlock dialog, so
//   every spawn has a timeout: `spawnSync` is synchronous, and without one the
//   whole event loop would wait with it.
// The secret is never read back (`exists()` has no `-w`), and no outcome carries
// the tool's output: it echoes its arguments.

export type SecretStoreId = "keychain";
export type SecretStoreUnavailableReason = "not-macos" | "tool-missing";
export type SecretStoreAvailability = { ok: true } | { ok: false; reason: SecretStoreUnavailableReason };

export interface KeychainItem {
  service: string;
  account: string;
  label?: string;
  comment?: string;
  description?: string;
}

export type SecretPutRefusal = "invalid-item" | "invalid-secret" | "conflict" | "timeout" | "failed" | "unavailable";
export type SecretPutOutcome = { ok: true } | { ok: false; reason: SecretPutRefusal; problem?: SecretTextProblem; status?: number };
export type SecretStoreLookupRefusal = "invalid-item" | "timeout" | "failed" | "unavailable";
export type SecretStoreLookupOutcome = { ok: true; exists: boolean } | { ok: false; reason: SecretStoreLookupRefusal; status?: number };
export type SecretStoreRemoveRefusal = "invalid-item" | "not-managed" | "timeout" | "failed" | "unavailable";
export type SecretStoreRemoveOutcome = { ok: true } | { ok: false; reason: SecretStoreRemoveRefusal; status?: number };

export interface SecretStore {
  readonly id: SecretStoreId;
  available(): SecretStoreAvailability;
  /** `overwrite: false` refuses an item that already exists (`security` rc 45 → "conflict"). */
  put(item: KeychainItem, secret: string, options: { overwrite: boolean }): Promise<SecretPutOutcome>;
  /** Whether the item exists; never reads the secret back (no `-w`). */
  exists(item: KeychainItem): Promise<SecretStoreLookupOutcome>;
  /** Removes the item; rc 44 counts as success (already gone). */
  remove(item: KeychainItem): Promise<SecretStoreRemoveOutcome>;
}

/** Six lowercase hex characters (`crypto.randomBytes(3)`). */
export function newKeychainSuffix(): string {
  return randomBytes(3).toString("hex");
}

/** What a spawn reports back: its exit status, the signal that ended it, or the error Node recorded. No stdout or stderr, ever. */
type SpawnResult = { status: number | null; signal?: string | null; error?: { code?: string } | undefined };

export interface MacKeychainStoreOptions {
  /** Default `process.platform`; anything but "darwin" → `available()` is `{ ok: false, reason: "not-macos" }`. */
  platform?: NodeJS.Platform;
  /** Default `SECURITY_TOOL`; missing on disk → `{ ok: false, reason: "tool-missing" }` (skipped when `run` is injected). */
  securityPath?: string;
  /** Default 10_000. */
  timeoutMs?: number;
  /** A scratch keychain for the opt-in test only: appended as the LAST argument of every call. */
  keychainPath?: string;
  /** The spawn; tests inject a fake. Default: `spawnSync(command, args, { encoding: "utf8", timeout, stdio: ["ignore","ignore","ignore"] })`. */
  run?: (command: string, args: string[], options: { timeoutMs: number }) => SpawnResult;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function spawnSecurity(command: string, args: string[], { timeoutMs }: { timeoutMs: number }): SpawnResult {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "ignore", "ignore"] });
  const { status, signal, error } = result;
  return error === undefined ? { status, signal } : { status, signal, error: { code: errorCode(error) } };
}

/** The spawn's own account of what happened, before the operation reads its exit status. */
type SpawnVerdict = { kind: "exited"; status: number } | { kind: "timeout" } | { kind: "unavailable" } | { kind: "failed" };

/**
 * The same reading for every operation: a missing tool (`ENOENT`); a timeout
 * (`ETIMEDOUT`, or killed by `spawnSync`'s default `SIGTERM`); any other error
 * (a refusal to spawn, a crash); then the exit status. A process that ended
 * without a status and without a recorded error failed.
 */
function verdict(result: SpawnResult): SpawnVerdict {
  const code = result.error?.code;
  if (code === "ENOENT") return { kind: "unavailable" };
  if (code === "ETIMEDOUT" || result.signal === "SIGTERM") return { kind: "timeout" };
  if (result.error) return { kind: "failed" };
  if (result.status === null) return { kind: "failed" };
  return { kind: "exited", status: result.status };
}

/**
 * Both names must be strings of `KEYCHAIN_IDENTITY` characters; a name with
 * any other character is refused here, never quoted into an argument.
 */
function invalidItem(item: KeychainItem): boolean {
  const { service, account } = (item ?? {}) as Partial<KeychainItem>;
  return typeof service !== "string" || !isKeychainIdentity(service) || typeof account !== "string" || !isKeychainIdentity(account);
}

function putOutcome(verdict: SpawnVerdict): SecretPutOutcome {
  switch (verdict.kind) {
    case "unavailable":
    case "timeout":
      return { ok: false, reason: verdict.kind };
    case "failed":
      return { ok: false, reason: "failed" };
    case "exited":
      if (verdict.status === 0) return { ok: true };
      if (verdict.status === 45) return { ok: false, reason: "conflict", status: 45 };
      return { ok: false, reason: "failed", status: verdict.status };
  }
}

function lookupOutcome(verdict: SpawnVerdict): SecretStoreLookupOutcome {
  switch (verdict.kind) {
    case "unavailable":
    case "timeout":
      return { ok: false, reason: verdict.kind };
    case "failed":
      return { ok: false, reason: "failed" };
    case "exited":
      if (verdict.status === 0) return { ok: true, exists: true };
      if (verdict.status === 44) return { ok: true, exists: false };
      return { ok: false, reason: "failed", status: verdict.status };
  }
}

function removeOutcome(verdict: SpawnVerdict): SecretStoreRemoveOutcome {
  switch (verdict.kind) {
    case "unavailable":
    case "timeout":
      return { ok: false, reason: verdict.kind };
    case "failed":
      return { ok: false, reason: "failed" };
    case "exited":
      return verdict.status === 0 || verdict.status === 44 ? { ok: true } : { ok: false, reason: "failed", status: verdict.status };
  }
}

export function createMacKeychainStore(options: MacKeychainStoreOptions = {}): SecretStore {
  const {
    platform = process.platform,
    securityPath = SECURITY_TOOL,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    keychainPath,
    run = spawnSecurity,
  } = options;
  // The keychain path closes every argument list (the tool reads it only there).
  const keychain = keychainPath === undefined ? [] : [keychainPath];
  const spawn = (args: string[]): SpawnResult => run(securityPath, [...args, ...keychain], { timeoutMs });
  return {
    id: "keychain",
    available() {
      if (platform !== "darwin") return { ok: false, reason: "not-macos" };
      // An injected spawn is not checked against the disk: CI is Linux, where the tool does not exist.
      if (run === spawnSecurity && !existsSync(securityPath)) return { ok: false, reason: "tool-missing" };
      return { ok: true };
    },
    async put(item, secret, { overwrite }) {
      if (invalidItem(item)) return { ok: false, reason: "invalid-item" };
      if (!isManagedKeychainService(item.service)) return { ok: false, reason: "invalid-item" };
      // A secret that is not a string is nothing to store; validated before anything is spawned.
      const problem = typeof secret === "string" ? validateSecretText(secret) : "empty";
      if (problem !== undefined) return { ok: false, reason: "invalid-secret", problem };
      const label = item.label ?? `pi-web: ${item.service}`;
      const comment = item.comment ?? "Created by Pi Web (Settings › MCP)";
      const description = item.description ?? "Pi Web MCP secret";
      return putOutcome(
        verdict(
          spawn([
            "add-generic-password",
            "-a", item.account,
            "-s", item.service,
            "-l", label,
            "-j", comment,
            "-D", description,
            ...(overwrite ? ["-U"] : []),
            "-w", secret,
          ]),
        ),
      );
    },
    async exists(item) {
      if (invalidItem(item)) return { ok: false, reason: "invalid-item" };
      return lookupOutcome(verdict(spawn(["find-generic-password", "-a", item.account, "-s", item.service])));
    },
    async remove(item) {
      if (invalidItem(item)) return { ok: false, reason: "invalid-item" };
      if (!isManagedKeychainService(item.service)) return { ok: false, reason: "not-managed" };
      return removeOutcome(verdict(spawn(["delete-generic-password", "-a", item.account, "-s", item.service])));
    },
  };
}

/** The store the routes use: the login keychain, `/usr/bin/security`, 10 s. */
export const macKeychainStore: SecretStore = createMacKeychainStore();
