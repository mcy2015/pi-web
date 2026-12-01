"use client";

import { useEffect, useState, type FormEvent, type JSX } from "react";
import { useI18n } from "@/hooks/useI18n";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { errorMessage } from "@/lib/errors";
import { ConfigButton } from "./SettingsUi";

export interface WorkspaceRootsSettingsProps {
  /** The open project's root; without a project there are no folders to list. */
  cwd: string | null;
}

// The text of a root as stored: the form the user typed and the file explorer shows.
const ROOT_STYLE = { fontFamily: "var(--font-mono)", overflowWrap: "anywhere", minWidth: 0 } as const;

/** `GET /api/harness/workspace-roots?cwd=…` */
interface WorkspaceRootsResponse {
  success: true;
  data: { roots: string[]; projectKey: string; projectRoot: string };
}

/** `PUT /api/harness/workspace-roots` */
interface WorkspaceRootsSaveResponse {
  success: true;
  data: { roots: string[] };
}

/**
 * Settings › General › Workspace folders: the extra folders the open project
 * may browse besides its own root (lib/harness/workspace-roots.ts), each with
 * a Remove, and a box to add another by path. Every write sends the whole
 * list, so removing keeps the order; the server answers with what it stored
 * (`~` expanded, the path normalized), which replaces the list shown. The
 * project key comes from the GET, which the server derives from `cwd`.
 */
export function WorkspaceRootsSettings({ cwd }: WorkspaceRootsSettingsProps): JSX.Element | null {
  const { t } = useI18n();
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [roots, setRoots] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    if (cwd === null) return;
    let cancelled = false;
    setLoading(true);
    setProjectKey(null);
    setRoots([]);
    setLoadError(null);
    setAddError(null);
    setRemoveError(null);
    setInput("");
    void (async () => {
      try {
        const response = await fetch(`/api/harness/workspace-roots?cwd=${encodeURIComponent(cwd)}`);
        const { data } = await readJsonOrThrow<WorkspaceRootsResponse>(response);
        if (cancelled) return;
        setProjectKey(typeof data.projectKey === "string" ? data.projectKey : null);
        setRoots(Array.isArray(data.roots) ? data.roots : []);
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cwd]);

  const busy = loading || saving;
  const actionError = addError ?? removeError;

  /**
   * Sends `next` as the project's whole list; the server's answer becomes the
   * list shown. A refusal (an invalid path, a locked settings file) goes to
   * `fail`, so the line under the box can say which action it was.
   */
  async function save(next: string[], fail: (message: string) => void): Promise<boolean> {
    if (projectKey === null || busy) return false;
    setSaving(true);
    setAddError(null);
    setRemoveError(null);
    try {
      const response = await fetch("/api/harness/workspace-roots", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectKey, roots: next }),
      });
      const { data } = await readJsonOrThrow<WorkspaceRootsSaveResponse>(response);
      setRoots(Array.isArray(data.roots) ? data.roots : next);
      return true;
    } catch (error) {
      fail(errorMessage(error));
      return false;
    } finally {
      setSaving(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = input.trim();
    if (value === "" || projectKey === null || busy) return;
    void save([...roots, value], setAddError).then((ok) => {
      if (ok) setInput("");
    });
  }

  /** Puts the list back without `root`; the others keep their order. */
  function remove(root: string) {
    return save(roots.filter((item) => item !== root), setRemoveError);
  }

  if (cwd === null) {
    return (
      <section className="settings-general-section">
        <h3 className="settings-general-heading">{t("harness.workspace.title")}</h3>
        <p className="settings-general-description">{t("harness.workspace.noProject")}</p>
      </section>
    );
  }

  const canAdd = projectKey !== null && !busy && input.trim() !== "";

  return (
    <section className="settings-general-section">
      <h3 id="settings-workspace-roots-heading" className="settings-general-heading">{t("harness.workspace.title")}</h3>
      <p className="settings-general-description">{t("harness.workspace.description")}</p>
      {loadError && (
        <p role="alert" className="settings-general-error">{t("harness.workspace.loadFailed", { error: loadError })}</p>
      )}
      <div className="settings-chat-options">
        {roots.map((root) => (
          <div key={root} className="settings-chat-option settings-chat-switch-option">
            <span style={ROOT_STYLE}>{root}</span>
            <ConfigButton size="small" aria-label={t("harness.workspace.remove")} disabled={busy} onClick={() => void remove(root)}>
              {t("harness.workspace.remove")}
            </ConfigButton>
          </div>
        ))}
        <form className="settings-chat-option settings-chat-switch-option" onSubmit={add}>
          <input
            className="config-add-source-input"
            style={{ minWidth: 0 }}
            type="text"
            placeholder={t("harness.workspace.placeholder")}
            aria-labelledby="settings-workspace-roots-heading"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            readOnly={saving}
            value={input}
            aria-invalid={addError ? true : undefined}
            aria-describedby={addError ? "settings-workspace-roots-error" : undefined}
            onChange={(event) => {
              setInput(event.target.value);
              setAddError(null);
            }}
          />
          <ConfigButton type="submit" variant="primary" size="small" disabled={!canAdd} aria-busy={saving || undefined}>
            {saving ? t("harness.workspace.saving") : t("harness.workspace.add")}
          </ConfigButton>
        </form>
      </div>
      {actionError && (
        <p id="settings-workspace-roots-error" role="alert" className="settings-general-error">
          {t("harness.workspace.addFailed", { error: actionError })}
        </p>
      )}
    </section>
  );
}
