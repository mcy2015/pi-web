# pi-web fork — Harness 层计划（Phase 1：执行模式 / Plan 面板与计划落盘 / 多仓库根）

> 仓库：`/Volumes/Data Vault/PiSpace/pi-web`（fork `mcy2015/pi-web`，真正开发分支 `personal/main` @ `e2bb5f04`，已合上游 v0.20.0）
> 定位变更：fork 从「pi 的轻量 Web 前端」转为「以 agent 为中心的 ADE（Agent Development Environment）」。上游 `CONTRIBUTING.md` 的 out-of-scope 清单（IDE / Git client / 多窗格 / 编辑文件）对本 fork **不再适用**，但 §3 隔离纪律必须守（用户拍板 Q2=a：继续同步上游）。
> 对标（2026-12-01 联网核实）：ZCode（Z.ai，agent-first 桌面 ADE：文件管理器 + 终端 + Git 同窗，五档执行模式，`.zcode/plans/` 计划落盘）、Codex（并行 worktree 任务 + 可视化 Diff 审查）、DeepSeek Harness（插件化 runtime，对 pi 无增量）。
> 平台：纯 Web（Q3 暂定 a），桌面浏览器为目标；手机端保持现状。
> 计划状态：**v2 定稿（2026-12-01）**——v1 经 reviewer 独立评审（阻断 4 / 建议 6 / 可选 3，全部并入，见 §8）；§9 五条用户按建议拍板。定稿即归档：实施期以代码 + 任务书为准，本文档只维护 §10 进度。

## 1. 已拍板的决策

| 项 | 决定（用户 2026-12-01） |
|---|---|
| 第一阶段范围 | Q1=c：harness 层——**执行模式**、**Plan 模式呈现 + 计划落盘**、**多仓库项目** |
| 上游关系 | Q2=a：继续同步上游；新功能全部 fork-local，上游文件只留「注册点」（§4.5 穷举） |
| 平台 | Q3=a：纯 Web；不做桌面壳 |
| 模式档数 | **6 档**：`default / ask / plan / confirm / auto-edit / full`（`ask` 只读复用现有预设） |
| 计划文件目录 | **`<cwd>/.pi/plans/`**（ZCode 同款，仓内可见、需自行 gitignore）；`~/.pi/pi-web-harness.json` 的 `planDir` 可覆盖 |
| 多仓库 Phase 1 范围 | 持久化根 + `/files` 页多根 + `@` 索引跨根 + Settings 管理；侧栏单根与 Git 聚合留 Phase 2 |
| 确认语义 Phase 1 | 仅 Allow once / Block；「本会话总是允许」Phase 1.5 |
| 子代理 / automations | 子代理会话**不注入**审批门，改为在父会话用 confirm 把关 `Agent` 生成动作（reviewer B1 方案 a）；automations 固定 `full` |
| 不在本计划 | 工作区壳子（多窗格 IDE 布局）、可编辑文件、Diff 审查、内嵌预览（Q1 的 a/b/d，后续阶段） |

## 2. 现状结论（行号为 `e2bb5f04`；v1 两路 Explore 调研 + reviewer 复核 30+ 处锚点，v2 已按复核修正）

### 2.1 工具集与预设（执行模式的地基已有一半）
- 会话工具 pin 持久化为 custom entry `pi-web:tool-selection`（`lib/session-tool-selection.ts:5`；写 `appendSessionToolSelection` `:61-69`，内部 `sessionManager.appendCustomEntry(type, {version:1, tools})`；清除 `{version:1, cleared:true}` `:84-89`）；branch 内最新有效条目由 `readSessionToolSelection(entries)`（`:42-51`）取。SDK 签名 `appendCustomEntry(customType, data?)`（`dist/core/session-manager.d.ts:280`）。
- 预设 5 档（`lib/tool-presets.ts:20-28`）：`configured`（不 pin，跟 `defaultTools`）/ `none` / `read-only` = read,grep,find,ls / `default` = read,bash,edit,write / `full` = 7 个内置；`powershell` 亦为内置（`:31`）。浏览器侧「最近选的预设」存 localStorage `pi-tool-preset`（`lib/tool-preset-preference.ts`）；UI 下拉在 `components/ChatInput.tsx:3794-3854`（`:3791-3796` 注释已承认手机上会跑出屏幕）。
- `set_tools` 派发：`app/api/agent/[id]/route.ts:29-40` → `getRpcSession(id)`、`existing?.sessionFile || resolveSessionPath(id)`、`setRpcSessionTools(id, filePath, toolNames)`（`lib/rpc-manager.ts:3320`，导出）：先 append entry（`:3380-3381`）再 `setActiveToolSelection`（`:1218` → `resolveActiveToolNames` `:358` **只替换 coding tools，其余 active 工具保留**）；只有跨 Chat-only 边界（`:3377-3379`）才重建会话。导出面另有 `getRpcSession` `:3236`、`getLiveRpcSession` `:3258`、`startRpcSession` `:3698`。
- 只读 pin 触发 `createReadOnlyMcpPolicyExtension`（`lib/mcp-read-only-policy.ts:76-94`；`:59-75` 是子代理版）：`tool_call` 拦截无 `readOnlyHint` 的 MCP 工具；判定 `isReadOnlySelection` `:24-26`、`isMcpTool` `:29-31`。**注入方式 = 在 factory 数组里内联一行**（`lib/rpc-manager.ts:3882`），不是 `builtin()`。
- 内置扩展：`BUILTIN_EXTENSION_NAMES = ["codemode","tool-search","mcp","todo"]`（`lib/builtin-extensions.ts:274`），`builtin(name, factory)`（`:387`）打 `replaceable:true, builtin:true`——同名扩展可无警告替换，所以**安全门不用它**；`createPiWebBuiltinExtensions` 的返回值在 subagent / chatOnly / sideChat 下为 `undefined`（`lib/rpc-manager.ts:3824-3826`）→ 落盘类内置扩展用它可自动排除这三类会话。`:3894-3896` 的 `extensionsOverride` 是**过滤已加载扩展的链**（rpiv-todo 压制），不是注入点。子代理的 factory 数组在 `lib/subagent-runtime.ts:679-683`，不含任何 fork 扩展。
- pi 侧（reviewer 核实）：`tool_call` 处理器内 `await ctx.ui.confirm` 官方示例 `docs/extensions.md:2779-2782`；RPC 下 dialog 方法 emit `extension_ui_request` 并阻塞至 `extension_ui_response`（`docs/rpc-extension-ui.md:5`）；`ctx.hasUI` = `uiContext !== noOpUIContext`（`docs/extensions.md:1175-1177`），pi-web 对**所有**非 chat-only 包装（含子代理，`rpc-manager.ts:3125 beginExtensionBinding`）恒为真——「子代理无 UI 会卡死」不成立，Phase 1.5 若要在子代理注入门，必须用非 UI 的策略；`tool_result` 事件带 `details`（`docs/extensions.md:1060-1061`）；`appendEntry` 无命名空间规则（`:1683-1700`），`pi-web:` 前缀与既有 `pi-web:tool-selection` 一致；`before_agent_start` 优先改 `systemPromptOptions.sections/promptGuidelines`（`:657`）。
- 扩展 UI 回路完整可用：`bindExtensions({uiContext, mode:"rpc"})`（`lib/rpc-manager.ts:1110-1112`）→ `extension_ui_request`（`:2817-2891`，`pendingUiResponses` 挂起）→ `components/ChatWindow.tsx:1063 <ExtensionDialog>` → `extension_ui_response`（`:2119-2124` → `resolveExtensionUiResponse` `:2368-2372`）；Stop 会关闭挂起对话框、confirm 返回 falsy → 门按 block 处理（`:3009` 注释）；测试 `lib/rpc-manager-extension-ui.test.mjs:81,91`。**审批弹窗不需要新协议。**

