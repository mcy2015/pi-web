import { encodeFilePathForApi } from "../file-paths";

/**
 * Browser side of the file editor's reads and writes (`/api/files`): the meta
 * and download reads that load a file, the write that saves it
 * (`lib/harness/file-write.ts`), and the watch URL. The same URL shape as
 * `components/FileViewer.tsx` `getFileApiUrl`, without the viewer's preview
 * cache busting.
 */

export type FilesApiType = "read" | "download" | "meta" | "preview" | "watch";

/** A refused request: `status` is the HTTP status; `currentVersion` is set on a 409. */
export class FileWriteClientError extends Error {
  constructor(public status: number, message: string, public currentVersion?: string) {
    super(message);
    this.name = "FileWriteClientError";
  }
}

/** `holder`: the page that holds the stream, for the Debug panel's list of open watches. */
export function filesApiUrl(filePath: string, type: FilesApiType | "save", params?: { holder?: string }): string {
  const search = new URLSearchParams({ type });
  if (params?.holder) search.set("holder", params.holder);
  return `/api/files/${encodeFilePathForApi(filePath)}?${search.toString()}`;
}

export interface FileMeta {
  size: number;
  mtime: string;
  language?: string;
  mime?: string;
  /** `"pdf"` or `"docx"` for a document the viewer previews; absent for a text file. */
  previewKind?: string;
}

interface ErrorBody {
  error?: string;
}

function requestFailed(status: number, body: ErrorBody | null): FileWriteClientError {
  return new FileWriteClientError(status, body?.error || `Request failed (HTTP ${status})`);
}

async function readErrorBody(response: Response): Promise<ErrorBody | null> {
  return await response.json().catch(() => null) as ErrorBody | null;
}

/** The file's size, modification time (ISO) and type, as the watch's `change` events report the pair. */
export async function fetchFileMeta(filePath: string): Promise<FileMeta> {
  const response = await fetch(filesApiUrl(filePath, "meta"), { cache: "no-store" });
  const body = await readErrorBody(response) as (Partial<FileMeta> & ErrorBody) | null;
  if (!response.ok) throw requestFailed(response.status, body);
  if (typeof body?.size !== "number" || typeof body.mtime !== "string") {
    throw new FileWriteClientError(response.status, "Invalid file metadata");
  }
  return body as FileMeta;
}

/** The file's bytes, whole; the caller decodes and judges them editable. */
export async function fetchFileBytes(filePath: string): Promise<Uint8Array> {
  const response = await fetch(filesApiUrl(filePath, "download"), { cache: "no-store" });
  if (!response.ok) throw requestFailed(response.status, await readErrorBody(response));
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Replaces the file with `content` (`POST ?type=save`; `?type=write` is upstream's in-place
 * edit of the file viewer, ADR 0009, with another body). `expectedVersion` is
 * the version the buffer was loaded from; a file changed on disk since is a
 * 409 (`FileWriteClientError` with `currentVersion`), never overwritten.
 * Without it the write goes through whatever the disk holds.
 */
export async function writeFileContent(
  filePath: string,
  content: string,
  expectedVersion?: string,
): Promise<{ version: string; size: number }> {
  const response = await fetch(filesApiUrl(filePath, "save"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, expectedVersion }),
  });
  const body = await readErrorBody(response) as ({ success?: boolean; data?: { version?: unknown; size?: unknown }; currentVersion?: unknown } & ErrorBody) | null;
  if (!response.ok || !body?.success) {
    throw new FileWriteClientError(
      response.status,
      body?.error || `Request failed (HTTP ${response.status})`,
      typeof body?.currentVersion === "string" ? body.currentVersion : undefined,
    );
  }
  if (typeof body.data?.version !== "string" || typeof body.data.size !== "number") {
    throw new FileWriteClientError(response.status, "Invalid write response");
  }
  return { version: body.data.version, size: body.data.size };
}
