"use client";

import { useEffect, useRef, useState, type JSX } from "react";
import type { McpResponse, McpScope, ProjectTrustStatus } from "@/lib/api-types";
import { useI18n } from "@/hooks/useI18n";
import type { McpSaveSuccessBody } from "@/lib/mcp-form-route";
import { McpAddServer, type McpAddActionRequest } from "./McpAddServer";
import type { McpAddDraft } from "./mcp-add-helpers";
import type { McpActionFailure } from "./mcp-config-helpers";
import { McpServerFormView } from "./McpServerForm";
import { fetchMcpFormStores, postMcpSave } from "./mcp-server-form-client";
import {
  emptyMcpFormUi,
  formOutcomeActions,
  toSaveRequest,
  type McpFormFailure,
  type McpFormStores,
  type McpFormUiState,
} from "./mcp-server-form-helpers";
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
  /** A form save did not land as far as the page knows (refused, or no answer within the wait): the panel reloads the listing, as after any refused change. */
  onFailed?: () => void;
  /** The folder's trust as a save's answer carries it (after a project write, or a trusting step that could not be taken back). */
  onTrustChanged?: (status: ProjectTrustStatus) => void;
  /** The form's save request is on its way / done. */
  onBusyChange: (busy: boolean) => void;
  /** For tests: the segmented control's first mode. Given, nothing is read from — and until a switch, nothing written to — localStorage. */
  initialMode?: McpAddMode;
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
}: McpAddPaneProps): JSX.Element {
  const { t } = useI18n();
  // The mode the last add used, read with the first render so the pane never shows the other one for a frame.
  const [mode, setMode] = useState<McpAddMode>(() => initialMode ?? readMcpAddMode());
  // The scope is the pane's, so the two modes agree on it. Undefined until it is picked or comes
  // from the paste's draft: the paste then keeps its own hint (`pi mcp add -l`), the form shows global.
  const [scope, setScope] = useState<McpScope | undefined>(draft.scope);
  const formScope: McpScope = scope ?? "global";
  // The form's state lives here, so switching back to the paste does not lose what was typed.
  const [formState, setFormState] = useState<McpFormUiState>(() => emptyMcpFormUi(formScope));
  // Whether the login keychain can be written; null until `GET /api/mcp/form` answered, and on any failure too.
  const [stores, setStores] = useState<McpFormStores | null>(null);
  const storesRequestedRef = useRef(false);
  const [formFailure, setFormFailure] = useState<McpFormFailure | null>(null);
  const [formBusy, setFormBusy] = useState(false);

  // The stores are asked for once, the first time the form is shown; the answer is kept for the next times.
  useEffect(() => {
    if (mode !== "form" || storesRequestedRef.current) return;
    storesRequestedRef.current = true;
    // A failed fetch reads as an unavailable keychain (no reason to name), not as still loading.
    void fetchMcpFormStores().then((fetched) => setStores(fetched ?? { stores: { keychain: { available: false } } }));
  }, [mode]);

  const changeScope = (next: McpScope) => {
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
      const actions = formOutcomeActions(outcome);
      if (actions.trust && !outcome.ok) onTrustChanged?.(actions.trust);
      if (outcome.ok) {
        setFormFailure(null);
        setFormState(emptyMcpFormUi(request.scope));
        onSaved(outcome.data);
      } else {
        setFormFailure(outcome.timedOut ? { timedOut: true } : outcome.failure);
      }
      if (actions.failed) onFailed?.();
    } finally {
      setFormBusy(false);
      onBusyChange(false);
    }
  };

  // The state the form renders: the scope the pane owns, never a render behind it.
  const form = formState.scope === formScope ? formState : { ...formState, scope: formScope };

  return (
    <div className={styles.pane}>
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
      {mode === "paste" ? (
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
          onScopeChange={changeScope}
          stores={stores}
          busy={formBusy}
          controlsBusy={controlsBusy || busy}
          failure={formFailure}
          onSubmit={(request) => void submitForm(request)}
          onCancel={() => switchMode("paste")}
          onTrustProject={onTrustProject}
        />
      )}
    </div>
  );
}