### 2.2 Plan 模式（你本机在用的 `@narumitw/pi-plan-mode@0.59.2`）
- pi 核心**没有** plan mode（`dist/` 零命中）；它来自 `~/.pi/agent/settings.json` 的 `packages`（`npm:@narumitw/pi-plan-mode`）。pi-web 的 `app/components/lib/hooks/docs` 对 plan_mode **零引用**——现在全靠通用扩展 UI 透传：问题卡是顺序 `select` 弹窗、状态栏文字、没有模式指示、计划不落盘。
- 协议（只依赖**会话文件协议**，不碰私有实现；源码路径 `/Users/henry/.pi/agent/npm/node_modules/@narumitw/pi-plan-mode/src/`）：
  - 状态 entry `plan-mode-state`（`plan-mode.ts:106`），`data` = `PlanModeState`（`state.ts:51-64`）：`enabled: boolean`、`latestPlan?`、`latestPlanSource?`、`awaitingAction: boolean`、`savedPlan?: {plan, source}`、`activeImplementation?: {id, plan, source, startedAt, retention?}`、`pendingImplementationRuntime?`、`selectedToolNames?`、`workflowToolPolicy?`、思考级字段…——**顶层无 `version`**（`state.ts:41` 的 version 属 `PendingImplementationRuntime`），读取端用 `typeof enabled === "boolean"` 判形。
  - 模式契约 custom message `plan-mode-transition`（`mode-contract.ts:4`）携 `details:{version, mode}`（`:38`）；另有 `plan-mode-context` / `plan-mode-implementation-context` / `proposed-plan` / `plan-mode-recovered-input` 消息类型。
  - 工具 `plan_mode_question` / `plan_mode_complete`（`question-tool.ts:4`、`completion-tool.ts:4`）；完成结果 `details = {version:1, source:"plan_mode_complete", plan}`（`completion-tool.ts:8-12`）；完成时 `acceptCompletedPlan` 已 persist `latestPlan` 并置 `awaitingAction`（`plan-mode.ts:1009-1016`）。
  - 状态栏 `ctx.ui.setStatus(STATUS_KEY, …)`（`presentation.ts:10`）→ pi-web `ExtensionStatusBar` 已能显示；TUI 快捷键（`plan-mode.ts:398-410`）在 RPC 下到不了浏览器，与 Web 端 Shift+Tab **不同步**（文档注明）。
- **全部 `/plan*` 子命令支持 RPC**（README「All routes support TUI and RPC」）：`/plan`、`start`、`/plan <prompt>`、`tools`、`show`、`finalize`、`implement`、`save`、`settings`、`export [path]`、`exit`。pi-web 用既有 `session.prompt("/plan …")` 即可驱动，**无需新 RPC 命令**。
- **陷阱（reviewer B2）**：`exitPlanMode`（`plan-mode.ts:924-952`）无条件清空 `savedPlan` / `activeImplementation` / `latestPlan` 并 persist；而 `/plan save` 本身就关闭 plan 模式（`savePlanForLater` `:1073-1100`）。→ 切出 `plan` 档时**只有在最新 `plan-mode-state.enabled === true` 才发 `/plan exit`**，`saved` / `implementing` 态切出不发任何命令。
- **陷阱（reviewer S2）**：plan-mode 的 shell 策略是 **deny-list**（`tool-policy.ts:36-66`，约 30 个命令名），不拦 `node -e` / `python3 -c` / `make` / `curl | sh` / `npx`——「plan 档自带 fail-closed 兜底」不成立 → `plan` 档下 fork 审批门以 **confirm** 叠加运行。
- 计划落盘只有手动 `/plan export [path]`（默认 `PLAN.md`，不覆盖已有文件）——没有 ZCode 式自动落盘。
- pi-web 对 `custom_message` 的渲染：`lib/session-reader.ts:842-843` → `{role:"custom", customType, display}`；`!display` 隐藏（`lib/message-display.ts:73`），其余走 `components/MessageView.tsx:329` / `:2116` 的通用块。

