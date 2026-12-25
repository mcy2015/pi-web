import type { McpConfigFileProblemReason, McpRefusalReason, McpScope, McpResponse, McpSecretSource, McpServerInfo, ProjectTrustStatus } from "@/lib/api-types";
import type { MessageKey, Translate } from "@/lib/i18n/types";
import {
  formProblems,
  type McpClientSecretOp,
  type McpFormFieldProblem,
  type McpFormProblem,
  type McpKeychainInput,
  type McpOAuthForm,
  type McpServerForm,
  type McpValueInput,
  type McpValueRow,
  type McpValueSource,
} from "@/lib/mcp-form";
import type { McpSaveFailureBody, McpSaveSuccessBody } from "@/lib/mcp-form-route";
import { isValidServerName, suggestFreeName } from "@/lib/mcp-import-core";
import type { McpSaveOutcome } from "./mcp-server-form-client";
import { isSecretName, literalSecretFields, SECRET_MASK, type LiteralSecretField } from "@/lib/mcp-secrets";
import { displayMcpPath, formatMcpCommandLine, revealHiddenCharacters } from "@/lib/mcp-server-display";
import { buildKeychainReference, configFieldPath, keychainAccountName, KEYCHAIN_SERVICE_PREFIX, type KeychainAuthScheme } from "@/lib/mcp-secret-sources";
import { MCP_ADD_BREADTH_KEYS, MCP_ADD_PROJECT_BLOCK_KEYS, mcpAddProjectBlockText, mcpAddProjectMode, mcpSecretPathTakesVariable, type McpAddProjectBlock } from "./mcp-add-helpers";
import { isBlockingFileProblem, mcpServerKey, mcpTestBlock, mcpWritesOff, type McpWriteBlock } from "./mcp-config-helpers";
// The Added notice's shape is the panel's own type (`McpConfig.tsx`), the edit's undo and a kept item's identity the notices' (`mcp-secret-notices.tsx`); type-only, so this module stays free of the components at run time.
import type { McpAddedNotice } from "./McpConfig";
import type { McpEditUndoInfo, McpSecretIdentity } from "./mcp-secret-notices";

// The Settings › MCP form's pure half (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §6): what the user has
// typed as one state (`McpFormUiState`), the payload the route reads from it,
// where it may be saved and why Add waits, the preview before the save, and a
// refusal in words. Nothing here sends anything; `mcp-server-form-client.ts`
// does. Client-safe: no Node module is imported at runtime.
//
// A row's value has a source (`McpValueSource`): the login keychain, literal
// text, a host variable or a shell command. Its default follows the row's
// name — a secret-like name on a Mac with a keychain defaults to the keychain
// — until the user picks a source themselves (`sourceTouched`); the typed
// text travels with the default, as the secret it becomes. A secret that
// arrives in the literal box that way (`carriedSecret`) stays in a password
// box and masked in the preview under whatever name, until the user types
// over it.
//
// Opened on a stored server (an edit), every value row starts as kept
// (`edit.op: "keep"`): the listing names where its value comes from and
// never the value, so the row shows that and sends `keep` until the user
// replaces it (`replaceMcpFormRow()`), which opens it for input, or removes
// it (`removeMcpFormRow()`, a mark the payload sends as `remove`). The
// scalars the user has not typed over stay out of `form` (absent = kept)
// and are shown from `stored`; `enabled` and `exposure` are always sent.

export type McpFormScope = McpScope;

/** One env var or header as the form keeps it: a stable id, whether the user chose the source, and the row the payload takes. */
export interface McpFormUiRow {
  /** The row's id in the UI, unique within its list (not its name, which is typed over); the client secret's is "". */
  key: string;
  /** The user picked the source in the dropdown, or its scheme: the name no longer changes the source. */
  sourceTouched: boolean;
  /** The literal text is a secret that was the keychain's (or sat under a secret's name) before the source or the name changed: still hidden, until the user types into the box. */
  carriedSecret?: boolean;
  /** The row the payload takes once it is a `set`; for a kept row of an edit, an empty placeholder. */
  row: { key: string; op: "set"; value: McpValueInput };
  /** An edit only: the stored row as loaded — kept as it is (`keep`, with where its value comes from) or marked for removal (`remove`) — until the user replaces it. Absent for a row typed into this form. */
  edit?: { op: "keep" | "remove"; kept?: McpFormKeptSource };
  /** An edit only: the row was kept and the user opened it with Replace…, so an empty keychain box means "keep the stored item", not a missing secret. */
  replaced?: true;
}

/** Where the stored value of an edit's kept row comes from, as the listing names it: the source and the item, never the value. */
export interface McpFormKeptSource {
  source: McpSecretSource["source"];
  service?: string;
  account?: string;
  scheme?: KeychainAuthScheme;
  /** An `env` row: the first variable the stored value references, as the listing names it. */
  variable?: string;
  /** An `env` row of a global entry whose variable Pi Web's own environment does not set (the listing's `hostUnsetVariables`): the value is empty at a connection, so the kept row warns as the detail's tag does. */
  unset?: true;
}

/** What the listing shows of the entry an edit was opened on: the value of every box the user has not typed in yet (`form.x ?? stored.x`). Literal secrets are never here. */
export interface McpFormStoredValues {
  command?: string; args?: string[]; cwd?: string; url?: string; description?: string;
  timeout?: string; protocol?: "auto" | "2026-07-28" | "";
  authProvider?: string;
  /** The `oauth` members the entry has, each as an empty placeholder: the listing names them without their values. */
  oauth?: { clientId?: string; callbackPort?: string; callbackUrl?: string; scope?: string; clientName?: string; authServerMetadataUrl?: string; clientRegistration?: "auto" | "cimd" | "dcr" | "" };
  /** The values the listing masked (they hold `"•••"`): one saved as shown would replace the whole value. */
  maskedFields: Array<"command" | "args" | "cwd" | "url">;
}

/** The stored entry an edit is applied to, as the page loaded it. */
export interface McpFormEditing {
  scope: "global" | "project";
  name: string;
  configKey: string;
  signedIn: boolean;
  oauthStateStored: boolean;
}

export interface McpFormUiState {
  scope: McpScope;
  form: McpServerForm;
  env: McpFormUiRow[];
  headers: McpFormUiRow[];
  /** `oauth.clientSecret`: a row without a name. */
  clientSecret: McpFormUiRow;
  /** An edit of a stored server; absent for a create. */
  mode?: "create" | "edit";
  /** An edit's stored values, for display. */
  stored?: McpFormStoredValues;
  /** An edit's target. */
  editing?: McpFormEditing;
}

/** A new server's empty form: remote (HTTP), enabled, Code mode, no rows; the client secret starts as an untouched, empty literal. */
export function emptyMcpFormUi(scope: McpScope): McpFormUiState {
  return {
    scope,
    form: { name: "", transport: "http", enabled: true, exposure: "codemode" },
    env: [],
    headers: [],
    clientSecret: { key: "", sourceTouched: false, row: { key: "", op: "set", value: { source: "literal", text: "" } } },
  };
}

/** The `oauth` members the form has a box for (`clientSecret` is a row of its own). */
const OAUTH_TEXT_MEMBERS: ReadonlySet<string> = new Set(["clientId", "callbackPort", "callbackUrl", "scope", "clientName", "authServerMetadataUrl", "clientRegistration"]);

/** The listing's source of one stored value as a kept row names it; a header is matched whatever its case, as HTTP reads header names. */
function keptSourceOf(server: Pick<McpServerInfo, "scope" | "secretSources" | "variableReferences" | "hostUnsetVariables">, kind: McpSecretSource["kind"], name: string | undefined): McpFormKeptSource | undefined {
  const names = (item: { name?: string }): boolean => name === undefined ? item.name === undefined : kind === "header" ? item.name?.toLowerCase() === name.toLowerCase() : item.name === name;
  const found = (server.secretSources ?? []).find((item) => item.kind === kind && names(item));
  if (found === undefined) return undefined;
  const reference = server.variableReferences.find((item) => item.kind === kind && names(item));
  const variable = found.source === "env" ? reference?.variables[0] : undefined;
  return {
    source: found.source,
    ...(found.service !== undefined ? { service: found.service } : {}),
    ...(found.account !== undefined ? { account: found.account } : {}),
    ...(found.scheme !== undefined ? { scheme: found.scheme } : {}),
    ...(variable !== undefined ? { variable } : {}),
    // Only a global entry's variables are the host's to know (the listing says nothing of the environment to a project), as the detail's tag reads it.
    ...(variable !== undefined && server.scope === "global" && server.hostUnsetVariables?.includes(variable) ? { unset: true as const } : {}),
  };
}

