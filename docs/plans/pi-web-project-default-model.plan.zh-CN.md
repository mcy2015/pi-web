# pi-web fork — 计划：按项目配置新会话的默认模型（重做）

> 仓库 `/Volumes/Data Vault/PiSpace/projects/pi-web`，分支 `personal/main`，HEAD `641257da`。前案：`da0af889`（2026-11-23，已回退 `f407ec53`）。
> 用户拍板（2026-12-18）：① 上次失效表现 = **「配置了项目默认，没效果，完全不可用；界面确实有展示」**；② 存储 = **两者都写**（pi-web 自己的配置为主，另同步一份到项目 `.pi/settings.json` 给 pi CLI）；③ 项目边界 = **仅项目根起会话**（cwd 精确等于项目根才生效，子目录 / worktree 跟全局）；④ 入口 = **两处都有**（Settings 表管全部，模型选择器里一行做快捷设置）；⑤ 写副本会让项目挂「不受信任」横幅 = **接受**。
>
> **v2（2026-12-18）**：按 reviewer 独立审核（NEEDS REVISION）修订——「可用」口径钉为 `scope.visible`；项目推理级别的生效条件与优先级写明；选择器落点锚点更正；砍掉 `GET ?cwd=`、`projectDefaultActive`、`defaultModelSource`、Settings 的 `models`；键改按真实路径；`info/exclude` 只在仓库顶层写；同步报告被覆盖的手写值。行号以 HEAD `641257da` 实测为准。

## 1. 目标与边界

**目标**
1. 每个项目（按根目录精确识别）可以保存自己的「新会话默认模型 + 可选推理级别」。例：`projects/pi-web` → `zai-coding-cn/glm-5.4`，`ref/iptv-api` → 某个 Strata 模型。
2. **在 pi-web 里一定生效**：凡是没有显式选模型就起的新会话，服务端在启动时裁决为项目默认。覆盖浏览器新会话、automations 的 isolated session、Telegram dispatch（后两者未指定模型时自动继承）。
3. 项目文件 `.pi/settings.json` 同步一份同样的三个 key，使 **pi CLI** 在该目录下（按 CLI 自己的信任规则）也用同一个默认。
4. 配了但**不可用**时可见：不可用 = 该模型不在该项目 `enabledModels` 解析出的可见范围（`scope.visible`）里——下线、未登录（`getAvailable()` 已过 auth 检查）、被 scope 排除都算。此时回退到 pi 自己的默认，并在选择器 / Settings 里标出来，不静默。

**行为约束**
- 项目默认只决定**新会话的起始模型**；已有消息的会话仍按会话文件里的 `model_change` 恢复。浏览器里用户的显式 pick（`newSessionModelOverrideRef`）仍优先于项目默认。
- **推理级别**：项目的级别只在该会话起始模型就是项目模型、且请求没带显式级别时生效；优先级排在 `enabledModels` 的 `:level` pin 与 `modelThinkingLevels` 之后、全局 `defaultThinkingLevel` 之前（见 §4.3）。用户显式 pick 了别的模型时，项目级别不参与。
- 不修改 `~/.pi/agent/trust.json`，不为「设默认模型」打开项目扩展的执行权限。**写副本后项目会出现 pi-web 的常驻「资源未加载（不受信任）」横幅**（`components/AppShell.tsx:1961-1962`）——这是 pi 对带 `.pi/settings.json` 文件夹的原生语义，用户已接受；点开信任即消失，CLI 也随之认这份默认。写进 models.md 与端到端验收。
- 不改 `package.json` version。

**明确不做**：子目录 / worktree 继承项目默认；项目级 `enabledModels`；项目文件 → pi-web 配置的反向同步与冲突合并（pi-web 配置为准）；CLI 侧任何 UI；`PUT /api/models/default` 现有的 `409 project-scope` 契约（见 §7）。

## 2. 上次为什么「配置了没效果」（已查实，单测钉住）

