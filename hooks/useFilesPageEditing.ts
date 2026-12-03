"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clearDraft, editorSaved, getDraft, setDraft } from "@/components/files-page-state";
import type { FilesPageDrafts } from "@/components/files-page-state";
import type { Tab } from "@/components/TabBar";
import { useFileEditor } from "@/hooks/useFileEditor";
import { useI18n } from "@/hooks/useI18n";
import type { FileEditorDraft, FileEditorState } from "@/lib/harness/file-editor-state";

export interface UseFilesPageEditingArgs {
  /** The page's tabs: the active one is the only one that can be in edit mode. */
  tabs: Tab[];
  activeTabId: string | null;
  /** A save wrote the file: what reads the disk (the viewer's diff, the explorer's changes) reads it again. */
  onSaved: () => void;
}

export interface UseFilesPageEditingResult {
  /** The active file tab is in edit mode: the editor renders in place of the viewer. */
  editing: boolean;
  /** The editor's hook. Its `filePath` is null while not editing, so it holds nothing for a tab shown in the viewer. */
  editor: ReturnType<typeof useFileEditor>;
  /** Puts a file tab (the active one unless told otherwise) in edit mode. */
  startEditing: (tabId?: string) => void;
  /** Done. A dirty buffer asks first: confirmed, its draft is dropped and edit mode ends; cancelled, editing goes on. */
  finishEditing: () => void;
  /** A tab is about to close. One with a draft asks first; false keeps the tab open. */
  confirmCloseTab: (tabId: string) => boolean;
}

/**
 * Edit mode for the /files page's file tabs. One tab is in edit mode at a
 * time and it is the active one: another tab becoming active ends it. What was
 * typed is kept per tab id in a Map in memory (never persisted), written
 * while the editor's buffer is dirty, so coming back to the tab and pressing
 * Edit again restores it — dirty, against the version it was typed on.
 * `useFileEditor` is given the active tab's path while editing and null
 * otherwise, so a tab shown in the viewer loads nothing.
 */
export function useFilesPageEditing({ tabs, activeTabId, onSaved }: UseFilesPageEditingArgs): UseFilesPageEditingResult {
  const { t } = useI18n();
  const drafts = useRef<FilesPageDrafts>(new Map());
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const editing = activeTab !== null && !activeTab.kind && editingTabId === activeTab.id;
  const editedTabId = editing && activeTab ? activeTab.id : null;
  const editedFilePath = editing && activeTab ? activeTab.filePath : null;
  // The draft the editor opens with; later changes to the map are the hook's own, through the effect below.
  const initialDraft: FileEditorDraft | null = editedTabId === null ? null : getDraft(drafts.current, editedTabId);
  const editor = useFileEditor({ filePath: editedFilePath, initialDraft });
  const { state } = editor;

  // Another tab became active (or none): it is no longer the one in edit mode. The draft stays.
  useEffect(() => {
    setEditingTabId((current) => (current !== null && current !== activeTabId ? null : current));
  }, [activeTabId]);

  // The draft mirrors the buffer: written while dirty, dropped once clean (saved, reloaded, discarded).
  // Idle is the state before the editor opened the file: nothing to mirror yet.
  useEffect(() => {
    if (editedTabId === null || state.status === "idle") return;
    if (state.dirty) setDraft(drafts.current, editedTabId, { text: state.text, version: state.version });
    else clearDraft(drafts.current, editedTabId);
  }, [state, editedTabId]);

  // A save that wrote the file: what reads the disk reads it again.
  const previousState = useRef<FileEditorState>(state);
  useEffect(() => {
    if (editorSaved(previousState.current, state)) onSaved();
    previousState.current = state;
  }, [state, onSaved]);

  const startEditing = useCallback((tabId: string | null = activeTabId) => {
    if (tabId !== null) setEditingTabId(tabId);
  }, [activeTabId]);

  const finishEditing = useCallback(() => {
    if (editingTabId === null) return;
    if (state.dirty && !window.confirm(t("harness.files.confirmDone"))) return;
    clearDraft(drafts.current, editingTabId);
    setEditingTabId(null);
  }, [editingTabId, state.dirty, t]);

  const confirmCloseTab = useCallback((tabId: string): boolean => {
    if (getDraft(drafts.current, tabId) && !window.confirm(t("harness.files.confirmClose"))) return false;
    clearDraft(drafts.current, tabId);
    setEditingTabId((current) => (current === tabId ? null : current));
    return true;
  }, [t]);

  return { editing, editor, startEditing, finishEditing, confirmCloseTab };
}