/** An edit's row for a stored value: untouched, an empty literal as its placeholder, and `keep` with where the value comes from. */
function keptRow(id: string, name: string, kept: McpFormKeptSource | undefined): McpFormUiRow {
  return { key: id, sourceTouched: false, row: { key: name, op: "set", value: { source: "literal", text: "" } }, edit: { op: "keep", ...(kept ? { kept } : {}) } };
}

/**
 * The form opened on a stored server (plan §6.3): every value row starts
 * as kept, and the scalars live in `stored` for display, masked as the
 * listing masked them. `form` holds the name, the transport, `enabled` and
 * `exposure` (always sent: `applyFormPatch()` takes `true` and `"codemode"`
 * as the key's removal, a create's omission) and, from here on, only what
 * the user types. The transport is the listing's, else read from the
 * presence of a URL as the route reads it.
 */
export function mcpFormUiFromServer(server: McpServerInfo): McpFormUiState {
  const transport: "stdio" | "http" = server.transport ?? (server.url !== undefined ? "http" : "stdio");
  const rows = (kind: "env" | "header", names: readonly string[]): McpFormUiRow[] => {
    const list: McpFormUiRow[] = [];
    for (const name of names) list.push(keptRow(freshRowKey(list), name, keptSourceOf(server, kind, name)));
    return list;
  };
  const oauthNames = server.oauthNames ?? [];
  const oauth: NonNullable<McpFormStoredValues["oauth"]> = {};
  for (const member of oauthNames) {
    // The listing gives the members, not their values: each is a placeholder the form shows as stored.
    if (OAUTH_TEXT_MEMBERS.has(member)) oauth[member as keyof typeof oauth] = "";
  }
  const masked = (value: string | undefined): boolean => value !== undefined && value.includes(SECRET_MASK);
  return {
    scope: server.scope,
    mode: "edit",
    form: { name: server.name, transport, enabled: server.enabled, exposure: server.exposure ?? "codemode" },
    env: rows("env", server.envNames),
    headers: rows("header", server.headerNames),
    clientSecret: oauthNames.includes("clientSecret")
      ? keptRow("", "", keptSourceOf(server, "oauth-client-secret", undefined))
      : emptyMcpFormUi(server.scope).clientSecret,
    stored: {
      ...(server.command !== undefined ? { command: server.command } : {}),
      ...(server.args !== undefined ? { args: [...server.args] } : {}),
      ...(server.cwd !== undefined ? { cwd: server.cwd } : {}),
      ...(server.url !== undefined ? { url: server.url } : {}),
      ...(server.description !== undefined ? { description: server.description } : {}),
      ...(server.timeout !== undefined ? { timeout: String(server.timeout) } : {}),
      // The SDK admits "auto" and "2026-07-28" alone; any other value fails its validator, so that entry is not editable.
      ...(server.protocol !== undefined ? { protocol: server.protocol as McpFormStoredValues["protocol"] } : {}),
      ...(server.authProvider !== undefined ? { authProvider: server.authProvider } : {}),
      ...(Object.keys(oauth).length > 0 ? { oauth } : {}),
      maskedFields: [
        ...(masked(server.command) ? ["command" as const] : []),
        ...(server.args?.some(masked) ? ["args" as const] : []),
        ...(masked(server.cwd) ? ["cwd" as const] : []),
        ...(masked(server.url) ? ["url" as const] : []),
      ],
    },
    editing: { scope: server.scope, name: server.name, configKey: server.configKey, signedIn: server.signedIn === true, oauthStateStored: server.oauthStateStored === true },
  };
}

export type McpValueKind = "env" | "header" | "oauth-client-secret";

/** A name a secret is stored under: any Authorization header, the client secret, or a name `isSecretName()` recognises. */
function isSecretLike(kind: McpValueKind, key: string): boolean {
  return kind === "oauth-client-secret" || (kind === "header" && key.toLowerCase() === "authorization") || isSecretName(key);
}

/** The login keychain when it is available and the name is a secret's; else literal text. */
export function defaultSourceFor(kind: McpValueKind, key: string, keychainAvailable: boolean): McpValueSource {
  return keychainAvailable && isSecretLike(kind, key) ? "keychain" : "literal";
}

/** "Bearer" for an Authorization header, else undefined: the prefix T2 puts before the stored secret. */
export function defaultSchemeFor(kind: McpValueKind, key: string): KeychainAuthScheme | undefined {
  return kind === "header" && key.toLowerCase() === "authorization" ? "Bearer" : undefined;
}

/** Whether the value box is a password box: a keychain secret, literal text under a secret-like name, or a carried secret under any name. */
export function valueIsSecret(kind: McpValueKind, key: string, value: McpValueInput, carried?: boolean): boolean {
  if (value.source === "keychain") return true;
  if (value.source !== "literal") return false;
  if (isSecretLike(kind, key)) return true;
  // What the keychain box held, now under a plain name: still not for the page. An emptied box holds nothing to hide.
  return carried === true && value.text !== "";
}

// ---------------------------------------------------------------------------
// Rows

/** The rows of a list; the client secret is a list of one. */
const listOf = (state: McpFormUiState, kind: McpValueKind): McpFormUiRow[] => (
  kind === "env" ? state.env : kind === "header" ? state.headers : [state.clientSecret]
);

function withList(state: McpFormUiState, kind: McpValueKind, rows: readonly McpFormUiRow[]): McpFormUiState {
  if (kind === "env") return { ...state, env: [...rows] };
  if (kind === "header") return { ...state, headers: [...rows] };
  return { ...state, clientSecret: rows[0] ?? state.clientSecret };
}

/** The first of `r1`, `r2`, … no row uses. */
function freshRowKey(rows: readonly McpFormUiRow[]): string {
  const used = new Set(rows.map((row) => row.key));
  for (let count = 1; ; count++) {
    const key = `r${count}`;
    if (!used.has(key)) return key;
  }
}

/** Nothing typed: empty literal text, an empty variable or command, or a keychain row without its secret. */
function isEmptyValue(value: McpValueInput): boolean {
  switch (value.source) {
    case "literal": return value.text === "";
    case "env": return value.variable === "";
    case "command": return value.command === "";
    case "keychain": return value.secret === undefined || value.secret === "";
  }
}

/**
 * The value as source `source`, keeping what was typed where the two
 * sources share a box: literal text becomes the keychain secret and back; a
 * variable or a command starts empty. A keychain row sends as its scheme
 * under an Authorization header: the one it had, else the default.
 */
function valueForSource(source: McpValueSource, previous: McpValueInput, kind: McpValueKind, key: string): McpValueInput {
  const secret = previous.source === "literal" ? previous.text : previous.source === "keychain" ? previous.secret ?? "" : "";
  switch (source) {
    case "literal": return { source: "literal", text: secret };
    case "keychain": {
      const scheme = (previous.source === "keychain" ? previous.scheme : undefined) ?? defaultSchemeFor(kind, key);
      return { source: "keychain", ...(secret ? { secret } : {}), ...(scheme ? { scheme } : {}) };
    }
    case "env": return { source: "env", variable: previous.source === "env" ? previous.variable : "" };
    case "command": return { source: "command", command: previous.source === "command" ? previous.command : "" };
  }
}

function withRow(state: McpFormUiState, kind: McpValueKind, index: number, change: (row: McpFormUiRow) => McpFormUiRow): McpFormUiState {
  const rows = listOf(state, kind);
  const row = rows[index];
  if (row === undefined) return state;
  const next = change(row);
  return next === row ? state : withList(state, kind, rows.map((item, at) => (at === index ? next : item)));
}

/** One more empty env var or header. */
export function addMcpFormRow(state: McpFormUiState, kind: "env" | "header"): McpFormUiState {
  const rows = listOf(state, kind);
  return withList(state, kind, [...rows, { key: freshRowKey(rows), sourceTouched: false, row: { key: "", op: "set", value: { source: "literal", text: "" } } }]);
}