SDK 1.10.0 `dist/core/trust-manager.js:8-17` `TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES` 的**首项就是 `"settings.json"`**，而 pi-web 的 `getProjectTrustStatus`（`lib/project-trust.ts:40-65`）对「需要信任」的文件夹默认**不信任**（`:62` `trusted: entry?.decision === true`）。

1. 首次保存时 `<cwd>/.pi/` 不存在 → `hasTrustRequiringProjectResources` = false → `trusted: true`（`:47` `entry?.decision ?? true`）→ `createSettingsManagerForCwd` 给 SDK `projectTrusted: true` → `updateProjectSettings` 的 `assertProjectTrustedForWrite`（`settings-manager.js:513-514`）放行 → 文件落盘 → 200 → toast「已保存为本项目默认模型」。**界面有展示。**
2. 文件落盘那一刻起，`.pi/settings.json` 存在 → 文件夹「需要信任」；trust.json 里没有它（本机只有 Hentai-Park / MailX / Obsidian 三条）→ **`trusted: false`**。
3. 之后 `GET /api/models`（`app/api/models/route.ts:31`）与 `startRpcSession`（`lib/rpc-manager.ts:844-846`）都把 `projectTrusted: false` 传给 `SettingsManager.create` → SDK `loadFromStorage` 对 project scope 直接跳过（`settings-manager.js:258`）→ `getDefaultProvider()` 回到**全局**。
4. 保存动作顺手把当前 composer 切到该模型并设成显式 pick（`hooks/useSessionModels.ts:420-432` `handleSetDefaultModel` → `:199-202` `handleModelChange`），所以**当时那个会话看着生效**；下一个新会话没有显式 pick（`hooks/useAgentSession.ts:967` 只在 `newSessionModelOverrideRef.current` 非空时传 `provider/modelId`）→ 服务端默认 → 全局。**「没效果，完全不可用」。**

`lib/harness/project-defaults.test.mjs` 第一条用例复现整条链（写入前后 `getProjectTrustStatus` 翻转 + SDK 在 `projectTrusted:false` 时读不到）。**结论：在 pi-web 里「写项目 `.pi/settings.json` 并靠 SDK 合并读取」是固有缺陷。本次 pi-web 的生效不依赖它。**

## 3. 现状结论（HEAD `641257da`，行号已核）

