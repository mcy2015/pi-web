import type { McpExposure } from "@earendil-works/pi-coding-agent";
import type { McpConfigFieldRef } from "./api-types";
import { escapeConfigValue, isMcpExposure, isValidServerName } from "./mcp-import-core";
import { isRecord } from "./is-record";
import type { KeychainAuthScheme } from "./mcp-secret-sources";
import { KEYCHAIN_AUTH_SCHEMES, keychainAccountName, validateSecretText } from "./mcp-secret-sources";

// The Settings › MCP form's model (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §6): what the browser sends,
// read strictly; everything wrong with it before anything is written; and the
// two encodings — a new entry from a create, the patch of the stored entry for
// an edit. Pure and client-safe, with no runtime import of a Node module: the
// panel previews with the same functions the route writes with. Nothing here
// touches the keychain: a keychain-sourced value is written through
// `McpFormHooks.keychainReference`, which the route backs with the service and
// account it chose.

export type McpValueSource = "literal" | "env" | "command" | "keychain";
export interface McpLiteralInput { source: "literal"; text: string }
export interface McpEnvInput { source: "env"; variable: string }
/** The command without its leading `!`. */
export interface McpCommandInput { source: "command"; command: string }
/** No `secret` (edit mode): keep the item the entry already references. `scheme` only for an `Authorization` header row. */
export interface McpKeychainInput { source: "keychain"; secret?: string; scheme?: KeychainAuthScheme }
export type McpValueInput = McpLiteralInput | McpEnvInput | McpCommandInput | McpKeychainInput;

/** One env var / header of the form. `keep` and `remove` only in edit mode (`formProblems` refuses them for a create). */
export type McpValueRow =
  | { key: string; op: "keep" }
  | { key: string; op: "remove" }
  | { key: string; op: "set"; value: McpValueInput };
/** `oauth.clientSecret` as one row without a key. */
export type McpClientSecretOp = { op: "keep" } | { op: "remove" } | { op: "set"; value: McpValueInput };

export interface McpOAuthForm {
  clientId?: string; callbackPort?: string; callbackUrl?: string; scope?: string; clientName?: string;
  authServerMetadataUrl?: string; clientRegistration?: "auto" | "cimd" | "dcr" | "";
  clientSecret?: McpClientSecretOp;
}
/** Scalars: absent = keep (edit) / default (create); "" for an optional text = remove the key. `timeout` is seconds, as text. */
export interface McpServerForm {
  name: string;
  transport: "stdio" | "http";
  command?: string; args?: string[]; cwd?: string; env?: McpValueRow[];
  url?: string; headers?: McpValueRow[]; authProvider?: string; oauth?: McpOAuthForm;
  description?: string; timeout?: string; protocol?: "auto" | "2026-07-28" | "";
  enabled?: boolean; exposure?: McpExposure;
}

export type McpFormProblem = "form-invalid" | "name-invalid" | "transport-invalid" | "row-invalid" | "value-invalid" | "keychain-unavailable" | "scalar-invalid";
export interface McpFormFieldProblem { field: string; problem: McpFormProblem; detail?: string }

// The limits of `readMcpAddValues()`: as many rows as the paste pane has fields, as much text per field.
const MAX_ROWS = 200;
const MAX_TEXT = 64 * 1024;
/** The SDK's environment variable name rule (`lib/mcp-import-core.ts` `ENV_NAME`). */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** An HTTP field name is a token (RFC 9110 §5.6.2). */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const PROTOCOLS = ["auto", "2026-07-28", ""] as const;
const CLIENT_REGISTRATIONS = ["auto", "cimd", "dcr", ""] as const;

