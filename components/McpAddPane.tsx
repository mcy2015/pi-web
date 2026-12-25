"use client";

import { useEffect, useRef, useState, type JSX } from "react";
import type { McpResponse, McpScope, McpServerInfo, ProjectTrustStatus } from "@/lib/api-types";
import { useI18n } from "@/hooks/useI18n";
import type { McpSaveSuccessBody } from "@/lib/mcp-form-route";
import { revealHiddenCharacters } from "@/lib/mcp-server-display";
import { McpAddServer, type McpAddActionRequest } from "./McpAddServer";
import type { McpAddDraft } from "./mcp-add-helpers";
import type { McpActionFailure } from "./mcp-config-helpers";
import { McpServerFormView } from "./McpServerForm";
import { fetchMcpFormStores, postMcpSave, type McpSaveOutcome } from "./mcp-server-form-client";
import {
  emptyMcpFormUi,
  formOutcomeActions,
  mcpFormEditValuesChanged,
  mcpFormUiFromServer,
  replaceMcpFormRow,
  restoreMcpFormRow,
  toSaveRequest,
  type McpFormFailure,
  type McpFormStores,
  type McpFormUiState,
} from "./mcp-server-form-helpers";
import { ConfigDetailTitle } from "./SettingsUi";
import styles from "./McpAddPane.module.css";

// Settings › MCP's add pane since M3: the paste pane (`McpAddServer`, as it
// was) and the form (`McpServerFormView`) behind one [Paste | Form] switch,
// the mode remembered in localStorage, read once with the first render. The
// pane owns what the two share — the scope the server is saved in — and the
// form's state, so a switch back to the paste keeps what was typed, and a
// save that worked resets it; an edit to the form drops the last refusal.
// The form's save is sent from here (`postMcpSave()`), never aborted: its
// answer goes to the panel as an Add's does (`onSaved`, `mcpFormSavedPlan()`);
// a refusal or a timeout keeps the form and has the panel reload the listing
// (`onFailed`), and the folder's trust in either answer reaches the page
// (`onTrustChanged`).
//
// Given `editing`, the pane is the same form opened on a stored server (plan
// §6.3) instead of an add: no switch — the entry's name stands where it did,
// the form's own Add title left out — the scope the entry's, and every value
// row kept as the listing shows it. Cancel hands the close to the panel
// (`onCancel`), a save that worked to `onEdited` with the entry as it was
// loaded and whether the request set a value a connection uses; nothing is
// remembered, nothing switched, the form is not reset.
// The paste is not reachable, and the mode is left alone.

/** How a server is added: pasted from another client's text, or typed into the form. */
export type McpAddMode = "paste" | "form";

export const MCP_ADD_MODE_STORAGE_KEY = "pi-web:mcp-add-mode";

const MODES: readonly McpAddMode[] = ["paste", "form"];

/** The mode the last add used; anything else, a missing store or one that cannot be read, is the paste. */
export function readMcpAddMode(storage?: Pick<Storage, "getItem">): McpAddMode {
  try {
    const read = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    return read?.getItem(MCP_ADD_MODE_STORAGE_KEY) === "form" ? "form" : "paste";
  } catch {
    return "paste";
  }
}

/** Remembers the mode for the next add; a convenience, so a store that cannot be written is no error. */
export function writeMcpAddMode(mode: McpAddMode, storage?: Pick<Storage, "setItem">): void {
  try {
    const write = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    write?.setItem(MCP_ADD_MODE_STORAGE_KEY, mode);
  } catch {
    // Best effort: the mode is remembered or it is not.
  }
}

// ---------------------------------------------------------------------------
// An edit of a stored server, as the pane's callbacks name it

/** The key the form's state follows in an edit: the entry's content key and name, so the form opens over again on another entry (or the same one renamed), and stays as typed while the listing reloads under it. Null for a create. */
export function mcpFormEditingKey(editing: McpServerInfo | undefined): string | null {
  return editing ? `${editing.configKey}\0${editing.name}` : null;
}

/** The form's state as the pane opens it: the listing's entry for an edit (every value row kept), else a new server's empty form in the pane's scope. */
export function mcpFormOpeningState(editing: McpServerInfo | undefined, scope: McpScope | undefined): McpFormUiState {
  return editing ? mcpFormUiFromServer(editing) : emptyMcpFormUi(scope ?? "global");
}

/** What the form's Cancel does: an edit hands the close to the panel and nothing else — no mode remembered, no switch to the paste; a create switches back to the paste, as before. */
export function mcpFormCancelActions(editing: McpServerInfo | undefined): { close: boolean; switchTo?: McpAddMode } {
  return editing ? { close: true } : { close: false, switchTo: "paste" };
}