- **汇合点**：`lib/rpc-manager.ts:983-987` `defaultProvider/defaultModelId/defaultModel`，`:997-1002` `selectInitialModelScope(scope, { requestedModel: effectiveInitialModel, defaultModel, thinkingLevel, availableModels })`，`:1004-1010` `startsOnDefault`，`:1011-1019` `deferredStartup`，`:1035-1039` `deferredThinkingLevel`，`:1047-1055` `createAgentSessionFromServices({ model: startupModel, thinkingLevel: initial.thinkingLevel })`，`:990-996` `restoredModel`（有消息的会话）。入口：浏览器 `/api/agent/new`（`app/api/agent/new/route.ts:66-73`，含 `ensure_session`）、`/api/agent/[id]` 与 `/events` 重开空会话（`hasExistingMessages=false` → 走默认）、`setRpcSessionTools` 重建（`:414-431` 以 `startupModel()` 作 `initialModel` → 作为显式请求保留）、automations（`lib/automations/runner.ts:302-305`，未设 `model` 则不传）、Telegram 新建（`session-bridge.ts:133`）。不经 `startRpcSession` 或不受影响：side chat / fork（文件级复制、带消息）、subagent（父会话内创建）、auto-name / `reopenSession`（只重开有消息会话）。
- `selectInitialModelScope`（`lib/model-scope.ts:153-189`）：`defaultModel` 不在 `scope.visible` 时**静默落到 `scope.scopedModels[0]`** → 「不可用回退」必须由新解析层先处理，不能把不可用的项目模型当 `defaultModel` 传进去。
- `resolveVisibleModels`（`lib/model-scope.ts:74-129`）：无 `enabledModels` 时 `visible = getAvailable()`（已过 auth 检查，未登录的模型不在内）；有时 `visible = scopedModels`。**这就是「可用」的口径**，与 `PUT /api/models/default` 的校验（`app/api/models/default/route.ts:104-108`）同源。
- deferred provider（只在 `session_start` 注册）：`findDeferredStartupModel`（`lib/deferred-provider-models.ts:102-117`）在 `withDeferredProviderModels(runtime)` 的 scope 上解析 `{ defaultModel }`——只要 `defaultModel` 变量是那个 deferred 模型，现有机制会切换过去。
- `GET /api/models`（`app/api/models/route.ts:31-78`）已用 `createSettingsManagerForCwd`（trust-aware）读合并后的默认，scope 用 `withDeferredProviderModels(modelRuntime)`；`ModelsData`（`lib/models-cache.ts:1-20`）带 `defaultModel / defaultThinkingLevel / savedDefaultThinkingLevel`；缓存按 cwd 60 s，`invalidateModelsCache()` 清。composer 的 `loadModels` 只在 `modelsRefreshKey` 变化（`components/AppShell.tsx:291, :1832, :3415`）或重挂载时重跑。
- `PUT /api/models/default`（`app/api/models/default/route.ts:83-93`）：`shadowingProjectKeys`（`lib/default-preferences.ts:20-32`）看到受信任项目文件的三个 key 就 409——本次不改。
- **按项目存的现成先例**：`lib/harness/workspace-roots.ts` + `app/api/harness/workspace-roots/route.ts`（`~/.pi/pi-web-harness.json` 的 `workspaceRoots`，`updateHarnessSettings` 锁 + 原子写，`HarnessSettingsLockedError` → 503）。`HarnessSettings` 接口在 `lib/harness/harness-settings-file.ts:22-28`，`PI_WEB_HARNESS_SETTINGS` 可重定向。
- SDK 信任存储的键是 `realpathSync` 后的路径（`trust-manager.js:13-20`）；pi-web 的 `realPathOrResolved`（`lib/paths.ts:106-112`）等价。
- 前端：`components/ModelSelector.tsx:40` `onSetDefault`；`:353-377` 是 `scoped | all` 行（筛选框之上、列表之外）；`:413-420` 是列表内、仅无筛选时渲染的 `onClear`「Default」行（`active={!value}`）；`:438-452` 模型行的 `star`，`showAll` 时隐藏（PUT 拒绝 scope 外模型）；面板没有上下键 / Enter 的 active index（只有 Escape `:245-251`、筛选框 Tab `:383-387`）。星标以 `defaultValue`（`components/ChatInput.tsx:2911` ← `newSessionDefaultModel` ← `/api/models.defaultModel`）判定。`hooks/useSessionModels.ts:36-50` `ModelsResponse`、`:420-432` `handleSetDefaultModel`、`:479-494` `loadModels` 效应。`components/SettingsPanel.tsx:46` import、`:582` `<WorkspaceRootsSettings cwd={cwd} />`（`components/WorkspaceRootsSettings.tsx` 179 行，照抄模板）。
- i18n：fork 走片段 `lib/harness/i18n-<module>.json`（`{ key: { en, "zh-CN", "zh-TW" } }`）+ `scripts/merge-harness-i18n.mjs` 合并进 `lib/i18n/messages/{en,zh-CN,zh-TW,ko,ru}.ts`；**键必须以 `harness.` 开头**（脚本 `:50` 否则 throw），ko / ru 无译文落英文（`:57, :60`）；`en.ts` 的键是 `MessageKey` 类型——**先 merge 再 tsc**。
- git 调用先例：仓库都用异步 `promisify(execFile)`（`lib/git-changes.ts:20`、`lib/git-commit.ts:10`、`lib/worktree.ts:11`）；`lib/harness/git-review.ts` 用 `spawn`。
- 测试：`node --experimental-strip-types --test`，TS 源经 `createJiti(import.meta.url, { moduleCache: false }).import()`；模拟「外部持锁」用 `mkdirSync("<path>.lock")`，不调真 `lockSync`（`lib/harness/harness-settings-file.test.mjs:153-164`）。