const FORM_KEYS = [
  "name", "transport", "command", "args", "cwd", "env", "url", "headers", "authProvider", "oauth",
  "description", "timeout", "protocol", "enabled", "exposure",
] as const;
const ROW_KEYS = ["key", "op", "value"] as const;
const INPUT_KEYS = ["source", "text", "variable", "command", "secret", "scheme"] as const;
const CLIENT_SECRET_KEYS = ["op", "value"] as const;
const OAUTH_KEYS = [
  "clientId", "callbackPort", "callbackUrl", "scope", "clientName", "authServerMetadataUrl", "clientRegistration", "clientSecret",
] as const;

/** Thrown by the readers below for anything that is not the shape they read; `readMcpFormPayload()` catches it. */
class NotAPayload extends Error {}

/** A plain object with no key outside `allowed`. */
function readRecord(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) throw new NotAPayload();
  for (const key of Object.keys(value)) {
    if (!(allowed as readonly string[]).includes(key)) throw new NotAPayload();
  }
  return value;
}

function readText(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_TEXT) throw new NotAPayload();
  return value;
}

function readBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new NotAPayload();
  return value;
}

/** One argument per line; an empty line is none. */
function readArgs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw new NotAPayload();
  return value.map(readText).filter((arg) => arg !== "");
}

function readValueInput(value: unknown): McpValueInput {
  const input = readRecord(value, INPUT_KEYS);
  const only = (...keys: string[]) => {
    for (const key of Object.keys(input)) {
      if (key !== "source" && !keys.includes(key)) throw new NotAPayload();
    }
  };
  switch (input.source) {
    case "literal":
      only("text");
      return { source: "literal", text: readText(input.text) };
    case "env":
      only("variable");
      return { source: "env", variable: readText(input.variable) };
    case "command":
      only("command");
      return { source: "command", command: readText(input.command) };
    case "keychain": {
      only("secret", "scheme");
      const secret = input.secret === undefined ? {} : { secret: readText(input.secret) };
      const scheme = input.scheme === undefined ? {} : { scheme: readScheme(input.scheme) };
      return { source: "keychain", ...secret, ...scheme };
    }
    default:
      throw new NotAPayload();
  }
}

function readScheme(value: unknown): KeychainAuthScheme {
  if (typeof value !== "string" || !(KEYCHAIN_AUTH_SCHEMES as readonly string[]).includes(value)) throw new NotAPayload();
  return value as KeychainAuthScheme;
}

function readRow(value: unknown): McpValueRow {
  const row = readRecord(value, ROW_KEYS);
  const key = readText(row.key);
  switch (row.op) {
    // `keep` and `remove` carry no value: one on either is not a request.
    case "keep":
    case "remove":
      if (row.value !== undefined) throw new NotAPayload();
      return { key, op: row.op };
    case "set":
      if (row.value === undefined) throw new NotAPayload();
      return { key, op: "set", value: readValueInput(row.value) };
    default:
      throw new NotAPayload();
  }
}

function readRows(value: unknown): McpValueRow[] {
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw new NotAPayload();
  return value.map(readRow);
}

function readClientSecretOp(value: unknown): McpClientSecretOp {
  const op = readRecord(value, CLIENT_SECRET_KEYS);
  switch (op.op) {
    case "keep":
    case "remove":
      if (op.value !== undefined) throw new NotAPayload();
      return { op: op.op };
    case "set":
      if (op.value === undefined) throw new NotAPayload();
      return { op: "set", value: readValueInput(op.value) };
    default:
      throw new NotAPayload();
  }
}

