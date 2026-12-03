"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GitFileDiffResponse, GitFileStatus, GitStatusResponse } from "@/lib/git-types";
import { hunkActionsAllowed } from "@/lib/review-status";
import type { ReviewAction } from "@/lib/harness/git-review";

/**
 * The /review page's data (components/ReviewPage.tsx): the working tree's
 * status from `GET /api/git/status`, the selected file's diff (HEAD-based,
 * as the file viewer shows it) and, for a file whose hunks may be discarded
 * one by one, the server's hunk list. Actions go to `POST /api/harness/review`;
 * a successful one re-reads everything, keeping the selection.
 */

/** `GET /api/harness/review?hunks=1`: the verbatim `git diff -U3 -- path` and its hunks (lib/review-patch.ts). */
export interface ReviewHunks {
  patch: string;
  hunks: string[];
}

export interface ReviewExtras {
  hunkIndex?: number;
  confirm?: boolean;
}

export interface ReviewState {
  /** The last status read; null until the first one succeeds. */
  status: GitStatusResponse | null;
  loading: boolean;
  /** Why the last status read failed, when it did. */
  error: string | null;
  /** The selected file's absolute path. */
  selected: string | null;
  /** The selected file's entry in `status`, when it is still listed. */
  selectedFile: GitFileStatus | null;
  /** The selected file's diff; null while unread, unselected or failed. */
  diff: GitFileDiffResponse | null;
  /** The hunk list, read only for a file `hunkActionsAllowed` accepts. */
  hunks: ReviewHunks | null;
  fileLoading: boolean;
  /** Why the selected file's diff could not be read, when it could not. */
  fileError: string | null;
  /** A POST is in flight. */
  acting: boolean;
  /** Why the last action failed, when it did. */
  actionError: string | null;
  refresh: () => Promise<void>;
  select: (path: string) => void;
  /** Runs an action on the selected file; true when the server did it. */
  act: (action: ReviewAction, extra?: ReviewExtras) => Promise<boolean>;
}

const NO_FILES: GitFileStatus[] = [];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The `error` of an error reply, or its status when it carries none. */
async function readError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" && body.error ? body.error : `HTTP ${response.status}`;
}

export function useReview(cwd: string | null): ReviewState {
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<GitFileDiffResponse | null>(null);
  const [hunks, setHunks] = useState<ReviewHunks | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Only the newest request of each kind may write state.
  const statusRequest = useRef(0);
  const fileRequest = useRef(0);

  // `selectedFile` is a new object after every status read, so the file effect
  // below re-reads the diff on each refresh as well as on each selection.
  const files = status?.files ?? NO_FILES;
  const selectedFile = useMemo(() => files.find((file) => file.filePath === selected) ?? null, [files, selected]);

  const refresh = useCallback(async () => {
    if (!cwd) return;
    const request = ++statusRequest.current;
    setLoading(true);
    try {
      const response = await fetch(`/api/git/status?cwd=${encodeURIComponent(cwd)}`);
      if (!response.ok) throw new Error(await readError(response));
      const body = (await response.json()) as GitStatusResponse;
      if (request !== statusRequest.current) return;
      setStatus(body);
      setError(null);
    } catch (err) {
      if (request !== statusRequest.current) return;
      setError(messageOf(err));
    } finally {
      if (request === statusRequest.current) setLoading(false);
    }
  }, [cwd]);

  // The first read for a cwd; a status read that no longer lists the selected
  // file (it was discarded) drops the selection, and an empty selection picks
  // the first file so the right pane is never blank while there is work.
  useEffect(() => {
    if (!cwd) return;
    setStatus(null);
    setSelected(null);
    void refresh();
  }, [cwd, refresh]);

  useEffect(() => {
    if (!status) return;
    if (selected && !status.files.some((file) => file.filePath === selected)) {
      setSelected(null);
    } else if (!selected && status.files.length > 0) {
      setSelected(status.files[0].filePath);
    }
  }, [status, selected]);

  useEffect(() => {
    if (!cwd || !selected) {
      setDiff(null);
      setHunks(null);
      setFileError(null);
      return;
    }
    const request = ++fileRequest.current;
    const path = selected;
    const query = new URLSearchParams({ cwd, path });
    // Only a file whose worktree change stands alone has hunks to act on.
    const withHunks = selectedFile !== null && hunkActionsAllowed(selectedFile);
    setFileLoading(true);
    setFileError(null);
    void (async () => {
      try {
        const diffResponse = await fetch(`/api/git/diff?${query}`);
        if (!diffResponse.ok) throw new Error(await readError(diffResponse));
        const diffBody = (await diffResponse.json()) as GitFileDiffResponse;
        let hunksBody: ReviewHunks | null = null;
        if (withHunks) {
          // A refused hunk list (a binary file, say) leaves the whole-file diff.
          const hunksResponse = await fetch(`/api/harness/review?${query}&hunks=1`);
          if (hunksResponse.ok) {
            const body = (await hunksResponse.json()) as { success?: boolean; data?: ReviewHunks };
            if (body.success && body.data) hunksBody = body.data;
          }
        }
        if (request !== fileRequest.current) return;
        setDiff(diffBody);
        setHunks(hunksBody);
      } catch (err) {
        if (request !== fileRequest.current) return;
        setDiff(null);
        setHunks(null);
        setFileError(messageOf(err));
      } finally {
        if (request === fileRequest.current) setFileLoading(false);
      }
    })();
  }, [cwd, selected, selectedFile]);

  const select = useCallback((path: string) => {
    setSelected(path);
    setActionError(null);
  }, []);

  const act = useCallback(async (action: ReviewAction, extra: ReviewExtras = {}): Promise<boolean> => {
    if (!cwd || !selected) return false;
    setActing(true);
    setActionError(null);
    try {
      const response = await fetch("/api/harness/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, path: selected, action, ...extra }),
      });
      if (!response.ok) throw new Error(await readError(response));
      await refresh();
      return true;
    } catch (err) {
      setActionError(messageOf(err));
      return false;
    } finally {
      setActing(false);
    }
  }, [cwd, selected, refresh]);

  return {
    status, loading, error, selected, selectedFile, diff, hunks,
    fileLoading, fileError, acting, actionError, refresh, select, act,
  };
}
