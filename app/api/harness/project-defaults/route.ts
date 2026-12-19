import { NextResponse } from "next/server";
import { HarnessSettingsLockedError } from "@/lib/harness/harness-settings-file";
import { getAllowedFileRoots, isExistingFilePathAllowed, isFilePathAllowed, isWindowsAbsolutePath } from "@/lib/file-access";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { isHomeRelative } from "@/lib/directory-browser";
import { createSettingsManagerForCwd, getModelRuntimeForCwd } from "@/lib/model-runtime";
import { resolveVisibleModels } from "@/lib/model-scope";
import { withDeferredProviderModels } from "@/lib/deferred-provider-models";
import { invalidateModelsCache } from "@/lib/models-cache";
import { isThinkingLevel } from "@/lib/thinking-levels";
import { errorMessage } from "@/lib/errors";
import { isRecord } from "@/lib/is-record";
import {
  clearProjectDefault,
  getProjectDefault,
  listProjectDefaults,
  normalizeProjectRoot,
  setProjectDefault,
  type ProjectDefaultEdit,
  type ProjectDefaultModel,
} from "@/lib/harness/project-defaults";

// The default model (and optional reasoning level) new sessions start with in one project
// (lib/harness/project-defaults.ts): kept in `pi-web-harness.json` per project, and copied
// into the project's own `.pi/settings.json` for the pi CLI. The folder must be one the
// file routes may already reach, as for the global default; a model must be one the
// folder's own selector offers, as `PUT /api/models/default` requires, so a saved default
// always takes effect.
//   GET                                        → { success: true, data: { projects: ListedProjectDefault[] } }
//   PUT    { cwd, model?, thinkingLevel? }     → { success: true, data: { key, entry, sync, exclude } }
//   DELETE { cwd }                             → { success: true, data: { cleared } }
export async function GET() {
  try {
    return NextResponse.json({ success: true, data: { projects: listProjectDefaults() } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

/** Whether a request's `cwd` names a folder at all: absolute, or `~`-relative. */
function namesAbsoluteFolder(cwd: string): boolean {
  return cwd === "~" || isHomeRelative(cwd) || cwd.startsWith("/") || isWindowsAbsolutePath(cwd);
}

/** The folder a save is for: an absolute path in the allowed roots that is an existing directory. */
async function targetFolder(body: unknown): Promise<{ root: string } | { error: string; status: number }> {
  const cwd = isRecord(body) ? body.cwd : undefined;
  if (typeof cwd !== "string" || !cwd) return { error: "cwd is required", status: 400 };
  if (!namesAbsoluteFolder(cwd)) return { error: "cwd must be an absolute path", status: 400 };
  let root: string;
  try {
    root = normalizeProjectRoot(cwd);
  } catch (error) {
    return { error: errorMessage(error), status: 400 };
  }
  if (!isExistingFilePathAllowed(root, await getAllowedFileRoots())) {
    return { error: "Access denied", status: 403 };
  }
  return { root };
}

/**
 * The folder a clear is for. It need not exist any more: a project whose folder is gone
 * (moved, re-cloned, deleted) must still be removable from the list, and nothing is
 * written into it — only its saved entry, and a copy it may still have.
 */
async function clearedFolder(body: unknown): Promise<{ root: string } | { error: string; status: number }> {
  const cwd = isRecord(body) ? body.cwd : undefined;
  if (typeof cwd !== "string" || !cwd) return { error: "cwd is required", status: 400 };
  if (!namesAbsoluteFolder(cwd)) return { error: "cwd must be an absolute path", status: 400 };
  const root = cwd === "~" ? homedir() : isHomeRelative(cwd) ? resolve(homedir(), cwd.slice(2)) : resolve(cwd);
  if (!isFilePathAllowed(root, await getAllowedFileRoots())) return { error: "Access denied", status: 403 };
  return { root };
}

function parseModel(value: unknown): ProjectDefaultModel | null | undefined {  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof value.provider !== "string" || !value.provider || typeof value.modelId !== "string" || !value.modelId) {
    return null;
  }
  return { provider: value.provider, modelId: value.modelId };
}

export async function PUT(req: Request) {
  try {
    // A body that is not JSON names no folder.
    const body = await req.json().catch(() => null) as unknown;
    const target = await targetFolder(body);
    if ("error" in target) return NextResponse.json({ error: target.error }, { status: target.status });

    const model = parseModel(isRecord(body) ? body.model : undefined);
    if (model === null) return NextResponse.json({ error: "model must name a provider and a modelId" }, { status: 400 });
    const rawLevel = isRecord(body) ? body.thinkingLevel : undefined;
    if (rawLevel !== undefined && rawLevel !== null && !isThinkingLevel(rawLevel)) {
      return NextResponse.json({ error: `Invalid thinking level: ${String(rawLevel)}` }, { status: 400 });
    }
    const edit: ProjectDefaultEdit = {
      ...(model ? { model } : {}),
      ...(rawLevel !== undefined ? { thinkingLevel: rawLevel as ProjectDefaultEdit["thinkingLevel"] } : {}),
    };
    if (!edit.model && rawLevel === undefined) {
      return NextResponse.json({ error: "Nothing to save: give a model or a thinkingLevel" }, { status: 400 });
    }

    if (model) {
      // Only a model the folder's selector offers is a default that takes effect: startup
      // falls back to pi's default otherwise. The same check as `PUT /api/models/default`.
      const settingsManager = createSettingsManagerForCwd(target.root);
      const modelRuntime = await getModelRuntimeForCwd(target.root, settingsManager);
      const scope = await resolveVisibleModels(withDeferredProviderModels(modelRuntime), settingsManager.getEnabledModels());
      if (!scope.visible.some((candidate) => candidate.provider === model.provider && candidate.id === model.modelId)) {
        return NextResponse.json({ error: `Model not available: ${model.provider}/${model.modelId}` }, { status: 404 });
      }
    } else if (!getProjectDefault(target.root)) {
      return NextResponse.json({ error: "A model is required to save a project default" }, { status: 400 });
    }

    const saved = await setProjectDefault(target.root, edit);
    invalidateModelsCache();
    return NextResponse.json({ success: true, data: saved });
  } catch (error) {
    // Another process holds the settings file: a passing busy state, not a bad request.
    if (error instanceof HarnessSettingsLockedError) {
      return NextResponse.json({ error: errorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json().catch(() => null) as unknown;
    const target = await clearedFolder(body);
    if ("error" in target) return NextResponse.json({ error: target.error }, { status: target.status });
    const cleared = await clearProjectDefault(target.root);
    invalidateModelsCache();
    return NextResponse.json({ success: true, data: cleared });
  } catch (error) {
    if (error instanceof HarnessSettingsLockedError) {
      return NextResponse.json({ error: errorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