function readOAuth(value: unknown): McpOAuthForm {
  const oauth = readRecord(value, OAUTH_KEYS);
  // Membership of the enums is `formProblems()`'s call; only the shape is read here.
  return {
    ...(oauth.clientId !== undefined ? { clientId: readText(oauth.clientId) } : {}),
    ...(oauth.callbackPort !== undefined ? { callbackPort: readText(oauth.callbackPort) } : {}),
    ...(oauth.callbackUrl !== undefined ? { callbackUrl: readText(oauth.callbackUrl) } : {}),
    ...(oauth.scope !== undefined ? { scope: readText(oauth.scope) } : {}),
    ...(oauth.clientName !== undefined ? { clientName: readText(oauth.clientName) } : {}),
    ...(oauth.authServerMetadataUrl !== undefined ? { authServerMetadataUrl: readText(oauth.authServerMetadataUrl) } : {}),
    ...(oauth.clientRegistration !== undefined ? { clientRegistration: readText(oauth.clientRegistration) as McpOAuthForm["clientRegistration"] } : {}),
    ...(oauth.clientSecret !== undefined ? { clientSecret: readClientSecretOp(oauth.clientSecret) } : {}),
  };
}

/**
 * Reads the request's `form`: strict (unknown keys, wrong types, > 200 rows,
 * > 64 KiB text → undefined). Absent keys stay absent. Only shapes are read:
 * a `transport`, `protocol`, `clientRegistration` or `exposure` outside its
 * union is passed on for `formProblems()` to name, since a field problem
 * says more than a bare `form-invalid`.
 */
export function readMcpFormPayload(value: unknown): McpServerForm | undefined {
  try {
    const form = readRecord(value, FORM_KEYS);
    return {
      name: readText(form.name),
      transport: readText(form.transport) as McpServerForm["transport"],
      ...(form.command !== undefined ? { command: readText(form.command) } : {}),
      ...(form.args !== undefined ? { args: readArgs(form.args) } : {}),
      ...(form.cwd !== undefined ? { cwd: readText(form.cwd) } : {}),
      ...(form.env !== undefined ? { env: readRows(form.env) } : {}),
      ...(form.url !== undefined ? { url: readText(form.url) } : {}),
      ...(form.headers !== undefined ? { headers: readRows(form.headers) } : {}),
      ...(form.authProvider !== undefined ? { authProvider: readText(form.authProvider) } : {}),
      ...(form.oauth !== undefined ? { oauth: readOAuth(form.oauth) } : {}),
      ...(form.description !== undefined ? { description: readText(form.description) } : {}),
      ...(form.timeout !== undefined ? { timeout: readText(form.timeout) } : {}),
      ...(form.protocol !== undefined ? { protocol: readText(form.protocol) as McpServerForm["protocol"] } : {}),
      ...(form.enabled !== undefined ? { enabled: readBoolean(form.enabled) } : {}),
      ...(form.exposure !== undefined ? { exposure: readText(form.exposure) as McpExposure } : {}),
    };
  } catch (error) {
    if (error instanceof NotAPayload) return undefined;
    throw error;
  }
}

/** A positive integer as text, at most `max`. */
function integerText(text: string, max?: number): boolean {
  if (!/^[0-9]+$/.test(text)) return false;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 1 && (max === undefined || value <= max);
}

/**
 * Everything wrong with the form before anything is written; `[]` when fine.
 * `scope: "project"` + `authProvider` → "scalar-invalid" (auth is global-only,
 * pi's rule). In edit mode an absent `command` / `url` keeps the stored one;
 * only the selected transport's is required. The other transport's fields —
 * `headers` and a set `oauth.clientSecret` for a stdio server, `env`, `args`
 * and `cwd` for an HTTP one — are refused: neither encoding has a place for
 * them, and an edit would write them onto the entry. A `remove` row of the
 * other side is let through, since it changes nothing.
 */