/**
 * One row fewer. In an edit, a row the entry stored is not dropped from
 * the list but marked `remove`, so the payload has the route take the key
 * out (`restoreMcpFormRow()` takes the mark back); the client secret is a
 * list of one, at index 0. A row typed into this form is dropped, as in a
 * create.
 */
export function removeMcpFormRow(state: McpFormUiState, kind: McpValueKind, index: number): McpFormUiState {
  const rows = listOf(state, kind);
  const row = rows[index];
  if (row?.edit !== undefined) {
    if (row.edit.op === "remove") return state;
    return withList(state, kind, rows.map((item, at) => (at === index ? { ...item, edit: { op: "remove", ...(item.edit?.kept ? { kept: item.edit.kept } : {}) } } : item)));
  }
  return withList(state, kind, rows.filter((_, at) => at !== index));
}

/** The value a kept row starts with once the user replaces it, by where the stored value comes from: a keychain row keeps its item until a secret is typed (a rotation), a variable or a command starts empty, anything else as literal text. A stored scheme is carried only where the form may send one, an Authorization header (`formProblems()` refuses it elsewhere; the route keeps the reference's own on a rotation anyway). */
function replacedValue(kept: McpFormKeptSource | undefined, kind: McpValueKind, key: string): McpValueInput {
  switch (kept?.source) {
    case "keychain": {
      const allowed = defaultSchemeFor(kind, key);
      const scheme = allowed === undefined ? undefined : kept.scheme ?? allowed;
      return { source: "keychain", ...(scheme ? { scheme } : {}) };
    }
    case "env": return { source: "env", variable: "" };
    case "command": return { source: "command", command: "" };
    default: return { source: "literal", text: "" };
  }
}

/**
 * The user replaces a kept row's value: the row opens for input, from its
 * stored source's start, and is the form's own from here on (`sourceTouched`:
 * the name leaves the source alone). Any other row is returned as it is.
 */
export function replaceMcpFormRow(state: McpFormUiState, kind: McpValueKind, index: number): McpFormUiState {
  return withRow(state, kind, index, (ui) => (
    ui.edit?.op !== "keep" ? ui : { key: ui.key, sourceTouched: true, replaced: true, row: { ...ui.row, value: replacedValue(ui.edit.kept, kind, ui.row.key) } }
  ));
}

/** An edit's removed row is kept after all: back to `keep`, as loaded. */
export function restoreMcpFormRow(state: McpFormUiState, kind: McpValueKind, index: number): McpFormUiState {
  return withRow(state, kind, index, (ui) => (ui.edit?.op !== "remove" ? ui : { ...ui, edit: { op: "keep", ...(ui.edit.kept ? { kept: ui.edit.kept } : {}) } }));
}

/** A keychain value without its scheme once the row is no Authorization header: a scheme belongs to that header alone. */
function withoutForeignScheme(value: McpValueInput, kind: McpValueKind, name: string): McpValueInput {
  if (value.source !== "keychain" || value.scheme === undefined || defaultSchemeFor(kind, name) !== undefined) return value;
  return { source: "keychain", ...(value.secret !== undefined ? { secret: value.secret } : {}) };
}

/** The row without its `carriedSecret` mark: nothing literal is left to carry (another source was picked, or the user typed over the text). */
function notCarried(ui: McpFormUiRow): McpFormUiRow {
  if (ui.carriedSecret === undefined) return ui;
  const next = { ...ui };
  delete next.carriedSecret;
  return next;
}

/**
 * The row's name; while the user has not chosen a source, the source follows
 * the default for the new name. The keychain's secret, become literal text
 * under a plain name that way, is carried (`carriedSecret`), and a keychain
 * value loses its scheme when the name is no longer an Authorization header's.
 * A stored row of an edit keeps the name it was loaded with (its key is what
 * the entry holds): renaming one is refused, the state returned as it is.
 */
export function renameMcpFormRow(state: McpFormUiState, kind: McpValueKind, index: number, name: string, keychainAvailable: boolean): McpFormUiState {
  return withRow(state, kind, index, (ui) => {
    if (ui.edit !== undefined) return ui;
    if (ui.sourceTouched) return { ...ui, row: { ...ui.row, key: name, value: withoutForeignScheme(ui.row.value, kind, name) } };
    const source = defaultSourceFor(kind, name, keychainAvailable);
    const carried = ui.row.value.source === "keychain" && source === "literal";
    const value = source === ui.row.value.source ? ui.row.value : valueForSource(source, ui.row.value, kind, name);
    return { ...ui, ...(carried ? { carriedSecret: true } : {}), row: { ...ui.row, key: name, value: withoutForeignScheme(value, kind, name) } };
  });
}

/** What was typed into the box of the row's current source. A carried secret stays one while the box holds text (a keystroke on a pasted secret must not turn the box into plain text); emptying the box ends the carrying. */
export function setMcpFormRowValue(state: McpFormUiState, kind: McpValueKind, index: number, value: McpValueInput): McpFormUiState {
  return withRow(state, kind, index, (ui) => (value === ui.row.value ? ui : { ...(value.source === "literal" && value.text === "" ? notCarried(ui) : ui), row: { ...ui.row, value } }));
}

/**
 * The source the user picked; from now on the name leaves it alone. The
 * keychain's secret, shown as literal text now, is carried; any other source
 * leaves nothing literal to carry.
 */
export function setMcpFormRowSource(state: McpFormUiState, kind: McpValueKind, index: number, source: McpValueSource): McpFormUiState {
  return withRow(state, kind, index, (ui) => (source === ui.row.value.source
    ? (ui.sourceTouched ? ui : { ...ui, sourceTouched: true })
    : {
      ...(source === "literal" ? (ui.row.value.source === "keychain" ? { ...ui, carriedSecret: true } : ui) : notCarried(ui)),
      sourceTouched: true,
      row: { ...ui.row, value: valueForSource(source, ui.row.value, kind, ui.row.key) },
    }));
}

/** How a keychain row under an Authorization header sends its secret; undefined for the secret alone (T1). */
export function setMcpFormRowScheme(state: McpFormUiState, kind: McpValueKind, index: number, scheme: KeychainAuthScheme | undefined): McpFormUiState {
  return withRow(state, kind, index, (ui) => {
    const value = ui.row.value;
    if (value.source !== "keychain") return ui;
    const next: McpKeychainInput = { source: "keychain", ...(value.secret !== undefined ? { secret: value.secret } : {}), ...(scheme ? { scheme } : {}) };
    return { ...ui, sourceTouched: true, row: { ...ui.row, value: next } };
  });
}

/**
 * The state with every row whose source the user has not chosen set to the
 * default for its name (the keychain's availability may have arrived since,
 * or a name may have been typed before it did); the same object when nothing
 * changes. A stored row of an edit is left alone until it is replaced: its
 * placeholder is not a value to find a source for.
 */
export function followSourceDefaults(state: McpFormUiState, keychainAvailable: boolean): McpFormUiState {
  const fix = (ui: McpFormUiRow, kind: McpValueKind): McpFormUiRow => {
    if (ui.sourceTouched || ui.edit !== undefined) return ui;
    const source = defaultSourceFor(kind, ui.row.key, keychainAvailable);
    if (source === ui.row.value.source) return ui;
    return { ...ui, row: { ...ui.row, value: valueForSource(source, ui.row.value, kind, ui.row.key) } };
  };
  const env = state.env.map((ui) => fix(ui, "env"));
  const headers = state.headers.map((ui) => fix(ui, "header"));
  const clientSecret = fix(state.clientSecret, "oauth-client-secret");
  const unchanged = env.every((ui, at) => ui === state.env[at]) && headers.every((ui, at) => ui === state.headers[at]) && clientSecret === state.clientSecret;
  return unchanged ? state : { ...state, env, headers, clientSecret };
}

// ---------------------------------------------------------------------------
// The payload

/** Whether the client secret row is as a new form leaves it — untouched and empty — so the payload leaves it out. */
function clientSecretIsPristine(state: McpFormUiState): boolean {
  return !state.clientSecret.sourceTouched && isEmptyValue(state.clientSecret.row.value);
}

