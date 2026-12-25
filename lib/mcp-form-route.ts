import type {
  FreshFolderTrustBreadth,
  McpConfigFieldRef,
  McpConfigFileInfo,
  McpConfigFileProblem,
  McpRefusalReason,
  McpResponse,
  McpScope,
  McpUndoInfo,
  ProjectTrustStatus,
} from "./api-types";
import { mcpEntryConfigKey } from "./mcp-config-key";
import { insertMcpServer, isMcpConfigWriteError, type McpConfigFileTarget } from "./mcp-config-file";
import { readMcpOverview, readMcpServerConfigs, readMcpServerEntry } from "./mcp-config-read";
import { isMcpEntryRefusal, mcpEntryRefusalResponse, mcpProjectTrustRefusal, readMcpScope, readMcpServerName, validateMcpProject, type McpRequestProject } from "./mcp-entry-request";
import {
  applyFormPatch,
  configFromForm,
  formProblems,
  readMcpFormPayload,
  type McpFormFieldProblem,
  type McpFormHooks,
  type McpKeychainInput,
  type McpServerForm,
} from "./mcp-form";
import { holdEditedEntry, returnEditedEntry, takeEditedEntry } from "./mcp-form-undo";
import { isMcpFormWriteError, replaceMcpServerEntry, restoreMcpServerEntry } from "./mcp-form-write";
import { errorMessage } from "./errors";
import { isRecord } from "./is-record";
import { invalidateModelsCache } from "./models-cache";
import { suggestFreeName } from "./mcp-import-core";
import { literalSecretFields, type LiteralSecretField } from "./mcp-secrets";
import {
  buildKeychainReference,
  configFieldPath,
  isKeychainIdentity,
  isManagedKeychainService,
  keychainAccountName,
  keychainServiceName,
  parseKeychainReference,
  type KeychainAuthScheme,
} from "./mcp-secret-sources";
import { isMcpOverrideEntry } from "./mcp-override";
import { macKeychainStore, newKeychainSuffix, type KeychainItem, type SecretPutOutcome, type SecretStore } from "./mcp-secrets-store";
import type { PiSdkInternals } from "./pi-sdk-internals";
import { freshFolderTrustBreadth, getProjectTrustStatus, trustFreshFolderAndWrite } from "./project-trust";
import { findWebPasswordField } from "./mcp-transport";

// `POST /api/mcp { action: "save" }` (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §5.3, §5.6, §8): the write
// behind the Settings › MCP form, for a new server and for an edit of one.
// The route's own guards (origin, JSON, the cwd, MCP off) ran before this; the
// shared checks of every project write run here, in the order `addServer()`
// makes them.
//
// The order of the steps is the contract:
// 1. every check — the envelope, the form, the name, the stored entry an edit
//    is applied to (a project override is not one to edit: the global entry
//    is), the built entry through the SDK's validator, the PI_WEB_PASSWORD rule
//    and the global-only rule for literal secrets — and then the store's
//    availability comes before anything is stored, so a refused request stores
//    nothing;
// 2. the keychain first, then the file. A failure in the file leaves keychain
//    items nothing references (harmless, and listed as `storedSecrets` so the
//    page can offer to forget them; a rotation, marked `overwritten`, replaced
//    a value the entry still reads and is not an orphan); the other way round
//    it would leave a server referencing items that do not exist.
// An edit replaces its entry under the file's lock, where the entry must
// still hash to the `configKey` the page loaded it with, in one write (a
// rename removes and inserts in that same write), and holds the previous
// entry for a 60 s undo (`lib/mcp-form-undo.ts`).
//
// Nothing here logs or echoes a secret: a refusal names fields and items
// (service and account), never the text stored, and the store's own outcomes
// carry none of the tool's output.
//
// `POST /api/mcp/form` (plan §5.6, §8) has the two actions that are the save's
// counterpart: `undo` puts back the entry an edit replaced, from the hold the
// save made, and `forget` removes a keychain item no entry references any more.

export type McpFormRefusalReason = "form-invalid" | "secret-invalid" | "secret-store-unavailable" | "secret-store-conflict" | "entry-changed" | "secret-not-managed" | "secret-in-use" | "secret-missing";

/** What every action of the form's routes is given: the route's own guards (origin, JSON, the cwd, MCP off) ran before. */
export interface McpFormInput {
  agentDir: string;
  project: McpRequestProject | undefined;
  internals: PiSdkInternals;
  body: Record<string, unknown>;
  /** The secret store to reach for; the keychain's unless a test injects one. */
  store?: SecretStore;
}

/** The save's input. */
export type McpSaveInput = McpFormInput;

export interface McpSavedInfo {
  scope: McpScope;
  /** The name the server is stored under now. */
  name: string;
  path: string;
  /** A rename: the name it was stored under before. */
  previous?: { name: string };
}

/** An edit's undo: a removal's handle, marked so the page sends it to the edit's undo. */
export interface McpFormUndoInfo extends McpUndoInfo {
  kind: "edit";
}

/**
 * A keychain item this request wrote: the page offers to forget the ones a
 * failed save left behind. An item without `overwritten` is referenced by
 * nothing once this request failed; one with it replaced a value the entry
 * still reads, so forgetting it would break that entry.
 */