export function formProblems(form: McpServerForm, options: { mode: "create" | "edit"; scope: "global" | "project" }): McpFormFieldProblem[] {
  const { mode, scope } = options;
  const problems: McpFormFieldProblem[] = [];
  const add = (field: string, problem: McpFormProblem, detail?: string): void => {
    problems.push(detail === undefined ? { field, problem } : { field, problem, detail });
  };
  /** Absent is a keep in an edit, missing in a create; present must have something in it. */
  const required = (text: string | undefined): boolean => (text === undefined ? mode === "create" : text.trim() === "");

  if (!isValidServerName(form.name)) add("name", "name-invalid");
  if (form.transport !== "stdio" && form.transport !== "http") add("transport", "transport-invalid");
  else if (required(form.transport === "stdio" ? form.command : form.url)) add(form.transport === "stdio" ? "command" : "url", "transport-invalid");

  const valueProblems = (field: McpConfigFieldRef, input: McpValueInput, at: string, schemeAllowed: boolean): void => {
    switch (input.source) {
      case "literal":
        break;
      case "env":
        if (!ENV_NAME.test(input.variable)) add(at, "value-invalid", "not a variable name");
        break;
      case "command":
        if (input.command.trim() === "") add(at, "value-invalid", "empty");
        break;
      case "keychain":
        if (keychainAccountName(field) === undefined) add(at, "keychain-unavailable", "the field name cannot be a keychain account");
        if (input.scheme !== undefined && !schemeAllowed) add(at, "value-invalid", "a scheme is only for an Authorization header");
        // An edit without a secret keeps the item the entry references; a create has none to keep.
        if (input.secret === undefined && mode === "create") add(at, "value-invalid", "a new entry needs its secret");
        if (input.secret !== undefined) {
          const problem = validateSecretText(input.secret);
          if (problem !== undefined) add(at, "value-invalid", problem);
        }
        break;
    }
  };
  const rowProblems = (kind: "env" | "header", rows: McpValueRow[] | undefined): void => {
    const seen = new Set<string>();
    rows?.forEach((row, index) => {
      const base = `${kind === "env" ? "env" : "headers"}[${index}]`;
      // The other transport's list: only a `remove` is harmless there, taking a key from an entry that has none.
      if (form.transport === (kind === "header" ? "stdio" : "http") && row.op !== "remove") {
        add(`${base}.op`, "row-invalid", kind === "header" ? "a stdio server has no headers" : "an HTTP server has no env");
        return;
      }
      // Header names are case-insensitive; environment variable names are not.
      const identity = kind === "header" ? row.key.toLowerCase() : row.key;
      if (row.key.trim() === "") add(`${base}.key`, "row-invalid", "empty");
      // A name the SDK would accept: an env var by `ENV_NAME`, a header as an RFC 9110 token.
      else if (!(kind === "env" ? ENV_NAME : HEADER_NAME).test(row.key)) {
        add(`${base}.key`, "row-invalid", kind === "env" ? "not a variable name" : "not a header name");
      }
      if (seen.has(identity)) add(`${base}.key`, "row-invalid", "duplicate");
      seen.add(identity);
      if (row.op !== "set") {
        if (mode === "create") add(`${base}.op`, "row-invalid", "keep and remove are edit-only");
        return;
      }
      valueProblems({ kind, name: row.key }, row.value, `${base}.value`, kind === "header" && row.key.toLowerCase() === "authorization");
    });
  };
  rowProblems("env", form.env);
  rowProblems("header", form.headers);

  if (form.oauth) {
    const { clientSecret, callbackPort, clientRegistration } = form.oauth;
    if (clientSecret !== undefined) {
      if (clientSecret.op === "set") {
        if (form.transport === "stdio") add("oauth.clientSecret.op", "row-invalid", "a stdio server has no oauth");
        else valueProblems({ kind: "oauth-client-secret" }, clientSecret.value, "oauth.clientSecret.value", false);
      } else if (mode === "create") add("oauth.clientSecret.op", "row-invalid", "keep and remove are edit-only");
    }
    if (callbackPort !== undefined && callbackPort !== "" && !integerText(callbackPort, 65535)) add("oauth.callbackPort", "scalar-invalid");
    if (clientRegistration !== undefined && !(CLIENT_REGISTRATIONS as readonly string[]).includes(clientRegistration)) {
      add("oauth.clientRegistration", "scalar-invalid");
    }
  }

  if (form.timeout !== undefined && form.timeout !== "" && !integerText(form.timeout)) add("timeout", "scalar-invalid");
  if (form.protocol !== undefined && !(PROTOCOLS as readonly string[]).includes(form.protocol)) add("protocol", "scalar-invalid");
  if (form.args !== undefined && (!Array.isArray(form.args) || form.args.some((arg) => typeof arg !== "string"))) add("args", "scalar-invalid");
  // The other transport's scalars: `"` is the removal of a key, which an HTTP entry never had.
  else if (form.transport === "http" && form.args && form.args.length > 0) add("args", "scalar-invalid", "an HTTP server has no args");
  if (form.transport === "http" && form.cwd !== undefined && form.cwd !== "") add("cwd", "scalar-invalid", "an HTTP server has no cwd");
  if (form.enabled !== undefined && typeof form.enabled !== "boolean") add("enabled", "scalar-invalid");
  // `MCP_EXPOSURES`, through its guard.
  if (form.exposure !== undefined && !isMcpExposure(form.exposure)) add("exposure", "scalar-invalid");
  if (form.authProvider !== undefined && form.authProvider !== "") {
    if (/\s/.test(form.authProvider)) add("authProvider", "scalar-invalid", "whitespace");
    if (scope === "project") add("authProvider", "scalar-invalid", "global-only");
    if (form.transport === "stdio") add("authProvider", "scalar-invalid", "a stdio server sends no provider token");
  }
  return problems;
}