/** The row as the payload takes it: an edit's kept or removed row by its `op` alone (no value travels), any other as the `set` it is. */
function payloadRow(ui: McpFormUiRow): McpValueRow {
  if (ui.edit?.op === "keep") return { key: ui.row.key, op: "keep" };
  if (ui.edit?.op === "remove") return { key: ui.row.key, op: "remove" };
  return ui.row;
}

/**
 * The server's form payload: the rows as the route reads them (`op: "set"`,
 * the row's name; an edit's kept or removed row as `keep` / `remove`), the
 * other server type's fields left out (the form keeps them for a switch
 * back), and `authProvider` only for a global server (pi's rule: auth is
 * global-only, and the form hides the field for a project). The OAuth client
 * secret is sent once the user touched it or OAuth has another member; an
 * edit's as its row's `op`.
 *
 * A create sends a scalar only with something in it, the defaults omitted. An
 * edit sends what the user typed, `""` included (the route removes the key)
 * and the defaults too (`enabled: true`, `exposure: "codemode"`, `protocol:
 * "auto"`), and nothing for a box left as stored: absent keeps the key.
 */
export function toFormPayload(state: McpFormUiState): McpServerForm {
  const { form, scope } = state;
  const edit = state.mode === "edit";
  const stdio = form.transport === "stdio";
  const rows = (list: readonly McpFormUiRow[]): McpValueRow[] => list.map(payloadRow);
  /** A text scalar: an edit sends it as typed (`""` removes the key); a create only with something in it. */
  const text = (value: string | undefined): value is string => value !== undefined && (edit || value !== "");
  /** The command or the URL: whitespace alone is nothing to connect to, for a create as for the form's own check. */
  const target = (value: string | undefined): value is string => value !== undefined && (edit || value.trim() !== "");
  const oauth = form.oauth;
  const oauthMembers: McpOAuthForm = edit ? {
    ...(oauth?.clientId !== undefined ? { clientId: oauth.clientId } : {}),
    ...(oauth?.callbackPort !== undefined ? { callbackPort: oauth.callbackPort } : {}),
    ...(oauth?.callbackUrl !== undefined ? { callbackUrl: oauth.callbackUrl } : {}),
    ...(oauth?.scope !== undefined ? { scope: oauth.scope } : {}),
    ...(oauth?.clientName !== undefined ? { clientName: oauth.clientName } : {}),
    ...(oauth?.authServerMetadataUrl !== undefined ? { authServerMetadataUrl: oauth.authServerMetadataUrl } : {}),
    ...(oauth?.clientRegistration !== undefined ? { clientRegistration: oauth.clientRegistration } : {}),
  } : {
    ...(oauth?.clientId ? { clientId: oauth.clientId } : {}),
    ...(oauth?.callbackPort ? { callbackPort: oauth.callbackPort } : {}),
    ...(oauth?.callbackUrl ? { callbackUrl: oauth.callbackUrl } : {}),
    ...(oauth?.scope ? { scope: oauth.scope } : {}),
    ...(oauth?.clientName ? { clientName: oauth.clientName } : {}),
    ...(oauth?.authServerMetadataUrl ? { authServerMetadataUrl: oauth.authServerMetadataUrl } : {}),
    ...(oauth?.clientRegistration && oauth.clientRegistration !== "auto" ? { clientRegistration: oauth.clientRegistration } : {}),
  };
  // An edit's kept or removed client secret goes by its `op`; otherwise the row is sent once touched or with another OAuth member.
  const secretOp = state.clientSecret.edit?.op;
  const clientSecret: McpClientSecretOp | undefined = secretOp === "keep" ? { op: "keep" }
    : secretOp === "remove" ? { op: "remove" }
    : clientSecretIsPristine(state) ? undefined
    : { op: "set", value: state.clientSecret.row.value };
  const oauthPayload = Object.keys(oauthMembers).length > 0 || clientSecret !== undefined ? { ...oauthMembers, ...(clientSecret !== undefined ? { clientSecret } : {}) } : undefined;
  // One argument per line of the box; an empty line is none.
  const args = (form.args ?? []).filter((arg) => arg !== "");
  return {
    name: form.name,
    transport: form.transport,
    ...(stdio ? {
      ...(target(form.command) ? { command: form.command } : {}),
      ...(edit ? (form.args !== undefined ? { args } : {}) : args.length > 0 ? { args } : {}),
      ...(text(form.cwd) ? { cwd: form.cwd } : {}),
      ...(state.env.length > 0 ? { env: rows(state.env) } : {}),
    } : {
      ...(target(form.url) ? { url: form.url } : {}),
      ...(state.headers.length > 0 ? { headers: rows(state.headers) } : {}),
      ...(scope === "global" && text(form.authProvider) ? { authProvider: form.authProvider } : {}),
      ...(oauthPayload ? { oauth: oauthPayload } : {}),
    }),
    ...(text(form.description) ? { description: form.description } : {}),
    ...(text(form.timeout) ? { timeout: form.timeout } : {}),
    ...(form.protocol !== undefined && (edit || (form.protocol !== "" && form.protocol !== "auto")) ? { protocol: form.protocol } : {}),
    ...(form.enabled !== undefined && (edit || form.enabled === false) ? { enabled: form.enabled } : {}),
    ...(form.exposure !== undefined && (edit || form.exposure !== "codemode") ? { exposure: form.exposure } : {}),
  };
}

/** The stored entry an edit is applied to, as the request names it. */
export interface McpEditTarget {
  scope: McpScope;
  name: string;
  configKey: string;
}

/** The body of `POST /api/mcp { action: "save" }`: a create, which may trust a fresh folder in the same step, or an edit of the entry the page loaded, which never does. */
export interface McpSaveRequest {
  action: "save";
  scope: McpScope;
  form: McpServerForm;
  trustFolder?: true;
  edit?: McpEditTarget;
}

/**
 * The body of `POST /api/mcp { action: "save" }` for the state; `trustFolder`
 * for a fresh folder the save trusts in the same step. An edit is addressed
 * to the entry it was opened on (`edit`, under its own scope) and carries no
 * `trustFolder`: the route refuses the two together.
 */
export function toSaveRequest(state: McpFormUiState, trustFolder: boolean): McpSaveRequest {
  const form = toFormPayload(state);
  const editing = state.mode === "edit" ? state.editing : undefined;
  if (editing) return { action: "save", scope: editing.scope, form, edit: { scope: editing.scope, name: editing.name, configKey: editing.configKey } };
  return { action: "save", scope: state.scope, form, ...(trustFolder ? { trustFolder: true as const } : {}) };
}

// ---------------------------------------------------------------------------
// Where it may go, and why Add waits

export interface McpFormTarget {
  scope: McpScope;
  /** The file the chosen scope writes; null for a project scope without a project. */
  path: string | null;
  /** The Project option is unavailable (it stays selectable while it is the chosen scope, so the form can say why under it). */
  projectDisabled: boolean;
  /** Why the Project option is unavailable (`mcp.add.projectBlocked.*`, or a breadth key); null when it is available. */
  disabledReasonKey: MessageKey | null;
  /** The same in a sentence, with its paths filled in; null when Project is available. */
  disabledReason: string | null;
  /** A project that needs a trust decision first, which the trust dialog can give. */
  trustable: boolean;
  /** A fresh folder: Add trusts it in the same step. */
  trustFolder: boolean;
  /** The folder `trustFolder` trusts, as the explanation names it. */
  trustExplainPath: string | null;
}

/** A file whose problem keeps the writer from changing it, as the paste pane's block says it. */
function fileBlock(scope: McpScope, data: Pick<McpResponse, "files">): Extract<McpAddProjectBlock, { kind: "file-problem" }> | undefined {
  const file = data.files.find((item) => item.scope === scope);
  const problem = file?.problems.find(isBlockingFileProblem);
  return file && problem ? { kind: "file-problem", path: file.path, reason: problem.reason } : undefined;
}

function projectBlockKey(block: McpAddProjectBlock): MessageKey {
  switch (block.kind) {
    case "trust-too-broad": return MCP_ADD_BREADTH_KEYS[block.breadth.kind];
    case "file-problem": return "mcp.add.projectBlocked.file-problem";
    case "secret": return block.fixed ? "mcp.add.projectBlocked.secretFixed" : "mcp.add.projectBlocked.secret";
    default: return MCP_ADD_PROJECT_BLOCK_KEYS[block.kind];
  }
}

