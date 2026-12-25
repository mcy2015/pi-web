"use client";

import { useId, useMemo, type JSX, type ReactNode } from "react";
import type { McpResponse, McpScope } from "@/lib/api-types";
import type { Translate } from "@/lib/i18n/types";
import { useI18n } from "@/hooks/useI18n";
import { formProblems, type McpFormFieldProblem, type McpOAuthForm, type McpServerForm, type McpValueInput, type McpValueSource } from "@/lib/mcp-form";
import type { McpSaveFailureBody } from "@/lib/mcp-form-route";
import { KEYCHAIN_AUTH_SCHEMES, configFieldPath, type KeychainAuthScheme } from "@/lib/mcp-secret-sources";
import { displayMcpPath, revealHiddenCharacters } from "@/lib/mcp-server-display";
import { SECRET_MASK } from "@/lib/mcp-secrets";
import styles from "./McpServerForm.module.css";
import { MCP_EXPOSURE_OPTIONS, MCP_EXPOSURE_SHORT_KEYS } from "./mcp-config-helpers";
import {
  addMcpFormRow,
  defaultSchemeFor,
  followSourceDefaults,
  isMcpFormFieldProblems,
  keychainAvailable,
  mcpFormFieldProblems,
  mcpFormFailureText,
  mcpFormPreviewRows,
  mcpFormRenameWarning,
  mcpFormSubmitBlock,
  mcpFormTarget,
  removeMcpFormRow,
  renameMcpFormRow,
  setMcpFormRowScheme,
  setMcpFormRowSource,
  setMcpFormRowValue,
  submitBlockText,
  toFormPayload,
  toSaveRequest,
  valueIsSecret,
  type McpFormFailure,
  type McpFormKeptSource,
  type McpFormPreviewRow,
  type McpFormProblemText,
  type McpFormStores,
  type McpFormStoredValues,
  type McpFormUiRow,
  type McpFormUiState,
  type McpValueKind,
} from "./mcp-server-form-helpers";
import {
  ConfigButton,
  ConfigDetailGrid,
  ConfigDetailGridRow,
  ConfigDetailStack,
  ConfigDetailTitle,
  ConfigField,
  ConfigSaveTarget,
  ConfigSectionTitle,
  ConfigSwitch,
} from "./SettingsUi";
import { scopeLabel } from "./settings-ui-helpers";

export interface McpServerFormViewProps {
  data: McpResponse;
  cwd: string | null;
  /** What the user has typed; `state.scope` is the scope the parent owns. */
  state: McpFormUiState;
  onStateChange: (state: McpFormUiState) => void;
  /** The scope the parent owns: the pane's, so the paste and the form agree. */
  onScopeChange: (scope: McpScope) => void;
  /** Whether the login keychain can be written; null while loading. */
  stores: McpFormStores | null;
  /** The save request is on its way: the fields cannot be edited meanwhile. */
  busy: boolean;
  /** Another change, a save or a load is on its way. */
  controlsBusy: boolean;
  /** Why the route refused the last save, or that it did not answer in time. */
  failure: McpFormFailure | null;
  onSubmit: (request: ReturnType<typeof toSaveRequest>) => void;
  onCancel: () => void;
  /** Opens the trust dialog, for a project that needs a trust decision first. */
  onTrustProject?: () => void;
  /** An edit: opens a kept row for input (the parent applies `replaceMcpFormRow()`); absent, the button does nothing. */
  onReplaceRow?: (kind: McpValueKind, index: number) => void;
  /** An edit: keeps a row marked for removal after all (the parent applies `restoreMcpFormRow()`); absent, the button does nothing. */
  onRestoreRow?: (kind: McpValueKind, index: number) => void;
}

const noop = (): void => {};

/** The option an edit's registration dropdown shows while it holds the entry's own choice, which the listing does not send. */
const STORED_REGISTRATION = "__stored__";

type MaskedField = McpFormStoredValues["maskedFields"][number];
type OAuthMember = keyof NonNullable<McpFormStoredValues["oauth"]>;

/**
 * Settings › MCP's form for a new server (plan §6.2), the pure view the add
 * pane renders: the server's name, type and fields typed directly instead of
 * pasted, every env var, header and the OAuth client secret with its source —
 * the login keychain for a secret on a Mac, literal text, a host variable, a
 * shell command — and before Add a preview of what will be written, hiding
 * only what was typed into a password box. The pane keeps the state; where it
 * saves and why Add waits follow the paste pane's rules, through the same
 * helpers.
 *
 * Opened on a stored server (`state.mode === "edit"`, plan §6.3) the same
 * view edits it: every box shows what the entry stores until the user types
 * over it (only the typing goes into `form`), every value row starts as kept
 * — named by where its value comes from, never the value — until the user
 * replaces or removes it, and a member the listing sends no value for says
 * so. The parent applies the row's replace and restore.
 */