export interface McpFormHooks {
  /** The `!command` written for a keychain-sourced value (T1/T2 from `buildKeychainReference()`); the route picks service/account. */
  keychainReference: (field: McpConfigFieldRef, input: McpKeychainInput) => string;
}

/** An own enumerable property, as JSON.parse defines one, so an env var named `__proto__` is a key like any other and never the prototype. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** The text pi resolves: literal text escaped, `${NAME}`, `!command`, or the hook's keychain reference. */
function encodedValue(input: McpValueInput, field: McpConfigFieldRef, hooks: McpFormHooks): string {
  switch (input.source) {
    case "literal":
      return escapeConfigValue(input.text);
    case "env":
      return `\${${input.variable}}`;
    case "command":
      return `!${input.command}`;
    case "keychain":
      return hooks.keychainReference(field, input);
  }
}

const nonEmpty = (text: string | undefined): text is string => text !== undefined && text !== "";

/** The `set` rows of a list as pi stores them, in row order; `keep` and `remove` rows are not a create's to write. */
function listFromRows(rows: McpValueRow[] | undefined, kind: "env" | "header", hooks: McpFormHooks): Record<string, unknown> {
  const list: Record<string, unknown> = {};
  for (const row of rows ?? []) {
    if (row.op === "set") define(list, row.key, encodedValue(row.value, { kind, name: row.key }, hooks));
  }
  return list;
}

