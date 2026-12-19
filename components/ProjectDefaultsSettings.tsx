"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type JSX } from "react";
import { useI18n } from "@/hooks/useI18n";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { errorMessage } from "@/lib/errors";
import { ConfigButton } from "./SettingsUi";

export interface ProjectDefaultsSettingsProps {
  /** A write succeeded: the caller makes open composers reload their models, which name this project's default. */
  onChanged?: () => void;
}

// The text of a root as stored: the form the user typed and the file explorer shows.
const ROOT_STYLE = { fontFamily: "var(--font-mono)", overflowWrap: "anywhere", minWidth: 0 } as const;
const SELECT_STYLE = { minWidth: 0, maxWidth: "100%" } as const;
// The controls of one row sit together at the row's right end, as Workspace folders' Remove does.
const CONTROLS_STYLE = { display: "flex", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 8, minWidth: 0 } as const;
const ROW_STYLE = { display: "flex", flexDirection: "column", gap: 6, minHeight: 28 } as const;
const LINE_STYLE = { margin: 0 } as const;

export interface ProjectDefaultModel {
  provider: string;
  modelId: string;
}

export type ProjectFileState = "synced" | "differs" | "missing" | "unreadable";

export interface ProjectFileSync {
  ok: boolean;
  error?: string;
  note?: string;
  replaced?: string[];
}

export interface ModelEntry {
  id: string;
  name: string;
  provider: string;
  providerName: string;
}

/**
 * One line of the table. A `pending` row is a path typed in the add box whose
 * model is not chosen yet: nothing is saved for it until a model is picked in it.
 */
export interface ProjectDefaultRow {
  key: string;
  root: string;
  model?: ProjectDefaultModel;
  thinkingLevel?: string;
  pending?: boolean;
  rootExists: boolean;
  projectFile?: ProjectFileState;
  /** The last save made from this row, which its status line reads; absent until one was made here. */
  sync?: ProjectFileSync;
  exclude?: ProjectFileSync;
  saving?: boolean;
  error?: { action: "save" | "remove"; message: string } | null;
  /** Hand-written values the last save replaced, shown until the row's next save. */
  replaced?: string[] | null;
}

/** `GET /api/harness/project-defaults` */
interface ProjectDefaultsResponse {
  success: true;
  data: { projects: ListedProject[] };
}

interface ListedProject {
  key: string;
  root: string;
  model: ProjectDefaultModel;
  thinkingLevel?: string;
  rootExists: boolean;
  projectFile: ProjectFileState;
}

/** `PUT /api/harness/project-defaults` */
interface ProjectDefaultSaveResponse {
  success: true;
  data: { key: string; entry: { root: string; model: ProjectDefaultModel; thinkingLevel?: string }; sync: ProjectFileSync; exclude: ProjectFileSync };
}

/** `DELETE /api/harness/project-defaults` */
interface ProjectDefaultClearResponse {
  success: true;
  data: { cleared: boolean; sync: ProjectFileSync };
}

/** `GET /api/models?cwd=…`: the selector's list for that folder, which says whether the saved model is offered there. */
interface ModelsResponse {
  modelList?: ModelEntry[];
  thinkingLevels?: Record<string, string[]>;
}

type ModelsState =
  | { status: "loading" }
  | { status: "ready"; list: ModelEntry[]; levels: Record<string, string[]> }
  | { status: "failed"; error: string };

/** The folder's name as the row shows it; a Windows path names its last part too. */
export function projectLabel(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root;
}

/** A model's value in the select: unambiguous when an id itself has `/` or `:`. */
export function modelValue(model: ProjectDefaultModel): string {
  return JSON.stringify([model.provider, model.modelId]);
}

export function parseModelValue(value: string): ProjectDefaultModel | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
      return { provider: parsed[0], modelId: parsed[1] };
    }
  } catch {
    // Not a value the select wrote.
  }
  return null;
}

export interface ModelOption {
  value: string;
  label: string;
}