/** What a form save's answer has the pane do, whichever mode it was sent in. */
export interface McpFormSaveActions {
  /** A create that worked: the body for `onSaved`, once the form is reset. */
  saved?: McpSaveSuccessBody;
  /** An edit that worked: the body for `onEdited`, with the entry it was opened on and whether the request set a value a connection uses (the listing cannot tell a rotation from an unchanged value, so the request says it); the form keeps what was typed, for the panel to close. */
  edited?: { body: McpSaveSuccessBody; previous: McpServerInfo; valuesChanged: boolean };
  /** Why the save did not land as far as the page knows — the route's refusal, or that no answer came within the wait — for the form's notice and `onFailed`; null when it worked. */
  failure: McpFormFailure | null;
  /** The folder's trust as a refusal carries it, for `onTrustChanged` (a success's travels in its body). */
  trust?: ProjectTrustStatus;
}

/**
 * The pane's moves for a save's answer: a create that worked resets the form
 * and hands the overview to the panel (`onSaved`); an edit that worked hands
 * it the body, the entry as loaded and whether the request carried a change a
 * connection uses (`mcpFormEditValuesChanged()` of the request's form — the
 * signal the listing alone misses, a keychain rotation included), the form
 * left as typed; a refusal or a timeout is shown in the form and handed to
 * `onFailed` with its reason, the folder's trust in a refusal reaching the
 * page either way.
 */
export function mcpFormSaveActions(outcome: McpSaveOutcome, editing: McpServerInfo | undefined, request?: SaveRequest): McpFormSaveActions {
  if (outcome.ok) {
    return editing
      // Without the request (a caller that sent none), nothing was set: no Test to ask for.
      ? { edited: { body: outcome.data, previous: editing, valuesChanged: request !== undefined && mcpFormEditValuesChanged(request.form) }, failure: null }
      : { saved: outcome.data, failure: null };
  }
  const { trust } = formOutcomeActions(outcome);
  const failure: McpFormFailure = outcome.timedOut ? { timedOut: true } : outcome.failure;
  return { failure, ...(trust ? { trust } : {}) };
}

export interface McpAddPaneProps {
  data: McpResponse;
  cwd: string | null;
  draft: McpAddDraft;
  busy: boolean;
  controlsBusy: boolean;
  failure: McpActionFailure | null;
  onDraftChange: (draft: McpAddDraft) => void;
  onSubmit: (request: McpAddActionRequest) => void;
  onTrustProject?: () => void;
  /** A form save succeeded: the body is McpSaveSuccessBody (overview + saved + …). */
  onSaved: (body: McpSaveSuccessBody) => void;
  /** A form save did not land as far as the page knows (refused, or no answer within the wait): the panel reloads the listing, as after any refused change, told why. */
  onFailed?: (failure: McpFormFailure | null) => void;
  /** The folder's trust as a save's answer carries it (after a project write, or a trusting step that could not be taken back). */
  onTrustChanged?: (status: ProjectTrustStatus) => void;
  /** The form's save request is on its way / done. */
  onBusyChange: (busy: boolean) => void;
  /** For tests: the segmented control's first mode. Given, nothing is read from — and until a switch, nothing written to — localStorage. */
  initialMode?: McpAddMode;
  /** The pane edits this stored server (plan §6.3) instead of adding one: no switch, the form opened on the entry, saved under its own scope. */
  editing?: McpServerInfo;
  /** An edit's Cancel: the panel closes the editor. A create's Cancel switches back to the paste, as before. */
  onCancel?: () => void;
  /** An edit's save succeeded: the body, the entry as it was loaded, and whether the request set a value a connection uses (so the panel Tests after a rotation too, which the listing alone cannot tell). A create's goes to `onSaved`. */
  onEdited?: (body: McpSaveSuccessBody, previous: McpServerInfo, valuesChanged: boolean) => void;
}

/** The request the form's Add sends, as `McpServerFormProps.onSubmit` takes it. */
type SaveRequest = ReturnType<typeof toSaveRequest>;