/**
 * Where the form saves, from `data` and `cwd` the way the paste pane's
 * `mcpAddProjectMode` does: a decision (exact or inherited) trusts the
 * folder, a fresh one is trusted and written in one step, and anything else
 * blocks with the reason shown under the scope switch. A project file that
 * cannot be written makes the Project option unavailable too, as in the
 * paste pane.
 */
export function mcpFormTarget(data: McpResponse, cwd: string | null, scope: McpScope, t: Translate): McpFormTarget {
  const mode = mcpAddProjectMode(data, cwd);
  const block: McpAddProjectBlock | undefined = mode.kind === "blocked" ? mode.block : undefined;
  const optionBlock = block ?? fileBlock("project", data);
  const file = data.files.find((item) => item.scope === scope);
  const path = file?.path ?? (scope === "global" ? "mcp.json" : cwd ? `${cwd.replace(/[\\/]+$/, "")}/.pi/mcp.json` : null);
  const trustFolder = scope === "project" && mode.kind === "trust-and-write";
  return {
    scope,
    path,
    projectDisabled: optionBlock !== undefined && scope !== "project",
    disabledReasonKey: optionBlock ? projectBlockKey(optionBlock) : null,
    disabledReason: optionBlock ? mcpAddProjectBlockText(optionBlock, t, displayMcpPath) : null,
    trustable: block?.kind === "project-untrusted" && block.trustable,
    trustFolder,
    trustExplainPath: trustFolder && mode.kind === "trust-and-write" ? mode.folder : null,
  };
}

export type McpFormSubmitBlock =
  | { kind: "mcp-off" }
  | { kind: "name" }
  | { kind: "name-taken"; name: string; suggestedName: string; path?: string }
  | { kind: "transport"; transport: "stdio" | "http" }
  /** The rows (`env.API_KEY`, `headers.Authorization`, `oauth.clientSecret`) whose source is the keychain. */
  | { kind: "keychain"; fields?: string[] }
  /** An edit's payload still holds the listing's `"•••"` in a scalar (the command, an argument, the working directory or the URL): saved as shown, it replaces the whole value. The fields, by their names. */
  | { kind: "masked-value"; fields: string[] }
  | { kind: "store-loading" }
  /** The local `formProblems()`: how many fields are highlighted. */
  | { kind: "fields"; count: number }
  | { kind: "scope"; block?: McpAddProjectBlock }
  | { kind: "file"; path?: string; reason?: McpConfigFileProblemReason };

export type McpFormStores = { stores: { keychain: { available: boolean; reason?: "not-macos" | "tool-missing" } } };

/** Whether the login keychain can be written; false while the stores are still loading (`null`). */
export function keychainAvailable(stores: McpFormStores | null): boolean {
  return stores?.stores.keychain.available === true;
}

/** The server type's keychain rows, by path label; the client secret counts once it is more than a new form's. */
function keychainFields(state: McpFormUiState): string[] {
  const stdio = state.form.transport === "stdio";
  const kind: McpValueKind = stdio ? "env" : "header";
  const fields = (stdio ? state.env : state.headers)
    .filter((ui) => ui.row.value.source === "keychain")
    .map((ui) => configFieldPath({ kind, name: ui.row.key }));
  if (!stdio && !clientSecretIsPristine(state) && state.clientSecret.row.value.source === "keychain") fields.push("oauth.clientSecret");
  return fields;
}

function namesIn(data: Pick<McpResponse, "servers">, scope: McpScope): string[] {
  return data.servers.filter((server) => server.scope === scope).map((server) => server.name);
}

/**
 * The entry as the save would write its literal rows (env and header values
 * as text, the client secret), for `literalSecretFields()`: the route's own
 * rule for a credential written into a project file, read the same way here.
 */
function literalEntry(state: McpFormUiState): Record<string, unknown> {
  const { form } = state;
  const literals = (uis: readonly McpFormUiRow[]) => Object.fromEntries(
    uis.flatMap((ui) => (ui.row.value.source === "literal" ? [[ui.row.key, ui.row.value.text] as const] : [])),
  );
  const clientSecret = state.clientSecret.row.value;
  return form.transport === "stdio"
    ? { command: form.command, args: form.args, env: literals(state.env) }
    : { url: form.url, headers: literals(state.headers), ...(clientSecret.source === "literal" && clientSecret.text ? { oauth: { clientSecret: clientSecret.text } } : {}) };
}

/** The scalar fields of an edit's payload that still hold the listing's mask (`SECRET_MASK`) in what the server type sends: saved as shown, each would replace the whole value with the mask. */
function maskedValueFields(payload: McpServerForm): string[] {
  const holds = (value: string | undefined): boolean => value !== undefined && value.includes(SECRET_MASK);
  const fields: string[] = [];
  if (payload.transport === "stdio") {
    if (holds(payload.command)) fields.push("command");
    if (payload.args?.some(holds)) fields.push("args");
    if (holds(payload.cwd)) fields.push("cwd");
  } else if (holds(payload.url)) {
    fields.push("url");
  }
  return fields;
}

/** A literal secret in a project save, as the paste pane's block says it (the route's `secret-global-only`): the fields by their labels, and whether one sits where pi reads no variable. */
function literalSecretBlock(state: McpFormUiState): Extract<McpAddProjectBlock, { kind: "secret" }> | undefined {
  const label = (field: LiteralSecretField): string => field.kind === "env" || field.kind === "header"
    ? `${field.kind === "env" ? "env" : "headers"}.${field.name}`
    : field.kind === "oauth-client-secret" ? "oauth.clientSecret" : field.kind;
  const fields = literalSecretFields(literalEntry(state)).map(label);
  if (fields.length === 0) return undefined;
  return { kind: "secret", fields, fixed: !fields.every(mcpSecretPathTakesVariable) };
}

/**
 * Why the form waits, in the paste pane's order: MCP off, the name, a name
 * the file has already (an edit's own excepted: the route checks a rename
 * against every other entry), the command or the URL (an edit's stored one
 * stands in until the user types over it), a keychain row while the store is
 * still loading or unavailable, the local `formProblems()` (by the edit's
 * rules in an edit), then a value of an edit that still holds the listing's
 * mask (it would be saved as the mask), the project block (the folder's trust
 * first, then a literal secret, as the paste pane ranks them) and a file that
 * cannot be written. The route checks all of it again.
 */
export function mcpFormSubmitBlock(
  state: McpFormUiState,
  context: { data: McpResponse; cwd: string | null; stores: McpFormStores | null },
): McpFormSubmitBlock | undefined {
  const { data, cwd, stores } = context;
  const { form, scope } = state;
  const formMode = state.mode ?? "create";
  const editing = formMode === "edit" ? state.editing : undefined;
  if (mcpWritesOff(data.mcp)) return { kind: "mcp-off" };
  if (!isValidServerName(form.name)) return { kind: "name" };
  const taken = namesIn(data, scope).filter((name) => name !== editing?.name);
  if (taken.includes(form.name)) {
    const file = data.files.find((item) => item.scope === scope);
    return { kind: "name-taken", name: form.name, suggestedName: suggestFreeName(form.name, taken), ...(file ? { path: file.path } : {}) };
  }
  // The command or the URL, typed or not: absent, emptied or whitespace alike, since an emptied box is nothing to connect to (and is not a highlighted field).
  const typed = form.transport === "stdio" ? form.command : form.url;
  const target = typed ?? (editing ? (form.transport === "stdio" ? state.stored?.command : state.stored?.url) : undefined);
  if (target === undefined || target.trim() === "") return { kind: "transport", transport: form.transport };
  const keychain = keychainFields(state);
  if (keychain.length > 0 && stores === null) return { kind: "store-loading" };
  if (keychain.length > 0 && !keychainAvailable(stores)) return { kind: "keychain", fields: keychain };
  const payload = toFormPayload(state);
  const problems = formProblems(payload, { mode: formMode, scope });
  if (problems.length > 0) return { kind: "fields", count: problems.length };
  // A create's `"•••"` is what the user typed; only an edit's payload can carry the listing's mask, from a box shown as stored.
  if (editing) {
    const maskedValues = maskedValueFields(payload);
    if (maskedValues.length > 0) return { kind: "masked-value", fields: maskedValues };
  }
  const mode = mcpAddProjectMode(data, cwd);
  if (scope === "project" && mode.kind === "blocked") return { kind: "scope", block: mode.block };
  // A literal secret keeps the save global, as the route would refuse it; said here with the way out, before the request.
  const secret = scope === "project" ? literalSecretBlock(state) : undefined;
  if (secret) return { kind: "scope", block: secret };
  const file = fileBlock(scope, data);
  if (file) return { kind: "file", path: file.path, reason: file.reason };
  return undefined;
}

