// The model listing the Telegram /model and /think menus are built from: a
// mirror of /api/models' loader (same visible-model resolution, same selector
// order, same default-model composition), memoized through the same
// cwd-keyed cache. The loader keeps the route's full data shape on purpose:
// whichever caller fills a cache entry first, the other then reads the very
// fields it expects; listChatModels projects them down to what the channel
// uses (no nameMap/thinkingLevelMaps extras in its own interface).

import { createAgentSessionServices, getAgentDir, type SettingsManager } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { loadModelsWithCache, withModelRuntimeError, type ModelsData } from "@/lib/models-cache";
import { orderSelectorModels, resolveVisibleModels, selectInitialModelScope } from "@/lib/model-scope";
import { projectTrustReloadOptions } from "@/lib/project-trust";
import { providerDisplayNames, rememberProviderModels, withDeferredProviderModels } from "@/lib/deferred-provider-models";
import { projectStartupThinkingLevel, resolveProjectDefault } from "@/lib/harness/project-defaults";

export interface ChatModelList {
  models: { id: string; name: string; provider: string }[];
  thinkingLevels: Record<string, string[]>;
  defaultModel: { provider: string; modelId: string } | null;
}

// Mirrors loadModels in app/api/models/route.ts; keep the two in step.
async function loadChatModels(cwd: string): Promise<ModelsData> {
  const nameMap = new Map<string, string>();
  let modelList: { id: string; name: string; provider: string; providerName: string; input?: string[] }[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  const agentDir = getAgentDir();
  // Gate untrusted project extensions: enumerating models still imports and
  // runs a repository's .pi/extensions factories, so honor project trust here
  // too (see lib/project-trust.ts, #236).
  const trustReloadOptions = projectTrustReloadOptions(cwd, agentDir);
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
  });
  const modelError = services.modelRuntime.getError();
  const settings: SettingsManager = services.settingsManager;
  await rememberProviderModels(services.modelRuntime);
  const providerNames = providerDisplayNames(services.modelRuntime);
  // `enabledModels` supports globs and fuzzy patterns, so resolve it the same
  // way the CLI does instead of comparing pattern strings literally (#307).
  const scope = await resolveVisibleModels(
    withDeferredProviderModels(services.modelRuntime),
    settings.getEnabledModels(),
  );
  const { visible, thinkingLevelPins, warnings } = scope;
  modelList = orderSelectorModels(scope).map((m) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    providerName: providerNames.get(m.provider) ?? m.provider,
    input: m.input,
  }));
  for (const m of visible) {
    const key = `${m.provider}:${m.id}`;
    nameMap.set(key, m.name);
    thinkingLevels[key] = getSupportedThinkingLevels(m);
    if (m.thinkingLevelMap) thinkingLevelMaps[key] = m.thinkingLevelMap;
  }

  // As /api/models: the default a new session starts on is the project's own when the chat's
  // folder offers it, else pi's, so the menu's default marker matches what a dispatch starts.
  const projectDefault = resolveProjectDefault(cwd, {
    offered: (model) => scope.visible.some((scoped) => scoped.provider === model.provider && scoped.id === model.modelId),
    settings,
  });
  const initial = selectInitialModelScope(scope, {
    ...(projectDefault.model ? { defaultModel: projectDefault.model } : {}),
  });
  if (initial.model) {
    defaultModel = { provider: initial.model.provider, modelId: initial.model.id };
  }
  const defaultThinkingLevel = initial.thinkingLevel
    ?? (initial.model
      ? settings.getModelThinkingLevel(initial.model.provider, initial.model.id)
      : undefined)
    ?? projectStartupThinkingLevel(initial.model && { provider: initial.model.provider, modelId: initial.model.id }, projectDefault, settings)
    ?? settings.getDefaultThinkingLevel()
    ?? null;
  const savedDefaultProvider = settings.getDefaultProvider();
  const savedDefaultModelId = settings.getDefaultModel();

  return withModelRuntimeError(
    {
      models: Object.fromEntries(nameMap),
      modelList,
      defaultModel,
      savedDefaultModel: savedDefaultProvider && savedDefaultModelId
        ? { provider: savedDefaultProvider, modelId: savedDefaultModelId }
        : null,
      projectDefault: projectDefault.unavailableProjectModel
        ? { model: projectDefault.unavailableProjectModel, thinkingLevel: null, unavailable: true }
        : projectDefault.model && projectDefault.source === "project"
          ? { model: projectDefault.model, thinkingLevel: projectDefault.thinkingLevel ?? null, unavailable: false }
          : null,
      defaultThinkingLevel,
      savedDefaultThinkingLevel: settings.getDefaultThinkingLevel() ?? null,
      thinkingLevels,
      thinkingLevelMaps,
      thinkingLevelPins,
      ...(warnings.length > 0 ? { modelScopeWarnings: warnings } : {}),
    },
    modelError,
  );
}

/** The chat-visible model list for a cwd: ordered models, their thinking levels, and the default model. */
export async function listChatModels(cwd: string): Promise<ChatModelList> {
  const data = await loadModelsWithCache(cwd, () => loadChatModels(cwd));
  return {
    models: data.modelList.map((model) => ({ id: model.id, name: model.name, provider: model.provider })),
    thinkingLevels: data.thinkingLevels,
    defaultModel: data.defaultModel,
  };
}