### 2.3 多仓库
- **pi SDK 无多根概念**（`docs/sdk.md:54`：单 `cwd` 决定资源发现/上下文/会话分组/工具路径）；pi 工具本身不限路径、无沙箱（`docs/security.md:3`）→ **agent 侧零改动**，多仓库纯属 pi-web 的文件访问 / 索引 / Git 面板 / 侧栏问题。
- 允许根 `getAllowedFileRoots()`（`lib/file-access.ts:17-35`，TTL 常量 `:15`，缓存 `globalThis.__piAllowedRootsCache`）= 所有会话 cwd + projectRoot + 额外根（`getAdditionalAllowedRoots()` `lib/allowed-roots.ts:19-25`，**纯内存**、重启即失）。校验链（reviewer 核实无新绕过）：`lib/path-security.ts:55-61` 拒 `..`、`:60-81` 对 target 与 root 都 realpath、`:18-24` Windows 大小写折叠。
- 「项目」= git 主仓根 `resolveProject(cwd)`（`lib/worktree.ts:208`，`--git-common-dir` 折叠 worktree）；identity key `lib/project-identity.ts:10-25`；分组 `workspaceKeyOf` `lib/project-groups.ts`；侧栏状态 `~/.pi/pi-web-session-state.json`（`lib/session-ui-state.ts:22-36`，known keys 受校验）。
- 入口 `POST /api/cwd/validate`（`app/api/cwd/validate/route.ts:17-49`）对任何已存在目录 `allowFileRoot`（`:38`），无根约束——上游既有行为；本计划把根**持久化**后它就永久生效，所以 harness.json 必须 0600、Settings 可审计可删。
- 文件索引单 cwd（`app/api/file-index/route.ts:107-143`，先 `git ls-files -C cwd` `:54-58` 再 walk）；Git 每次单仓（`lib/git-changes.ts:38`、`lib/git-commit.ts:74`、`lib/git-graph.ts:37-39` 都 `rev-parse --show-toplevel`）。
- linked directory 机制已有（`lib/linked-directory.ts:48-69, 94-123`；`components/FileExplorer.tsx:258-267, 404-413`；`app/api/files/[...path]/route.ts:110-129`）。

### 2.4 测试与配置基建（reviewer S6）
- `npm test` = node test runner + `--experimental-strip-types`，glob 含 `lib/**/*.test.mjs`（`package.json:47`）→ 新测试即插即用；单测经 `jiti` 导入 `.ts`（`lib/todo-extension.test.mjs:1-8` 用 `createJiti(import.meta.url).import("./x.ts")`）；扩展 stub 模式 `lib/todo-extension.test.mjs:13-25`（`pi.on` 收集 handler、`ctx.sessionManager.{getSessionId,getBranch}` 假对象、`toolResultEntry` 形状）；真 `SessionManager.inMemory` 集成模式见 `lib/mcp-read-only-policy.integration.test.mjs`；tmp 目录 `mkdtempSync`（`lib/share-store.test.mjs:3-4,35`）。门测试需补 `ctx.ui.confirm` 假返回与 `pi.getAllTools()`。
- 原子写：`writePrivateFileAtomicSync(path, contents)`（`lib/atomic-file.ts:45`，0600）；锁式写模式见 `lib/share-store.ts` / `lib/global-settings-file.ts`（`proper-lockfile`）。
- Settings 分区在 `lib/settings-navigation.ts:15-25`（`SETTINGS_SECTION_VALUES`，加分区要改上游）→ Phase 1 把「Workspace folders」做成 General 分区里的一个 block，不加分区。
- 三语：`lib/i18n/messages/{en,zh-CN,zh-TW}.ts`，规则 `docs/i18n.md:97-112`。

## 3. 约定（隔离纪律，所有任务书必须遵守）

1. 新代码只进 fork-local 文件：`lib/harness/*.ts`、`components/ExecutionModeSelector.tsx` / `PlanPanel.tsx` / `WorkspaceExplorer.tsx` / `WorkspaceRootsSettings.tsx`、`app/api/harness/**` 与 `app/api/sessions/[id]/{mode,plan}/route.ts`。
2. 上游文件只允许改「注册点」，穷举见 §4.5，每处 ≤ 10 行（`file-index` 例外 ≤ 30 行）；实施时同步维护 `docs/fork-upstream-touchpoints.md`（文件 + 锚点 + 改动摘要），每次上游合并后按它逐条核对。**不改 `components/AppShell.tsx`**（Phase 1 不要右栏 tab）。
3. fork 状态持久化沿用既有通道：会话级 = custom entry（`pi-web:` 前缀、`version` 字段、branch 内最新有效条目语义同 `readSessionToolSelection`）；全局级 = **新文件 `~/.pi/pi-web-harness.json`**（`writePrivateFileAtomicSync` 0600 + `proper-lockfile`），**不往上游的 `pi-web-session-state.json` 加 key**。
4. 不替换 pi 内置工具（`docs/extensions.md:2358`：同名覆盖无警告）；审批一律做成 `tool_call` 审批门扩展（官方示例 `docs/extensions.md:2779-2782`），**用 inline factory（`hidden:true`）注入 normal 会话的 factory 数组，不用 `builtin()`**（后者可被同名扩展无警告替换）；不修改 `event.input`。
5. 不依赖 `@narumitw/pi-plan-mode` 的私有实现，只读其会话文件协议；读取端容错（未知形状 → `unknown`，绝不抛错），并以其版本写 fixture 测试。fork 不 vendor 该扩展；`plan` 档在扩展未安装时于选择器中禁用并提示。
6. 新 UI 文案三语（`lib/i18n/messages/`，见 `docs/i18n.md`）；Phase 1 不新增运行时依赖。
7. 验证口径：`npm test`、`node_modules/.bin/tsc --noEmit`、`npm run lint`；**禁止 `next build`、禁止 `next dev --webpack`**；dev server 先 `lsof -nP -iTCP:30141 -sTCP:LISTEN` 复用健康进程。
8. 版本号不动（全局 Hard Rules：只在合并上游 / 正式发布两个时刻变）。
9. 每张任务书交回前把自己的文件登记进 `docs/agents/harness.md`（AGENTS.md Topic Notes 已挂链接），上游触点登记进 `docs/fork-upstream-touchpoints.md`。

