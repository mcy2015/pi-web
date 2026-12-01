import { NextResponse } from "next/server";
import { HarnessSettingsLockedError } from "@/lib/harness/harness-settings-file";
import { getAllowedFileRoots, isFilePathAllowed, isWindowsAbsolutePath } from "@/lib/file-access";
import { resolveProject } from "@/lib/worktree";
import { projectIdentityKey } from "@/lib/project-identity";
import {
  getWorkspaceRoots,
  invalidateAllowedRootsCache,
  isProjectKey,
  listWorkspaceRoots,
  removeWorkspaceRoots,
  setWorkspaceRoots,
} from "@/lib/harness/workspace-roots";
import { errorMessage } from "@/lib/errors";
import { isRecord } from "@/lib/is-record";

// The extra folders a project may browse (lib/harness/workspace-roots.ts, kept
// in `pi-web-harness.json`). A write also drops lib/file-access.ts's memo of
// the allowed roots, so a folder just added is browsable at once.
//   GET    ?projectKey=<key>      → { success: true, data: { roots } }
//   GET    ?cwd=<abs path>        → { success: true, data: { roots, projectKey, projectRoot } } (the project of that folder)
//   GET    (neither)              → { success: true, data: { rootsByKey } }
//   PUT    { projectKey, roots }  → { success: true, data: { roots } }; an invalid root is 400
//   DELETE { projectKey }         → { success: true }
export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const projectKey = params.get("projectKey");
    const cwd = params.get("cwd");
    if (projectKey === null && cwd !== null) {
      // The folder's own project: what the Settings block and the /files page ask for.
      if (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd)) {
        return NextResponse.json({ error: "cwd must be an absolute path" }, { status: 400 });
      }
      if (!isFilePathAllowed(cwd, await getAllowedFileRoots())) {
        return NextResponse.json({ error: "Access denied" }, { status: 403 });
      }
      const project = await resolveProject(cwd);
      const projectKey = projectIdentityKey(project.projectRoot);
      return NextResponse.json({
        success: true,
        data: { roots: getWorkspaceRoots(projectKey), projectKey, projectRoot: project.projectRoot },
      });
    }
    if (projectKey === null) {
      return NextResponse.json({ success: true, data: { rootsByKey: listWorkspaceRoots() } });
    }
    if (!isProjectKey(projectKey)) {
      return NextResponse.json({ error: "projectKey is required" }, { status: 400 });
    }
    return NextResponse.json({ success: true, data: { roots: getWorkspaceRoots(projectKey) } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    // A body that is not JSON names no project.
    const body = await req.json().catch(() => null) as unknown;
    const { projectKey, roots } = isRecord(body) ? body : {};
    if (!isProjectKey(projectKey)) {
      return NextResponse.json({ error: "projectKey is required" }, { status: 400 });
    }
    if (!Array.isArray(roots) || roots.some((root) => typeof root !== "string")) {
      return NextResponse.json({ error: "roots must be an array of paths" }, { status: 400 });
    }
    const stored = setWorkspaceRoots(projectKey, roots as string[]);
    invalidateAllowedRootsCache();
    return NextResponse.json({ success: true, data: { roots: stored } });
  } catch (error) {
    // Another process holds the settings file: a passing busy state, not a bad request.
    if (error instanceof HarnessSettingsLockedError) {
      return NextResponse.json({ error: errorMessage(error) }, { status: 503 });
    }
    // A root that failed validation names the offending path; nothing was written.
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json().catch(() => null) as unknown;
    const { projectKey } = isRecord(body) ? body : {};
    if (!isProjectKey(projectKey)) {
      return NextResponse.json({ error: "projectKey is required" }, { status: 400 });
    }
    removeWorkspaceRoots(projectKey);
    invalidateAllowedRootsCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof HarnessSettingsLockedError) {
      return NextResponse.json({ error: errorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