export interface ModelOptionGroup {
  provider: string;
  label: string;
  options: ModelOption[];
}

/** The select's groups: one per provider in first-seen order, named by the provider's display name. */
export function modelOptionGroups(list: readonly ModelEntry[]): ModelOptionGroup[] {
  const groups: { provider: string; providerName: string; options: ModelOption[] }[] = [];
  for (const entry of list) {
    const option = { value: modelValue({ provider: entry.provider, modelId: entry.id }), label: entry.name || entry.id };
    const existing = groups.find((group) => group.provider === entry.provider);
    if (existing) {
      existing.options.push(option);
      if (existing.providerName === existing.provider && entry.providerName?.trim()) {
        existing.providerName = entry.providerName.trim();
      }
    } else {
      groups.push({ provider: entry.provider, providerName: entry.providerName?.trim() || entry.provider, options: [option] });
    }
  }
  return groups.map(({ provider, providerName, options }) => ({ provider, label: providerName, options }));
}

/** Whether the folder's selector offers `model`: unknown (`null`) without a model or until its list loaded. */
export function modelAvailability(list: readonly ModelEntry[] | null | undefined, model: ProjectDefaultModel | undefined): boolean | null {
  if (!list || !model) return null;
  return list.some((entry) => entry.provider === model.provider && entry.id === model.modelId);
}

/**
 * What the model select shows: the groups, and an option of its own for a saved
 * model the groups do not carry, so the select still shows it as selected. While
 * the list is unknown that option names the model alone; once the list says the
 * folder does not offer it, the option says so too.
 */
export function modelSelectOptions(
  list: readonly ModelEntry[] | null,
  selected: ProjectDefaultModel | undefined,
  unavailableLabel: string,
): { groups: ModelOptionGroup[]; fallback: ModelOption | null } {
  const available = modelAvailability(list, selected);
  const fallback = selected && available !== true
    ? { value: modelValue(selected), label: available === false ? `${selected.modelId} — ${unavailableLabel}` : selected.modelId }
    : null;
  return { groups: list ? modelOptionGroups(list) : [], fallback };
}

export type ProjectDefaultStatus = "rootMissing" | "unavailableShort" | "fileUnsynced" | "fileDiffers" | "fileMissing" | "subfolderNote";

/**
 * The one status a row shows under its controls, the first that applies: a folder
 * that is gone, a model the folder no longer offers, a copy the last save could not
 * write, a project file that drifted or is not there yet, and the git note. An
 * unreadable file counts as a drifted one; a synced one, or a pending row, has
 * nothing to say.
 */
export function projectDefaultStatus(row: ProjectDefaultRow, list: readonly ModelEntry[] | null | undefined): ProjectDefaultStatus | null {
  if (row.pending) return null;
  if (!row.rootExists) return "rootMissing";
  if (modelAvailability(list, row.model) === false) return "unavailableShort";
  if (row.sync && row.sync.ok === false) return "fileUnsynced";
  if (row.projectFile === "differs" || row.projectFile === "unreadable") return "fileDiffers";
  if (row.projectFile === "missing") return "fileMissing";
  // The server reports the skipped git exclude on the `exclude` part of a save.
  if (row.exclude?.note === "subfolder" || row.sync?.note === "subfolder") return "subfolderNote";
  return null;
}

/** The level select's own values (Automatic is its first option, saved as none); a saved level the list lacks stays, so the select shows it. */
export function levelOptions(levels: readonly string[] | undefined, saved: string | undefined): string[] {
  const result = [...(levels ?? [])];
  if (saved && !result.includes(saved)) result.push(saved);
  return result;
}

export const PENDING_KEY_PREFIX = "pending:";

/** The add box's path as a pending row; the same path twice makes one row. */
export function appendPendingRow(rows: readonly ProjectDefaultRow[], input: string): ProjectDefaultRow[] {
  const root = input.trim();
  const key = PENDING_KEY_PREFIX + root;
  if (root === "" || rows.some((row) => row.key === key)) return [...rows];
  return [...rows, { key, root, pending: true, rootExists: true }];
}