## 4. 架构设计

### 4.1 执行模式（Execution modes）
实体 `ExecutionMode`，会话级，持久化 custom entry `pi-web:execution-mode` `{version:1, mode}`。

| 模式 | 工具 pin | 审批门（fork inline 扩展 `execution-mode`，仅 normal 会话） | Plan |
|---|---|---|---|
| `default` | 不 pin（= configured） | 无 | 关 |
| `ask`（只读） | `PRESET_READ_ONLY` | 既有 read-only MCP policy；fork 门对 `bash`/`powershell`/`Agent`/非 readOnly MCP 一律 confirm | 关 |
| `plan` | `PRESET_READ_ONLY` + `bash` | plan-mode 扩展策略（edit/write 不在 pin；shell 为 deny-list）**+ fork 门按 `confirm` 叠加** | **开**（切入 `/plan start`；切出仅当 `plan-mode-state.enabled === true` 才发 `/plan exit`） |
| `confirm` | 不 pin | `edit` / `write`、非白名单 shell、`Agent`、非 readOnly MCP → `ctx.ui.confirm` | 关 |
| `auto-edit` | 不 pin | 非白名单 shell、`Agent`、非 readOnly MCP → confirm；`edit` / `write` 放行 | 关 |
| `full` | 不 pin | 无门 | 关 |

- **分类器** `lib/harness/execution-mode-policy.ts`（纯函数、可测）。**唯一放行路径**：整条命令按 `;` `|` `&` `&&` `||` 换行切成段，**每段首词命中白名单，且整条命令无 `$(`、反引号、`<(`，重定向仅限 `/dev/*`**；否则 → 需确认。白名单两层：
  - `READ_ONLY_COMMANDS`（真只读）：`ls` `cat` `head` `tail` `wc` `file` `stat` `du` `df` `which` `echo` `pwd` `whoami` `date` `uname` `env`（无参）`grep` `rg` `find`（无 `-exec/-delete/-ok`）`fd` `tree` `diff` `sed`（无 `-i`）`awk` `sort` `uniq` `jq` `yq` `git status|log|diff|show|rev-parse|ls-files|remote -v|describe|blame|shortlog|stash list`、`git branch`（仅无参或 `--list|-a|-r|-v|--show-current`）、`gh pr view|list` `gh issue view|list`、`ps` `lsof` `netstat`、`node --version` `npm ls|view|outdated`、`cargo --version` 类 `--version`/`-V` 调用。
  - `TRUSTED_CHECKS`（按策略信任，可能写缓存/产物、执行 package.json 脚本）：默认 `npm test` `npm run lint` `npm run typecheck` `npx tsc --noEmit` `go test` `dotnet test`；可在 `~/.pi/pi-web-harness.json` 的 `trustedChecks` 增删。
  - 显式**不在**白名单：`tsc`（默认 emit）、`go build` / `dotnet build`（产物 + pre-build 脚本）、`npm run <其他>`、`make`、`npx <pkg>`、`node -e` / `python3 -c` / `perl -e`、`xargs`、`tee`、`mv` `cp` `rm` `mkdir` `touch` `chmod` `git commit|push|checkout|switch|reset|rebase|merge|revert|tag|stash(push|pop|apply|drop)|config|add|rm`。`powershell` 工具在 `ask`/`plan`/`confirm`/`auto-edit` 下一律 confirm。
  - `lib/bash-written-files.ts` **不参与判定**（它明示「rm 不算写入」，best-effort），最多用于 confirm 弹窗文案「将写入：…」。