## 4. 设计

### 4.1 存储（两层，职责分离）

| 层 | 位置 | 作用 | 生效条件 |
|---|---|---|---|
| **主副本（权威）** | `~/.pi/pi-web-harness.json` → `projectDefaults: { "<key>": { root, model: { provider, modelId }, thinkingLevel? } }` | pi-web 自己读；Settings 表的数据源 | 无条件（用户在 pi-web 里显式设的），仅要求模型在该 cwd 的 `scope.visible` 内 |
| **CLI 副本（尽力）** | `<root>/.pi/settings.json` 的 `defaultProvider / defaultModel / defaultThinkingLevel` | 给 pi CLI（以及任何认 pi 原生合并的工具） | pi 原生规则（CLI 的 `defaultProjectTrust`）。pi-web 不依赖它 |

- **键 = `projectIdentityKey(realPathOrResolved(root))`**（`projectDefaultKey()`）：与 SDK 信任存储同口径，经软链接（`~/link` 指向项目）或大小写不同的路径打开的会话命中同一条目。存 `root`（规范化后的原路径）供 Settings 表展示与重新同步。
- **CLI 副本不经 SDK `SettingsManager` 写**（避开 `assertProjectTrustedForWrite` 与信任耦合），由 pi-web 自己加锁原子写（0644），**只改三个 key、保留其它 key**。清除后文件若为空则删文件；`.pi/` 若因此为空则删目录（**在锁释放之后**——锁目录就在 `.pi/` 里）。文件无法读取 / 解析 → 不覆盖，报 `sync.ok=false`。别的进程持有锁 → `sync.ok=false`（副本失败，不是保存失败）。
- **横幅**：副本落盘 → 项目 `requiresTrust: true, trusted: false` → 常驻横幅；用户已接受。
- **git 安静**：`root` 是仓库**顶层**时（`git rev-parse --show-toplevel --git-path info/exclude` 一次拿到两者），若 `info/exclude` 里没有 `/.pi/settings.json` 这一行则追加——只忽略这一个文件，不动 `.gitignore`，不产生提交。`root` 是仓库子目录时**跳过**（模式锚定顶层，不匹配；结果带 `note: "subfolder"`，该子目录的 `git status` 会显示副本——已知限制）。非 git 目录无事可做。全程异步，失败只记录。读 `info/exclude` 内容判重，不用 `check-ignore`（它不报已跟踪文件）。
- 被覆盖的手写值：保存前文件里已有且与新值不同的 key → 响应 `sync.replaced: string[]`，行内提示一次。
- 同步失败（目录只读、磁盘满）→ 主副本仍保存成功，响应带 `sync: { ok: false, error }`，Settings 表该行显示「未同步到项目文件」。`ref/` 整目录删掉重拉后主副本仍在，表里显示「项目文件缺失」，PUT 一次即重新同步（幂等）。

### 4.2 解析（纯函数，`lib/harness/project-defaults.ts`）

```
resolveProjectDefault(cwd, { offered, settings }) →
  { model?, thinkingLevel?, source: "project" | "settings", unavailableProjectModel? }
```
1. `entry = projectDefaults[projectDefaultKey(cwd)]`——**精确匹配**，不向上找 git 根，不归并 worktree。
2. `entry` 存在且 `offered(entry.model)` → `{ model, thinkingLevel: entry.thinkingLevel, source: "project" }`。
3. `entry` 存在但 `offered` 为 false → 记 `unavailableProjectModel`，继续 4。
4. 否则 `settings.getDefaultProvider()/getDefaultModel()/getDefaultThinkingLevel()`（SDK 已合并「受信任项目文件 + 全局」）→ `source: "settings"`。