/** The message key of the line Add points at: the add pane's words where it has them, the form's own elsewhere. */
export function submitBlockKey(block: McpFormSubmitBlock, _t: Translate): MessageKey {
  void _t; // The signature mirrors submitBlockText()'s; every key below is filled in by the caller.
  switch (block.kind) {
    case "mcp-off": return "mcp.reason.mcp-off";
    case "name": return "mcpForm.blocked.name";
    case "name-taken": return "mcp.add.nameTaken";
    case "transport": return block.transport === "stdio" ? "mcpForm.blocked.command" : "mcpForm.blocked.url";
    case "keychain": return "mcpForm.blocked.keychain";
    case "masked-value": return "mcpForm.blocked.maskedValue";
    case "store-loading": return "mcpForm.blocked.storeLoading";
    case "fields": return block.count === 1 ? "mcpForm.blocked.fieldsOne" : "mcpForm.blocked.fields";
    case "scope": return block.block ? projectBlockKey(block.block) : "mcp.add.projectBlocked.project-untrusted";
    case "file": return "mcp.add.projectBlocked.file-problem";
  }
}

/** Why Add waits, as the sentence under its button (`submitBlockKey()`'s key with its fields filled in). */
export function submitBlockText(block: McpFormSubmitBlock, t: Translate): string {
  switch (block.kind) {
    case "name-taken":
      return t("mcp.add.nameTaken", { name: revealHiddenCharacters(block.name), path: block.path ? displayMcpPath(block.path) : "mcp.json" });
    case "keychain":
      return t("mcpForm.blocked.keychain", { fields: (block.fields ?? []).join(", ") });
    case "masked-value":
      return t("mcpForm.blocked.maskedValue", { fields: block.fields.join(", ") });
    case "fields":
      return block.count === 1 ? t("mcpForm.blocked.fieldsOne") : t("mcpForm.blocked.fields", { count: block.count });
    case "scope":
      return block.block ? mcpAddProjectBlockText(block.block, t, displayMcpPath) : t("mcp.add.projectBlocked.project-untrusted");
    case "file":
      return t("mcp.add.projectBlocked.file-problem", { path: displayMcpPath(block.path ?? "mcp.json"), reason: block.reason ? t(`mcp.fileProblem.${block.reason}`) : "" });
    default:
      return t(submitBlockKey(block, t));
  }
}

// ---------------------------------------------------------------------------
// The preview

export interface McpFormPreviewRow {
  label: string;
  value: string;
  mono?: boolean;
  tone?: "warning" | "dim";
}

/** The reference a keychain row will store: the account now, the service with a placeholder for the suffix the save picks. */
function previewReference(kind: McpValueKind, key: string, value: McpKeychainInput, serverName: string): string | undefined {
  const account = keychainAccountName(key ? { kind, name: key } : { kind });
  if (account === undefined || !isValidServerName(serverName)) return undefined;
  const scheme = kind === "header" ? value.scheme : undefined;
  return buildKeychainReference({ service: `${KEYCHAIN_SERVICE_PREFIX}${serverName}.xxxxxx`, account, ...(scheme ? { scheme } : {}) });
}

/** One env var, header or the client secret: its name with its source, and for a keychain row the reference that will be stored. */
function valueRows(kind: McpValueKind, key: string, value: McpValueInput, serverName: string, t: Translate, carried?: boolean): McpFormPreviewRow[] {
  const label = configFieldPath(key ? { kind, name: key } : { kind });
  switch (value.source) {
    case "literal": return [{ label, value: valueIsSecret(kind, key, value, carried) ? SECRET_MASK : value.text }];
    case "env": return [{ label, value: `\${${value.variable}}`, mono: true }];
    case "command": return [{ label, value: `!${value.command}`, mono: true }];
    case "keychain": {
      const reference = previewReference(kind, key, value, serverName);
      return [
        { label, value: t("mcpForm.source.keychain") },
        ...(reference ? [{ label: `${t("mcpForm.preview.reference")} · ${label}`, value: reference, mono: true }] : []),
      ];
    }
  }
}

/**
 * What the save will write, as the paste pane's preview shows a paste (ADR
 * 0006: only what was typed into a password box is hidden, by `SECRET_MASK`;
 * nothing is masked by its shape): the command and arguments or the URL as
 * written (a hidden character in either shown escaped), every env var, header
 * and the client secret with its source, the reference a keychain row stores
 * (the service with a placeholder suffix; no secret), and, for a project
 * target, what a keychain reference or a literal secret means there.
 */
