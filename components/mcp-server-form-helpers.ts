import type { McpConfigFileProblemReason, McpRefusalReason, McpScope, McpResponse, McpServerInfo, ProjectTrustStatus } from "@/lib/api-types";
import type { MessageKey, Translate } from "@/lib/i18n/types";
import {
  formProblems,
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
import { isBlockingFileProblem, mcpServerKey, mcpTestBlock, mcpWritesOff } from "./mcp-config-helpers";
// The Added notice's shape is the panel's own type (`McpConfig.tsx`); type-only, so this module stays free of the component at run time.
import type { McpAddedNotice } from "./McpConfig";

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

export type McpFormScope = McpScope;

/** One env var or header as the form keeps it: a stable id, whether the user chose the source, and the row the payload takes. */
export interface McpFormUiRow {
  /** The row's id in the UI, unique within its list (not its name, which is typed over); the client secret's is "". */
  key: string;
  /** The user picked the source in the dropdown, or its scheme: the name no longer changes the source. */
  sourceTouched: boolean;
  /** The literal text is a secret that was the keychain's (or sat under a secret's name) before the source or the name changed: still hidden, until the user types into the box. */
  carriedSecret?: boolean;
  row: { key: string; op: "set"; value: McpValueInput };
}

export interface McpFormUiState {
  scope: McpScope;
  form: McpServerForm;
  env: McpFormUiRow[];
  headers: McpFormUiRow[];
  /** `oauth.clientSecret`: a row without a name. */
  clientSecret: McpFormUiRow;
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

export function removeMcpFormRow(state: McpFormUiState, kind: "env" | "header", index: number): McpFormUiState {
  return withList(state, kind, listOf(state, kind).filter((_, at) => at !== index));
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
 */
export function renameMcpFormRow(state: McpFormUiState, kind: McpValueKind, index: number, name: string, keychainAvailable: boolean): McpFormUiState {
  return withRow(state, kind, index, (ui) => {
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
 * changes.
 */
export function followSourceDefaults(state: McpFormUiState, keychainAvailable: boolean): McpFormUiState {
  const fix = (ui: McpFormUiRow, kind: McpValueKind): McpFormUiRow => {
    if (ui.sourceTouched) return ui;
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

/**
 * The server's form payload: the rows as the route reads them (`op: "set"`,
 * the row's name), the other server type's fields left out (the form keeps
 * them for a switch back), empty optional scalars dropped, and `authProvider`
 * only for a global server (pi's rule: auth is global-only, and the form
 * hides the field for a project). The OAuth client secret is sent once the
 * user touched it or OAuth has another member.
 */
export function toFormPayload(state: McpFormUiState): McpServerForm {
  const { form, scope } = state;
  const stdio = form.transport === "stdio";
  const rows = (list: readonly McpFormUiRow[]): McpValueRow[] => list.map((ui) => ui.row);
  const oauth = form.oauth;
  const oauthMembers: McpOAuthForm = {
    ...(oauth?.clientId ? { clientId: oauth.clientId } : {}),
    ...(oauth?.callbackPort ? { callbackPort: oauth.callbackPort } : {}),
    ...(oauth?.callbackUrl ? { callbackUrl: oauth.callbackUrl } : {}),
    ...(oauth?.scope ? { scope: oauth.scope } : {}),
    ...(oauth?.clientName ? { clientName: oauth.clientName } : {}),
    ...(oauth?.authServerMetadataUrl ? { authServerMetadataUrl: oauth.authServerMetadataUrl } : {}),
    ...(oauth?.clientRegistration && oauth.clientRegistration !== "auto" ? { clientRegistration: oauth.clientRegistration } : {}),
  };
  const withClientSecret = !clientSecretIsPristine(state);
  const oauthPayload = Object.keys(oauthMembers).length > 0 || withClientSecret
    ? { ...oauthMembers, ...(withClientSecret ? { clientSecret: { op: "set" as const, value: state.clientSecret.row.value } } : {}) }
    : undefined;
  // One argument per line of the box; an empty line is none.
  const args = (form.args ?? []).filter((arg) => arg !== "");
  return {
    name: form.name,
    transport: form.transport,
    ...(stdio ? {
      ...(form.command?.trim() ? { command: form.command } : {}),
      ...(args.length > 0 ? { args } : {}),
      ...(form.cwd ? { cwd: form.cwd } : {}),
      ...(state.env.length > 0 ? { env: rows(state.env) } : {}),
    } : {
      ...(form.url?.trim() ? { url: form.url } : {}),
      ...(state.headers.length > 0 ? { headers: rows(state.headers) } : {}),
      ...(scope === "global" && form.authProvider ? { authProvider: form.authProvider } : {}),
      ...(oauthPayload ? { oauth: oauthPayload } : {}),
    }),
    ...(form.description ? { description: form.description } : {}),
    ...(form.timeout ? { timeout: form.timeout } : {}),
    ...(form.protocol && form.protocol !== "auto" ? { protocol: form.protocol } : {}),
    ...(form.enabled === false ? { enabled: false } : {}),
    ...(form.exposure && form.exposure !== "codemode" ? { exposure: form.exposure } : {}),
  };
}

/** The body of `POST /api/mcp { action: "save" }` for the state; `trustFolder` for a fresh folder the save trusts in the same step. */
export function toSaveRequest(state: McpFormUiState, trustFolder: boolean): { action: "save"; scope: McpScope; form: McpServerForm; trustFolder?: true } {
  return { action: "save", scope: state.scope, form: toFormPayload(state), ...(trustFolder ? { trustFolder: true as const } : {}) };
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
 * Why Add waits, in the paste pane's order: MCP off, the name, a name the
 * file has already, the command or the URL, a keychain row while the store
 * is still loading or unavailable, the local `formProblems()`, then the
 * project block (the folder's trust first, then a literal secret, as the
 * paste pane ranks them) and a file that cannot be written. The route checks
 * all of it again.
 */
export function mcpFormSubmitBlock(
  state: McpFormUiState,
  context: { data: McpResponse; cwd: string | null; stores: McpFormStores | null },
): McpFormSubmitBlock | undefined {
  const { data, cwd, stores } = context;
  const { form, scope } = state;
  if (mcpWritesOff(data.mcp)) return { kind: "mcp-off" };
  if (!isValidServerName(form.name)) return { kind: "name" };
  const taken = namesIn(data, scope);
  if (taken.includes(form.name)) {
    const file = data.files.find((item) => item.scope === scope);
    return { kind: "name-taken", name: form.name, suggestedName: suggestFreeName(form.name, taken), ...(file ? { path: file.path } : {}) };
  }
  // The command or the URL, typed or not: absent, emptied or whitespace alike, since an emptied box is nothing to connect to (and is not a highlighted field).
  const target = form.transport === "stdio" ? form.command : form.url;
  if (target === undefined || target.trim() === "") return { kind: "transport", transport: form.transport };
  const keychain = keychainFields(state);
  if (keychain.length > 0 && stores === null) return { kind: "store-loading" };
  if (keychain.length > 0 && !keychainAvailable(stores)) return { kind: "keychain", fields: keychain };
  const problems = formProblems(toFormPayload(state), { mode: "create", scope });
  if (problems.length > 0) return { kind: "fields", count: problems.length };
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