**`offered` 的口径由调用方传入，两处各自不同**（同一个解析函数，各自的可见集合）：
- `GET /api/models`：`(m) => scope.visible.some(match)`，其中 `scope = resolveVisibleModels(withDeferredProviderModels(runtime), enabledModels)`——与该路由给选择器的列表同源。
- `startRpcSession`：`(m) => scope.visible.some(match) || findDeferredModel(services.modelRuntime, m.provider, m.modelId) !== undefined`——会话自己的 runtime 还没有 `session_start` 才注册的 provider，deferred 的算可用，交给现有 `deferredStartup` 机制切换。
- `availableModels`（`getAvailable()`）**只留给显式 pick**（现状 `:977-982`）。项目模型 ∈ available 但 ∉ visible（`enabledModels` 之外）= 不可用 → 回退 + 标红；不越出 scope。

`listProjectDefaults()` 供 Settings 表：每条附 `rootExists`、`projectFile: "synced" | "differs" | "missing" | "unreadable"`。可用性不在列表里算（要按 cwd 建 runtime，有项目扩展的 cwd 会触发昂贵的 build），由前端每行取 `/api/models?cwd=<root>`（已有 60 s 缓存）。

### 4.3 服务端裁决（保证生效的核心）

- `startRpcSession`（`lib/rpc-manager.ts`），**仅当 `!hasExistingMessages`**：
  - `:983-987`：`defaultModel` ← `resolveProjectDefault(sessionCwd, { offered, settings }).model`（`unavailable` 时自然落到 pi 默认）。
  - **推理级别**（`:997-1002` 与 `:1047-1055`）：`selectInitialModelScope` 的 `thinkingLevel` 选项**保持显式 `thinkingLevel`**，不混入项目级别（否则显式 pick 了别的模型也会套上项目模型的级别）。新会话无显式级别、`initial.model` 就是项目模型、且 `initial.thinkingLevel`（scope 的 pin）为空时：`startupLevel = settings.getModelThinkingLevel(model) ?? projectDefault.thinkingLevel`，传给 `createAgentSessionFromServices`；`:1035-1039` 的 deferred 链里同样插在 `getModelThinkingLevel(...)` 之后、`getDefaultThinkingLevel()` 之前。于是顺序为：显式级别 > scope pin > `modelThinkingLevels` > 项目级别 > 全局 `defaultThinkingLevel` > SDK 默认。这段封成 `project-defaults.ts` 的纯函数，`rpc-manager.ts` 只调一行。
  - `:990-996` `restoredModel` 分支不动。总改动一个 import + 三处表达式，带 `// fork: project-defaults`。
- `GET /api/models`（`app/api/models/route.ts:61-78`）：`defaultModel` = 同一解析的结果；`ModelsData` 新增 `projectDefault: { model, thinkingLevel, unavailable: boolean } | null` 与 `savedDefaultModel`（全局 `settings.json` 的原始值，给模型星标用——否则叠加后实心星标会标在项目默认行，而点别的行星标写的是全局）。砍掉 `defaultModelSource`（`projectDefault !== null && !unavailable` 即可推出）。
- `PUT /api/models/default`（全局）**契约不变、响应不变**。前端从当前 cwd 的 `/api/models.projectDefault` 推出「本项目使用自己的默认」补进 toast；受信任且手写了三个 key 的项目仍 409（现状）。

### 4.4 API（fork-local，`app/api/harness/project-defaults/route.ts`，风格照 workspace-roots）