/** The `oauth` object of a create with its set members (defaults omitted), or undefined when none is set. */
function oauthFromForm(oauth: McpOAuthForm | undefined, hooks: McpFormHooks): Record<string, unknown> | undefined {
  if (!oauth) return undefined;
  const out: Record<string, unknown> = {};
  if (nonEmpty(oauth.clientId)) out.clientId = oauth.clientId;
  if (nonEmpty(oauth.callbackPort)) out.callbackPort = Number(oauth.callbackPort);
  if (nonEmpty(oauth.callbackUrl)) out.callbackUrl = oauth.callbackUrl;
  if (nonEmpty(oauth.scope)) out.scope = oauth.scope;
  if (nonEmpty(oauth.clientName)) out.clientName = oauth.clientName;
  if (nonEmpty(oauth.authServerMetadataUrl)) out.authServerMetadataUrl = oauth.authServerMetadataUrl;
  if (oauth.clientRegistration && oauth.clientRegistration !== "auto") out.clientRegistration = oauth.clientRegistration;
  if (oauth.clientSecret?.op === "set") out.clientSecret = encodedValue(oauth.clientSecret.value, { kind: "oauth-client-secret" }, hooks);
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * A new entry: only known keys, fixed order (command, args, cwd, env | url,
 * headers, oauth, auth; then description, timeout, protocol, enabled,
 * exposure), defaults omitted (enabled true, exposure "codemode", protocol
 * ""/"auto", oauth.clientRegistration ""/"auto", timeout "", empty text,
 * empty args/env/headers/oauth, authProvider ""). Literal values go through `escapeConfigValue()`; env →
 * `${NAME}`; command → `!` + command. Assumes `formProblems()` is empty.
 */
export function configFromForm(form: McpServerForm, hooks: McpFormHooks): Record<string, unknown> {
  const entry: Record<string, unknown> = {};
  if (form.transport === "stdio") {
    if (nonEmpty(form.command)) entry.command = form.command;
    if (form.args && form.args.length > 0) entry.args = [...form.args];
    if (nonEmpty(form.cwd)) entry.cwd = form.cwd;
    const env = listFromRows(form.env, "env", hooks);
    if (Object.keys(env).length > 0) entry.env = env;
  } else {
    if (nonEmpty(form.url)) entry.url = form.url;
    const headers = listFromRows(form.headers, "header", hooks);
    if (Object.keys(headers).length > 0) entry.headers = headers;
    const oauth = oauthFromForm(form.oauth, hooks);
    if (oauth) entry.oauth = oauth;
    if (nonEmpty(form.authProvider)) entry.auth = { provider: form.authProvider };
  }
  if (nonEmpty(form.description)) entry.description = form.description;
  if (nonEmpty(form.timeout)) entry.timeout = Number(form.timeout);
  if (form.protocol && form.protocol !== "auto") entry.protocol = form.protocol;
  if (form.enabled === false) entry.enabled = false;
  if (form.exposure !== undefined && form.exposure !== "codemode") entry.exposure = form.exposure;
  return entry;
}

/**
 * Applies the form's ops to a copy of `target` (the entry's own `env`,
 * `headers` or `oauth` object): `keep` and a `remove` of a missing key change
 * nothing; `set` writes the encoded value. Returns the copy, which the caller
 * stores back, or undefined when nothing is left.
 */
function patchObject(target: unknown, patch: (copy: Record<string, unknown>) => void): Record<string, unknown> | undefined {
  const copy: Record<string, unknown> = isRecord(target) ? { ...target } : {};
  patch(copy);
  return Object.keys(copy).length > 0 ? copy : undefined;
}

/** What a change of transport drops whole: `type`, and the other side's fields. */
const TRANSPORT_SWITCH_DROPS: Record<"stdio" | "http", readonly string[]> = {
  stdio: ["type", "url", "headers", "oauth", "auth"],
  http: ["type", "command", "args", "cwd", "env"],
};

/**
 * Edit: a copy of `raw` with the form's ops applied; every key the form does
 * not mention (and every `keep`) is preserved as written; never mutates
 * `raw`. `remove`/`keep` on a row the entry lacks is a no-op. A change of
 * transport (the entry has `url` → http, else stdio, as `transportOf()`
 * reads it; the form names the other) first drops `type` and the other
 * side whole — `url`, `headers`, `oauth`, `auth` for a stdio, `command`,
 * `args`, `cwd`, `env` for an http — before the form's own fields apply;
 * every other key (`description`, `timeout`, custom ones) stays. Scalars:
 * `""` removes an optional key (`protocol: "auto"` and
 * `oauth.clientRegistration: "auto"` too, the defaults a create omits); `enabled: true` and `exposure: "codemode"` remove their key, as the
 * SDK's editor does; `timeout` and `oauth.callbackPort` are written as
 * numbers. A list (`env`, `headers`) the form mentions is rewritten from its
 * rows and removed when nothing is left; an empty `rows` array changes nothing.
 * After the patch an `oauth` with no members is removed. A `raw` that is not
 * an object is patched onto an empty entry. Assumes `formProblems()` is empty.
 */
export function applyFormPatch(raw: unknown, form: McpServerForm, hooks: McpFormHooks): Record<string, unknown> {
  const entry: Record<string, unknown> = isRecord(raw) ? { ...raw } : {};
  if ((form.transport === "stdio" || form.transport === "http") && form.transport !== ("url" in entry ? "http" : "stdio")) {
    for (const key of TRANSPORT_SWITCH_DROPS[form.transport]) delete entry[key];
  }
  /** An optional text scalar: `""` removes the key, anything else sets it; absent leaves it. */
  const text = (key: string, value: string | undefined): void => {
    if (value === undefined) return;
    if (value === "") delete entry[key];
    else define(entry, key, value);
  };
  const patchList = (key: "env" | "headers", rows: McpValueRow[] | undefined, kind: "env" | "header"): void => {
    if (rows === undefined || rows.length === 0) return;
    const list = patchObject(entry[key], (copy) => {
      for (const row of rows) {
        if (row.op === "keep") continue;
        if (row.op === "remove") delete copy[row.key];
        else define(copy, row.key, encodedValue(row.value, { kind, name: row.key }, hooks));
      }
    });
    if (list) define(entry, key, list);
    else delete entry[key];
  };

  text("command", form.command);
  if (form.args !== undefined) {
    if (form.args.length === 0) delete entry.args;
    else define(entry, "args", [...form.args]);
  }
  text("cwd", form.cwd);
  patchList("env", form.env, "env");
  text("url", form.url);
  patchList("headers", form.headers, "header");

  if (form.oauth !== undefined) {
    const oauth = form.oauth;
    const merged = patchObject(entry.oauth, (copy) => {
      const member = (key: string, value: string | undefined): void => {
        if (value === undefined) return;
        if (value === "") delete copy[key];
        else define(copy, key, value);
      };
      member("clientId", oauth.clientId);
      if (oauth.callbackPort !== undefined) {
        if (oauth.callbackPort === "") delete copy.callbackPort;
        else define(copy, "callbackPort", Number(oauth.callbackPort));
      }
      member("callbackUrl", oauth.callbackUrl);
      member("scope", oauth.scope);
      member("clientName", oauth.clientName);
      member("authServerMetadataUrl", oauth.authServerMetadataUrl);
      // "auto", like "", is the default a create omits.
      if (oauth.clientRegistration === "auto") delete copy.clientRegistration;
      else member("clientRegistration", oauth.clientRegistration);
      if (oauth.clientSecret !== undefined) {
        if (oauth.clientSecret.op === "remove") delete copy.clientSecret;
        else if (oauth.clientSecret.op === "set") {
          define(copy, "clientSecret", encodedValue(oauth.clientSecret.value, { kind: "oauth-client-secret" }, hooks));
        }
      }
    });
    if (merged) define(entry, "oauth", merged);
    else delete entry.oauth;
  }

  if (form.authProvider !== undefined) {
    if (form.authProvider === "") delete entry.auth;
    else define(entry, "auth", { provider: form.authProvider });
  }
  text("description", form.description);
  if (form.timeout !== undefined) {
    if (form.timeout === "") delete entry.timeout;
    else define(entry, "timeout", Number(form.timeout));
  }
  if (form.protocol !== undefined) {
    if (form.protocol === "" || form.protocol === "auto") delete entry.protocol;
    else define(entry, "protocol", form.protocol);
  }
  if (form.enabled !== undefined) {
    if (form.enabled) delete entry.enabled;
    else define(entry, "enabled", false);
  }
  if (form.exposure !== undefined) {
    if (form.exposure === "codemode") delete entry.exposure;
    else define(entry, "exposure", form.exposure);
  }
  return entry;
}