export interface McpStoredSecret {
  service: string;
  account: string;
  /** A rotation (`overwrite: true`): the item existed, and the entry already referenced it. */
  overwritten?: true;
}

export interface McpSaveSuccessBody extends McpResponse {
  saved: McpSavedInfo;
  undo?: McpFormUndoInfo;
  storedSecrets?: McpStoredSecret[];
  /** A project write: the folder's trust after it. */
  trust?: ProjectTrustStatus;
  /** `trustFolder`: the folder was trusted in the same request. */
  trustedFolder?: true;
}

/** `POST /api/mcp/form { action: "undo" }`: the overview after it, and the entry put back. */
export interface McpFormUndoSuccessBody extends McpResponse {
  restored: { scope: McpScope; name: string };
}

/** `POST /api/mcp/form { action: "forget" }`: the item removed. */
export interface McpForgetSuccessBody {
  forgotten: true;
  service: string;
  account: string;
}

export interface McpSaveFailureBody {
  error: string;
  /** One of the fork's own codes, or an upstream `McpRefusalReason` the save shares with the other actions. */
  reason: McpFormRefusalReason | McpRefusalReason;
  path?: string;
  name?: string;
  suggestedName?: string;
  /** `form-invalid` / `secret-invalid`: the fields and what is wrong with them. `secret-global-only`: where the literal secrets are, as paths (`env.API_KEY`), as `add` names them. */
  fields?: McpFormFieldProblem[] | string[];
  /** The keychain items written before the refusal: one without `overwritten` is referenced by nothing now, one with it replaced a value the entry still reads (`McpStoredSecret`). */
  storedSecrets?: McpStoredSecret[];
  /** `secret-in-use`: the entries referencing the item, as `global:<name>` / `project:<name>`. */
  names?: string[];
  /** A `trustFolder` write that failed after trusting, whose trust could not be taken back. */
  trustKept?: true;
  breadth?: FreshFolderTrustBreadth;
  trust?: ProjectTrustStatus;
}

type RefusalParams = Omit<McpSaveFailureBody, "error" | "reason">;

/** The edit the request names: the stored entry, by the `configKey` the page loaded it with. */
interface McpEditRequest {
  name: string;
  configKey: string;
}

const MAX_CONFIG_KEY = 200;

// Route handlers are bundled separately and hot reload re-evaluates modules; globalThis keeps one store per process.
const STORE_KEY: symbol = Symbol.for("pi-web.mcp-form.secret-store");

/** The store the save uses: the one set for tests, else `macKeychainStore`. */
export function setMcpFormSecretStore(store: SecretStore | undefined): void {
  const global = globalThis as Record<symbol, SecretStore | undefined>;
  if (store === undefined) delete global[STORE_KEY];
  else global[STORE_KEY] = store;
}