- **审批门** `lib/harness/execution-mode-extension.ts`：inline factory，`createExecutionModeGateExtension({ readMode })`，在 `lib/rpc-manager.ts:3879-3893` 的数组里紧邻 `createReadOnlyMcpPolicyExtension()` 加一行（`hidden:true`，不入 `BUILTIN_EXTENSION_NAMES`）。`tool_call` 处理器：读会话最新 `pi-web:execution-mode`（同 `mcp-read-only-policy` 读 pin）→ 分类 → 需确认 → `await ctx.ui.confirm(title, message)`，falsy 即 `{block:true, reason}`；`ctx.hasUI` 为假直接 block；`Agent` 工具调用在 `ask`/`plan`/`confirm`/`auto-edit` 下 confirm（`get_subagent_result` / `steer_subagent` 放行）。与 plan-mode / read-only policy 的处理器**并存**（pi 跑全部 handler，任一 block 即 block）。子代理会话（`subagent-runtime.ts:679-683`）不注入——生成动作已在父会话把关。
- **模式切换 = 三步合一**（`lib/harness/execution-mode-service.ts`）：① append `pi-web:execution-mode`（活会话 `wrapper.inner.sessionManager.appendCustomEntry`；离线镜像 `setRpcSessionTools` 的离线路径）；② pin 变化走既有 `setRpcSessionTools`；③ plan 过渡由纯函数 `planTransitionCommand(entries, nextMode)` 决定：切入且 `enabled !== true` → `start`；切出且 `enabled === true` → `exit`；其余 → 无（**不发** `/plan exit`）。命令经 `wrapper.send({type:"prompt", message:"/plan start"})` 发出（形状照 `app/api/agent/new/route.ts:92` 的 promptCommand）。
- **展示态** `effectiveMode(mode, planState)`：扩展处于 plan（`enabled === true`，例如手敲 `/plan`）而用户模式非 plan → 显示 `plan`。
- API：`app/api/sessions/[id]/mode/route.ts` GET `{ mode, effectiveMode, planEnabled }` / PUT `{mode}`。`POST /api/agent/new` 增可选 `mode`：在 `route.ts:47` 的解构里**必须**把 `mode` 解构出来（否则随 `...promptCommand` 泄漏进 `session.send`，`:92`），映射为 `toolNames`（仅在未传 `toolNames` 时），会话建立后再写 entry；`/plan start` 由客户端在会话就绪后自发（S1），服务端不插。`RpcSessionStartOptions`（`rpc-manager.ts:326-333`）不加字段。
- UI `components/ExecutionModeSelector.tsx`：composer 工具栏，与上游预设下拉**并排**（预设下拉保留）；chip + 下拉 + **Shift+Tab 循环**（handler 放在 `components/ChatInput.tsx:2208` 之前、仅无补全/历史/命令/@/# 激活态生效；`hooks/useKeyboardShortcuts.ts` 只有 Escape `:29` / Ctrl+N `:60` / Ctrl+Alt+M `:70-78`，无冲突）；**≤ 480px 只显示图标**（`hooks/useIsMobile.ts:8` 的分流阈值），点开为底部菜单。新会话默认模式偏好存 localStorage（同 `pi-tool-preset`）；已存在会话以 entry 为准；`plan` 档在 slash 命令列表里没有 `plan` 时禁用并提示需安装 `@narumitw/pi-plan-mode`。
- Phase 1.5：`pi-web:execution-mode-allowlist`（「本会话总是允许」）。`ask` 档文案不写「绝对安全」（`Agent` 等非 coding 工具在只读 pin 下仍 active，上游既有）。

### 4.2 Plan 面板与计划落盘
- **读取端** `lib/harness/plan-state.ts`（纯函数 over entries，镜像 `readSessionToolSelection` 的 branch 语义）：取最新 `custom` + `customType === "plan-mode-state"` 且 `typeof data.enabled === "boolean"` 的条目 → `planning` = enabled && !awaitingAction；`ready` = enabled && awaitingAction && `latestPlan` 为非空串；`saved` = !enabled && `savedPlan?.plan` 非空；`implementing` = !enabled && `activeImplementation?.plan` 非空（**不等同「正在运行」**，`retention` 可让实现结束后仍保留，面板文案用「实施中/已转入实施」而非进度语义）；其余 `off`；条目存在但形状不识别 → `unknown`。`planMarkdown` 取对应字段；兜底：branch 内最近一条 `plan_mode_complete` 的 toolResult（`message.role === "toolResult"`、`toolName === "plan_mode_complete"`、`!isError`、`details.version === 1 && typeof details.plan === "string"`）。`transition` 取最新 `custom_message` 且 `customType === "plan-mode-transition"` 的 `details.mode`。
- API `app/api/sessions/[id]/plan/route.ts` GET → `{ status, planMarkdown?, transition?, planFile? }`；entries 来源照 `app/api/sessions/[id]/route.ts:56,114-115`（活包装的内存 SessionManager 或 .jsonl）。`planFile` = `<cwd>/.pi/plans/` 下 `*_<sessionId>.md`（命名约定见下）。
- 动作全部走既有 `POST /api/agent/[id]`（prompt `/plan start|finalize|save|implement|exit|export <path>`），不新增 RPC 命令；「Start fresh and implement」直接打开扩展自己的 `/plan` 菜单（RPC 下为 select 对话框）。
- UI `components/PlanPanel.tsx`：**挂在 `components/ChatWindow.tsx:1457` 的 `<TodoPanel/>` 旁**（fork 既有触点，同款可折叠条：状态徽标 + 展开显示计划正文 `MarkdownBody` + 动作按钮组按状态启用）；计划文件通过 `ChatWindow` 的 `onOpenFile`（`components/ChatWindow.tsx:98` → `AppShell.tsx:1385 handleOpenFile`）当普通文件 tab 打开；无计划时显示如何开始。右栏独立 tab **推迟 Phase 2**（需改 `AppShell.tsx:626-651` 的 `Tab.kind`/`panelTabs`/渲染分支 ≈ 25–40 行，高冲突）。composer 的 chip 不重复第二份计划正文。
- **落盘**：fork 内置扩展 `plan-files`（`lib/harness/plan-files-extension.ts`，用 `builtin("plan-files", …)`——非安全门，且 `createPiWebBuiltinExtensions` 自动排除 subagent/chatOnly/sideChat）：`tool_result` 监听 `plan_mode_complete` → 原子写 `<cwd>/.pi/plans/<YYYY-MM-DD>_<sessionId>.md`（front-matter：session、date、status: ready、source: pi-web）；同一会话再次完成则覆盖同文件；`turn_end` 时若状态由 ready → saved / implementing 则更新 front-matter 的 status（有差异才写）。目录可由 `~/.pi/pi-web-harness.json` 的 `planDir` 覆盖。**不自动改 `.gitignore`**，文档提示。
- 不做（Phase 2）：计划列表 / 跨会话 Plans 视图、`plan_mode_question` 专用卡片、右栏 tab、fresh session 的 parent 关系可视化。