```
GET                      → { success, data: { projects: ListedProjectDefault[] } }
PUT  { cwd, model?: {provider, modelId}, thinkingLevel?: string | null }   → { success, data: { entry, sync } }
DELETE { cwd }           → { success, data: { cleared } }
```
- 砍掉 `GET ?cwd=`（选择器行用 `/api/models.projectDefault`，Settings 表列全部）与 `models`（每行取 `/api/models?cwd=`）。
- `cwd` 绝对路径（`~` 可展开）、必须存在且是目录、在 allowed roots（`isExistingFilePathAllowed`）→ 否则 400 / 403。
- PUT 的 `model` 必须在**该 cwd** 的 `scope.visible` 内：`createSettingsManagerForCwd` + `getModelRuntimeForCwd` + `resolveVisibleModels(withDeferredProviderModels(...))`（与 `/api/models/default` 同一条校验路径）→ 否则 404 `Model not available`。`thinkingLevel` 过 `isThinkingLevel`，否则 400；`null` = 清级别；字段缺省 = 不变；无 `model` 且无既有条目 → 400。
- `HarnessSettingsLockedError` → 503（主副本写不进）。副本的锁冲突不是错误（`sync.ok=false`）。
- 成功后 `invalidateModelsCache()`。请求只认 `cwd`，键由服务端派生。

### 4.5 前端

**A. 模型选择器（快捷设置）**——`components/ModelSelector.tsx`
- 星标保持单击 = 全局默认（不动），但它的判定改用 `savedDefaultModel`（见 §4.3）。
- 落点：**列表内、`onClear`「Default」行之上**（`:413` 之前），传 `gutter` 与星标列对齐，随列表滚动。文案：「设为本项目默认：<`value` 的模型名>」（`value` = 会话 / composer 当前模型，面板里没有别的「高亮」概念）；`projectDefault.model` 等于当前模型时变为「清除本项目的默认」。点击 → 回调 → 面板关闭（与星标一致）。
- 隐藏条件：`showAll` 为 true，或当前模型不在 `options`（scoped）里——PUT 会对 scope 外模型 404。
- 新 props：`projectDefault?: { model, thinkingLevel } | null`、`onSetProjectDefault?: (model) => void`、`onClearProjectDefault?: () => void`；不传则不渲染（subagent profile form 不受影响）。`ChatInput` 传入。
- `useSessionModels`：读 `ModelsResponse.projectDefault`；新增 `handleSetProjectDefaultModel / handleClearProjectDefaultModel`（PUT / DELETE，成功后 `reloadModelsQuietly()`，**不动 `newSessionModelOverrideRef`**）；不可用提示（`projectDefault.unavailable`）按 `${cwd}:${provider}:${modelId}` 在 ref 里去重——`loadModels` 每次 `modelsRefreshKey` 变化和重挂载都重跑。

**B. Settings › General › 项目默认模型**——新组件 `components/ProjectDefaultsSettings.tsx`（照 `WorkspaceRootsSettings`），`SettingsPanel.tsx` 在 `<WorkspaceRootsSettings>` 之后挂一行。
- 表格每行：项目（basename，tooltip 全路径，等宽字体）· 模型 `<select>`（按 provider `optgroup`，选项来自 `GET /api/models?cwd=<row.root>`）· 推理级别 `<select>`（auto + `thinkingLevels[provider:id]`）· 状态（不可用 / 项目文件未同步 / 根目录不存在 / 子目录未排除）· 删除。改动即 PUT（部分更新），失败行内报错，`sync.replaced` 非空时提示一次。
- 添加：路径输入框（`/absolute/path` 或 `~/`，服务端规范化 + 存在性校验），与 Workspace folders 的添加框一致。
- **写入成功后 bump `modelsRefreshKey`**（照 `AppShell.tsx:1832` 信任变更的做法），让打开的 composer 重新 `loadModels`；多标签页之间无法通知（写入风险）。
- 空态文案：「还没有项目默认。新会话在各项目里使用全局默认。」