export function mcpFormSecretStore(): SecretStore {
  return (globalThis as Record<symbol, SecretStore | undefined>)[STORE_KEY] ?? macKeychainStore;
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * A refusal's answer: `{ error, reason, ...params }` with the status, the
 * shape `mcpRefusalResponse()` gives an upstream reason. Built here since the
 * fork's answers carry fields of their own (`storedSecrets`, field problems).
 */
function refusalResponse(status: number, reason: McpFormRefusalReason | McpRefusalReason, error: string, params: RefusalParams = {}): Response {
  return Response.json({ error, reason, ...params } satisfies McpSaveFailureBody, { status });
}

/** A writer refusal as the save answers it: 409 for a file state the user can fix, 500 for anything else; undefined for an error that is not the writer's. */
function writeFailure(error: unknown, stored: StoredSecrets): { status: number; body: McpSaveFailureBody } | undefined {
  if (!isMcpConfigWriteError(error)) return undefined;
  const params = { path: error.path, ...(error.serverName !== undefined ? { name: error.serverName } : {}), ...stored.params() };
  if (error.reason === "unreadable") return { status: 500, body: { error: error.message, reason: "internal", ...params } };
  return { status: 409, body: { error: error.message, reason: error.reason, ...params } };
}

function failureResponse(failure: { status: number; body: McpSaveFailureBody }): Response {
  return Response.json(failure.body, { status: failure.status });
}

// ---------------------------------------------------------------------------
// The keychain
// ---------------------------------------------------------------------------

const KEYCHAIN_WRITE_BRAND: unique symbol = Symbol.for("pi-web:mcp-keychain-write-error");

/** A `put` the store refused: the answer is ready (with the items written so far), and the write callback it was made in is aborted. */
class McpKeychainWriteError extends Error {
  readonly [KEYCHAIN_WRITE_BRAND] = true;

  constructor(readonly status: number, readonly body: McpSaveFailureBody) {
    super(body.error);
    this.name = "McpKeychainWriteError";
  }
}

function isMcpKeychainWriteError(error: unknown): error is McpKeychainWriteError {
  return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[KEYCHAIN_WRITE_BRAND] === true;
}

/** The keychain items written so far, as a response field once there are any. */
class StoredSecrets {
  readonly items: McpStoredSecret[] = [];

  params(): { storedSecrets?: McpStoredSecret[] } {
    return this.items.length > 0 ? { storedSecrets: [...this.items] } : {};
  }
}

/** One keychain item the request is to write, and the row it is for. */
interface KeychainWrite {
  field: McpConfigFieldRef;
  /** The field as `formProblems()` names it (`env[0].value`), for a field problem. */
  at: string;
  item: KeychainItem;
  secret: string;
  /** A rotation: the entry already references the item. */
  overwrite: boolean;
}

/** What the form's hook writes for a keychain row: the item the row's value reads. */
interface KeychainIdentity {
  service: string;
  account: string;
  /** The scheme the stored reference sends, for a row whose item the entry already references; a row's own `scheme` replaces it. */
  scheme?: KeychainAuthScheme;
}

interface KeychainPlan {
  identities: Map<string, KeychainIdentity>;
  writes: KeychainWrite[];
}

/** The value the stored entry holds for `field`; a header is found whatever its case, since HTTP matches header names that way. */
function storedValueOf(current: Record<string, unknown> | undefined, field: McpConfigFieldRef): string | undefined {
  if (current === undefined) return undefined;
  const name = field.name;
  const list = field.kind === "oauth-client-secret" ? current.oauth : current[field.kind === "env" ? "env" : "headers"];
  if (!isRecord(list)) return undefined;
  const key = field.kind === "oauth-client-secret" ? "clientSecret" : name;
  if (key === undefined) return undefined;
  const exact = list[key];
  if (typeof exact === "string") return exact;
  if (field.kind === "header") {
    const other = Object.keys(list).find((candidate) => candidate.toLowerCase() === name?.toLowerCase());
    const spelled = other === undefined ? undefined : list[other];
    if (typeof spelled === "string") return spelled;
  }
  return undefined;
}

/**
 * Which keychain items the form's keychain rows need, and which it writes:
 * decided before the entry is built, since the hook the build calls reads it.
 * A row with a `secret` is stored — over the item the entry already
 * references (a rotation), else a new item named for the server as it will be
 * stored, `form.name`, one per row; a row without one (an edit) keeps the
 * item the entry references, and its reference is written again from the
 * stored service and account, scheme included. Two rows that come to one
 * item are a form problem, as is a row with nothing stored to keep.
 */
function planKeychain(form: McpServerForm, current: Record<string, unknown> | undefined): KeychainPlan | McpFormFieldProblem {
  const identities = new Map<string, KeychainIdentity>();
  const writes: KeychainWrite[] = [];
  const rows: Array<{ field: McpConfigFieldRef; at: string; input: McpKeychainInput }> = [];
  (form.env ?? []).forEach((row, index) => {
    if (row.op === "set" && row.value.source === "keychain") rows.push({ field: { kind: "env", name: row.key }, at: `env[${index}].value`, input: row.value });
  });
  (form.headers ?? []).forEach((row, index) => {
    if (row.op === "set" && row.value.source === "keychain") rows.push({ field: { kind: "header", name: row.key }, at: `headers[${index}].value`, input: row.value });
  });
  const clientSecret = form.oauth?.clientSecret;
  if (clientSecret?.op === "set" && clientSecret.value.source === "keychain") {
    rows.push({ field: { kind: "oauth-client-secret" }, at: "oauth.clientSecret.value", input: clientSecret.value });
  }

  for (const { field, at, input } of rows) {
    const path = configFieldPath(field);
    const account = keychainAccountName(field);
    // `formProblems()` refused a field name that cannot be an account before this ran.
    if (account === undefined) throw new Error(`keychain row without an account: ${path}`);
    const stored = storedValueOf(current, field);
    const parsed = stored === undefined ? undefined : parseKeychainReference(stored);
    const referenced = parsed?.managed ? parsed : undefined;
    if (input.secret === undefined) {
      if (!referenced) return { field: at, problem: "value-invalid", detail: "the entry has no keychain item to keep for this field" };
      identities.set(path, { service: referenced.service, account: referenced.account, ...(referenced.scheme ? { scheme: referenced.scheme } : {}) });
      continue;
    }
    let identity: KeychainIdentity;
    let overwrite: boolean;
    if (referenced) {
      // A rotation keeps the reference's scheme unless the row names one.
      identity = { service: referenced.service, account: referenced.account, ...(referenced.scheme ? { scheme: referenced.scheme } : {}) };
      overwrite = true;
    } else {
      const service = keychainServiceName(form.name, newKeychainSuffix());
      // `form.name` passed pi's server name rule, which this character set contains.
      if (service === undefined) throw new Error(`cannot name a keychain item for server "${form.name}"`);
      identity = { service, account };
      overwrite = false;
    }
    if ([...identities.values()].some((other) => other.service === identity.service && other.account === identity.account)) {
      return { field: at, problem: "value-invalid", detail: "two rows share one keychain item" };
    }
    identities.set(path, identity);
    writes.push({
      field,
      at,
      item: { service: identity.service, account, label: `pi-web: ${form.name} › ${path}`, comment: "Created by Pi Web (Settings › MCP)", description: "Pi Web MCP secret" },
      secret: input.secret,
      overwrite,
    });
  }
  return { identities, writes };
}

/** The store's refusal of one `put`, as the save's answer; the items written before it are named (`overwritten` marks the ones the entry still reads). */
function keychainFailure(write: KeychainWrite, outcome: Extract<SecretPutOutcome, { ok: false }>, stored: StoredSecrets): McpKeychainWriteError {
  const { service, account } = write.item;
  const field = configFieldPath(write.field);
  const params = stored.params();
  switch (outcome.reason) {
    case "conflict":
      return new McpKeychainWriteError(409, {
        error: `The login keychain already holds an item for ${service} / ${account}, which this entry does not reference; nothing was written to mcp.json`,
        reason: "secret-store-conflict",
        ...params,
      });
    case "invalid-item":
    case "invalid-secret":
      return new McpKeychainWriteError(400, {
        error: `The secret for ${field} cannot be stored in the login keychain`,
        reason: "secret-invalid",
        fields: [{ field: write.at, problem: "value-invalid", ...(outcome.problem ? { detail: outcome.problem } : {}) }],
        ...params,
      });
    case "timeout":
      return new McpKeychainWriteError(409, {
        error: `The login keychain did not answer while storing ${field}: it may be locked; nothing was written to mcp.json`,
        reason: "secret-store-unavailable",
        ...params,
      });
    default:
      return new McpKeychainWriteError(409, {
        error: `The login keychain could not store ${field}${outcome.status !== undefined ? ` (exit status ${outcome.status})` : ""}; nothing was written to mcp.json`,
        reason: "secret-store-unavailable",
        ...params,
      });
  }
}

// ---------------------------------------------------------------------------
// Request, file and name helpers
// ---------------------------------------------------------------------------

/** `{ name, configKey }` as the page loaded the entry; undefined for anything else. */
function readEdit(value: unknown): McpEditRequest | undefined {
  if (!isRecord(value)) return undefined;
  const name = readMcpServerName(value.name);
  const { configKey } = value;
  if (name === undefined || typeof configKey !== "string" || configKey.length === 0 || configKey.length > MAX_CONFIG_KEY) return undefined;
  return { name, configKey };
}

/** The names a file defines now, for a name the save must not take; empty when the file cannot be listed (the write then says why). */
function namesInFile(agentDir: string, project: McpRequestProject | undefined, scope: McpScope, internals: PiSdkInternals): string[] {
  try {
    const { servers } = readMcpServerConfigs({ agentDir, project: scope === "project" ? project : undefined, internals });
    return servers.filter((server) => server.scope === scope).map((server) => server.name);
  } catch {
    return [];
  }
}

/** The folder's trust for the page after a project write: `.pi/mcp.json` alone makes it require trust. */
function trustAfterWrite(cwd: string, agentDir: string): ProjectTrustStatus | undefined {
  try {
    const status = getProjectTrustStatus(cwd, agentDir);
    return status.decisionError === undefined ? status : undefined;
  } catch {
    return undefined;
  }
}

/** A problem that keeps a file's servers from being listed — `readMcpOverview()`'s `listedFiles` rule — as `forget` answers it: any but `auto-enable-codemode-invalid`, with the file it is in. */
function isListingProblem(problem: McpConfigFileProblem): problem is McpConfigFileProblem & { reason: Exclude<McpConfigFileProblem["reason"], "auto-enable-codemode-invalid"> } {
  return problem.reason !== "auto-enable-codemode-invalid";
}

function unlistedFile(files: McpConfigFileInfo[]): { path: string; problem: McpConfigFileProblem & { reason: Exclude<McpConfigFileProblem["reason"], "auto-enable-codemode-invalid"> } } | undefined {
  for (const file of files) {
    const problem = file.problems.find(isListingProblem);
    if (problem) return { path: file.path, problem };
  }
  return undefined;
}

/** `env.API_KEY` / `headers.Authorization` / `oauth.clientSecret` / `url` / `command` / `args`, as `add` names a literal secret's field. */
function literalFieldLabel(field: LiteralSecretField): string {
  if (field.kind === "env") return `env.${field.name}`;
  if (field.kind === "header") return `headers.${field.name}`;
  return field.kind === "oauth-client-secret" ? "oauth.clientSecret" : field.kind;
}

function sameField(a: LiteralSecretField, b: LiteralSecretField): boolean {
  return a.kind === b.kind && ("name" in a ? a.name : undefined) === ("name" in b ? b.name : undefined);
}

/** The overview after a change, as GET gives it, plus the action's own fields; a read that fails is 500. */
async function overviewResponse<T extends Record<string, unknown>>(agentDir: string, project: McpRequestProject | undefined, extra: T): Promise<Response> {
  try {
    const overview = await readMcpOverview({ agentDir, project });
    return Response.json({ ...overview, ...extra }, { status: 200 });
  } catch (error) {
    return refusalResponse(500, "internal", errorMessage(error));
  }
}

/** The overview after the save, plus the save's own fields. */
function savedResponse(agentDir: string, project: McpRequestProject | undefined, extra: Omit<McpSaveSuccessBody, keyof McpResponse>): Promise<Response> {
  return overviewResponse(agentDir, project, extra);
}

// ---------------------------------------------------------------------------
// The action
// ---------------------------------------------------------------------------

/**
 * `save`: the form's entry written to its file. A new server is appended
 * (with `trustFolder`, to a fresh folder trusted in the same step, the
 * keychain items stored after the trust and before the file, so a store that
 * refuses takes the trust back with the write); an edit replaces the stored
 * entry in place under the lock and holds the previous one for undo. Answers
 * with the overview GET would give plus `saved`, `undo`, `storedSecrets`,
 * `trust` and `trustedFolder`, or a refusal.
 */
export async function handleMcpSave(input: McpSaveInput): Promise<Response> {
  const { agentDir, project, internals, body } = input;

  // 1. The envelope: scope, the edit a request names, trustFolder (a new server's, and a project's).
  const scope = readMcpScope(body.scope);
  const edit = body.edit === undefined ? undefined : readEdit(body.edit);
  if (
    !scope || (body.edit !== undefined && edit === undefined)
    || (body.trustFolder !== undefined && typeof body.trustFolder !== "boolean")
    || (body.trustFolder === true && (edit !== undefined || scope !== "project"))
  ) {
    return refusalResponse(400, "invalid-request", "save needs scope, form, and optionally edit { name, configKey } and trustFolder");
  }
  if (scope === "project" && !project) return refusalResponse(400, "invalid-request", "A project server needs the project's cwd");
  const trustFolder = body.trustFolder === true && scope === "project" && project !== undefined;
  // Where it may go is said first: the form is not read for a folder that then refuses it.
  const target: McpConfigFileTarget | undefined = scope === "global"
    ? { scope: "global", agentDir }
    : project
      ? { scope: "project", cwd: project.cwd, allowedRoots: project.allowedRoots }
      : undefined;
  if (scope === "project" && project && !trustFolder) {
    const refused = mcpProjectTrustRefusal(project.cwd, agentDir, "The project is not trusted, so its .pi/mcp.json is not changed");
    if (refused) return mcpEntryRefusalResponse(refused);
  }
  if (trustFolder && project) {
    const breadth = freshFolderTrustBreadth(project.cwd, { agentDir, knownFolders: project.allowedRoots });
    if (breadth) return refusalResponse(409, "trust-too-broad", `Trusting ${project.cwd} would also trust ${breadth.path}`, { breadth });
  }

  // 2. The form, strictly read, then everything wrong with it.
  const form = readMcpFormPayload(body.form);
  if (!form) return refusalResponse(400, "form-invalid", "form must be a form object as Settings › MCP sends it");
  const problems = formProblems(form, { mode: edit ? "edit" : "create", scope });
  if (problems.length > 0) return refusalResponse(400, "form-invalid", "Some fields of the form are invalid", { fields: problems });
  const name = form.name;

  // 3. The name, for a new server or a rename: a name its file defines is refused with a free one to suggest.
  if (!edit || name !== edit.name) {
    const listed = readMcpServerConfigs({ agentDir, project: scope === "project" ? project : undefined, internals });
    const taken = listed.servers.filter((server) => server.scope === scope && server.name !== edit?.name).map((server) => server.name);
    if (taken.includes(name)) {
      const file = listed.files.find((info) => info.scope === scope);
      return refusalResponse(409, "name-taken", `${file?.path ?? "The file"} already defines MCP server "${name}"`, {
        ...(file ? { path: file.path } : {}),
        name,
        suggestedName: suggestFreeName(name, taken),
      });
    }
  }

  // 4. The stored entry an edit is applied to, as the page loaded it.
  let current: Record<string, unknown> | undefined;
  if (edit) {
    const read = readMcpServerEntry({ agentDir, scope, name: edit.name, project: scope === "project" ? project : undefined });
    if (!read.ok) {
      if (read.reason === "server-missing") {
        return refusalResponse(409, "entry-changed", `${read.error}; it was removed since it was loaded; refresh`, { path: read.path, name: edit.name });
      }
      // A problem of the file, answered as `sign-out` answers one: `unreadable` is 500, the rest a 409 in the reader's reason and words, a state the user can fix.
      if (read.reason === "unreadable") return refusalResponse(500, "internal", read.error, { path: read.path });
      return refusalResponse(409, read.reason, read.error, { path: read.path, name: edit.name });
    }
    if (!isRecord(read.value)) {
      return refusalResponse(409, "entry-not-object", `${read.sourcePath} defines MCP server "${edit.name}" as something other than an object`, { name: edit.name });
    }
    // An override is the global server's to change (its row's switch and exposure write it, as `set-in-project` does): a form edit would set keys an override may not carry.
    if (scope === "project" && isMcpOverrideEntry(read.value)) {
      return refusalResponse(400, "invalid-request", `MCP server "${edit.name}" in ${read.sourcePath} is a project override of the global server; edit the global entry instead`);
    }
    if (mcpEntryConfigKey(read.value, internals.validateMcpServerConfig(edit.name, read.value)) !== edit.configKey) {
      return refusalResponse(409, "entry-changed", `MCP server "${edit.name}" changed since it was loaded; refresh and edit again`, { path: read.sourcePath, name: edit.name });
    }
    current = read.value;
  }

  // 5. The keychain items the form's keychain rows need, before the entry is built (its hook reads the plan).
  const plan = planKeychain(form, current);
  if (!("writes" in plan)) return refusalResponse(400, "form-invalid", "Some fields of the form are invalid", { fields: [plan] });
  const { identities, writes } = plan;
  const hooks: McpFormHooks = {
    keychainReference: (field, value) => {
      const path = configFieldPath(field);
      const identity = identities.get(path);
      if (identity === undefined) throw new Error(`keychain row without an item: ${path}`);
      // The stored reference's scheme stands unless the row names one.
      const scheme = value.scheme ?? identity.scheme;
      return buildKeychainReference({ service: identity.service, account: identity.account, ...(scheme ? { scheme } : {}) });
    },
  };
  const store = input.store ?? mcpFormSecretStore();

  // 6. The entry, built outside the lock for its checks (an edit builds it again under the lock, from the entry as it is then).
  const entry = edit && current ? applyFormPatch(current, form, hooks) : configFromForm(form, hooks);
  const validation = internals.validateMcpServerConfig(name, entry);
  if (typeof validation === "string") return refusalResponse(409, "server-invalid", validation, { name });
  if (findWebPasswordField(entry, internals)) {
    return refusalResponse(409, "web-password", `"${name}" references PI_WEB_PASSWORD, so Pi Web does not save it`, { name });
  }
  if (scope === "project") {
    // A literal secret stays global (ADR 0006). An edit is judged by what it adds: a secret the stored entry
    // already holds, untouched, keeps it from nothing else.
    const before = current ? literalSecretFields(current) : [];
    const added = literalSecretFields(entry).filter((field) => !before.some((earlier) => sameField(earlier, field)));
    if (added.length > 0) {
      return refusalResponse(409, "secret-global-only", `"${name}" holds a literal secret (${added.map(literalFieldLabel).join(", ")}), so it is saved only in the global mcp.json`, {
        name,
        fields: added.map(literalFieldLabel),
      });
    }
  }
  // Only once the entry is found to be saved is the store asked whether it can take anything.
  if (writes.length > 0) {
    const availability = await store.available();
    if (!availability.ok) {
      return refusalResponse(409, "secret-store-unavailable", `The secret cannot be stored: the login keychain is not available here (${availability.reason}); nothing was written to mcp.json`);
    }
  }

  // 7. The keychain items, in row order; the first refusal stops, and the items written before it are named (`overwritten` on a rotation).
  const stored = new StoredSecrets();
  const putKeychain = async (): Promise<void> => {
    for (const write of writes) {
      let outcome: SecretPutOutcome;
      try {
        outcome = await store.put(write.item, write.secret, { overwrite: write.overwrite });
      } catch {
        // The store's own message is not repeated: it may come from the tool, which echoes its arguments.
        throw keychainFailure(write, { ok: false, reason: "failed" }, stored);
      }
      if (outcome.ok) {
        stored.items.push({ service: write.item.service, account: write.item.account, ...(write.overwrite ? { overwritten: true as const } : {}) });
      } else {
        throw keychainFailure(write, outcome, stored);
      }
    }
  };

  // 8. The keychain items, then the file — in that order on every path, so a file the writer refuses
  // leaves items nothing references (named in the answer), never a server referencing items that do not exist.
  if (!target) return refusalResponse(500, "internal", "No file to write to");
  const insert = async (): Promise<{ path: string }> => {
    await putKeychain();
    return insertMcpServer(target, name, entry);
  };
  /** A write's refusal as the save answers it: the store's own answer, the edit writer's, or the `mcp.json` writer's; undefined for any other error, which is thrown on. */
  const writeFailureOf = (error: unknown): { status: number; body: McpSaveFailureBody } | undefined => {
    if (isMcpKeychainWriteError(error)) return { status: error.status, body: error.body };
    const suggested = (taken: string): string => suggestFreeName(taken, namesInFile(agentDir, project, scope, internals));
    if (isMcpFormWriteError(error)) {
      if (error.reason === "name-taken") {
        return {
          status: 409,
          body: { error: error.message, reason: "name-taken", path: error.path, name: error.serverName, suggestedName: suggested(name), ...stored.params() },
        };
      }
      const message = error.reason === "server-missing"
        ? `${error.path} no longer defines MCP server "${edit?.name}"; it was removed since it was loaded; refresh`
        : `${error.message}; refresh and edit again`;
      return { status: 409, body: { error: message, reason: "entry-changed", path: error.path, ...(edit ? { name: edit.name } : {}), ...stored.params() } };
    }
    if (isMcpConfigWriteError(error) && error.reason === "name-taken" && error.serverName !== undefined) {
      return {
        status: 409,
        body: { error: error.message, reason: "name-taken", path: error.path, name: error.serverName, suggestedName: suggested(error.serverName), ...stored.params() },
      };
    }
    return writeFailure(error, stored);
  };
  /** Any other error once the keychain was written: 500, naming the items nothing references now; undefined when nothing was stored, so the error is thrown on for the route's own 500. */
  const unknownFailure = (error: unknown): { status: number; body: McpSaveFailureBody } | undefined =>
    stored.items.length > 0 ? { status: 500, body: { error: errorMessage(error), reason: "internal", ...stored.params() } } : undefined;

  if (trustFolder && project) {
    const result = await trustFreshFolderAndWrite(project.cwd, agentDir, insert, { knownFolders: project.allowedRoots });
    if (!result.ok) {
      switch (result.reason) {
        case "trust-too-broad":
          return refusalResponse(409, "trust-too-broad", result.error, { breadth: result.breadth });
        case "folder-not-fresh":
          return refusalResponse(409, "folder-not-fresh", result.error, result.status ? { trust: result.status } : {});
        case "trust-unreadable":
          return refusalResponse(409, "trust-unreadable", result.error);
        case "write-failed": {
          // A keychain refusal carries its own answer; the writer's is mapped as a plain write's is, and any other error is 500, as `add` answers it.
          const failure = writeFailureOf(result.writeError)
            ?? { status: 500, body: { error: errorMessage(result.writeError), reason: "internal" as const, ...stored.params() } };
          if (result.rollbackError === undefined) return failureResponse(failure);
          // The write's own reason still says why nothing was added; `trustKept` says the folder stays trusted.
          return failureResponse({
            status: failure.status,
            body: {
              ...failure.body,
              error: `${failure.body.error}; the folder stays trusted, since taking the trust back failed: ${result.rollbackError}`,
              trustKept: true,
              ...(result.status ? { trust: result.status } : {}),
            },
          });
        }
      }
    }
    invalidateModelsCache();
    return savedResponse(agentDir, project, {
      saved: { scope, name, path: result.value.path },
      ...stored.params(),
      trust: result.status,
      trustedFolder: true,
    });
  }

  if (edit) {
    let outcome: Awaited<ReturnType<typeof replaceMcpServerEntry>>;
    try {
      await putKeychain();
      outcome = await replaceMcpServerEntry(target, edit.name, {
        expectedKey: edit.configKey,
        newName: name,
        build: (locked) => applyFormPatch(locked, form, hooks),
        internals,
      });
    } catch (error) {
      const failure = writeFailureOf(error) ?? unknownFailure(error);
      if (failure === undefined) throw error;
      return failureResponse(failure);
    }
    const undo = outcome.written
      ? holdEditedEntry({
        scope,
        name: edit.name,
        ...(scope === "project" && project ? { cwd: project.cwd } : {}),
        path: outcome.path,
        entry: outcome.value.previous.entry,
        index: outcome.value.previous.index,
        newName: name,
        writtenKey: mcpEntryConfigKey(outcome.value.entry, internals.validateMcpServerConfig(name, outcome.value.entry)),
      })
      : undefined;
    return savedResponse(agentDir, project, {
      saved: { scope, name, path: outcome.path, ...(name !== edit.name ? { previous: { name: edit.name } } : {}) },
      ...(undo ? { undo: { kind: "edit", scope, name: edit.name, token: undo.token, path: outcome.path, expiresInMs: Math.max(0, undo.expiresAt - Date.now()) } } : {}),
      ...stored.params(),
    });
  }

  let path: string;
  try {
    ({ path } = await insert());
  } catch (error) {
    const failure = writeFailureOf(error) ?? unknownFailure(error);
    if (failure === undefined) throw error;
    return failureResponse(failure);
  }
  const trust = scope === "project" && project ? trustAfterWrite(project.cwd, agentDir) : undefined;
  return savedResponse(agentDir, project, { saved: { scope, name, path }, ...stored.params(), ...(trust ? { trust } : {}) });
}

// ---------------------------------------------------------------------------
// POST /api/mcp/form
// ---------------------------------------------------------------------------

const MAX_UNDO_TOKEN = 200;

/** Asks the store something, with a thrown error read as a failure whose message is not repeated (it may come from the tool, which echoes its arguments). */
async function asked<T extends { ok: boolean }>(call: () => Promise<T>): Promise<T | { ok: false; reason: "failed" }> {
  try {
    return await call();
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/** The store's failure in words: its reason (a locked keychain is the likeliest), and the exit status when there was one; never the tool's output. */
function storeTrouble(outcome: { reason: string; status?: number }): string {
  const reason = outcome.reason === "timeout" ? "it may be locked" : outcome.reason;
  return `${reason}${outcome.status !== undefined ? ` (exit status ${outcome.status})` : ""}`;
}

/**
 * `undo`: the entry an edit replaced goes back where it stood, from the hold
 * the save made (`lib/mcp-form-undo.ts`, 60 s). The token is taken once; a
 * refusal the user can fix (the folder gone or untrusted, the file locked)
 * hands it back for the time it has left, so Undo can be tried again. Not so
 * for an entry changed again since the edit: the file then holds something
 * newer than both the edit and the held entry, and it is left alone (409
 * `undo-name-taken`). Only the file the edit wrote is checked: a global
 * entry's undo needs no project, and the overview in the answer is the page's.
 */
export async function handleMcpFormUndo(input: McpFormInput): Promise<Response> {
  const { agentDir, project, internals, body } = input;
  const token = body.token;
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_UNDO_TOKEN) {
    return refusalResponse(400, "invalid-request", "undo needs the token a save's undo gave");
  }
  const held = takeEditedEntry(token);
  if (!held) return refusalResponse(410, "undo-unavailable", "Nothing to undo: the edit is unknown, already undone, or older than 60 seconds");

  /** The refusal to answer, with the edit held again for the time it has left. */
  const retry = (response: Response): Response => {
    returnEditedEntry(held);
    return response;
  };

  // 1. The file the edit wrote, under the checks of any write to it: a project's folder must still be allowed and trusted.
  let target: McpConfigFileTarget;
  if (held.scope === "project") {
    const result = await validateMcpProject(held.cwd);
    if (isMcpEntryRefusal(result)) return retry(mcpEntryRefusalResponse(result));
    const refused = mcpProjectTrustRefusal(result.cwd, agentDir, "The project is not trusted, so its .pi/mcp.json is not changed");
    if (refused) return retry(mcpEntryRefusalResponse(refused));
    target = { scope: "project", cwd: result.cwd, allowedRoots: result.allowedRoots };
  } else {
    target = { scope: "global", agentDir };
  }

  // 2. The restore, under the file's lock.
  let failure: { status: number; body: McpSaveFailureBody } | undefined;
  try {
    await restoreMcpServerEntry(target, held, internals);
  } catch (error) {
    if (isMcpFormWriteError(error)) {
      // The file moved on since the edit; neither entry is the current one, so nothing is put back and the hold ends.
      return refusalResponse(409, "undo-name-taken", `${error.path}: MCP server "${held.newName}" was changed again since the edit, so the edit is not undone`, {
        path: error.path,
        name: held.newName,
      });
    }
    failure = writeFailure(error, new StoredSecrets())
      ?? { status: 500, body: { error: errorMessage(error), reason: "internal" } };
  }
  if (failure) return retry(failureResponse(failure));

  return overviewResponse<Omit<McpFormUndoSuccessBody, keyof McpResponse>>(agentDir, project, { restored: { scope: held.scope, name: held.name } });
}

/**
 * `forget`: removes a keychain item Pi Web created, once nothing references
 * it. The item is named by its service and account, and only a `pi-web.mcp.`
 * service is Pi Web's to remove. The references are counted from the files
 * first — the global one and the page's project — so an item an entry still
 * reads is never removed (409 `secret-in-use`, naming them); a file with a
 * problem lists none of its servers, so one is refused before that count
 * (409 in its reason, 500 for `unreadable`), before the store is asked, and
 * the answer never carries the tool's output.
 */
export async function handleMcpForget(input: McpFormInput): Promise<Response> {
  const { agentDir, project, internals, body } = input;
  const { service, account } = body;
  if (typeof service !== "string" || typeof account !== "string" || !isKeychainIdentity(service) || !isKeychainIdentity(account)) {
    return refusalResponse(400, "invalid-request", "forget needs the service and account of a keychain item (letters, digits, . _ -)");
  }
  if (!isManagedKeychainService(service)) {
    return refusalResponse(409, "secret-not-managed", "Pi Web only forgets items it created (service pi-web.mcp.…)");
  }

  // 1. The entries that read the item: Pi Web's own references, and the user's commands that name the same item.
  // A file that does not list in full could hide a reader, so nothing is removed until it is fixed.
  const { files, servers } = readMcpServerConfigs({ agentDir, project, internals });
  const unlisted = unlistedFile(files);
  if (unlisted) {
    const { path, problem } = unlisted;
    if (problem.reason === "unreadable") return refusalResponse(500, "internal", `${problem.error}; nothing was forgotten`, { path });
    return refusalResponse(409, problem.reason, `${problem.error}; nothing was forgotten`, { path });
  }
  const names = new Set<string>();
  for (const server of servers) {
    for (const source of server.secretSources ?? []) {
      if ((source.source === "keychain" || source.source === "keychain-custom") && source.service === service && source.account === account) {
        names.add(`${server.scope}:${server.name}`);
      }
    }
  }
  if (names.size > 0) {
    const listed = [...names];
    return refusalResponse(409, "secret-in-use", `The login keychain item ${service} / ${account} is still read by ${listed.join(", ")}; remove or re-edit ${listed.length === 1 ? "that entry" : "those entries"} first`, {
      names: listed,
    });
  }

  // 2. The store.
  const store = input.store ?? mcpFormSecretStore();
  const availability = await store.available();
  if (!availability.ok) {
    return refusalResponse(409, "secret-store-unavailable", `The login keychain is not available here (${availability.reason})`);
  }
  const item = { service, account };
  const lookup = await asked(() => store.exists(item));
  if (!lookup.ok) {
    return refusalResponse(409, "secret-store-unavailable", `The login keychain could not be asked about ${service} / ${account}: ${storeTrouble(lookup)}`);
  }
  if (!lookup.exists) return refusalResponse(404, "secret-missing", `The login keychain holds no item ${service} / ${account}`);
  const removed = await asked(() => store.remove(item));
  if (!removed.ok) {
    if (removed.reason === "not-managed") {
      return refusalResponse(409, "secret-not-managed", "Pi Web only forgets items it created (service pi-web.mcp.…)");
    }
    return refusalResponse(409, "secret-store-unavailable", `The login keychain could not remove ${service} / ${account}: ${storeTrouble(removed)}`);
  }
  return Response.json({ forgotten: true, service, account } satisfies McpForgetSuccessBody, { status: 200 });
}