### 4.3 多仓库根（Workspace roots）—— 采 Explore 的 C+A，否决 B
- **不**新建「项目 = 目录集合」实体、**不**改侧栏分组（B 方案冲突面高、语义分叉后难合并）。
- 持久化：`lib/harness/harness-settings-file.ts` 读写 `~/.pi/pi-web-harness.json`（`{version:1, workspaceRoots?: {[projectKey]: string[]}, planDir?, trustedChecks?}`，未知 key 原样保留；`writePrivateFileAtomicSync` 0600 + `proper-lockfile`，照 `lib/share-store.ts`）；`lib/harness/workspace-roots.ts` 提供按 projectKey（复用 `lib/project-identity.ts`）增删查、`allWorkspaceRoots()` 并集，写后**显式清 `globalThis.__piAllowedRootsCache`**（`lib/allowed-roots.ts:30` 只对内存集合即时生效）。
- `getAllowedFileRoots()`（`lib/file-access.ts:17-35`）合并 `allWorkspaceRoots()`（≤ 6 行；harness.json 读取带自己的短缓存，别在每次 `listAllSessions()` 刷缓存时多打一次盘）。
- UI：`components/WorkspaceExplorer.tsx` = 每根一个 `FileExplorer`（纵向堆叠、可折叠、根标题），**不改 `FileExplorer.tsx`**；`/files` 页（fork-local `components/FilesPage.tsx`）换用它；侧栏文件面板维持单根（Phase 2）。管理入口：Settings › General 里加一个 block「Workspace folders」（`components/WorkspaceRootsSettings.tsx`；按当前项目 key 增删根，列表可审计可删；增根经 `POST /api/cwd/validate` 校验）。
- `@` 提及索引跨根：`app/api/file-index/route.ts` 注册点——有额外根时对每根跑一次现有 listing 并以根前缀合并（≤ 30 行）。
- Git：Phase 1 不做聚合面板；Phase 2 `WorkspaceChangesPanel` 客户端按根各请求再合并，零上游改动。
- agent 感知：Phase 1 靠 AGENTS.md / 用户提示；Phase 2 可选内置扩展 `workspace-context` 在 `before_agent_start` 改 `systemPromptOptions`（`docs/extensions.md:657`，增量 patch 保缓存）。

### 4.4 数据流（confirm 模式下模型执行 `rm -rf build`）
模型发 `bash` → pi 依次跑 `tool_call` handlers：read-only policy（非只读 pin，放行）→ plan-mode（未激活，放行）→ **execution-mode 门**（confirm 模式，`rm` 不在白名单 → `ctx.ui.confirm`）→ `extension_ui_request` SSE → `ChatWindow` 弹 `ExtensionDialog` → 用户点 Block → `extension_ui_response` → handler 返回 `{block:true, reason}` → 工具结果带 reason。全程复用既有协议。模型改用 `Agent` 子代理执行 → 同样在父会话 confirm。

### 4.5 上游文件触点穷举（实施时照此登记到 `docs/fork-upstream-touchpoints.md`）
| 文件 | 触点 | 行数 | 冲突风险 |
|---|---|---|---|
| `lib/rpc-manager.ts` | `:3879-3893` factory 数组内联 `createExecutionModeGateExtension(...)` 一行（紧邻 `:3882`） | 1–3 | 中（上游热区，该处 fork 已有 `createReadOnlyMcpPolicyExtension`） |
| `lib/builtin-extensions.ts` | `BUILTIN_EXTENSION_NAMES` + `"plan-files"`；`builtin("plan-files", …)` 一行 | ~3 | 低（fork 已在此加过 todo） |
| `app/api/agent/new/route.ts` | `:47` 解构 `mode` 并映射 `toolNames` | ~5 | 低 |
| `lib/file-access.ts` | `:17-35` `getAllowedFileRoots` 合并持久化根 | ~6 | 低 |
| `app/api/file-index/route.ts` | 多根循环 | ≤ 30 | 中低 |
| `components/ChatInput.tsx` | 预设下拉旁挂 `<ExecutionModeSelector/>`；Shift+Tab handler（`:2208` 之前） | ~6 | 中（上游热文件） |
| `components/ChatWindow.tsx` | `:1457` `<TodoPanel/>` 旁挂 `<PlanPanel/>` | ~3 | 低（fork 既有触点） |
| `components/SettingsPanel.tsx` | General 分区，`:589` 内置工具开关块之后 | 挂「Workspace folders」block | ~4 | 中低 |
| `components/FilesPage.tsx`（fork-local） | 换 `WorkspaceExplorer` | — | 无 |
| `AGENTS.md`、`docs/agents/harness.md`（新）、`docs/fork-upstream-touchpoints.md`（新） | fork 定位说明 + 主题笔记 + 触点登记 | — | 低（AGENTS.md 上游也改） |
| **不碰**：`components/AppShell.tsx`、`lib/panel-*.ts`、`lib/settings-navigation.ts`、`lib/session-ui-state*.ts`、`lib/FileExplorer.tsx`、`lib/subagent-runtime.ts` | — | — | — |

## 5. 任务分解（每条 = 一张任务书；同文件串行，独立并行）

