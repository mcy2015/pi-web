import { NextResponse } from "next/server";
import { getAllowedFileRoots } from "@/lib/file-access";
import { GitReviewError, listHunks, reviewAction, type ReviewAction } from "@/lib/harness/git-review";
import { errorMessage } from "@/lib/errors";
import { isRecord } from "@/lib/is-record";

// The Diff review page's server side (lib/harness/git-review.ts). Every git
// command runs in the file's repository root with the path relative to it,
// once the cwd and the file are authorized like /api/git/diff authorizes them.
//   GET  ?cwd=&path=&hunks=1  → { success: true, data: { patch, hunks } }
//   POST { cwd, path, action, hunkIndex?, confirm? } → { success: true, data: { ok: true } }
// A refusal (400 / 403 / 404 / 409) carries its reason in `error`.
const ACTIONS: ReadonlySet<string> = new Set<ReviewAction>(["stage", "unstage", "discard", "discardHunk"]);
const REFUSAL_STATUSES: ReadonlySet<number> = new Set([400, 403, 404, 409]);

function refusal(error: unknown): NextResponse {
  const status = error instanceof GitReviewError && REFUSAL_STATUSES.has(error.status) ? error.status : 500;
  return NextResponse.json({ error: errorMessage(error) }, { status });
}

export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const cwd = params.get("cwd");
    const path = params.get("path");
    if (!cwd || !path) {
      return NextResponse.json({ error: "cwd and path are required" }, { status: 400 });
    }
    if (params.get("hunks") !== "1") {
      return NextResponse.json({ error: "hunks=1 is required" }, { status: 400 });
    }
    const allowedRoots = await getAllowedFileRoots();
    return NextResponse.json({ success: true, data: await listHunks({ cwd, path, allowedRoots }) });
  } catch (error) {
    return refusal(error);
  }
}

export async function POST(req: Request) {
  try {
    // A body that is not JSON names nothing to act on.
    const body = await req.json().catch(() => null) as unknown;
    if (!isRecord(body)) {
      return NextResponse.json({ error: "A JSON body is required" }, { status: 400 });
    }
    const { cwd, path, action, hunkIndex, confirm } = body;
    if (typeof cwd !== "string" || !cwd || typeof path !== "string" || !path) {
      return NextResponse.json({ error: "cwd and path are required" }, { status: 400 });
    }
    if (typeof action !== "string" || !ACTIONS.has(action)) {
      return NextResponse.json({ error: "action must be one of stage, unstage, discard, discardHunk" }, { status: 400 });
    }
    if (hunkIndex !== undefined && !(typeof hunkIndex === "number" && Number.isInteger(hunkIndex) && hunkIndex >= 0)) {
      return NextResponse.json({ error: "hunkIndex must be a non-negative integer" }, { status: 400 });
    }
    if (confirm !== undefined && typeof confirm !== "boolean") {
      return NextResponse.json({ error: "confirm must be a boolean" }, { status: 400 });
    }
    const allowedRoots = await getAllowedFileRoots();
    const data = await reviewAction({
      cwd,
      path,
      action: action as ReviewAction,
      hunkIndex: hunkIndex as number | undefined,
      confirm: confirm as boolean | undefined,
      allowedRoots,
    });
    return NextResponse.json({ success: true, data });
  } catch (error) {
    return refusal(error);
  }
}