export function canAddProject(input: string): boolean {
  return input.trim() !== "";
}

/** A row cannot choose a reasoning level before it has a model: the level is saved for the model. */
export function canChooseLevel(row: Pick<ProjectDefaultRow, "model">): boolean {
  return row.model !== undefined;
}

function isModel(value: unknown): value is ProjectDefaultModel {
  if (!value || typeof value !== "object") return false;
  const { provider, modelId } = value as { provider?: unknown; modelId?: unknown };
  return typeof provider === "string" && provider !== "" && typeof modelId === "string" && modelId !== "";
}

/** The table as the GET lists it; an entry without a usable identity or model is not shown. */
export function rowsFromList(projects: unknown): ProjectDefaultRow[] {
  if (!Array.isArray(projects)) return [];
  const rows: ProjectDefaultRow[] = [];
  for (const project of projects) {
    if (!project || typeof project !== "object") continue;
    const { key, root, model, thinkingLevel, rootExists, projectFile } = project as Partial<ListedProject>;
    if (typeof key !== "string" || typeof root !== "string" || !isModel(model)) continue;
    rows.push({
      key,
      root,
      model: { provider: model.provider, modelId: model.modelId },
      ...(typeof thinkingLevel === "string" && thinkingLevel ? { thinkingLevel } : {}),
      rootExists: rootExists !== false,
      ...(projectFile ? { projectFile } : {}),
    });
  }
  return rows;
}

/** The row a save's answer describes, in place of the row it was made from: the folder exists (the save checked), and its file is as written. */
export function rowFromSave(key: string, data: ProjectDefaultSaveResponse["data"]): ProjectDefaultRow {
  const replaced = data.sync.replaced ?? [];
  return {
    key,
    root: data.entry.root,
    model: { provider: data.entry.model.provider, modelId: data.entry.model.modelId },
    ...(data.entry.thinkingLevel ? { thinkingLevel: data.entry.thinkingLevel } : {}),
    rootExists: true,
    projectFile: data.sync.ok ? "synced" : "differs",
    sync: data.sync,
    exclude: data.exclude,
    ...(replaced.length > 0 ? { replaced } : {}),
  };
}

/**
 * Puts `saved` in the table in `fromKey`'s place: under its own key, which a path
 * typed another way (`~`, a link) makes an existing row's, so that row is replaced too.
 */
export function replaceRow(rows: readonly ProjectDefaultRow[], fromKey: string, saved: ProjectDefaultRow): ProjectDefaultRow[] {
  const at = rows.findIndex((row) => row.key === fromKey || row.key === saved.key);
  if (at === -1) return [...rows, saved];
  const rest = rows.filter((row) => row.key !== fromKey && row.key !== saved.key);
  rest.splice(at, 0, saved);
  return rest;
}

function patchRow(rows: readonly ProjectDefaultRow[], key: string, patch: Partial<ProjectDefaultRow>): ProjectDefaultRow[] {
  return rows.map((row) => (row.key === key ? { ...row, ...patch } : row));
}

/**
 * Settings › General › Project default models: the model and reasoning level new
 * sessions start with in each project (lib/harness/project-defaults.ts), each with
 * a Remove, and a box to add a project by path. Every change is saved at once, on
 * its own; the server's answer replaces the row, which also normalizes a typed path
 * and says whether the copy in the project's `.pi/settings.json` was written. A
 * model must be one the folder's own selector offers, so the select's options come
 * from `GET /api/models?cwd=<root>`, fetched once per row; a saved model the list
 * does not carry stays selected and is marked. A path typed in the box joins as a
 * pending row first, since a default is saved with its model: choosing one in the
 * row saves it. `onChanged` runs after every successful write.
 */