| # | 模块 | 产出 | 依赖 | 派单 |
|---|---|---|---|---|
| T0 | 文档 | `AGENTS.md` fork 定位段 + Topic Notes 挂 `harness.md`；`docs/fork-upstream-touchpoints.md` 骨架；`docs/agents/harness.md` 骨架 | — | 主会话 |
| T1 | 执行模式·状态与服务 | `lib/harness/execution-mode-state.ts`（entry 读写 / 回放 / `executionModeToolNames`）、`execution-mode-service.ts`（`planTransitionCommand`、`effectiveMode`、切换三步）、`app/api/sessions/[id]/mode/route.ts`、`agent/new` 的 `mode?`、单测 | — | engineer → reviewer |
| T2 | 执行模式·审批门 | `lib/harness/execution-mode-policy.ts`（分类器 + 两层白名单）、`execution-mode-extension.ts`（inline 门）、`rpc-manager.ts` 触点、单测（≥ 40 条 shell 样本含 `bash -c` / `xargs rm` / `find -exec` / `node -e` / `git config alias.x '!rm'` / `$(...)` / 管道 / `npm test`） | T1 的 entry 常量；**串行于 T1**（T1 不碰 rpc-manager，但共享 `lib/harness/` 命名） | engineer → reviewer |
| T3 | 执行模式·UI | `components/ExecutionModeSelector.tsx`、`ChatInput` 触点、Shift+Tab、≤480px 图标化、i18n、新会话 `/plan start` 自发 | T1 API | engineer → reviewer（与 T2 并行） |
| T4 | Plan 状态读取 + API | `lib/harness/plan-state.ts`（五态 + unknown + 兜底）、`app/api/sessions/[id]/plan/route.ts`、fixture 测试 | — | engineer → reviewer |
| T5 | Plan 面板 | `components/PlanPanel.tsx`、`ChatWindow.tsx:1457` 触点、`onOpenFile` 打开计划文件、i18n | T4 | engineer → reviewer |
| T6 | 计划落盘扩展 | `lib/harness/plan-files-extension.ts`、`builtin-extensions.ts` 触点、单测（tmp 目录） | T4 状态形状；**串行于 T2**（T2 改 rpc-manager，T6 改 builtin-extensions，文件不同但同波次串行以免 `lib/harness/` 冲突） | engineer → reviewer |
| T7 | 多仓库根·持久化与访问 | `lib/harness/harness-settings-file.ts`、`workspace-roots.ts`、`file-access.ts` 触点、`app/api/harness/workspace-roots/route.ts`、单测 | — | engineer → reviewer（与 T1–T6 并行） |
| T8 | 多仓库根·UI | `WorkspaceExplorer.tsx`、`WorkspaceRootsSettings.tsx`、`FilesPage` 换用、`SettingsPanel` 触点、`file-index` 多根、i18n | T7 | engineer → reviewer |
| T9 | 集成验证 | 主会话亲自：三口径全绿 + dev server 手测（§6） | 全部 | 主会话 |

并行波次：W1 = {T1, T4, T7} → W2 = {T2, T3, T5, T8} → W3 = {T6} → W4 = T9。每张任务书按 `delegate-task` 模板五项写全（结构事实直接引用本文 §2 的行号锚点）。

## 6. 验证方案
- 单测：entry 在 branch 回放 / compaction 后取最新有效条目；分类器 ≥ 40 条 shell 样本（写入 / 重定向 / `sed -i` / `git commit -S` / `git branch -D` / 管道 / `&&` / `$(...)` / 反引号 / `bash -c` / `xargs rm` / `find -exec` / `node -e` / `npm test` / `tsc` vs `tsc --noEmit` / `go build`）与 MCP hint、`Agent` 工具；`planTransitionCommand` 在 `enabled` true/false × 切入/切出四象限的行为（**saved 态切出不发命令**）；plan-state 五态 + unknown + toolResult 兜底 + branch 回放（fixture 字段名照 `state.ts:51-64`）；plan-files 原子写与覆盖、front-matter 状态更新；harness.json 往返、未知 key 保留、0600；workspace-roots 校验 / 并集 / 清缓存；file-index 多根合并。
- 口径：`npm test` / `node_modules/.bin/tsc --noEmit` / `npm run lint` 全绿；禁止 `next build`。
- 手测（dev server 30141，GLM 模型）：① Shift+Tab 六档循环，chip 与实际一致；② `confirm` 下让模型 `rm -rf /tmp/x` → 弹确认，Block 后工具结果含 reason；让它「派子代理去 rm」→ 父会话同样弹确认；`auto-edit` 下 `edit` 直接放行、`rm` 仍弹、`npm test` 不弹；③ `plan` 档进入 → 状态栏 Plan、`plan_mode_question` 以 select 弹窗出现、`plan_mode_complete` 后 Plan 面板显示正文、`.pi/plans/` 出现文件；`/plan save` 后切到 `default` → **已保存计划仍在**（`/plan show` 可见）；手敲 `/plan` 时 chip 也显示 plan；④ 新建会话默认模式偏好生效、重开会话模式恢复；⑤ 给 PiSpace 根会话加 lingarr / DeckTL 为额外根 → `/files` 页多棵树、`@` 能搜到其他仓文件、`/api/files` 可读；重启服务后根仍在；≤480px 下 chip 只剩图标。
- 回归：Chat-only 边界、只读 pin、rpiv-todo 压制、现有扩展 UI 测试不退化。