export function McpAddPane({
  data,
  cwd,
  draft,
  busy,
  controlsBusy,
  failure,
  onDraftChange,
  onSubmit,
  onTrustProject,
  onSaved,
  onFailed,
  onTrustChanged,
  onBusyChange,
  initialMode,
  editing,
  onCancel,
  onEdited,
}: McpAddPaneProps): JSX.Element {
  const { t } = useI18n();
  // The mode the last add used, read with the first render so the pane never shows the other one for a frame.
  const [mode, setMode] = useState<McpAddMode>(() => initialMode ?? readMcpAddMode());
  // The scope is the pane's, so the two modes agree on it. Undefined until it is picked or comes
  // from the paste's draft: the paste then keeps its own hint (`pi mcp add -l`), the form shows global.
  const [scope, setScope] = useState<McpScope | undefined>(draft.scope);
  // An edit is saved where its entry lives; the pane's scope is a create's.
  const formScope: McpScope = editing?.scope ?? scope ?? "global";
  // The form's state lives here, so switching back to the paste does not lose what was typed; an edit opens on the listing's entry.
  const [formState, setFormState] = useState<McpFormUiState>(() => mcpFormOpeningState(editing, scope));
  // Which entry the form is open on (null: a new server).
  const editingKey = mcpFormEditingKey(editing);
  const [openedKey, setOpenedKey] = useState(editingKey);
  // Whether the login keychain can be written; null until `GET /api/mcp/form` answered, and on any failure too.
  const [stores, setStores] = useState<McpFormStores | null>(null);
  const storesRequestedRef = useRef(false);
  const [formFailure, setFormFailure] = useState<McpFormFailure | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  // Opened over on another entry, or back on a new server — the same instance serves the add and an
  // edit —: the form starts over from what the pane was given, and the last refusal is not about it.
  if (openedKey !== editingKey) {
    setOpenedKey(editingKey);
    setFormState(mcpFormOpeningState(editing, scope));
    setFormFailure(null);
  }

  // The stores are asked for once, the first time the form is shown (an edit opens on it); the answer is kept for the next times.
  useEffect(() => {
    if ((mode !== "form" && editingKey === null) || storesRequestedRef.current) return;
    storesRequestedRef.current = true;
    // A failed fetch reads as an unavailable keychain (no reason to name), not as still loading.
    void fetchMcpFormStores().then((fetched) => setStores(fetched ?? { stores: { keychain: { available: false } } }));
  }, [mode, editingKey]);

  const changeScope = (next: McpScope) => {
    // An edit is saved where its entry lives.
    if (editing) return;
    setScope(next);
    setFormFailure(null);
    setFormState((state) => (state.scope === next ? state : { ...state, scope: next }));
  };

  const switchMode = (next: McpAddMode) => {
    if (next === mode) return;
    writeMcpAddMode(next);
    if (next === "paste") {
      // The paste's save target follows the pane's scope, once there is one.
      if (scope !== undefined) onDraftChange({ ...draft, scope });
    } else {
      // The paste's own pick, else the scope the form had.
      if (draft.scope !== undefined) changeScope(draft.scope);
    }
    setMode(next);
  };

  const submitForm = async (request: SaveRequest) => {
    if (formBusy) return;
    setFormBusy(true);
    onBusyChange(true);
    try {
      const outcome = await postMcpSave(request, cwd);
      const actions = mcpFormSaveActions(outcome, editing, request);
      if (actions.failure && actions.trust) onTrustChanged?.(actions.trust);
      if (actions.saved) {
        setFormState(emptyMcpFormUi(request.scope));
        onSaved(actions.saved);
      }
      if (actions.edited) onEdited?.(actions.edited.body, actions.edited.previous, actions.edited.valuesChanged);
      setFormFailure(actions.failure);
      if (actions.failure) onFailed?.(actions.failure);
    } finally {
      setFormBusy(false);
      onBusyChange(false);
    }
  };

  // The state the form renders: the scope the pane owns, never a render behind it.
  const form = formState.scope === formScope ? formState : { ...formState, scope: formScope };

  const cancelForm = () => {
    const actions = mcpFormCancelActions(editing);
    if (actions.switchTo !== undefined) switchMode(actions.switchTo);
    if (actions.close) onCancel?.();
  };

  return (
    <div className={styles.pane}>
      {editing ? (
        // Where the switch stands for an add, the entry's name; the form under it is the same, its own Add title left out.
        <ConfigDetailTitle>{t("mcpForm.edit.title", { name: revealHiddenCharacters(editing.name) })}</ConfigDetailTitle>
      ) : (
        <div className={styles.segmented}>
          {MODES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={mode === option}
              className={styles.segment}
              onClick={() => switchMode(option)}
            >
              {t(option === "paste" ? "mcpForm.mode.paste" : "mcpForm.mode.form")}
            </button>
          ))}
        </div>
      )}
      {!editing && mode === "paste" ? (
        <McpAddServer
          data={data}
          cwd={cwd}
          draft={draft}
          busy={busy}
          controlsBusy={controlsBusy}
          failure={failure}
          onDraftChange={onDraftChange}
          onSubmit={onSubmit}
          onTrustProject={onTrustProject}
        />
      ) : (
        <McpServerFormView
          data={data}
          cwd={cwd}
          state={form}
          onStateChange={(next) => {
            setFormState(next);
            // What was refused was about the form as it stood.
            setFormFailure(null);
          }}
          onReplaceRow={(kind, index) => {
            setFormState((current) => replaceMcpFormRow(current, kind, index));
            setFormFailure(null);
          }}
          onRestoreRow={(kind, index) => {
            setFormState((current) => restoreMcpFormRow(current, kind, index));
            setFormFailure(null);
          }}
          onScopeChange={changeScope}
          stores={stores}
          busy={formBusy}
          controlsBusy={controlsBusy || busy}
          failure={formFailure}
          onSubmit={(request) => void submitForm(request)}
          onCancel={cancelForm}
          onTrustProject={onTrustProject}
        />
      )}
    </div>
  );
}