export function ProjectDefaultsSettings({ onChanged }: ProjectDefaultsSettingsProps): JSX.Element {
  const { t } = useI18n();
  const [rows, setRows] = useState<ProjectDefaultRow[]>([]);
  const [models, setModels] = useState<Record<string, ModelsState>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [input, setInput] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/harness/project-defaults");
        const { data } = await readJsonOrThrow<ProjectDefaultsResponse>(response);
        if (!cancelled) setRows(rowsFromList(data.projects));
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** The folder's model list, asked for once per folder whatever its rows did. */
  const loadModels = useCallback(async (root: string) => {
    setModels((prev) => ({ ...prev, [root]: { status: "loading" } }));
    try {
      const response = await fetch(`/api/models?cwd=${encodeURIComponent(root)}`);
      const data = await readJsonOrThrow<ModelsResponse>(response);
      setModels((prev) => ({
        ...prev,
        [root]: { status: "ready", list: Array.isArray(data.modelList) ? data.modelList : [], levels: data.thinkingLevels ?? {} },
      }));
    } catch (error) {
      setModels((prev) => ({ ...prev, [root]: { status: "failed", error: errorMessage(error) } }));
    }
  }, []);

  const requested = useRef(new Set<string>());
  useEffect(() => {
    for (const row of rows) {
      if (requested.current.has(row.root)) continue;
      requested.current.add(row.root);
      void loadModels(row.root);
    }
  }, [rows, loadModels]);

  /**
   * Sends the change for `row` alone; the server's answer becomes the row. A
   * refusal (a model the folder does not offer, a locked settings file) stays on
   * the row, so the line under its controls says what went wrong.
   */
  async function save(row: ProjectDefaultRow, change: { model: ProjectDefaultModel } | { thinkingLevel: string | null }): Promise<void> {
    if (row.saving) return;
    setRows((prev) => patchRow(prev, row.key, { saving: true, error: null, replaced: null }));
    try {
      const response = await fetch("/api/harness/project-defaults", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: row.root, ...change }),
      });
      const { data } = await readJsonOrThrow<ProjectDefaultSaveResponse>(response);
      setRows((prev) => replaceRow(prev, row.key, rowFromSave(data.key, data)));
      onChanged?.();
    } catch (error) {
      setRows((prev) => patchRow(prev, row.key, { saving: false, error: { action: "save", message: errorMessage(error) } }));
    }
  }

  /** A pending row was never saved, so it only leaves the table; a saved one is cleared on the server. */
  async function remove(row: ProjectDefaultRow): Promise<void> {
    if (row.saving) return;
    if (row.pending) {
      setRows((prev) => prev.filter((item) => item.key !== row.key));
      return;
    }
    setRows((prev) => patchRow(prev, row.key, { saving: true, error: null }));
    try {
      const response = await fetch("/api/harness/project-defaults", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: row.root }),
      });
      await readJsonOrThrow<ProjectDefaultClearResponse>(response);
      setRows((prev) => prev.filter((item) => item.key !== row.key));
      onChanged?.();
    } catch (error) {
      setRows((prev) => patchRow(prev, row.key, { saving: false, error: { action: "remove", message: errorMessage(error) } }));
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canAddProject(input)) return;
    setRows((prev) => appendPendingRow(prev, input));
    setInput("");
  }

  const canAdd = canAddProject(input);

  function renderRow(row: ProjectDefaultRow): JSX.Element {
    const label = projectLabel(row.root);
    const state = models[row.root];
    const list = state?.status === "ready" ? state.list : null;
    const { groups, fallback } = modelSelectOptions(list, row.model, t("harness.projectDefaults.unavailableShort"));
    const levels = state?.status === "ready" && row.model ? state.levels[`${row.model.provider}:${row.model.modelId}`] : undefined;
    const status = projectDefaultStatus(row, list);
    const statusText = status === null ? null
      : status === "rootMissing" ? t("harness.projectDefaults.rootMissing")
      : status === "unavailableShort" ? t("harness.projectDefaults.unavailableShort")
      : status === "fileUnsynced" ? t("harness.projectDefaults.fileUnsynced", { error: row.sync?.error ?? "" })
      : status === "fileDiffers" ? t("harness.projectDefaults.fileDiffers")
      : status === "fileMissing" ? t("harness.projectDefaults.fileMissing")
      : t("harness.projectDefaults.subfolderNote");
    return (
      <div key={row.key} className="settings-chat-option" style={ROW_STYLE}>
        <div className="settings-chat-switch-option" style={{ minHeight: 28 }}>
          <span style={ROOT_STYLE} title={row.root}>{label}</span>
          <span style={CONTROLS_STYLE}>
            <select
              aria-label={`${label} · ${t("common.models")}`}
              style={SELECT_STYLE}
              value={row.model ? modelValue(row.model) : ""}
              disabled={row.saving}
              onChange={(event) => {
                const model = parseModelValue(event.target.value);
                if (model) void save(row, { model });
              }}
            >
              {row.pending && <option value="">{t("harness.projectDefaults.chooseModel")}</option>}
              {fallback && <option value={fallback.value}>{fallback.label}</option>}
              {groups.map((group) => (
                <optgroup key={group.provider} label={group.label}>
                  {group.options.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <select
              aria-label={`${label} · ${t("models.reasoning")}`}
              style={SELECT_STYLE}
              value={row.thinkingLevel ?? ""}
              disabled={row.saving || !canChooseLevel(row)}
              onChange={(event) => void save(row, { thinkingLevel: event.target.value || null })}
            >
              <option value="">{t("harness.projectDefaults.levelAuto")}</option>
              {levelOptions(levels, row.thinkingLevel).map((level) => (
                <option key={level} value={level}>{level}</option>
              ))}
            </select>
            <ConfigButton size="small" aria-label={t("harness.projectDefaults.remove")} disabled={row.saving} onClick={() => void remove(row)}>
              {t("harness.projectDefaults.remove")}
            </ConfigButton>
          </span>
        </div>
        {row.saving && <p className="settings-general-description" style={LINE_STYLE} aria-live="polite">{t("harness.projectDefaults.saving")}</p>}
        {statusText && <p className="settings-general-description" style={LINE_STYLE}>{statusText}</p>}
        {row.replaced && (
          <p className="settings-general-description" style={LINE_STYLE}>{t("harness.projectDefaults.replaced", { keys: row.replaced.join(", ") })}</p>
        )}
        {state?.status === "failed" && (
          <p role="alert" className="settings-general-error" style={LINE_STYLE}>
            {t("harness.projectDefaults.modelsLoadFailed", { project: label, error: state.error })}
          </p>
        )}
        {row.error && (
          <p role="alert" className="settings-general-error" style={LINE_STYLE}>
            {t(row.error.action === "remove" ? "harness.projectDefaults.removeFailed" : "harness.projectDefaults.rowSaveFailed", { error: row.error.message })}
          </p>
        )}
      </div>
    );
  }

  return (
    <section className="settings-general-section">
      <h3 id="settings-project-defaults-heading" className="settings-general-heading">{t("harness.projectDefaults.title")}</h3>
      <p className="settings-general-description">{t("harness.projectDefaults.description")}</p>
      {loadError && (
        <p role="alert" className="settings-general-error">{t("harness.projectDefaults.loadFailed", { error: loadError })}</p>
      )}
      {!loading && !loadError && rows.length === 0 && (
        <p className="settings-general-description">{t("harness.projectDefaults.empty")}</p>
      )}
      <div className="settings-chat-options">
        {rows.map(renderRow)}
        <form className="settings-chat-option settings-chat-switch-option" onSubmit={add}>
          <input
            className="config-add-source-input"
            style={{ minWidth: 0 }}
            type="text"
            placeholder={t("harness.projectDefaults.placeholder")}
            aria-labelledby="settings-project-defaults-heading"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
          <ConfigButton type="submit" variant="primary" size="small" disabled={!canAdd}>
            {t("harness.projectDefaults.add")}
          </ConfigButton>
        </form>
      </div>
    </section>
  );
}