export function McpServerFormView({
  data,
  cwd,
  state,
  onStateChange,
  onScopeChange,
  stores,
  busy,
  controlsBusy,
  failure,
  onSubmit,
  onCancel,
  onTrustProject,
  onReplaceRow = noop,
  onRestoreRow = noop,
}: McpServerFormViewProps): JSX.Element {
  const { t } = useI18n();
  const blockId = useId();
  const available = keychainAvailable(stores);
  // An edit of a stored server: its boxes show what the entry stores, and only what the user types goes into `form`.
  const editMode = state.mode === "edit";
  const stored = state.stored;
  // A row whose source the user has not chosen follows the default for its name, with the keychain's availability as it is now.
  const current = useMemo(() => followSourceDefaults(state, available), [state, available]);
  const { form, scope } = current;
  const target = useMemo(() => mcpFormTarget(data, cwd, scope, t), [data, cwd, scope, t]);
  const block = useMemo(() => mcpFormSubmitBlock(current, { data, cwd, stores }), [current, data, cwd, stores]);
  const problems = useMemo(() => formProblems(toFormPayload(current), { mode: current.mode ?? "create", scope }), [current, scope]);
  const preview = useMemo(() => (editMode ? editPreviewRows(current, t) : mcpFormPreviewRows(current, t)), [editMode, current, t]);
  // What each box shows: what the user typed, else what the entry stores.
  const shown = {
    command: form.command ?? stored?.command ?? "",
    args: (form.args ?? stored?.args ?? []).join("\n"),
    cwd: form.cwd ?? stored?.cwd ?? "",
    url: form.url ?? stored?.url ?? "",
    description: form.description ?? stored?.description ?? "",
    timeout: form.timeout ?? stored?.timeout ?? "",
    authProvider: form.authProvider ?? stored?.authProvider ?? "",
  };
  /** Whether a box shows a stored value the listing masked — typed into or not: as long as `•••` is still in what the box shows (the args box writes every line back, the mask included), saving replaces the whole value, and the line stays to say so. */
  const masked = (field: MaskedField): boolean => {
    if (!editMode || stored?.maskedFields.includes(field) !== true) return false;
    const shownValue = shown[field];
    return (Array.isArray(shownValue) ? shownValue.some((line) => line.includes(SECRET_MASK)) : shownValue.includes(SECRET_MASK));
  };
  /** Whether an OAuth member is the entry's own and not typed over: the listing names it without its value. */
  const oauthStored = (member: OAuthMember): boolean => stored?.oauth?.[member] !== undefined && form.oauth?.[member] === undefined;
  /** An OAuth member's box: empty and marked stored while it is the entry's, else what was typed. */
  const oauthBox = (member: OAuthMember) => ({
    value: oauthStored(member) ? "" : form.oauth?.[member] ?? "",
    placeholder: oauthStored(member) ? t("mcpForm.edit.storedValue") : undefined,
  });
  const change = (patch: Partial<McpFormUiState>) => onStateChange({ ...current, ...patch });
  const patchForm = (patch: Partial<McpServerForm>) => change({ form: { ...form, ...patch } });
  const patchOauth = (patch: Partial<McpOAuthForm>) => patchForm({ oauth: { ...(form.oauth ?? {}), ...patch } });
  const canSubmit = !busy && !controlsBusy && block === undefined;
  const submit = () => {
    if (canSubmit) onSubmit(toSaveRequest(current, target.trustFolder));
  };
  /** The local problems of one scalar field, in words. */
  const scalarProblems = (field: string): McpFormProblemText[] => mcpFormFieldProblems(
    problems.filter((problem) => problem.field === field || problem.field.startsWith(`${field}.`)), t,
  );
  const rowHandlers = (kind: McpValueKind, index: number) => ({
    rename: (name: string) => change(renameMcpFormRow(current, kind, index, name, available)),
    setValue: (value: McpValueInput) => change(setMcpFormRowValue(current, kind, index, value)),
    setSource: (source: McpValueSource) => change(setMcpFormRowSource(current, kind, index, source)),
    setScheme: (scheme: KeychainAuthScheme | undefined) => change(setMcpFormRowScheme(current, kind, index, scheme)),
    remove: () => change(removeMcpFormRow(current, kind, index)),
    replace: () => onReplaceRow(kind, index),
    restore: () => onRestoreRow(kind, index),
  });
  const stdio = form.transport === "stdio";
  const taken = block?.kind === "name-taken" ? block : undefined;
  const applySuggestedName = (name: string) => patchForm({ name });
  // An edit's rename that signs the server out of OAuth: said under the name, a warning and not an error.
  const renameWarning = mcpFormRenameWarning(state) ? state.editing : undefined;
  // The refusal itself; a save that timed out carries none, only the sentence under the notice.
  const refused: McpSaveFailureBody | null = failure && !("timedOut" in failure) ? failure : null;
  // A local const, so the narrowed name survives into the button's handler.
  const routeSuggestedName = refused?.reason === "name-taken" ? refused.suggestedName : undefined;
  const failureFields = refused && (refused.reason === "form-invalid" || refused.reason === "secret-invalid") && isMcpFormFieldProblems(refused.fields)
    ? refused.fields
    : undefined;

  return (
    <ConfigDetailStack className="is-fill">
      {/* An edit's title is the pane's, where the add's [Paste | Form] switch stands. */}
      {!editMode && <ConfigDetailTitle>{t("mcp.add.title")}</ConfigDetailTitle>}

      {/* Every field in one group, so a save on its way locks them all; the buttons below lock with `busy` on their own. */}
      <fieldset disabled={busy} className={styles.fields}>
        <ConfigSaveTarget
          value={scope}
          label={t("config.saveTo")}
          options={[
            { value: "global", label: scopeLabel("global", t), disabled: editMode && scope !== "global" },
            { value: "project", label: scopeLabel("project", t), disabled: editMode ? scope !== "project" : target.projectDisabled },
          ]}
          path={target.path === null ? "mcp.json" : displayMcpPath(target.path)}
          disabledReason={target.disabledReason}
          onChange={onScopeChange}
        >
          {target.trustable && onTrustProject && (
            <span className="mcp-config-line">
              <ConfigButton size="small" onClick={onTrustProject}>{t("mcp.trust.trustButton")}</ConfigButton>
            </span>
          )}
          {target.trustFolder && target.trustExplainPath !== null && (
            <p className="mcp-config-line is-warning">{t("mcp.add.trustExplain", { path: displayMcpPath(target.trustExplainPath) })}</p>
          )}
        </ConfigSaveTarget>

        <ConfigField label={t("config.name")}>
          <TextBox
            label={t("config.name")}
            value={form.name}
            invalid={block?.kind === "name" || taken !== undefined}
            onChange={(name) => patchForm({ name })}
          />
          {renameWarning && (
            <span className="mcp-config-line is-warning">{t("mcpForm.edit.renameOAuth", { name: renameWarning.name, next: form.name })}</span>
          )}
        </ConfigField>
        {taken && (
          <span className="mcp-config-line">
            <ConfigButton size="small" onClick={() => applySuggestedName(taken.suggestedName)}>
              {t("mcp.add.useName", { name: revealHiddenCharacters(taken.suggestedName) })}
            </ConfigButton>
          </span>
        )}

        <ConfigField label={t("mcpForm.transport")}>
          <div role="group" aria-label={t("mcpForm.transport")} className={styles.segmented}>
            {(["stdio", "http"] as const).map((transport) => (
              <button
                key={transport}
                type="button"
                aria-pressed={form.transport === transport}
                className={styles.segment}
                onClick={() => patchForm({ transport })}
              >
                {t(transport === "stdio" ? "mcpForm.transport.stdio" : "mcpForm.transport.http")}
              </button>
            ))}
          </div>
        </ConfigField>

        {stdio ? (
          <>
            <ConfigField label={t("mcpForm.field.command")}>
              <TextBox label={t("mcpForm.field.command")} value={shown.command} onChange={(command) => patchForm({ command })} />
              {masked("command") && <span className="mcp-config-line is-warning">{t("mcpForm.edit.maskedValue")}</span>}
            </ConfigField>
            <ConfigField label={t("mcpForm.field.args")}>
              <textarea
                className={`mcp-add-input ${styles.textarea}`}
                aria-label={t("mcpForm.field.args")}
                placeholder={t("mcpForm.field.argsHint")}
                rows={3}
                spellCheck={false}
                value={shown.args}
                onChange={(event) => patchForm({ args: event.target.value.split("\n") })}
              />
              {masked("args") && <span className="mcp-config-line is-warning">{t("mcpForm.edit.maskedValue")}</span>}
            </ConfigField>
            <ConfigField label={t("mcpForm.field.cwd")}>
              <TextBox label={t("mcpForm.field.cwd")} value={shown.cwd} onChange={(cwdValue) => patchForm({ cwd: cwdValue })} />
              {masked("cwd") && <span className="mcp-config-line is-warning">{t("mcpForm.edit.maskedValue")}</span>}
            </ConfigField>
            <ValueList
              title={t("mcpForm.env")}
              addLabel={t("mcpForm.addEnv")}
              rows={current.env}
              kind="env"
              stores={stores}
              available={available}
              editMode={editMode}
              problems={problems}
              onAdd={() => change(addMcpFormRow(current, "env"))}
              handlers={rowHandlers}
            />
          </>
        ) : (
          <>
            <ConfigField label={t("mcpForm.field.url")}>
              <TextBox label={t("mcpForm.field.url")} value={shown.url} onChange={(url) => patchForm({ url })} />
              {masked("url") && <span className="mcp-config-line is-warning">{t("mcpForm.edit.maskedValue")}</span>}
            </ConfigField>
            <ValueList
              title={t("mcpForm.headers")}
              addLabel={t("mcpForm.addHeader")}
              rows={current.headers}
              kind="header"
              stores={stores}
              available={available}
              editMode={editMode}
              problems={problems}
              onAdd={() => change(addMcpFormRow(current, "header"))}
              handlers={rowHandlers}
            />
            {/* pi's rule: auth lives in the user-level file only, so a project server has no provider to send. */}
            {scope === "global" && (
              <ConfigField label={t("mcpForm.authProvider")}>
                <TextBox
                  label={t("mcpForm.authProvider")}
                  value={shown.authProvider}
                  placeholder={t("mcpForm.authProviderPlaceholder")}
                  invalid={scalarProblems("authProvider").length > 0}
                  onChange={(authProvider) => patchForm({ authProvider })}
                />
                <span className="mcp-config-line is-dim">{t("mcpForm.authProviderHint")}</span>
              </ConfigField>
            )}
            <details className={styles.details}>
              <summary>{t("mcpForm.oauth")}</summary>
              <ConfigField label={t("mcpForm.oauth.clientId")}>
                <TextBox label={t("mcpForm.oauth.clientId")} {...oauthBox("clientId")} onChange={(clientId) => patchOauth({ clientId })} />
              </ConfigField>
              <ConfigField label={t("mcpForm.oauth.clientSecret")}>
                <ValueRowEditor
                  kind="oauth-client-secret"
                  ui={current.clientSecret}
                  index={0}
                  available={available}
                  editMode={editMode}
                  problems={problems}
                  showHint
                  handlers={rowHandlers("oauth-client-secret", 0)}
                />
              </ConfigField>
              <ConfigField label={t("mcpForm.oauth.callbackPort")}>
                <WithProblems problems={scalarProblems("oauth.callbackPort")}>
                  {({ invalid, describedBy }) => (
                    <TextBox
                      label={t("mcpForm.oauth.callbackPort")}
                      {...oauthBox("callbackPort")}
                      inputMode="numeric"
                      invalid={invalid}
                      describedBy={describedBy}
                      onChange={(callbackPort) => patchOauth({ callbackPort })}
                    />
                  )}
                </WithProblems>
              </ConfigField>
              <ConfigField label={t("mcpForm.oauth.callbackUrl")}>
                <TextBox label={t("mcpForm.oauth.callbackUrl")} {...oauthBox("callbackUrl")} onChange={(callbackUrl) => patchOauth({ callbackUrl })} />
              </ConfigField>
              <ConfigField label={t("mcpForm.oauth.scope")}>
                <TextBox label={t("mcpForm.oauth.scope")} {...oauthBox("scope")} onChange={(oauthScope) => patchOauth({ scope: oauthScope })} />
              </ConfigField>
              <ConfigField label={t("mcpForm.oauth.clientName")}>
                <TextBox label={t("mcpForm.oauth.clientName")} {...oauthBox("clientName")} onChange={(clientName) => patchOauth({ clientName })} />
              </ConfigField>
              <ConfigField label={t("mcpForm.oauth.metadataUrl")}>
                <TextBox label={t("mcpForm.oauth.metadataUrl")} {...oauthBox("authServerMetadataUrl")} onChange={(authServerMetadataUrl) => patchOauth({ authServerMetadataUrl })} />
              </ConfigField>
              <ConfigField label={t("mcpForm.oauth.registration")}>
                <select
                  className={`mcp-add-input ${styles.select}`}
                  aria-label={t("mcpForm.oauth.registration")}
                  value={oauthStored("clientRegistration") ? STORED_REGISTRATION : form.oauth?.clientRegistration ?? "auto"}
                  onChange={(event) => {
                    const { value } = event.target;
                    if (value !== STORED_REGISTRATION) patchOauth({ clientRegistration: value as McpOAuthForm["clientRegistration"] });
                  }}
                >
                  {oauthStored("clientRegistration") && <option value={STORED_REGISTRATION}>{t("mcpForm.edit.storedValue")}</option>}
                  <option value="auto">{t("mcpForm.oauth.registration.auto")}</option>
                  <option value="cimd">{t("mcpForm.oauth.registration.cimd")}</option>
                  <option value="dcr">{t("mcpForm.oauth.registration.dcr")}</option>
                </select>
              </ConfigField>
            </details>
          </>
        )}

        <ConfigField label={t("mcpForm.field.description")}>
          <TextBox label={t("mcpForm.field.description")} value={shown.description} onChange={(description) => patchForm({ description })} />
        </ConfigField>
        <ConfigField label={t("mcpForm.field.enabled")}>
          <ConfigSwitch checked={form.enabled !== false} label={t("mcpForm.field.enabled")} onChange={(enabled) => patchForm({ enabled })} />
        </ConfigField>
        <ConfigField label={t("mcp.detail.exposure")}>
          <select
            className="mcp-add-input mcp-exposure-select"
            aria-label={t("mcp.detail.exposure")}
            value={form.exposure ?? "codemode"}
            onChange={(event) => patchForm({ exposure: event.target.value as (typeof MCP_EXPOSURE_OPTIONS)[number] })}
          >
            {MCP_EXPOSURE_OPTIONS.map((exposure) => (
              <option key={exposure} value={exposure}>
                {exposure === "codemode"
                  ? t("mcp.exposure.optionDefault", { label: t(MCP_EXPOSURE_SHORT_KEYS[exposure]) })
                  : t(MCP_EXPOSURE_SHORT_KEYS[exposure])}
              </option>
            ))}
          </select>
        </ConfigField>
        <details className={styles.details}>
          <summary>{t("mcpForm.advanced")}</summary>
          <ConfigField label={t("mcpForm.field.timeout")}>
            <WithProblems problems={scalarProblems("timeout")}>
              {({ invalid, describedBy }) => (
                <TextBox
                  label={t("mcpForm.field.timeout")}
                  value={form.timeout ?? stored?.timeout ?? ""}
                  inputMode="numeric"
                  invalid={invalid}
                  describedBy={describedBy}
                  onChange={(timeout) => patchForm({ timeout })}
                />
              )}
            </WithProblems>
          </ConfigField>
          <ConfigField label={t("mcpForm.field.protocol")}>
            <select
              className={`mcp-add-input ${styles.select}`}
              aria-label={t("mcpForm.field.protocol")}
              value={form.protocol ?? stored?.protocol ?? "auto"}
              onChange={(event) => patchForm({ protocol: event.target.value as "auto" | "2026-07-28" })}
            >
              <option value="auto">{t("mcpForm.field.protocolAuto")}</option>
              <option value="2026-07-28">2026-07-28</option>
            </select>
          </ConfigField>
        </details>
      </fieldset>

      <ConfigSectionTitle>{t("mcp.add.preview")}</ConfigSectionTitle>
      <ConfigDetailGrid>
        {preview.map((row, index) => (
          <ConfigDetailGridRow key={`${index}\0${row.label}`} label={row.label} tone={row.tone ? "plain" : undefined} mono={row.mono}>
            {row.tone ? <span className={`mcp-config-line ${row.tone === "warning" ? "is-warning" : "is-dim"}`}>{row.value}</span> : row.value}
          </ConfigDetailGridRow>
        ))}
      </ConfigDetailGrid>

      <div className={styles.actions}>
        <ConfigButton variant="secondary" disabled={busy || controlsBusy} onClick={onCancel}>
          {t("mcpForm.cancel")}
        </ConfigButton>
        <ConfigButton
          variant="primary"
          className="is-pushed-right"
          disabled={!canSubmit}
          aria-busy={busy || undefined}
          aria-describedby={block ? blockId : undefined}
          onClick={submit}
        >
          {editMode
            ? t(busy ? "mcpForm.edit.saving" : "mcpForm.edit.save")
            : busy ? t("mcp.add.adding") : target.trustFolder ? t("mcp.add.buttonTrust") : t("mcp.add.button")}
        </ConfigButton>
      </div>
      {block ? (
        <p id={blockId} className={`mcp-config-line ${block.kind === "scope" || block.kind === "file" ? "is-warning" : "is-dim"}`}>{submitBlockText(block, t)}</p>
      ) : (
        <p className="mcp-config-line is-dim">{t(editMode ? "mcpForm.edit.afterSave" : "mcp.add.afterAdd")}</p>
      )}
      {failure && (
        <div role="alert" className="mcp-add-failure">
          <span className="mcp-config-line is-error">{t("mcp.add.failed")} {mcpFormFailureText(failure, t)}</span>
          {refused?.trustKept && (
            <span className="mcp-config-line is-warning">
              {t("mcp.add.trustKept", { folder: displayMcpPath(refused.trust?.decisionPath ?? cwd ?? "") })}
            </span>
          )}
          {routeSuggestedName && !taken && (
            <span className="mcp-config-line">
              <ConfigButton size="small" onClick={() => applySuggestedName(routeSuggestedName)}>
                {t("mcp.add.useName", { name: revealHiddenCharacters(routeSuggestedName) })}
              </ConfigButton>
            </span>
          )}
          {failureFields && failureFields.length > 0 && (
            <ul className="mcp-add-notes">
              {mcpFormFieldProblems(failureFields, t).map((problem) => (
                <li key={problem.field} className="mcp-add-note is-error">{problem.field}: {problem.text}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </ConfigDetailStack>
  );
}

/** A one-line box in the add pane's style. */
function TextBox({
  label,
  value,
  onChange,
  invalid = false,
  describedBy,
  placeholder,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
  inputMode?: "text" | "numeric" | "url";
}) {
  return (
    <input
      className="mcp-add-input"
      type="text"
      aria-label={label}
      value={value}
      placeholder={placeholder}
      autoComplete="off"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      inputMode={inputMode}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** A control and, under it, why its value cannot be used; the control is told it is invalid and what explains it. */
function WithProblems({ problems, children }: { problems: readonly McpFormProblemText[]; children: (state: { invalid: boolean; describedBy: string | undefined }) => ReactNode }) {
  const id = useId();
  const invalid = problems.length > 0;
  return (
    <>
      {children({ invalid, describedBy: invalid ? id : undefined })}
      {invalid && <span id={id} className="mcp-config-line is-error">{problems.map((problem) => problem.text).join(" ")}</span>}
    </>
  );
}

/** How one row is changed, as the view binds its helpers to the row's kind and index. */
interface RowHandlers {
  rename: (name: string) => void;
  setValue: (value: McpValueInput) => void;
  setSource: (source: McpValueSource) => void;
  setScheme: (scheme: KeychainAuthScheme | undefined) => void;
  remove: () => void;
  /** An edit: opens a kept row for input. */
  replace: () => void;
  /** An edit: keeps a row marked for removal after all. */
  restore: () => void;
}

/**
 * The env vars or the headers: a title, the rows, and the button that adds
 * one. Under it, one line when the keychain cannot be chosen yet: the stores
 * are still being asked, or the login keychain is not available on this host.
 */
function ValueList({
  title,
  addLabel,
  rows,
  kind,
  stores,
  available,
  editMode,
  problems,
  onAdd,
  handlers,
}: {
  title: string;
  addLabel: string;
  rows: readonly McpFormUiRow[];
  kind: "env" | "header";
  stores: McpFormStores | null;
  available: boolean;
  /** Whether the form edits a stored server. */
  editMode: boolean;
  problems: readonly McpFormFieldProblem[];
  onAdd: () => void;
  /** The change handlers of the row at an index (`rowHandlers()` of the view). */
  handlers: (kind: McpValueKind, index: number) => RowHandlers;
}) {
  const { t } = useI18n();
  // One sentence about the keychain under the first row that uses it, not under each.
  const firstKeychain = rows.findIndex((ui) => ui.row.value.source === "keychain");
  const storeLine = stores === null ? t("mcpForm.blocked.storeLoading") : available ? null : t("mcpForm.source.keychainUnavailable");
  return (
    <div className={styles.block}>
      <span className={styles.blockTitle}>{title}</span>
      {rows.length > 0 && (
        <div className={styles.rows}>
          {rows.map((ui, index) => (
            <ValueRowEditor
              key={ui.key}
              kind={kind}
              ui={ui}
              index={index}
              available={available}
              editMode={editMode}
              problems={problems}
              showHint={firstKeychain === index}
              handlers={handlers(kind, index)}
            />
          ))}
        </div>
      )}
      <div>
        <ConfigButton size="small" onClick={onAdd}>{addLabel}</ConfigButton>
      </div>
      {storeLine && <span className="mcp-config-line is-dim">{storeLine}</span>}
    </div>
  );
}

/**
 * One env var, header or the client secret: its name, its value in the box
 * its source takes (a password box for a keychain secret or a literal under a
 * secret-like name), its source, and a button to remove it (the client secret
 * is one row of the OAuth block, with neither). An Authorization header read
 * from the keychain also says how it sends the secret. What is wrong with the
 * name or the value is said under each.
 *
 * An edit's stored row (`ui.edit`) is shown as loaded until the user replaces
 * it: kept, with where its value comes from in the box's place, its name read-
 * only (the entry holds the key) and Replace / Remove instead of the source;
 * or marked for removal, dimmed, with Keep to take the mark back. A keychain
 * row replaced but not typed into is told to keep the stored item.
 */
function ValueRowEditor({
  kind,
  ui,
  index,
  available,
  editMode,
  problems,
  showHint,
  handlers,
}: {
  kind: McpValueKind;
  ui: McpFormUiRow;
  index: number;
  available: boolean;
  /** Whether the form edits a stored server. */
  editMode: boolean;
  problems: readonly McpFormFieldProblem[];
  /** Whether this row carries the keychain sentence for its list. */
  showHint: boolean;
  handlers: RowHandlers;
}) {
  const { t } = useI18n();
  const nameProblemsId = useId();
  const valueProblemsId = useId();
  const { rename, setValue, setSource, setScheme, remove, replace, restore } = handlers;
  const { key, value } = ui.row;
  const withName = kind !== "oauth-client-secret";
  // An edit's stored row as loaded: kept or marked for removal; absent for a row typed into this form.
  const storedRow = ui.edit;
  const prefix = kind === "oauth-client-secret" ? "oauth.clientSecret" : `${kind === "env" ? "env" : "headers"}[${index}]`;
  const own = problems.filter((problem) => problem.field === prefix || problem.field.startsWith(`${prefix}.`));
  // A row nobody has filled yet shows no problem: the empty "Add header" row is a starting point, not an error.
  const started = !withName || key.trim() !== "";
  const shown = started ? own : [];
  const nameTexts = mcpFormFieldProblems(shown.filter((problem) => problem.field.startsWith(`${prefix}.key`)), t);
  const valueTexts = mcpFormFieldProblems(shown.filter((problem) => !problem.field.startsWith(`${prefix}.key`)), t);
  const sendsScheme = defaultSchemeFor(kind, key) !== undefined && value.source === "keychain";
  const valueLabel = withName ? t("mcpForm.row.value") : t("mcpForm.oauth.clientSecret");
  // A keychain row of an edit the user opened for input (replaced, or the source picked) but not typed into: empty keeps the item the entry references. A row nobody touched is not one: a new form's client secret follows the keychain by default.
  const keepsStored = editMode && ui.replaced === true && value.source === "keychain" && (value.secret === undefined || value.secret === "");
  const rowClass = withName ? styles.row : `${styles.row} ${styles.rowWithoutName}`;

  return (
    <div className={storedRow?.op === "remove" ? `${rowClass} ${styles.rowRemoved}` : rowClass}>
      {withName && (
        <div className={`${styles.cell} ${styles.name}`}>
          <input
            className="mcp-add-input"
            type="text"
            aria-label={t("mcpForm.row.name")}
            value={key}
            readOnly={storedRow !== undefined}
            aria-readonly={storedRow !== undefined || undefined}
            title={storedRow?.op === "keep" ? t("mcpForm.edit.nameReadOnly") : undefined}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-invalid={nameTexts.length > 0 || undefined}
            aria-describedby={nameTexts.length > 0 ? nameProblemsId : undefined}
            onChange={(event) => rename(event.target.value)}
          />
          {nameTexts.length > 0 && (
            <span id={nameProblemsId} className="mcp-config-line is-error">{nameTexts.map((problem) => problem.text).join(" ")}</span>
          )}
        </div>
      )}
      <div className={`${styles.cell} ${styles.value}`}>
        {storedRow?.op === "keep" ? (
          <>
            {(() => {
              const kept = keptText(storedRow.kept, t);
              return <span className={kept.warning ? `${styles.tag} ${styles.tagWarning}` : styles.tag}>{kept.text}</span>;
            })()}
            {withName && <span className="mcp-config-line is-dim">{t("mcpForm.edit.nameReadOnly")}</span>}
          </>
        ) : storedRow?.op === "remove" ? (
          <span className="mcp-config-line is-dim">{t("mcpForm.edit.removedRow")}</span>
        ) : (
          <>
            <ValueBox
              kind={kind}
              rowKey={key}
              value={value}
              carried={ui.carriedSecret}
              label={valueLabel}
              invalid={valueTexts.length > 0}
              describedBy={valueTexts.length > 0 ? valueProblemsId : undefined}
              onChange={setValue}
            />
            {keepsStored && <span className="mcp-config-line is-dim">{t("mcpForm.edit.emptyKeepsStored")}</span>}
          </>
        )}
        {valueTexts.length > 0 && (
          <span id={valueProblemsId} className="mcp-config-line is-error">{valueTexts.map((problem) => problem.text).join(" ")}</span>
        )}
        {sendsScheme && (
          <label className={styles.scheme}>
            <span>{t("mcpForm.scheme")}</span>
            <select
              className={`mcp-add-input ${styles.select}`}
              aria-label={t("mcpForm.scheme")}
              value={value.source === "keychain" ? value.scheme ?? "" : ""}
              onChange={(event) => setScheme(event.target.value ? (event.target.value as KeychainAuthScheme) : undefined)}
            >
              <option value="">{t("mcpForm.scheme.none")}</option>
              {KEYCHAIN_AUTH_SCHEMES.map((scheme) => (
                <option key={scheme} value={scheme}>{t(`mcpForm.scheme.${scheme}`)}</option>
              ))}
            </select>
          </label>
        )}
        {showHint && <span className="mcp-config-line is-dim">{t("mcpForm.source.keychainHint")}</span>}
      </div>
      {storedRow === undefined ? (
        <div className={`${styles.cell} ${styles.source}`}>
          <select
            className={`mcp-add-input ${styles.select}`}
            aria-label={t("mcpForm.row.source")}
            value={value.source}
            onChange={(event) => setSource(event.target.value as McpValueSource)}
          >
            <option value="keychain" disabled={!available} title={!available ? t("mcpForm.source.keychainUnavailable") : undefined}>
              {t("mcpForm.source.keychain")}
            </option>
            <option value="literal">{t("mcpForm.source.literal")}</option>
            <option value="env">{t("mcpForm.source.env")}</option>
            <option value="command">{t("mcpForm.source.command")}</option>
          </select>
        </div>
      ) : (
        <div className={styles.rowActions}>
          {storedRow.op === "keep" ? (
            <>
              <ConfigButton size="small" onClick={replace}>{t("mcpForm.edit.replace")}</ConfigButton>
              <ConfigButton size="small" onClick={remove}>{t("mcpForm.edit.remove")}</ConfigButton>
            </>
          ) : (
            <ConfigButton size="small" onClick={restore}>{t("mcpForm.edit.restoreRow")}</ConfigButton>
          )}
        </div>
      )}
      {withName && storedRow === undefined && (
        <button type="button" className={styles.remove} aria-label={t("mcpForm.row.remove")} title={t("mcpForm.row.remove")} onClick={remove}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </div>
  );
}

/** The value box of the row's source: a password box for a keychain secret, a literal under a secret-like name or a carried secret; the variable's name; or the command. */
function ValueBox({
  kind,
  rowKey,
  value,
  carried,
  label,
  invalid,
  describedBy,
  onChange,
}: {
  kind: McpValueKind;
  rowKey: string;
  value: McpValueInput;
  carried?: boolean;
  label: string;
  invalid: boolean;
  describedBy: string | undefined;
  onChange: (value: McpValueInput) => void;
}) {
  const { t } = useI18n();
  const described = { "aria-invalid": invalid || undefined, "aria-describedby": describedBy } as const;
  if (value.source === "literal" || value.source === "keychain") {
    const secret = value.source === "keychain";
    const text = value.source === "literal" ? value.text : value.secret ?? "";
    const password = secret || valueIsSecret(kind, rowKey, value, carried);
    return (
      <input
        className="mcp-add-input"
        type={password ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={password ? t("mcpForm.source.secretPlaceholder") : undefined}
        value={text}
        {...described}
        onChange={(event) => onChange(secret ? { ...value, secret: event.target.value } : { source: "literal", text: event.target.value })}
      />
    );
  }
  if (value.source === "env") {
    return (
      <input
        className="mcp-add-input"
        type="text"
        aria-label={t("mcpForm.source.envName")}
        placeholder={rowKey || t("mcpForm.source.envName")}
        value={value.variable}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        {...described}
        onChange={(event) => onChange({ source: "env", variable: event.target.value })}
      />
    );
  }
  return (
    <textarea
      className={`mcp-add-input ${styles.textarea}`}
      rows={2}
      aria-label={t("mcpForm.source.command")}
      placeholder={t("mcpForm.source.commandText")}
      spellCheck={false}
      value={value.command}
      {...described}
      onChange={(event) => onChange({ source: "command", command: event.target.value })}
    />
  );
}

/** A kept row's value as the listing names where it comes from: the tag's text, and whether it is a warning — an env row whose variable Pi Web's environment does not set, which would connect with an empty value — rather than a plain tag. */
function keptText(kept: McpFormKeptSource | undefined, t: Translate): { text: string; warning: boolean } {
  switch (kept?.source) {
    case "keychain": return {
      text: kept.service !== undefined && kept.account !== undefined
        ? t("mcpForm.tag.keychain", { service: kept.service, account: kept.account })
        : t("mcpForm.edit.kept"),
      warning: false,
    };
    case "keychain-custom": return { text: t("mcpForm.tag.keychainCustom"), warning: false };
    case "env": return kept.variable !== undefined
      ? { text: t(kept.unset === true ? "mcpForm.tag.variableUnset" : "mcpForm.tag.env", { variable: kept.variable }), warning: kept.unset === true }
      : { text: t("mcpForm.edit.kept"), warning: false };
    case "command": return { text: t("mcpForm.tag.command"), warning: false };
    case "literal": return { text: t("mcpForm.tag.literal"), warning: false };
    default: return { text: t("mcpForm.edit.kept"), warning: false };
  }
}

/** What a kept or removed row's value holds as the preview helper lists it; nothing the user can type, and nothing it masks. */
const PREVIEW_MARK = "\u0000";

/**
 * What an edit's save will write, through `mcpFormPreviewRows()`: the boxes
 * as the page shows them (what was typed, else what the entry stores), and
 * every kept or removed row in its place with its line, where the helper
 * lists a set row's source. The helper reads set rows alone, so a stored row
 * goes in as a command holding a marker and the marker is swapped for its
 * line on the way out. A keychain row the user replaced but did not type a
 * secret into goes in the same way: the route keeps the stored item for it,
 * so no reference is previewed, only the line that says so.
 */
function editPreviewRows(state: McpFormUiState, t: Translate): McpFormPreviewRow[] {
  const { form, stored } = state;
  const lines = new Map<string, McpFormPreviewRow>();
  /**
   * The row as the preview helper lists it: a set row as it is; a kept or removed row as a marker swapped for its line on the way out; and a
   * keychain row replaced but not typed into the same way — the route keeps the stored item for it, so no reference is previewed, only the line.
   */
  const marked = (kind: McpValueKind, ui: McpFormUiRow): McpFormUiRow => {
    const label = configFieldPath(ui.row.key ? { kind, name: ui.row.key } : { kind });
    let line: McpFormPreviewRow | undefined;
    if (ui.edit?.op === "remove") {
      line = { label, value: t("mcpForm.edit.removedRow"), tone: "dim" };
    } else if (ui.edit?.op === "keep") {
      const kept = keptText(ui.edit.kept, t);
      line = { label, value: kept.text, tone: kept.warning ? "warning" : "dim" };
    } else if (ui.replaced === true && ui.row.value.source === "keychain" && (ui.row.value.secret === undefined || ui.row.value.secret === "")) {
      line = { label, value: t("mcpForm.edit.emptyKeepsStored"), tone: "dim" };
    }
    if (line === undefined) return ui;
    const marker = `${PREVIEW_MARK}${lines.size}`;
    lines.set(`!${marker}`, line);
    return { ...ui, row: { ...ui.row, value: { source: "command", command: marker } } };
  };
  const merged: McpFormUiState = {
    ...state,
    form: {
      ...form,
      ...(form.command === undefined && stored?.command !== undefined ? { command: stored.command } : {}),
      ...(form.args === undefined && stored?.args !== undefined ? { args: stored.args } : {}),
      ...(form.cwd === undefined && stored?.cwd !== undefined ? { cwd: stored.cwd } : {}),
      ...(form.url === undefined && stored?.url !== undefined ? { url: stored.url } : {}),
      ...(form.authProvider === undefined && stored?.authProvider !== undefined ? { authProvider: stored.authProvider } : {}),
    },
  };
  const previewState: McpFormUiState = form.transport === "stdio"
    ? { ...merged, env: state.env.map((ui) => marked("env", ui)) }
    : { ...merged, headers: state.headers.map((ui) => marked("header", ui)), clientSecret: marked("oauth-client-secret", state.clientSecret) };
  return mcpFormPreviewRows(previewState, t).map((row) => lines.get(row.value) ?? row);
}