## 7. 风险与回滚
| 风险 | 对策 |
|---|---|
| 依赖第三方扩展私有协议（`PlanModeState` 无版本字段） | 只读不写；容错 `unknown`；fixture 钉 0.59.2；形状变 → 面板退化为「无计划」而非报错 |
| 分类器误放行 | 唯一放行路径 + fail-closed；白名单显式两层；`TRUSTED_CHECKS` 本质是「按策略信任 package.json 脚本」，文档明示；**不承诺沙箱**（与 `docs/security.md` 立场一致） |
| 经子代理绕过审批 | `Agent` 生成动作在父会话 confirm（B1-a）；子代理运行期不再弹（Phase 1.5 若要，用非 UI 策略） |
| `/plan exit` 抹掉已保存计划 | `planTransitionCommand` 仅在 `enabled === true` 时发 exit（B2）；四象限单测 |
| `rpc-manager.ts` / `ChatInput.tsx` 触点在上游合并时冲突 | 触点 ≤ 10 行 + `docs/fork-upstream-touchpoints.md` 登记；合并后按登记核对 |
| 持久化根扩大 `/api/files` 暴露面 | 校验链无新绕过（reviewer 核实）；harness.json 0600；Settings 可审计可删；不自动加入任何目录 |
| 手机端 composer 拥挤 / Shift+Tab 冲突 | ≤480px 图标化；handler 仅无补全态生效；备选 `Ctrl+Shift+M` |

回滚：三模块各自独立文件 + 触点，任一回滚 = 去掉触点行 + 删文件；会话里多出的 entry 无害。

## 8. 评审记录（2026-12-01，reviewer 独立评审 v1，结论「修改后可实施」；主会话逐条核验属实后全部并入 v2）
- **B1 审批门可经 `Agent` 绕过、子代理 `hasUI` 为真** → 门对 `Agent` confirm；撤回「子代理无 UI」说法；子代理运行期不注入门（§4.1、§9）。
- **B2 `/plan exit` 清掉已保存计划** → `planTransitionCommand` 四象限规则（§4.1 ③）。
- **B3 分类器复用 `bash-written-files` 不成立、白名单错项** → 唯一放行路径 + 两层白名单；`tsc`→`tsc --noEmit`、`git branch` 限只读形态、`go/dotnet build` 移出；`powershell` 一律 confirm（§4.1）。
- **B4 触点表两处事实错误** → 右栏 tab 真身在 `AppShell.tsx:626-651`，Phase 1 改挂 `ChatWindow.tsx:1457`；factory 注入点是 `rpc-manager.ts:3879-3893` 数组而非 `:3894` 过滤链；安全门用 inline 不用 `builtin()`（§2.1、§4.5）。
- **S1** `agent/new` 必须解构 `mode`；`RpcSessionStartOptions` 不改；`/plan start` 客户端自发（§4.1）。
- **S2** `PlanModeState` 真实形状与五态推导；plan-mode shell 策略是 deny-list（§2.2、§4.2）。
- **S3** harness.json 0600 + 清 `__piAllowedRootsCache` + 独立短缓存（§4.3）。
- **S4** ≤480px 图标化；Shift+Tab 位置；TUI 快捷键不同步（§2.2、§4.1）。
- **S5** 五条 pi API 主张全部核实为真（§2.1）。
- **S6** 测试基建即插即用与 stub 模式（§2.4）。
- **N1** 7 处锚点修正（§2 已更新）。**N2** `ask` 文案不写绝对安全。**N3** `file-access` 合并需 async + 独立短缓存。

## 9. 已拍板（原「待拍板」五条，2026-12-01 用户「按照推荐进行」）
见 §1 表。Phase 1.5 候选：会话级 allowlist、子代理运行期非 UI 门、`ask` 档收紧非 coding 工具。Phase 2 候选：右栏 Plan tab、计划列表 / Plans 视图、Git 聚合面板、侧栏多根、`workspace-context` 扩展、`plan_mode_question` 专用卡片、侧栏行模式图标。

## 10. 进度
| 日期 | 项 | 状态 |
|---|---|---|
| 2026-12-01 | v1 → reviewer → v2 定稿 | ✅ |
| 2026-12-01 | T0 文档 | ✅（随 W1 一起提交） |
| 2026-12-01 | W1 {T1, T4, T7} 实施 + 主会话验证（tsc/lint 零错，harness 测试 52/52，`npm test` 16 失败 = 干净 HEAD 基线 14 + flaky 2） | ✅ 提交 `04f85ac0`；T1 补透出 `recreated`（主会话） |
| 2026-12-01 | W1 reviewer 独立审核 + W2 {T2, T3, T5, T8} 派单 | ✅ W2 `29d9c458`（四单全部撞 60 回合上限，拆窄单 T3b/T8b/T8c 重派一次过） |
| 2026-12-03 | T6 plan-files `4b9722de`；reviewer 审 W1+W2「需修改后合入」→ 分类器 5 漏洞 / `nextToolPin` / plan 切换 / 导出文件名 / `onSwitched` / `useMemo` 全部修复 `b328c860` | ✅ |
| 2026-12-03 | T9 API 层冒烟（dev server :30142，临时 harness.json）：workspace-roots GET/PUT/GET ✓、file-index 多根 ✓（`@run_tests` → `DeckTL/run_tests.sh`）、mode GET/PUT ✓、plan 切入→`/plan start`→`planning`→切出→`off` ✓、非 JSON 400 ✓、用户预设不被清 ✓；**抓到两处运行时缺陷并修（`8f7fd968`）**：ephemeral 会话切回不 pin 的模式时工具不释放（上游 `setRpcSessionTools` 对 ephemeral 不清 pin → 改为 in-place 应用配置默认工具 + cleared entry）、会话未落盘时重建换 id 导致 404（service 透出 `sessionId`，客户端跟随新 id）。模型回合层（confirm 弹窗 / `.pi/plans/` 落盘）未跑（未授权额度） | ✅ |

**Phase 1 代码状态**：`personal/main` 五个提交 `04f85ac0` → `29d9c458` → `4b9722de` → `b328c860` → `8f7fd968`，**未 push、未发版**。待用户：push + `scripts/release-fork.sh` 发版 + launchd 升级；模型回合层手测。Phase 1.5：PlanPanel 改 `t()`、`date -us` 簇合、T9 模型回合层。