export function mcpFormPreviewRows(state: McpFormUiState, t: Translate): McpFormPreviewRow[] {
  const { form, scope } = state;
  const stdio = form.transport === "stdio";
  const rows: McpFormPreviewRow[] = [{ label: t("mcp.detail.transport"), value: t(stdio ? "mcp.transport.stdio" : "mcp.transport.http") }];
  if (stdio) {
    if (form.command) rows.push({ label: t("mcp.detail.command"), value: revealHiddenCharacters(formatMcpCommandLine(form.command, (form.args ?? []).filter((arg) => arg !== ""))), mono: true });
    if (form.cwd) rows.push({ label: t("mcp.detail.cwd"), value: revealHiddenCharacters(form.cwd), mono: true });
  } else if (form.url) {
    rows.push({ label: t("mcp.detail.url"), value: revealHiddenCharacters(form.url), mono: true });
  }
  const kind: McpValueKind = stdio ? "env" : "header";
  for (const ui of stdio ? state.env : state.headers) rows.push(...valueRows(kind, ui.row.key, ui.row.value, form.name, t, ui.carriedSecret));
  if (!stdio && !clientSecretIsPristine(state)) rows.push(...valueRows("oauth-client-secret", "", state.clientSecret.row.value, form.name, t, state.clientSecret.carriedSecret));
  if (!stdio && scope === "global" && form.authProvider) rows.push({ label: t("mcpForm.authProvider"), value: form.authProvider });

  if (scope === "project") {
    if (literalSecretFields(literalEntry(state)).length > 0) rows.push({ label: t("config.saveTo"), value: t("mcpForm.preview.projectLiteral"), tone: "warning" });
    if (keychainFields(state).length > 0) rows.push({ label: t("config.saveTo"), value: t("mcpForm.preview.projectKeychain"), tone: "dim" });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Refusals in words

export type McpFormProblemText = { field: string; text: string };

/** A detail of a field problem in the form's own words, by the server's phrase; one the form has no phrase for is shown as the server wrote it. */
const DETAIL_KEYS: Readonly<Record<string, MessageKey>> = {
  empty: "mcpForm.detail.empty",
  "too-long": "mcpForm.detail.too-long",
  "not-printable-ascii": "mcpForm.detail.not-printable-ascii",
  "edge-whitespace": "mcpForm.detail.edge-whitespace",
  duplicate: "mcpForm.detail.duplicate",
  "not a variable name": "mcpForm.detail.notVariableName",
  "not a header name": "mcpForm.detail.notHeaderName",
  "a new entry needs its secret": "mcpForm.detail.needsSecret",
  "a stdio server has no headers": "mcpForm.detail.transport",
  "an HTTP server has no env": "mcpForm.detail.transport",
  "a stdio server has no oauth": "mcpForm.detail.transport",
  "an HTTP server has no args": "mcpForm.detail.transport",
  "an HTTP server has no cwd": "mcpForm.detail.transport",
};

function detailKeyOf(field: string, detail: string): MessageKey | undefined {
  if (field.endsWith(".key") && detail === "empty") return "mcpForm.detail.emptyName";
  return DETAIL_KEYS[detail];
}

function fieldProblemText(field: string, problem: McpFormProblem, detail: string | undefined, t: Translate): string {
  switch (problem) {
    case "name-invalid": return t("mcp.reason.name-invalid");
    case "keychain-unavailable": return t("mcpForm.problem.keychain-unavailable");
    case "form-invalid": return t("mcpForm.reason.form-invalid", { fields: field });
    case "transport-invalid": return t(field === "command" ? "mcpForm.blocked.command" : "mcpForm.blocked.url");
    case "row-invalid":
    case "value-invalid":
    case "scalar-invalid": {
      if (detail === undefined) return t("mcpForm.problem.invalid");
      const detailKey = detailKeyOf(field, detail);
      return t(`mcpForm.problem.${problem}`, { detail: detailKey ? t(detailKey) : detail });
    }
  }
}

/** The route's field problems (or the local `formProblems()`) in words, by field path. */
export function mcpFormFieldProblems(fields: readonly McpFormFieldProblem[], t: Translate): McpFormProblemText[] {
  return fields.map(({ field, problem, detail }) => ({ field, text: fieldProblemText(field, problem, detail, t) }));
}

/** Whether a failure's `fields` are the route's field problems, not the paths `secret-global-only` names. */
export function isMcpFormFieldProblems(fields: McpSaveFailureBody["fields"]): fields is McpFormFieldProblem[] {
  return Array.isArray(fields) && fields.every((field) => (
    typeof field === "object" && field !== null && typeof (field as McpFormFieldProblem).field === "string" && typeof (field as McpFormFieldProblem).problem === "string"
  ));
}

/** The fork's own refusal codes: none of them has an upstream `mcp.reason.*` key. */
const FORK_REASONS: ReadonlySet<string> = new Set([
  "form-invalid", "secret-invalid", "secret-store-unavailable", "secret-store-conflict", "entry-changed",
  "secret-not-managed", "secret-in-use", "secret-missing",
]);

/** `mcp.reason.<code>` for an upstream reason the panel has words for; undefined for a fork code and for `internal`, which has none. */
function upstreamReasonKey(reason: McpSaveFailureBody["reason"]): MessageKey | undefined {
  if (FORK_REASONS.has(reason)) return undefined;
  const upstream = reason as McpRefusalReason;
  return upstream === "internal" ? undefined : `mcp.reason.${upstream}`;
}

/** The key a refusal is worded by: the form's own reasons under `mcpForm.reason.*`, the rest as `mcpFormFailureText()` words them. */
export function mcpFormRefusalKey(reason: McpSaveFailureBody["reason"]): MessageKey {
  switch (reason) {
    case "form-invalid":
    case "secret-invalid":
    case "secret-store-unavailable":
    case "secret-store-conflict":
    case "entry-changed":
      return `mcpForm.reason.${reason}`;
    case "name-taken": return "mcp.add.nameTaken";
    case "server-invalid": return "mcp.add.refused.server-invalid";
    case "web-password": return "mcp.add.blocked.web-password";
    case "secret-global-only": return "mcp.add.projectBlocked.secret";
    case "trust-too-broad": return "mcp.reason.trust-too-broad";
    case "internal":
    case "secret-not-managed":
    case "secret-in-use":
    case "secret-missing":
      return "mcpForm.reason.internal";
    default: return upstreamReasonKey(reason) ?? "mcpForm.reason.internal";
  }
}

/**
 * A refused save in words: the form's own reasons in its own keys, the rest
 * through the add pane's words (a taken name with its file and a free one, a
 * folder whose trust would reach too far, a literal secret in a project, pi's
 * validator's words), then `mcp.reason.<code>`; the server's own message for
 * an internal error (mirrors `failureText` in `McpAddServer.tsx`).
 */
export function mcpFormFailureText(failure: McpFormFailure, t: Translate): string {
  // The wait ended before the route answered; the save may still land, as the sentence says.
  if ("timedOut" in failure) return t("mcp.actionTimedOut");
  const { reason, error } = failure;
  const fieldProblems = isMcpFormFieldProblems(failure.fields) ? mcpFormFieldProblems(failure.fields, t) : [];
  switch (reason) {
    case "form-invalid":
      return t("mcpForm.reason.form-invalid", { fields: fieldProblems.map((problem) => problem.field).join(", ") || error });
    case "secret-invalid":
      return t("mcpForm.reason.secret-invalid", { detail: fieldProblems.map((problem) => problem.text).join("; ") || error });
    case "secret-store-unavailable":
      return t("mcpForm.reason.secret-store-unavailable", { error });
    case "secret-store-conflict":
      return t("mcpForm.reason.secret-store-conflict");
    case "entry-changed":
      return t("mcpForm.reason.entry-changed");
    case "internal":
      return t("mcpForm.reason.internal", { error: revealHiddenCharacters(error) });
    case "name-taken":
      return failure.name
        ? t("mcp.add.nameTaken", { name: revealHiddenCharacters(failure.name), path: failure.path ? displayMcpPath(failure.path) : "mcp.json" })
        : t("mcp.reason.name-taken");
    case "trust-too-broad":
      return failure.breadth ? t(MCP_ADD_BREADTH_KEYS[failure.breadth.kind], { path: displayMcpPath(failure.breadth.path) }) : t("mcp.reason.trust-too-broad");
    case "secret-global-only": {
      const fields = Array.isArray(failure.fields) ? failure.fields.filter((field): field is string => typeof field === "string") : [];
      if (fields.length === 0) return t("mcp.reason.secret-global-only");
      const fixed = !fields.every(mcpSecretPathTakesVariable);
      return t(fixed ? "mcp.add.projectBlocked.secretFixed" : "mcp.add.projectBlocked.secret", { fields: fields.join(", ") });
    }
    case "server-invalid":
      return t("mcp.add.refused.server-invalid", { error: revealHiddenCharacters(error) });
    case "web-password":
      return t("mcp.add.blocked.web-password");
    default: {
      const key = upstreamReasonKey(reason);
      return key ? t(key) : revealHiddenCharacters(error);
    }
  }
}

// ---------------------------------------------------------------------------
// After the save

/** Why a save did not land as far as the page knows: the route's refusal, or that it did not answer within the wait (the save may still complete on the server). */
export type McpFormFailure = McpSaveFailureBody | { timedOut: true };

/** What the pane does with a save's answer, whichever way it went. */
export interface McpFormOutcomeActions {
  /** A save that worked: the overview after it, for the panel (`onSaved`). */
  saved?: McpSaveSuccessBody;
  /** The save did not land as far as the page knows — refused, or no answer within the wait — so the panel reloads the listing (`onFailed`), as after any refused change: a save that lands late then shows in it. */
  failed: boolean;
  /** The folder's trust as the answer has it, for the page (`onTrustChanged`): after a project write, or after a trusting step whose trust could not be taken back. */
  trust?: ProjectTrustStatus;
}

/**
 * The pane's three moves for a save's answer: a success hands the overview
 * to the panel; a refusal or a timeout keeps the form and its notice, and
 * has the panel reload the listing; the folder's trust, when the answer
 * carries one, reaches the page either way.
 */
export function formOutcomeActions(outcome: McpSaveOutcome): McpFormOutcomeActions {
  if (outcome.ok) return { failed: false, saved: outcome.data, ...(outcome.data.trust ? { trust: outcome.data.trust } : {}) };
  return { failed: true, ...(outcome.failure.trust ? { trust: outcome.failure.trust } : {}) };
}

export interface McpFormSavedPlan {
 /** The row to select: `mcpServerKey(saved)`. */
 key: string;
 /** The Added notice, built as the paste pane's Add builds it (`submitAdd` in `McpConfig.tsx`). */
 added: McpAddedNotice;
 /** The saved server as the overview lists it, to Test once; undefined when `mcpTestBlock()` says the route would refuse. */
 test: McpServerInfo | undefined;
 /** The folder's trust after a project write, for the page. */
 trust: ProjectTrustStatus | undefined;
}

/** What the panel does after a form save succeeded, as its Add does: select the saved server's row, show the Added notice (naming the folder the save trusted in the same step), hand the page the folder's trust, and Test the server once unless `mcpTestBlock()` says the route would refuse. */
export function mcpFormSavedPlan(body: McpSaveSuccessBody, cwd: string | null): McpFormSavedPlan {
 const { saved, trust } = body;
 const key = mcpServerKey(saved);
 const listed = body.servers.find((item) => mcpServerKey(item) === key);
 return {
  key,
  added: { scope: saved.scope, name: saved.name, path: saved.path, key, ...(body.trustedFolder && cwd ? { trustedFolder: cwd } : {}) },
  test: listed && !mcpTestBlock(listed, body) ? listed : undefined,
  trust,
 };
}

// ---------------------------------------------------------------------------
// An edit of a stored server

/** Whether renaming the server, as the form has it now, signs it out of OAuth: its credentials are kept under its name. Only an edit of a server that is signed in, or holds OAuth state, warns. */
export function mcpFormRenameWarning(state: McpFormUiState): boolean {
  const editing = state.editing;
  return state.mode === "edit" && editing !== undefined && state.form.name !== editing.name && (editing.signedIn || editing.oauthStateStored);
}

/** What a connection uses, as the listing shows it: the scalars, the names, and every value's source and item. The command line keeps the file's order; the lists have none. */
function connectsOf(server: McpServerInfo): string {
  const sources = (server.secretSources ?? [])
    .map(({ kind, name, source, service, account, scheme }) => JSON.stringify([kind, name ?? null, source, service ?? null, account ?? null, scheme ?? null]))
    .sort();
  const sorted = (names: string[] | undefined): string[] => [...(names ?? [])].sort();
  return JSON.stringify([
    server.url ?? null, server.command ?? null, server.args ?? null, server.cwd ?? null,
    sorted(server.envNames), sorted(server.headerNames), server.authProvider ?? null, server.usesOAuth, sorted(server.oauthNames), sources,
  ]);
}

/**
 * Whether the edit re-connects the server — what a connection uses changed:
 * the URL, the command line or working directory, an env var, header or
 * OAuth member, the auth provider, or where any value comes from (the item a
 * keychain row reads included). A change to the description, the switches,
 * the exposure or the name alone does not: a session already connected goes
 * on as it was.
 */
export function mcpFormEditConnectsChanged(before: McpServerInfo, after: McpServerInfo): boolean {
  return connectsOf(before) !== connectsOf(after);
}

/** The scalars a connection uses, as the payload sends them: a change to any one re-connects. */
const CONNECTING_SCALARS = ["command", "args", "cwd", "url", "authProvider", "timeout", "protocol"] as const;

/**
 * Whether an edit's save request carries a change a connection uses, read
 * from the payload alone (what the user typed or replaced, never what the
 * listing says of the result): any env or header row set (a replaced value,
 * a rotation included — the same source with another value is a change the
 * listing cannot tell), the client secret set, any OAuth member present, or
 * one of the connecting scalars present (typed over, even to the same text).
 * The server's name, its description, `enabled` and `exposure` do not count:
 * every edit sends them, and no connection reads them as a change. Neither
 * does a `keep` or `remove` row: only a `set` carries a value.
 */
export function mcpFormEditValuesChanged(form: McpServerForm): boolean {
  const rows = [...(form.env ?? []), ...(form.headers ?? [])];
  const setsValue = (row: McpValueRow): boolean => row.op === "set";
  if (rows.some(setsValue)) return true;
  // A kept client secret is the entry as it stands; a removed or set one is a change a connection reads.
  if (form.oauth?.clientSecret !== undefined && form.oauth.clientSecret.op !== "keep") return true;
  if (form.oauth !== undefined && Object.keys(form.oauth).some((key) => key !== "clientSecret")) return true;
  return CONNECTING_SCALARS.some((key) => form[key] !== undefined);
}

/**
 * The keychain items the server read before and nothing reads after (an
 * edit that replaced or removed the row, a removal, or a rename: the
 * reference does not follow a name) — what the page may offer to forget.
 * Only Pi Web's own items (`pi-web.mcp.*`), each once.
 */
export function mcpFormOrphanedSecrets(before: McpServerInfo | undefined, after: McpServerInfo | undefined): Array<{ service: string; account: string }> {
  const items = (server: McpServerInfo | undefined): string[] => (server?.secretSources ?? [])
    .flatMap((item) => (item.source === "keychain" && item.service !== undefined && item.account !== undefined ? [JSON.stringify([item.service, item.account])] : []));
  const read = new Set(items(after));
  const orphans: Array<{ service: string; account: string }> = [];
  for (const item of new Set(items(before))) {
    if (read.has(item)) continue;
    const [service, account] = JSON.parse(item) as [string, string];
    orphans.push({ service, account });
  }
  return orphans;
}

/** What the panel does after an edit's save succeeded (plan §6.3), as `mcpFormSavedPlan()` says what it does after an Add: the saved server's row, under its new name; a Test when the edit may have changed what a connection uses; the edit's own undo while the route holds the entry it replaced; and the keychain items the entry read before and nothing reads now. */
export interface McpFormEditedPlan {
 /** The row to select: the saved server's, under its new name. */
 key: string;
 /** The saved server as the overview lists it, to Test once; undefined when nothing a connection uses changed — not in the request (`valuesChanged`), not in the listing (`mcpFormEditConnectsChanged()`), no keychain item written — or `mcpTestBlock()` says the route would refuse. */
 test: McpServerInfo | undefined;
 /** The edit's undo, while the route holds the entry it replaced. */
 undo: McpEditUndoInfo | undefined;
 /** The keychain items the entry read before and nothing reads after: what the page may offer to forget. */
 orphans: McpSecretIdentity[];
}

/**
 * What the panel does after an edit's save succeeded, over `mcpFormSavedPlan()`:
 * the row under its new name; one Test when the edit may have changed what a
 * connection uses — the request set a value a connection reads
 * (`valuesChanged`, `mcpFormEditValuesChanged()` of its form: a rotation or a
 * same-source replacement, which the listing cannot tell from no change), the
 * listing shows a connection field changed (`mcpFormEditConnectsChanged()`),
 * or the route wrote a keychain item (`storedSecrets`) — and `mcpTestBlock()`
 * does not refuse the Test; the edit's own undo while the route holds the
 * entry it replaced; and the items nothing reads now.
 */
export function formEditedPlan(body: McpSaveSuccessBody, previous: McpServerInfo, cwd: string | null, input: { valuesChanged: boolean }): McpFormEditedPlan {
 const saved = mcpFormSavedPlan(body, cwd);
 const listed = body.servers.find((item) => mcpServerKey(item) === saved.key);
 const { undo } = body;
 const test = saved.test;
 const reconnected = test !== undefined && (input.valuesChanged || mcpFormEditConnectsChanged(previous, test) || (body.storedSecrets?.length ?? 0) > 0);
 return {
  key: saved.key,
  test: reconnected ? test : undefined,
  undo: undo?.kind === "edit" ? { token: undo.token, name: undo.name, path: undo.path, expiresInMs: undo.expiresInMs } : undefined,
  orphans: mcpFormOrphanedSecrets(previous, listed),
 };
}

/**
 * Why a stored server cannot be opened in the form, in the panel's order:
 * the scope's writes are off (or its folder untrusted), pi refuses the
 * entry, it is a project override (the global entry's to change), it is not
 * an object, or the validator did not check it; undefined when it can be.
 */
export type McpFormEditBlock = "write-block" | "invalid" | "override" | "not-object" | "unchecked";

export function mcpFormEditBlock(server: McpServerInfo, block: McpWriteBlock | undefined): McpFormEditBlock | undefined {
  if (block !== undefined) return "write-block";
  if (server.invalidError !== undefined) return "invalid";
  if (server.override) return "override";
  if (server.notAnObject) return "not-object";
  if (server.validated === false) return "unchecked";
  return undefined;
}

/**
 * Whether a refused or unanswered edit ends the editing: the entry changed
 * under the form (`entry-changed`: what it shows is no longer what is
 * stored, and the user edits again from the listing), or no answer came in
 * time (the save may still land, and the listing must be read again).
 * Any other refusal keeps the form and its notice, as a create's does.
 */
export function mcpFormFailureClosesEditor(failure: McpFormFailure): boolean {
  if ("timedOut" in failure) return failure.timedOut === true;
  return failure.reason === "entry-changed";
}