**C. 文案**：新增 `lib/harness/i18n-project-defaults.json`，键 `harness.projectDefaults.*`（en / zh-CN / zh-TW 手写，ko / ru 落英文），**先跑** `scripts/merge-harness-i18n.mjs` **再** tsc。

### 4.6 文档与登记
- `AGENTS.md`：路由表加 `harness/project-defaults/route.ts` 一行；Fork-local Files 加 `lib/harness/project-defaults.ts`、`components/ProjectDefaultsSettings.tsx`。
- `docs/agents/models.md`「Model defaults for new sessions」补项目默认一段（含 §2 的信任翻转结论、横幅、以及「空会话上的显式 pick 在 wrapper 重启后会回到默认模型」这一既有行为——今天全局默认如此，项目默认只是换了值）；`docs/agents/harness.md` 加小节；`docs/fork-upstream-touchpoints.md` 为 `lib/rpc-manager.ts`、`app/api/models/route.ts`、`components/ModelSelector.tsx`、`components/ChatInput.tsx`、`components/SettingsPanel.tsx` 补/更新触点行（`app/api/models/default/route.ts` 不再触碰）。

## 5. 实施拆解

| # | 模块 | 文件 | 要点 | 状态 |
|---|---|---|---|---|
| 1 | 存储 + 解析 | `lib/harness/project-defaults.ts`（新）、`harness-settings-file.ts`（接口加 `projectDefaults?`） | §4.1 / §4.2 | ✅ 13/13 |
| 2 | 项目文件同步 + git 安静 | 同上 | 锁释放后删空目录；锁冲突 = 副本失败；仓库顶层才写 exclude；`replaced` | ✅ |
| 3 | 启动裁决 | `lib/rpc-manager.ts` `:983-987`、`:997-1002`、`:1035-1039`、`:1047-1055` | §4.3 的两处表达式；`// fork: project-defaults` | |
| 4 | 列表叠加 | `app/api/models/route.ts:61-78`、`lib/models-cache.ts`（`ModelsData`） | `projectDefault`、`savedDefaultModel` | |
| 5 | API | `app/api/harness/project-defaults/route.ts`（新）+ 测试 | §4.4 | |
| 6 | 选择器行 | `components/ModelSelector.tsx`、`components/ChatInput.tsx`、`hooks/useSessionModels.ts`、`components/ChatWindow.tsx`（透传） | §4.5-A | |
| 7 | Settings 表 | `components/ProjectDefaultsSettings.tsx`（新）、`components/SettingsPanel.tsx`、`components/AppShell.tsx`（bump key 的回调） | §4.5-B | |
| 8 | 文案 | `lib/harness/i18n-project-defaults.json`（新）+ merge | §4.5-C | |
| 9 | 测试 | 见 §6 | | |
| 10 | 文档 | AGENTS.md、models.md、harness.md、touchpoints | §4.6 | |

主会话做 #1–#5、#9（后端 + 启动链路）；#6–#8 前端在后端端到端验证后做。

## 6. 验证

**单测**（`node --experimental-strip-types --test`，jiti 加载）
- `lib/harness/project-defaults.test.mjs`（已过 13 条）：根因钉；存储 / 部分更新 / 首存需 model；清除（空文件空目录、不凭空建 `.pi/`）；list 的 `rootExists / projectFile`；漂移重同步、损坏不覆盖、幂等不重写；锁冲突 = 副本失败；exclude 顶层一次、子目录 `note`、非 git 无事；软链接同键；`replaced`；解析精确匹配 / 尾斜杠 / 子目录不命中 / 不可用回退。
- **待补**：项目模型 ∈ `availableModels`、∉ `visible` → `source: "settings"` + `unavailableProjectModel`（在 `/api/models` 或 rpc 层的测试里，用真实 `resolveVisibleModels`）；`projectStartupThinkingLevel` 的优先级表（显式 > pin > modelThinkingLevels > 项目 > 全局）。
- `app/api/harness/project-defaults/route.test.mjs`：GET / PUT / DELETE；400（非绝对、不存在、非法 thinkingLevel、无 model）、403、404（模型不可见）、503（harness 锁）、成功后 `invalidateModelsCache`。
- `app/api/models/route.test.mjs`：`defaultModel` 叠加、`projectDefault`、`savedDefaultModel`、deferred 模型作为项目默认时 GET 侧 `offered` 为真。
- `lib/agent-docs.test.mjs`：AGENTS.md 新路径可解析。
- 前端：`components/ModelSelector.test.mjs` 补该行渲染 / 回调 / 隐藏条件 / 不传 props 不渲染。

**门禁顺序**：merge i18n → `node_modules/.bin/tsc --noEmit` → `npm run lint` → 全量 `npm test`（既有 flaky：mcp-test / subagent-runtime / plantuml，基线对照）。

**端到端（隔离环境，不碰真实配置）**：`PI_WEB_HARNESS_SETTINGS=/tmp/pw-pd/harness.json`，`node_modules/.bin/next dev -H 127.0.0.1 -p 30199`（勿用 30141 / `npm run dev`），项目 `/tmp/pw-pd/a`、`/tmp/pw-pd/b`（`git init` 各一）。
1. `PUT project-defaults {cwd: a, model: M1}` → `GET /api/models?cwd=/tmp/pw-pd/a` 的 `defaultModel` = M1、`projectDefault.unavailable=false`；`…/b` = 全局、`projectDefault=null`。
2. **`POST /api/agent/new {cwd: a, type: "ensure_session"}` 返回的 `model` = M1；b = 全局**——上次失败的直接验收点。
3. `a/sub`（子目录）→ 全局。
4. `cat a/.pi/settings.json` 三 key 正确且保留预置的其它 key；`git -C a status --short` 为空；**横幅出现**（页面或 `/api/sessions` 的 trust 状态）。
5. DELETE → a 回全局；文件三 key 消失。
6. 停 dev server、删 `/tmp/pw-pd`、确认 `~/.pi/pi-web-harness.json` 仍不存在、`~/.pi/agent/trust.json` 未变（前后 sha256）。

## 7. 风险与取舍

- **横幅**：用户已接受；文档与 E2E 写明。
- **automations / Telegram 自动继承项目默认**：它们的 cwd 多为固定项目，这是期望行为；automation 已有 `model` 字段可显式覆盖。
- **`enabledModels` 之外的项目模型 = 不可用**：与全局默认同规则（`/api/models/default` 也拒绝 scope 外模型）；不越出 scope，否则要重写 `startsOnDefault / deferredStartup` 语义。
- **仓库子目录保存**：副本写到子目录但无法从 `git status` 排除（模式锚定顶层）；结果带 `note`，Settings 显示。精确根语义下用户直接在仓库根保存即可避开。
- **多标签页**：Settings 写入只 bump 本窗口的 `modelsRefreshKey`，其它窗口最多 60 s 后（服务端缓存 TTL）自然刷新。
- **空会话的显式 pick**：`ensure_session` 建出的会话（有文件无消息）上选模型，SDK 写 `model_change`，但 `startRpcSession` 只在有消息时读它——wrapper 重启后起在默认模型上。今天全局默认已如此，项目默认只是换了值；写进 models.md，不在本次修。
- **手写了三个 key 的受信任项目**：`PUT /api/models/default` 仍 409（现状）；项目默认以 pi-web 配置为准覆盖它们（响应 `replaced` 提示）。
- **`rpc-manager.ts` 是上游文件**：改动集中在默认值与级别的表达式，合并上游时冲突面小。

## 8. 后续（不在本次）
- 空会话显式 pick 的持久化（§7）。
- 项目文件 → 主副本差异的「采用项目文件值」一键操作；`POST { action: "sync" }`（当前 PUT 幂等即可覆盖）。
- 子目录 / worktree 继承（若精确根不够用）。
