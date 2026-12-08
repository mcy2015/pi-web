# pi-web fork — Phase 2 计划：`plan_mode_question` 专用选项卡片

> 仓库：`/Volumes/Data Vault/PiSpace/projects/pi-web`，分支 `personal/main` @ `8a5ec880`（v0.20.1 已发布）。约定沿用 IDE 计划与 Phase 2a 计划（`pi-web-phase2-edit-review.plan.zh-CN.md` §3 隔离纪律）：新逻辑只进 fork-local 文件；上游文件（`lib/rpc-manager.ts`、`lib/types.ts`、`components/ChatWindow.tsx`）只留 **≤ 10 行触点**，每处尾注 `// fork: plan-question-card`，登记到 `docs/fork-upstream-touchpoints.md`。**不改** `@narumitw/pi-plan-mode` / `@narumitw/pi-tui-kit`、不改 pi 扩展 API（`ctx.ui.*` 签名）、不动 TUI 路径、不改 `package.json` version。
> **⚠️ 本方案（v1–v3）已失效（2026-12-08）**：T5 手测证明上游 v0.21.0 把扩展绑定改成 `ctx.mode === "tui"`（`lib/agent-session-wrapper.ts:311`），pi-tui-kit 走 `ctx.ui.custom`，问卷根本不经过 select / editor，打标不触发。接替方案：`pi-web-phase2c-plan-question-builtin.plan.zh-CN.md`（内置扩展接管 `plan_mode_question`，ADR 0008 web card）。本文件保留作历史；§2.1 的 pi-plan-mode / pi-tui-kit 协议核实仍然有效。
> 状态：**v3（2026-12-08）**——v2 之后合并了上游 v0.21.0（`5ba8c0af`，pi 升到 1.8.0），上游把 `AgentSessionWrapper` 拆出 `rpc-manager.ts`、扩展 UI 拆进 `lib/extension-ui-host.ts`（`#1906` / `#1908`），客户端 extension UI state 拆进 `hooks/useExtensionUi.ts`（`#1923`），i18n key 强类型化（`#1902`）。**本版把 §2 / §3.6 / §3.7 的全部锚点在 HEAD `b690f5e0` 上重定位**，并记录两个改变方案结论的新事实（§2.2 Wrapper/Host 分离 → 触点跨两个文件；§2.4 未合并的 i18n key 直接 tsc 失败 → 合并提前到 T3）。reviewer 评审 v1 的意见已在 v2 并入（§8）。`node_modules/.bin/tsc --noEmit` 在 HEAD `b690f5e0` 上 exit 0。
> 对标：ZCode / Claude Code `AskUserQuestion`——短 header 标签 + 问题正文 + 2–4 个选项按钮 + Other 自由输入。

## 1. 目标与边界

交付一件事：plan 档下模型调 `plan_mode_question` 时，pi-web 用一张**选项卡片**替代现在的通用 select 弹窗——header 作小标签、prompt 作标题、每个选项一张「label + description」按钮、Other 作独立的自由输入态；答案协议与现在完全一致（回传原始 option 字符串）。

实现路径是**服务端打标 + 客户端换内容**：服务端在 `ctx.ui.select` / `ctx.ui.editor` 落到 `extension_ui_request` 时，若判定这是 `plan_mode_question` 的问卷，就在请求上附带可选字段 `source: "plan_mode_question"` 与解析好的 `question`；客户端 `ExtensionDialog` 看到 `source` 就在**同一外壳**内渲染 fork-local 的卡片正文。

**明确不做**：
- 不改 pi-plan-mode / pi-tui-kit 包，不改 `ctx.ui.*` 签名与 `extension_ui_request` 的 `method` 集合（§3.2 说明为何新增可选字段不违反 AGENTS.md「Extension compatibility」原则）。
- 不动 TUI（终端里 pi-tui-kit 自绘 `ctx.ui.custom`，与 pi-web 无关）。
- 不做 IDE 计划的其他 Phase 2 候选（右栏 Plan tab、计划列表、侧栏行模式图标）。
- 不做「已答摘要 / 多题进度条」（前端拿不到总题数，见 §3.4；留 §7 待拍板）。
- 不做「select → editor → 下一题在同一外壳实例内切换」：队列在前一请求 respond 时立即移除（`hooks/useAgentSession.ts:1504`），下一请求到达前外壳已卸载，**每次请求都是独立挂载**（中间一次卸载/挂载）；要消除这一下闪烁需要「卡片挂起直到下一请求或超时」的客户端逻辑，留 v1.1（§7）。
- 不改 `hooks/useAgentSession.ts`：队列逻辑（enqueue / remove / retain / replay）对打标请求同样适用，零触点。

**兼容硬约束**：未打标的 select / confirm / input / editor 走现有 `ExtensionDialog` 不变；客户端代码不得出现 RegExp lookbehind（`(?<=` / `(?<!`，旧 Safari 16.2，`AGENTS.md`「Old Safari」）；≤480px 手机端可用（复用 `ExtensionDialog` 既有外壳：宽度自适应 `lib/extension-dialog-fit.ts`、Escape、收起/最大化、倒计时、`+N more`；键盘/视口处理是全局 CSS，`docs/agents/client-platform.md`）。

## 2. 现状结论（行号 HEAD `b690f5e0`，v3 重定位；§2.1 外部协议的行号指两个 npm 包的解包源码，与本仓库 HEAD 无关）

### 2.1 外部协议（`npm pack` 解包核实；本机未装这两个包，pi-web 不依赖它们，它们由用户的 pi 扩展配置加载）

- **工具**（`pi-plan-mode@0.64.0` `dist/chunks/chunk-GZZFZCCX.ts`）：`PLAN_MODE_QUESTION_TOOL_NAME = "plan_mode_question"`（`:5`）；参数 `questions` 1–3 题（`minItems:1, maxItems:3`，`:15-18`），每题 `{id, header(≤12 字符), question, options: 2–4 个 {label, description}}`（`:19-48`）；**每个选项必须有 description**（`:99-104` 否则参数校验失败）。`askPlanModeQuestions`（`:149-167`）把问题映射为 `{id: String(index), header: displayText(header, "Question N"), prompt: displayText(question, …), options}` 后调 pi-tui-kit `runQuestionnaire(ctx, { blocked, questions, allowNotes: true, maxTextLength: 4000, signal, isCurrent })`。`displayOptions`（`:199-219`）会把 label 里**一致的**「1. 」「2) 」前缀剥掉——所以 RPC 字符串里的序号一定来自 pi-tui-kit 的 `formatRpcOption`。
- **`runQuestionnaire`**（`pi-tui-kit@0.75.0` `dist/questionnaire.js`）：`ctx.mode === "tui" && ctx.hasUI` → 自绘；**`ctx.mode === "rpc" && ctx.hasUI` → `runRpcQuestionnaire`**（`:21-24`）；其他 → `unsupported`。pi-web 以 `mode: "rpc"` 绑定（`lib/agent-session-wrapper.ts:1084` `this.ui.createExtensionUiContext()` 交给 extension runner），所以走 RPC 路径。
- **`runRpcQuestionnaire`**（`questionnaire.js:62-111`）逐题顺序 `ctx.ui.select`：
  ```js
  // :64-78 每题的 rows
  rows = options.map((option, index) => ({ kind: "option", index, label: formatRpcOption(option, index) }));
  if (resolved.allowCustomAnswer /* options.allowCustomAnswer ?? true，pi-plan-mode 未覆盖 → true，:144 */)
    rows.push({ kind: "custom", index: options.length, label: `${options.length + 1}. ${sanitizeTerminalText(resolved.labels.otherOption)}` });   // otherOption = "Other (free-form)"（DEFAULT_LABELS :7）
  // :79
  selection = await uiFor(ctx).select(`${sanitizeTerminalText(question.header)}: ${sanitizeTerminalText(question.prompt)}`, rows.map((row) => row.label), { signal });   // 只有 signal，没有 timeout
  // :86-87
  if (selection === undefined) return { kind: "closed", reason: "back" };
  // :89-92
  const row = rows.find((candidate) => candidate.label === selection);  // ← 用整串反查，回传值必须是原始 option 字符串
  if (!row) return questionnaireError(ctx, options, new Error("Questionnaire dialog returned an option that was not offered"));
  ```
  `formatRpcOption`（`:185-189`）：`` `${index + 1}. ${label}${description ? ` — ${description}` : ""}` ``（U+2014 em dash，两侧各一个空格）。
- **Other 自由输入** `askRpcCustomAnswer`（`:112-139`）：`answer = await uiFor(ctx).editor(sanitizeTerminalText(question.prompt), draft)`（**method `editor`，title = prompt 本身，无 header 前缀，无 timeout**）；`answer === undefined` → closed/back；**仅当 `answer.length > maxTextLength(4000)` 时** `ui.notify(…, "warning")` 并以 `draft = answer` 重开 editor（`:130-137`）。⚠️ 主会话简报写「循环直到非空」**不准确**：0.75.0 对空串不循环、直接接受；空串的拒绝发生在 pi-plan-mode：`mapQuestionnaireResult` `if (answer.wasCustom && !answer.answer.trim()) return undefined`（`chunk-GZZFZCCX.ts:185`）→ 整个问卷按 **cancelled** 处理（`:145` `planModeQuestionCancelled(questions, "cancelled", "User cancelled the Plan-mode question prompt.")`）。→ 卡片的自由输入**必须禁止空提交**（§3.6）。
- **结果形状**：选预设 → `{ kind: "submitted", answers: [{ questionId, answer: option.label, wasCustom: false, optionIndex: row.index + 1 }] }`（`:105-110`）→ 工具 `details: { cancelled: false, questions, answers }`（`:242-247`）；取消 → `details: { cancelled: true, reason: "cancelled", questions }`（`:249-257`）。plan-mode 未开启时工具入口直接返回 `reason: "plan_mode_inactive"`（`dist/index.ts:2157-2163`，`!state.enabled`），**不会**调 select；`:128-134` 是问卷返回后的复查。
- **硬约束**：pi-web 只拿到拼好的 `title`（`"header: prompt"`）与拼好的 `options: string[]`（`"N. label — description"`，末项 `"N+1. Other (free-form)"`）；每个请求独立，**前端不知道总题数**（`blocked.message` 只在 TUI 用，`questionnaire.js:46`）。`displayText`（plan-mode `:220-223`）返回 `sanitize(raw)` 不 trim，header 可能带首尾空格——卡片显示前 `.trim()`（只影响显示）。

### 2.2 服务端（v3 锚点，HEAD `b690f5e0`；v2 的 `rpc-manager.ts` 锚点已全部作废）

**结构变化（上游 v0.21.0）**：活跃工具跟踪在 **`lib/agent-session-wrapper.ts`**（`AgentSessionWrapper`），扩展 UI 请求在 **`lib/extension-ui-host.ts`**（`ExtensionUiHost`，Wrapper 构造时通过 `ExtensionUiHostOptions` 回调拿到 session 状态）。两者都是**上游文件**（`upstream/main` 有）。打标点在 Host，`activeToolEvents` 在 Wrapper（`private`）——需要一个回调把活跃工具送进 Host（§3.7）。

- **`lib/agent-session-wrapper.ts`**：`:374` `private activeToolEvents = new Map<string, ActiveToolEvents>()`（key = toolCallId）；`:378` `readonly ui: ExtensionUiHost`；`:457` `this.ui = new ExtensionUiHost({ sessionId, cwd, emit, isAlive, getAllTools, toolNameOfCall, commandScope, … })`——**`toolNameOfCall` 就是现成的「Host 经回调读 Wrapper 的 activeToolEvents」模式**（`:463-466`：`(this.activeToolEvents.get(toolCallId)?.start as { toolName?: unknown })?.toolName`）；`:745` 事件管线里 `this.trackActiveToolEvent(event)`；`:823-848` `trackActiveToolEvent`：`:836` 跳过嵌套（`isNestedToolExecutionEvent`，`lib/agent-event-wire.ts`），`:838` `tool_execution_start` → set，`:845` end → delete（含 `${toolCallId}/` 嵌套 id）；`:1084` `this.ui.createExtensionUiContext()` 交给 pi 的 extension runner；`:2194` reload 路径 `setUIContext?.(this.ui.createExtensionUiContext(), …)`；`:2283` / `:2349` Stop / shutdown → `this.ui.cancelExtensionUi()`。
- **`lib/extension-ui-host.ts`**：`:83` `type ExtensionUiRequestBody = Record<string, unknown> & { method; timeout?; expiresAt? }`；`:114` `export class ExtensionUiHost`；`:116` `readonly pendingUiRequests`；`:122` `extensionUiAbortController`；`:134` `cancelExtensionUi()`；`ExtensionUiHostOptions` 接口（`:~90-112`，字段全是回调：`sessionId() / cwd() / emit() / isAlive() / getAllTools() / toolNameOfCall(toolCallId) / commandScope() / webPlugins? / rememberWebCards`）；`:629` `requestExtensionUi<T>(request, defaultValue, parseResponse, rawTimeout?, signal?)`：`:646` `AbortSignal.any([signal, stopSignal])`，`:654` `...request`（**新字段原样进 `fullRequest`**），`:687` `pendingUiRequests.set(id, fullRequest)`，随后 `emit`；新订阅者重放 `pendingUiRequests`（`lib/agent-event-stream.ts` 收进 `pendingExtensionUiIds`）；**`:696` `createExtensionUiContext()`：`:699` select 体 `{ method: "select", title, options }`（`parseResponse = (response) => "value" in response ? response.value : undefined`），`:720` editor 体 `{ method: "editor", title, ...(prefill !== undefined ? { prefill } : {}) }`**。`ExtensionUiContextLike` 在 `lib/pi-types.ts:123`。
- **pi 1.8.0**：`ToolExecutionStartEvent`（`pi-coding-agent/dist/core/extensions/types.d.ts:881-887`）仍带 `toolName: string` + `parentToolCallId?`；`pi-agent-core/dist/agent-loop.js:385`（顺序）/ `:418`（并行）emit `tool_execution_start` → `:390` / `:423` `prepareToolCall` → `:574` `tool.execute`——**start 先于 execute 不变**（v2 已坐实，1.8.0 复核）。
- **`lib/types.ts`**：现在**有 1 个 import**（`:20` `import type { SessionEntry } from "@earendil-works/pi-coding-agent"`，上游 `#1965` 引入），不再是零依赖镜像，但**加 `planQuestion` 字段仍不得引入新 import**（`lib/harness/plan-question.ts` 要反向 `import type { ExtensionUiRequest }`）——形状内联（§3.7）。`ExtensionUiRequest` union 仍**只在 `lib/types.ts` 声明**（10 处 `type: "extension_ui_request"` 都是它的变体，没有共享 union 二次声明）。select 变体 `:148`、`expiresAt?` `:152`；editor 变体 `:175`、`expiresAt?` `:179`。
- Stop / 取消语义不变：Stop → `cancelExtensionUi()` → 每个 pending `settle(undefined)` + emit `extension_ui_closed`；卡片 Cancel → `{ cancelled: true }` → `parseResponse`：`"value" in response` 为 false → `undefined` → kit `closed/back`（§3.5）。
- plan 档状态读取（`lib/harness/execution-mode-state.ts` / `plan-state.ts`）**本方案仍不读**（§3.1）。
- 测试模式：`lib/rpc-manager-extension-ui.test.mjs` 仍是上游文件、仍在（`upstream/main` 有）；但 Wrapper 拆出后它 `jiti.import` 的目标与 `setup()` 骨架可能已变——**T2 开工时先读它的当前版本**，新测试放 fork-local `lib/extension-ui-host-plan-question.test.mjs`（或照上游测试实际导入的模块命名），不改上游测试。打标判定必须在「无活跃工具」时安全地不打标（T1 测试 ⑱ 已覆盖）。

### 2.3 客户端

- **（v3）** `hooks/useExtensionUi.ts:48` `extensionDialogs` 队列 state；`:108-110` `removeExtensionDialog(id)` → `removeExtensionUiRequest`；`:177-178` `extensionDialog = extensionDialogs[0] ?? null`、`waitingExtensionDialogCount`；`hooks/useAgentSession.ts:1095` `respondToExtensionUi(request, response)` → **`:1099` 第一行 `removeExtensionDialog(request.id)`，`extensionDialog` 随即变 `null` → `ChatWindow.tsx:1140` 卸载外壳** → 再发 `extension_ui_response`（B1 结论不变：每次请求独立挂载，kit 严格顺序 `await`，队列里不会同时有两个问卷请求）；`extension_ui_closed` → remove；`connected` 按 `pendingExtensionUiIds` retain。**全部对带 `planQuestion` 的请求同样成立，零触点。**
- `components/ChatWindow.tsx`（v3 行号）：`:22` `import { EXTENSION_DIALOG_BASE_WIDTH, fitExtensionDialogWidth } from "@/lib/extension-dialog-fit"`（方案在其后插 import）；**`:1140` `<ExtensionDialog key={extensionDialog.id} request={extensionDialog} waitingCount={waitingExtensionDialogCount} onRespond={respondToExtensionUi} />`**。
- `ExtensionDialog`（`:1787-2160`，上游）：`:1754` `type ExtensionDialogRequest` 同款 Extract；`:1756` `getExtensionDialogSummary`；`:1787` `function ExtensionDialog(`；`:1798` `value` state（editor 用 prefill 初始化）；`:1874` **Escape → `onRespond(request, { cancelled: true })`**；`:1913` / `:1931` / **`:1951` 标题 div**（`stripAnsi(request.title)`，14 px / 650）；`:2010` confirm 分支；**:2013-2065 select 分支**（`:2015-2028` 方向键 onKeyDown，`:2017` `currentTarget.querySelectorAll("[data-extension-option]")`；`:2029` `request.options.map`；`:2034` `data-extension-option`；`:2057` `scrollMargin: 14`）；`:2067` input；`:2088` editor（`<textarea autoFocus …>`）；`:2116` Cancel `autoFocus={confirm || (select && options.length === 0)}`，`:2117` `onClick → cancelled`；**:2143 `) : request.method !== "select" ? (` Submit**。
- `lib/types.ts:142-185` `ExtensionUiRequest`（client-safe）：select 变体 `:148-152`，editor 变体 `:175-179`；`:235` `BlockingExtensionUiRequest = Extract<…>`——给变体加可选字段不影响 Extract。
- 组件测试先例：`components/ExtensionWidgets.test.mjs:1-27`——`createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true })` + `react-dom/server` `renderToStaticMarkup` + `I18nProvider` 包裹，断言 HTML。`lib/extension-dialog-fit.test.mjs` 是纯函数测试。`ChatWindow.tsx` 的 `ExtensionDialog` 本身没有组件测试。

### 2.4 i18n 与登记
- **（v3 关键变化）i18n key 已强类型化**（上游 `#1902`）：`lib/i18n/messages/en.ts` 的 `enMessages` 的 keys 就是 `MessageKey`，**组件里调用一个尚未合并进 locale 包的 key 直接 `tsc` 失败**（TS2345；本轮用探针文件坐实）。运行时 `format.ts:35` 仍返回 key 本身，但编译期不允许。→ **i18n 片段必须先合并、组件代码后写**：合并（`node scripts/merge-harness-i18n.mjs`）从 T4 提前到 **T3**（T3 = 片段 + 合并 + 组件 + SSR 测试，含本地化文案断言）。locale 包现在是**四语**（`en` / `zh-CN` / `zh-TW` / `ko`，上游 `#1841`）；片段形状 `{ "harness.<module>.<key>": { "en", "zh-CN", "zh-TW" } }`，脚本给 `ko` 回落英文（`merge-harness-i18n.mjs:55-56`）；**JSON 里的所有 key 都会被合并**，未拍板的 key 不写进去（死 key）。`ExtensionDialog` 已用 `useI18n`，`t(key, params)` 支持 `{count}` 插值。已有 `harness.plan.*`（`i18n-plan.json`），本方案用 **`harness.planQuestion.*`** 避免冲突。
- `docs/fork-upstream-touchpoints.md`：表格列 `File | Anchor | What | Lines | Status`，Phase 2 段落是独立小表（`:20-27`），本方案加一张「Phase 2b」小表。

## 3. 架构设计

```
pi-plan-mode ─ runQuestionnaire ─ ctx.ui.select("H: P", ["1. a — d", "2. b — d", "3. Other (free-form)"])
                                     │ lib/extension-ui-host.ts createExtensionUiContext().select  ← 触点：…tracker.tagSelect(title, options, this.options.runningToolEvents())（回调来自 agent-session-wrapper.ts 的 activeToolEvents.values()）
                                     ▼ { method:"select", title, options, planQuestion:{header,prompt,options[],otherIndex} }
                               SSE extension_ui_request → useAgentSession 队列（不改）→ ChatWindow <ExtensionDialog key={id}>（每次请求独立挂载）
                                     │ 触点：isPlanQuestionRequest(request) → 标题换 <PlanQuestionTitle/>、正文换 <PlanQuestionBody/>、隐藏外壳 select/editor 分支与 Submit
                                     ▼
                           components/PlanQuestionCard.tsx（fork-local）：header 标签 + prompt + 选项按钮（label/description 拆开显示）+ Other 按钮 → onRespond(request, { value: 原始字符串 }) → 外壳卸载
选 Other → ctx.ui.editor("P", draft) → tracker.tagEditor(title, ….options.runningToolEvents()) → { method:"editor", title, prefill?, planQuestion:{header,prompt} } → 新请求、新挂载的外壳 → <PlanQuestionBody mode="custom"> textarea + Send（空串禁用）
```

### 3.1 决策 1：识别机制 —— 推荐 **(b) ∧ (a)**：活跃工具 `plan_mode_question` **且** 文本特征命中

判定放在 fork-local `lib/harness/plan-question.ts`（client-safe，纯函数，服务端与客户端共用类型/守卫）：

```ts
export const PLAN_QUESTION_TOOL_NAME = "plan_mode_question";
export const PLAN_QUESTION_SOURCE = "plan_mode_question" as const;
// 特征（全部不用 lookbehind）：
//  title：含第一个 ": "，且 header、prompt 两段都非空（不强制 header ≤ 12：那是 pi-plan-mode 的参数约束，kit 不校验）
//  options：长度 ≥ 2；第 i 项以 `${i + 1}. ` 开头（从 1 连续编号）；末项若匹配 /^\d+\. Other \(free-form\)$/ 则 otherIndex = 其下标（可选，不作为必要条件）
export function parsePlanQuestionSelect(title: string, options: readonly string[]): PlanQuestionSelect | undefined;
export function hasActivePlanQuestionTool(active: Iterable<{ start: { toolName?: unknown } }>): boolean;   // typeof start.toolName === "string" && === PLAN_QUESTION_TOOL_NAME
```

| 候选 | 并行工具下的不确定性 | 误判 | 漏判 | 评价 |
|---|---|---|---|---|
| (a) 仅文本特征 + plan 档活跃 | 同一批多个 tool call 时，别的扩展若恰好用 `"H: P"` + `"N. x — y"` + `"N. Other (free-form)"` 格式的 select 也会被打标 | 可能（低）| 特征变即漏 | 不依赖 `activeToolEvents`，但要读 branch 判 plan 档（`derivePlanState`/`readSessionExecutionMode`，每题一次 `getBranch()` 线性扫描），且「plan 档」≠「plan-mode 开启」（手敲 `/plan start` 的 default 档也会出问卷） |
| (b) 仅活跃工具名 | `plan_mode_question` 活跃期间，**任何** select（并行工具的权限门、别的扩展）都会被打标 | **高**（并行 bash 的 confirm 是 confirm 不受影响，但 select 会）| 嵌套调用（`:854` 跳过）→ 漏 | 单独用不可接受 |
| **(b) ∧ (a)** 推荐 | 并行时两个条件同时成立才打标：工具名排除「格式巧合」，特征排除「同工具期的无关 select」 | 极低（需要同时巧合）| 任一条件变 → 退回 select 弹窗（可接受）| 零状态读取（不读 branch），单测可穷举 |
| (c) 扩展 API 透传结构化问题 | — | — | — | 违反「不改扩展 API / 不改包」，否决 |

**漏判/误判的后果与兜底**：漏判 = 请求不带 `source` → 现有 select 弹窗，答案协议一样（功能完整，仅无卡片）；误判 = 卡片渲染了本该是 select 的请求，按钮回传的仍是原始 option 字符串，`rows.find(label === selection)` 照常命中 → 协议不变，只是视觉不同。两者都不需要运行时兜底，只需测试覆盖（§5）。

**未来版本降级**：pi-tui-kit 若改 `formatRpcOption` / `otherOption` 文案 / `select` 的 title 拼法 → 特征不命中 → 不打标 → 自动退回通用弹窗；若 pi-plan-mode 改工具名 → `PLAN_QUESTION_TOOL_NAME` 常量不命中 → 同样退回。升级 pi-plan-mode 时 R0 类检查：`npm pack` 解包 grep `Other (free-form)`、`formatRpcOption`、`plan_mode_question` 三处。

**不读 plan 档状态的理由**：工具只在 plan-mode `enabled` 时才会走到 select（§2.1 `plan_mode_inactive` 分支），所以工具名活跃已蕴含「plan-mode 开启」；再读 `pi-web:execution-mode` 会把手敲 `/plan start` 的 default 档会话排除在外（漏判）。被否方案代价：多一次 branch 扫描 + 与 plan-state 耦合，收益为零。

### 3.2 决策 2：协议扩展字段 —— 服务端解析，单一自带命名空间的字段 `planQuestion`

`lib/types.ts`（client-safe，零 import）的 select / editor 变体各加**一个**可选字段 `planQuestion?`，形状内联（不 import）；命名、解析与守卫在 fork-local `lib/harness/plan-question.ts`，它用交叉类型把「已打标的请求」窄化出来供组件使用（**T3 只依赖 T1，不依赖 T2 对 `lib/types.ts` 的改动**）：

```ts
// lib/types.ts（上游，内联形状，不 import）
//   select 变体:  planQuestion?: { header: string; prompt: string; options: { label: string; description?: string }[]; otherIndex?: number };  // fork: plan-question-card
//   editor 变体:  planQuestion?: { header: string; prompt: string };                                                                   // fork: plan-question-card

// lib/harness/plan-question.ts（fork-local，client-safe）
export const PLAN_QUESTION_TOOL_NAME = "plan_mode_question";
export interface PlanQuestionOption { label: string; description?: string }
/** select 变体附带的解析结果；options 不含 Other 行，otherIndex 指向 request.options 里的 Other 行 */
export interface PlanQuestionSelect { header: string; prompt: string; options: PlanQuestionOption[]; otherIndex?: number }
/** editor 变体（Other 自由输入）附带：header 来自同一问卷上一题的 select */
export interface PlanQuestionCustom { header: string; prompt: string }
/** 已打标的请求 = 上游变体 ∩ 带 planQuestion；组件只接这两个类型 */
export type PlanQuestionSelectRequest = Extract<ExtensionUiRequest, { method: "select" }> & { planQuestion: PlanQuestionSelect };
export type PlanQuestionEditorRequest = Extract<ExtensionUiRequest, { method: "editor" }> & { planQuestion: PlanQuestionCustom };
export type PlanQuestionRequest = PlanQuestionSelectRequest | PlanQuestionEditorRequest;
export function isPlanQuestionRequest(request: ExtensionUiRequest): request is PlanQuestionRequest;  // planQuestion !== undefined 且形状校验通过
```

- **为何不用 `source` + `question` 两个字段**：两个名字都太泛，上游 pi-web 日后自己加同名字段就是静默语义冲突（fork 定期合上游）。单一字段 `planQuestion` 自带命名空间，「字段存在」即「已打标」，不需要判别式；`lib/types.ts` 触点从 3 行降到 2 行。将来第二种卡片再加判别式不迟。

- **服务端解析 vs 前端解析**：选服务端。理由：① 解析器与「是否打标」的判定在同一个纯函数里，一份单测（node）覆盖；② 客户端不出现任何协议正则（lookbehind 约束天然满足，bundle 不变重）；③ 旧客户端忽略新字段，新客户端拿到的 `question` 已校验过形状（`isPlanQuestionRequest` 失败就按通用 select 渲染——前端二次防线）。被否方案（前端拆串）：两处实现、两处测试，拆错时前端无法区分「格式变了」与「不是问卷」。
- **拆错的容忍度**：拆分只用 `indexOf`（第一个 `": "`、每个 option 去掉 `"N. "` 前缀后在**第一个** `" — "`（U+2014）处切 label/description）。header 含 `": "` 或 label 含 `" — "` 会切错，但只影响**显示**；回传值永远是原始 `request.options[i]`，模型拿到的答案不受影响。
- **与 AGENTS.md「never add pi-web-only options or fields to the extension API (`ctx.ui.*` options, `extension_ui_request`)」的关系——字面偏离、目的满足，作为有记录的豁免**：`AGENTS.md` 原文把 `extension_ui_request` 点名为不得加字段的位置，本方案确实加了，这一点不辩解。但该原则的**目的**（「extensions written for the pi CLI must behave the same here」）完整成立：① 扩展**无法设置**该字段（`lib/extension-ui-host.ts:697-704` 只收 `title, options, opts`，字段由 `:654` 的 `...request` 从服务端工厂带入）；② 扩展**无法感知**该字段（`:687` `pendingUiRequests.set` 与随后的 emit 只进 SSE 监听者，不进 `extensionRunner`）；③ 扩展在 pi-web 与 TUI 的可观察行为（入参、返回值、`details` 形状）不变；④ `ctx.ui.*` 签名零改动。原则的另一半「Fix display problems in the web client」正是本方案。**纪律**：在 `docs/fork-upstream-touchpoints.md` Phase 2b 小表的 What 列写明「服务端推导的展示元数据，扩展不可设置/感知；**不得作为新增扩展可读字段的先例**」。

### 3.3 决策 3：Other 自由输入的关联 —— 服务端 tracker 记住上一题，editor 请求同样打标

`lib/harness/plan-question.ts` 导出一个无状态依赖的小对象：

```ts
export interface PlanQuestionTracker {
  /** 打标 select；命中则记住 question 供随后的 editor 用 */
  tagSelect(title: string, options: readonly string[], active: ActiveToolEventsLike): Partial<SelectTaggedBody>;   // {} 或 { source, question }
  /** title === 上一题 prompt 且工具仍活跃 → { source, question: { header, prompt } }，否则 {} */
  tagEditor(title: string, active: ActiveToolEventsLike): Partial<EditorTaggedBody>;
}
export function createPlanQuestionTracker(): PlanQuestionTracker;
```

- 关联规则：`tagEditor` 只在 **`lastSelectTitle.endsWith(": " + title)`**（kit `:79` 的 select title 是 `${sanitize(header)}: ${sanitize(prompt)}`，`:115` 的 editor title 是 `sanitize(prompt)`；`sanitizeTerminalText` 幂等，所以「title 是上次 select title 去掉 header 的尾段」逐字成立）且 `plan_mode_question` 仍活跃时打标。**不用 `title === parsed.prompt`**：模型写 `header = "Step 1: X"` 很常见（`normalizePlanModeQuestionParams` 只校验非空，不限 12 字符、不禁冒号），按第一个 `": "` 切出的 prompt 段会错 → editor 不打标 → 用户看到无 header 的通用 editor 弹窗；`endsWith` 对 header 含冒号免疫。不消费 `lastQuestion`：同一 prompt 的 editor 可能来第二次（4000 字超限重开，`prefill = draft`），下一次 select 会覆盖它。
- 不在 `tool_execution_end` 时清理（清理点在上游文件 `:860`，多一处触点）；残留的 `lastQuestion` 只在「工具再次活跃 + editor title 恰等于旧 prompt」时才会多打一个标，后果仅是视觉。被否方案代价：+1 触点、零收益。
- **前端呈现**：队列里是两个独立请求（第一个 respond 后 `:1504` 立即移除、外壳卸载，第二个随后到达、重新挂载），`ExtensionDialog` 用 `key={extensionDialog.id}` 即可——**不固定 key**（v1 的「同一实例承接 select→editor→下一题」前提不成立，见 §2.3）；editor 态的 `question.header` 来自 tracker，所以 header 标签不丢。两者之间有一次可见的卸载/挂载，v1 接受（§7）。
- tracker 导出形状不变：`tagSelect(title, options, active) → {} | { planQuestion: PlanQuestionSelect }`、`tagEditor(title, active) → {} | { planQuestion: PlanQuestionCustom }`；内部记 `lastSelectTitle` 与解析结果。
- 卡片 editor 态的空串保护：Send 在 `!draft.trim()` 时禁用（§2.1：空串 = pi-plan-mode 视为取消）；Escape / Cancel 仍是 `{ cancelled: true }`（= TUI 的 back）。4000 字超限：kit 发 `notify(…, "warning")`（走现有 notice 通路）并以 `prefill = draft` 重开 editor → 卡片 editor 态以 prefill 初始化，用户看到提示后删减。

### 3.4 决策 4：多题顺序呈现 —— v1 不做摘要，每次请求独立挂载

- 每答一题立即 `respond` → 队列移除 → 外壳卸载；下一题请求到达 → 新外壳挂载，位置相同（同一容器 `ChatWindow.tsx:1075`）、内容是下一题。`waitingExtensionDialogCount` 正常为 0（下一题只在前一题 respond 后才发出），异常情况下（并行工具的其他弹窗排在后面）沿用外壳的 `+N more`。
- select → editor（Other）同理，中间一次卸载/挂载。
- **不做「已答摘要 / 第 N 题」**：前端不知道总题数，pi-plan-mode 也建议「Prefer 1」；且每次都是新实例，摘要需要跨请求存储（`useAgentSession` 层或 localStorage），v1 不值；若评审要，见 §7 的 v1.1 项。
- **不做「挂起等下一题以消除闪烁」**：需要在客户端让已 respond 的卡片保持到下一请求或超时，改 `useAgentSession` 队列语义，v1 不做；见 §7。
- 被否方案：在 `useAgentSession` 队列层合并相邻的打标请求（把 editor 预挂到 select 上）——破坏「一个 id 一个请求」的不变量（replay / retain 都按 id），否决。

### 3.5 决策 5：取消 / Stop / 超时语义（已核实）

- **卡片 Cancel / Escape** → `onRespond(request, { cancelled: true })` → 服务端 `resolveExtensionUiResponse` → `pending.resolve(response)` → `parseResponse(response)`：`"value" in response ? response.value : undefined`——对 `{ cancelled: true }` 对象 `"value" in` 为 false → **返回 `undefined`** → `ctx.ui.select` resolve `undefined` → kit `selection === undefined` → `{ kind: "closed", reason: "back" }` → plan-mode `mapQuestionnaireResult` 返回 `undefined` → 工具 `details: { cancelled: true, reason: "cancelled", questions }`。editor 态取消：`answer === undefined` → 同样 closed/back。✅ 与 TUI 的 Escape 语义一致。
- **Stop vs shutdown（两条路径，客户端表现相同）**：Stop 按钮（`{type:"abort"}`）→ `lib/agent-session-wrapper.ts:1535` `this.ui.stopExtensionUi(new DOMException("Extension UI cancelled by Stop", "AbortError"))`（`lib/extension-ui-host.ts:831`）→ `extensionUiAbortController.abort(reason)` → 每个 pending 先 emit `extension_ui_closed`、再 **`reject(reason)`**（`:675`）→ kit `questionnaireError` → 工具收到错误结果（工具自己的 `ctx.signal` 也已 abort）；`destroy()` / shutdown（`:2284` / `:2350`）→ `cancelExtensionUi()`（`:137`）→ 同样 emit closed，但 **`resolve(undefined)`** → kit `closed/back`。两条路径客户端都在 `hooks/useExtensionUi.ts:108-110` 收到 closed 并卸载卡片，§5-4 手测结论不变。T2 测试 ⑧（shutdown → resolve undefined）与 ⑩（Stop → reject）分别覆盖。**无需新代码**。
- **超时**：kit 只传 `{ signal }`，无 `timeout` → `expiresAt` 缺省 → 外壳不显示倒计时；`requestExtensionUi` 不装定时器。✅
- **plan-mode 中途退出**（`/plan exit`、切档）：kit 的 `signal`（= `lifecycle.signal`）abort → `settle(undefined)` → closed。✅
- **重连**：`pendingUiRequests` 保存的是带 `source/question` 的完整请求，`:1410` 重放给新订阅者；`connected` 的 `retainExtensionUiRequests` 按 id 保留。✅

### 3.6 决策 6：组件落位 —— **外壳内切换内容**（fork-local `components/PlanQuestionCard.tsx`）

三个被比方案：
- **A（采用）`ExtensionDialog` 内按 `isPlanQuestionRequest(request)` 切换正文与标题**：复用全部外壳能力（fit-width、Escape、收起/最大化、倒计时、`+N more`、Cancel、aria），触点 6 行；fork-local 组件只负责内容。外壳 `key` 不动（每次请求独立挂载，§2.3）。
- B 新建 `PlanQuestionCard.tsx` 与 `<ExtensionDialog>` 并列渲染：需复制约 300 行外壳（Escape/焦点/收起/宽度/页脚），违背「不另起炉灶」，且两套外壳日后漂移。否决。
- C 把 `ExtensionDialog` 抽成 `ExtensionDialogShell` + 各 body：上游大改、合并冲突高。否决。

`components/PlanQuestionCard.tsx`（`"use client"`，fork-local）导出：
- `isPlanQuestionRequest(request)` —— 从 `lib/harness/plan-question.ts` 转发（ChatWindow 只 import 这一个模块，少一行触点）。
- `PlanQuestionTitle({ request })` —— header 小标签（accent 色、11–12 px、大写/等宽视 i18n 而定，`var(--accent)`，显示前 `.trim()`）+ prompt 正文（14 px / 650 / `pre-wrap`）。select 态用 `request.planQuestion.header/prompt`；editor 态同。
- `PlanQuestionBody({ request, onRespond })`（父级以 `key={request.id}` 挂，草稿随请求重置；两种态的容器各带 `data-plan-question="select"` / `"editor"`，仅供手测与 e2e 定位，无样式依赖）：
  - select 态：`request.planQuestion.options.map((opt, i) => <button data-extension-option data-plan-option={i} style={{ scrollMargin: 14 }} onClick={() => onRespond(request, { value: request.options[i] })}>`——**回传 `request.options[i]` 原始字符串**（含 `"N. "` 与 `" — desc"`），按钮内显示 `opt.label`（粗）+ `opt.description`（muted，13 px）；`otherIndex !== undefined` 时最后一个按钮显示 `t("harness.planQuestion.other")`（本地化文案）但回传 `request.options[otherIndex]` 原串。`scrollMargin: 14` 与外壳 select 的选项一致（`:1977-1980` 注释：键盘导航时焦点环不被裁切）。沿用外壳的 `data-extension-option` 以兼容方向键导航（外壳的 onKeyDown 挂在它自己的 select 容器上 `:1938-1949`，只依赖 `currentTarget.querySelectorAll("[data-extension-option]")` + `event.target`，卡片容器**复制这 12 行**，避免再多一处触点；登记为漂移点）。首个按钮 `autoFocus`（外壳对 select 的 Cancel `autoFocus` 条件是 `options.length === 0`，卡片 options 非空 → 不抢焦点）。选项用纯文本不用 `MarkdownBody`（外壳 select 用 MarkdownBody `:1983`；schema 说 label/description 是 plain-text，可接受，记一笔）。
  - editor 态（`request.method === "editor"`）：`<textarea autoFocus value={draft} …>`（`minHeight: 120`、`maxHeight: 40vh`、13 px mono，与外壳 editor 同款样式但更矮，≤480px 下键盘弹出时不被顶出视口；⌘/Ctrl+Enter 提交）+ 右下 `Send`（`disabled={！draft.trim()}`，样式同外壳 Submit）+ 字数提示仅在 > 3600 时出现（接近 kit 的 4000 上限；上限值不写死进协议，仅提示）。
  - 容器 `display: grid; gap: 8`，按钮 `width: 100%`、`overflowWrap: anywhere`，480px 下自适应（外壳 `width: min(560px, 100%)`、`padding: 20`）。
- 文案：`lib/harness/i18n-plan-question.json`（§3.8）。

**`ChatWindow.tsx` 触点（6 行，HEAD `b690f5e0` 行号 = 插入位置）**：

| # | 行 | 改动 | 内容 |
|---|---|---|---|
| 1 | `:22` 之后插入 1 行 | import | `import { PlanQuestionBody, PlanQuestionTitle, isPlanQuestionRequest } from "./PlanQuestionCard"; // fork: plan-question-card` |
| 2 | `:1951` 标题 div | 改 1 行（原 div 保留为三元的一支） | `{isPlanQuestionRequest(request) ? <PlanQuestionTitle request={request} /> /* fork: plan-question-card */ : <div style={{…原样…}}>{stripAnsi(request.title)}</div>}` |
| 3 | `:2010` 之前插入 1 行 | 正文 | `{isPlanQuestionRequest(request) && <PlanQuestionBody key={request.id} request={request} onRespond={onRespond} /> /* fork: plan-question-card */}`（注释必须在花括号内：JSX children 区的 `//` 会被 `react/jsx-no-comment-textnodes` 判为文本节点，T4 实测） |
| 4 | `:2013` `{request.method === "select" && (` | 改 1 行 | `{request.method === "select" && !isPlanQuestionRequest(request) && ( // fork: plan-question-card` |
| 5 | `:2088` `{request.method === "editor" && (` | 改 1 行 | `{request.method === "editor" && !isPlanQuestionRequest(request) && ( // fork: plan-question-card` |
| 6 | `:2143` `) : request.method !== "select" ? (` | 改 1 行 | `) : request.method !== "select" && !isPlanQuestionRequest(request) ? ( // fork: plan-question-card`（隐藏外壳 Submit，卡片 editor 态自带 Send；运算符优先级：`confirm ? Confirm : (method !== "select" && !isPQ) ? Submit : null`，卡片 editor 态页脚只剩 Cancel） |

说明：`<ExtensionDialog key={extensionDialog.id}>`（`:1140`）**不动**（v1 曾想固定为 `"plan-question"`，已撤：每次请求都是新挂载，固定 key 无运行时效果）。外壳的 `value` state（`:1798`）对卡片请求不再被读写（input / editor 分支与 Submit 都已守卫，Cancel 直接 `cancelled`）；`:1756` `getExtensionDialogSummary` 收起时的摘要显示 `options[0]`（`"1. label — desc"`）、`:1931` `aria-label` 为 `"header: prompt"`——可读，不改（列 v1.1）；小字「Extension request」保留（换文案 = 多一处触点，列 §7）。

### 3.7 服务端触点（v3：`lib/extension-ui-host.ts` 5 行 + `lib/agent-session-wrapper.ts` 1 行 + `lib/types.ts` 2 行；三个都是上游文件）

**为什么跨两个文件**：打标点 `createExtensionUiContext()` 在 `ExtensionUiHost`，`activeToolEvents` 是 `AgentSessionWrapper` 的 private 字段。Host 已通过 `ExtensionUiHostOptions` 的回调读 Wrapper 状态（`toolNameOfCall` 就是这个模式，`agent-session-wrapper.ts:463-466`），所以加**一个回调** `runningToolEvents()` 是最短路径。备选：tracker 放 Wrapper、把 `tagSelect/tagEditor` 作为回调传入——多 1 行且 tracker 与 Host 生命周期错位；备选：Host 直接持 Wrapper 引用——破坏 Host 只依赖回调的边界。均否决。

**`lib/types.ts`**（不新增 import，形状内联；两个字段名都是 `planQuestion`，不存在则不打标）：
| # | 行（HEAD `b690f5e0`） | 改动 | 内容 |
|---|---|---|---|
| 1 | `:152` `expiresAt?: number;`（select 变体）之后插入 1 行 | 字段 | `planQuestion?: { header: string; prompt: string; options: { label: string; description?: string }[]; otherIndex?: number }; // fork: plan-question-card` |
| 2 | `:179` `expiresAt?: number;`（editor 变体）之后插入 1 行 | 字段 | `planQuestion?: { header: string; prompt: string }; // fork: plan-question-card` |

**`lib/extension-ui-host.ts`**：
| # | 行 | 改动 | 内容 |
|---|---|---|---|
| 1 | import 区插入 1 行 | import | `import { createPlanQuestionTracker, type ActiveToolEventsLike } from "./harness/plan-question"; // fork: plan-question-card` |
| 2 | `ExtensionUiHostOptions` 接口 `toolNameOfCall(...)` 之后插入 1 行 | 回调 | `runningToolEvents(): Iterable<ActiveToolEventsLike>; // fork: plan-question-card` |
| 3 | `:122` `private extensionUiAbortController` 之后插入 1 行 | 字段 | `private planQuestionTracker = createPlanQuestionTracker(); // fork: plan-question-card` |
| 4 | `:699` `{ method: "select", title, options },` | 改 1 行 | `{ method: "select", title, options, ...this.planQuestionTracker.tagSelect(title, options, this.options.runningToolEvents()) }, // fork: plan-question-card` |
| 5 | `:720` `{ method: "editor", title, ...(prefill !== undefined ? { prefill } : {}) },` | 改 1 行 | `{ method: "editor", title, ...(prefill !== undefined ? { prefill } : {}), ...this.planQuestionTracker.tagEditor(title, this.options.runningToolEvents()) }, // fork: plan-question-card` |

**`lib/agent-session-wrapper.ts`**：
| # | 行 | 改动 | 内容 |
|---|---|---|---|
| 1 | `:457` `new ExtensionUiHost({ … toolNameOfCall: … })` 对象里插入 1 行 | 回调 | `runningToolEvents: () => this.activeToolEvents.values(), // fork: plan-question-card` |

`tagSelect/tagEditor` 返回 `{}` 或 `{ planQuestion }`，展开进 `ExtensionUiRequestBody`（`extension-ui-host.ts:83`，`Record<string, unknown> & …`），再经 `:654` `...request` 进入 `fullRequest`。`ActiveToolEventsLike = { start: { toolName?: unknown } }`——`ActiveToolEvents.start` 是 `AgentSessionEvent`，结构兼容，`activeToolEvents.values()` 直接可传。Host 的 tracker 生命周期 = Host 实例 = 一个 session wrapper（`:2194` reload 路径共用同一 Host，tracker 不重置——残留无害，T1 测试 ⑰ 已覆盖）。

### 3.8 i18n

`lib/harness/i18n-plan-question.json`，key 前缀 `harness.planQuestion.`；**只放下表四个 key**（合并脚本会把 JSON 里所有 key 并入三语包，未拍板的 key 不写进去）：

| key | en | zh-CN | zh-TW |
|---|---|---|---|
| `other` | Other… | 其他… | 其他… |
| `customAnswer` | Your answer | 你的回答 | 你的回答 |
| `send` | Send | 发送 | 發送 |
| `lengthHint` | {count} characters — the tool may refuse very long answers | 已输入 {count} 字，过长可能被拒绝 | 已輸入 {count} 字，過長可能被拒絕 |

（「Extension request」小字不换（§7-2），所以**不设 `request` key**。遵循 AGENTS.md「UI Copy：避免不必要的二级标签」——header、prompt、label、description 都来自模型，卡片本身只加 Other / Send 两个词。）

### 3.9 上游触点穷举与登记（Phase 2b，写入 `docs/fork-upstream-touchpoints.md`）

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/types.ts` | select 变体 `expiresAt?`（`:152`）后；editor 变体 `expiresAt?`（`:179`）后 | **`planQuestion?` 可选字段**——服务端从扩展已发出的 `ctx.ui.select/editor` 调用推导的展示元数据；扩展**不可设置、不可感知**（`extension-ui-host.ts:697-704` 只收 `title, options, opts`；`:687` 只进 `pendingUiRequests` / emit）；扩展在 pi-web 与 TUI 的入参 / 返回值 / `details` 不变。**字面偏离 AGENTS.md「never add pi-web-only fields to `extension_ui_request`」，作为有记录的豁免；不得作为新增扩展可读字段的先例**。旧客户端忽略 | 2 | todo |
| `lib/extension-ui-host.ts` | import；`ExtensionUiHostOptions.toolNameOfCall` 后；`extensionUiAbortController` 字段后；`createExtensionUiContext().select` 请求体（`:699`）；`.editor` 请求体（`:720`） | `runningToolEvents()` 回调 + `private planQuestionTracker` + `...tracker.tagSelect/tagEditor(title[, options], this.options.runningToolEvents())` | 5 | todo |
| `lib/agent-session-wrapper.ts` | `new ExtensionUiHost({ … })`（`:457`）对象里 | `runningToolEvents: () => this.activeToolEvents.values()` | 1 | todo |
| `components/ChatWindow.tsx` | import（`:22` 后）；标题 div（`:1951`）；正文开头（`:2010` 前）；select/editor 分支守卫（`:2013` / `:2088`）；页脚 Submit 守卫（`:2143`） | 同一外壳内按 `isPlanQuestionRequest` 切换为 `PlanQuestionTitle` / `PlanQuestionBody`；**另：卡片复制了外壳 `:2015-2028` 的 12 行方向键导航，合并时核对** | 6（该文件已有 Phase 1/2a 触点，累计见文件） | todo |
| `lib/i18n/messages/{en,zh-CN,zh-TW,ko}.ts` | `messages: {` 之后 | `harness.planQuestion.*`，由 `scripts/merge-harness-i18n.mjs` 写入（**T3 执行**；ko 回落 en） | ≈4×4 | todo |
| `AGENTS.md` Fork-local Files、`docs/agents/harness.md` | — | `lib/harness/plan-question.ts`、`components/PlanQuestionCard.tsx` 登记 + 协议陷阱（空串 = 取消、序号必须回传） | — | todo |
| **不碰**：`hooks/useAgentSession.ts`、`lib/extension-ui-queue.ts`、`lib/extension-dialog-fit.ts`、`lib/pi-types.ts`、`lib/rpc-manager-extension-ui.test.mjs`（上游测试，新测试另起文件） | | | | |

## 4. 任务分解（窄单：一模块 + 其触点；≤ 60 回合；同文件串行）

| # | 单 | 产出 | 触点 | 依赖 |
|---|---|---|---|---|
| T1 | 协议模块 + 纯函数测试 | `lib/harness/plan-question.ts`（常量、`parsePlanQuestionSelect`、`hasActivePlanQuestionTool`、`createPlanQuestionTracker`、类型（含交叉类型 `PlanQuestionSelectRequest` / `PlanQuestionEditorRequest` / `PlanQuestionRequest`）、`isPlanQuestionRequest`；client-safe：无 node 导入、无 lookbehind）；`lib/harness/plan-question.test.mjs`（node:test，`createJiti` 导入，≥ 12 条样本：完整特征 / 无 Other / Other 序号不连续 / 编号断档 / 无 `": "` / header 空 / prompt 空 / label 含 `" — "` / 单选项 / 工具活跃但特征不中 / 特征中但无工具 / 嵌套 id 形状 / tracker：select→editor 命中、editor title 不等、**header 含 `": "`（如 `"Step 1: X"`）时 editor 仍命中（`endsWith(": " + title)`）**、第二次 editor 仍命中、新 select 覆盖） | 无 | — |
| T2 | 服务端打标 + 集成测试 | `lib/types.ts` 触点（2 行，形状内联、不 import）；`lib/extension-ui-host.ts` 触点（5 行，§3.7）；`lib/agent-session-wrapper.ts` 触点（1 行）；集成测试 `lib/extension-ui-host-plan-question.test.mjs`（**Host 只依赖回调，测试直接 `new ExtensionUiHost({ …, runningToolEvents: () => activeEvents })`，不必拼整个 Wrapper**；先读上游 `lib/rpc-manager-extension-ui.test.mjs` 当前的 `setup()` 骨架照抄 `emit` / `isAlive` 等回调的桩；≥ 8 条：① 特征命中 → emit 的 `extension_ui_request` 带 `planQuestion`（header / prompt / options / otherIndex）；② 非特征 select（`"Choose"`, `["A","B"]`）→ 无 `planQuestion`；③ `runningToolEvents` 返回空 → 无 `planQuestion`；④ 并行 `[bash, plan_mode_question]` 活跃：问卷 select 打标、`"Approve?"` select 不打标；⑤ respond `{value:"3. Other (free-form)"}` 后 `ui.editor(prompt)` 打标且 `planQuestion.header` 正确，`ui.editor("unrelated")` 不打标；⑥ respond `{cancelled:true}` → `select` resolve `undefined`（核实 `parseResponse`）；⑦ 新 `onEvent` 监听者收到重放的带标请求；⑧ Stop（`cancelExtensionUi()`）关闭打标 select 并 emit `extension_ui_closed`；⑨ `lib/agent-session-wrapper.ts` 的回调确实接到 `activeToolEvents`（构造 Wrapper 或读源码断言） | `lib/types.ts`、`lib/extension-ui-host.ts`、`lib/agent-session-wrapper.ts` | T1 |
| T3 | i18n 片段 + 合并 + 卡片组件 + 组件测试 | **先**写 `lib/harness/i18n-plan-question.json`（§3.8 四个 key）并跑 `node scripts/merge-harness-i18n.mjs`（写四语 locale 包；ko 回落 en）——**必须在组件之前**，否则 `t("harness.planQuestion.*")` tsc 失败（§2.4）；**再** `components/PlanQuestionCard.tsx`（`PlanQuestionTitle`、`PlanQuestionBody`、转发 `isPlanQuestionRequest`）；`components/PlanQuestionCard.test.mjs`（照 `ExtensionWidgets.test.mjs:1-27`：jiti automatic JSX + `renderToStaticMarkup` + `I18nProvider`；断言：header 标签文本、prompt、每个按钮不含 `"N. "` 前缀且 description 单独节点、Other 按钮文案是本地化的「Other…」且 `data-plan-option` 指向 `otherIndex`、editor 态渲染 `<textarea>` 含 prefill、空 prefill 时 Send `disabled`） | 四语 locale 包（脚本产出） | **T1 only**（组件只读交叉类型，不依赖 T2 对 `lib/types.ts` 的改动，所以能与 T2 并行） |
| T4 | ChatWindow 接入 + 登记 | `components/ChatWindow.tsx` 触点（6 行，§3.6 表）；`docs/fork-upstream-touchpoints.md` Phase 2b 小表（§3.9，状态改 done）；`AGENTS.md` Fork-local Files 加两行；`docs/agents/harness.md` 加「plan question card」小节（协议陷阱：空串 = 取消、序号必须回传、Other 态没有返回选项的路径（TUI 里 Escape 回选项列表，RPC 路径直接 closed/back，是 kit 既有差距）、每次请求独立挂载、**i18n key 强类型——新 key 必须先合并再写组件**） | `components/ChatWindow.tsx`、文档 | T2、T3 |
| T5 | 集成验证 | 三口径 + dev server 手测（§5）；结果写入 §8 | — | T4 |

波次：W1 = {T1} ✅ → W2 = {T2, T3}（并行：T2 改 `lib/types.ts` + `lib/extension-ui-host.ts` + `lib/agent-session-wrapper.ts`；T3 只新建文件 + 跑合并脚本写四语 locale 包，无同文件冲突；T3 从 `lib/harness/plan-question.ts` 取交叉类型，**不碰 `lib/types.ts`**）→ W3 = {T4} → W4 = {T5}。

**每单任务书共同条款**（按 `~/.pi/agent/skills/delegate-task/SKILL.md` 五项，派单时逐单写全）：
- **验证命令**：单文件 `node --experimental-strip-types --test <file>.test.mjs`（与 `package.json:47` 的 `npm test` 同一运行器）必须全绿；`node_modules/.bin/tsc --noEmit` exit 0；`npm run lint` 零新增；禁止 `next build`。全绿才算完。
- **偏离容忍**：§3.6 / §3.7 的触点行**逐字照抄**（行号、`// fork: plan-question-card` 尾注）；fork-local 文件的内部结构、样式（px / gap / 颜色变量）、测试样本组织可自行判断；测试样本**可加不可减**；不得改任何未列出的文件。
- **优先级**：先落地产出（文件 + 触点），再跑验证；回合快耗尽时提交半成品 + 状态说明（哪些测试已绿 / 未跑），禁止死在验证循环里。

## 5. 验证

**三口径**（T5，HEAD 基线：`tsc --noEmit` exit 0；`npm test` 基线失败清单见 Phase 2a 计划 §9「4365 用例 15 失败」——**本轮未重跑，T5 先在干净 HEAD 记录实际数字再比对**；`npm run lint` 零新增）。**禁止 `next build`**。

**新增单测**：T1 ≥ 12 条、T2 ≥ 8 条、T3 SSR 断言 ≥ 5 条（见 §4）。

**dev server 手测**（`npm run dev` 30141，plan 档，模型用 GLM 或任意；让模型「问我一个问题：先做 A 还是 B」，或直接在 plan 档给一个需要决策的任务）：
1. 卡片出现：header 小标签 + prompt 标题 + 2–4 张「label / description」按钮 + Other；**没有** `"1. "` 前缀、没有 ` — ` 拼在一行；无倒计时；Escape 可关。
2. 选预设 → 工具结果 `details.cancelled === false`，`answers[0].answer` 等于所选 label、`optionIndex` 正确、`wasCustom: false`（看 tool card / session jsonl）。
3. 选 Other → **新挂载的卡片呈 textarea 态**（header 仍在；中间一次卸载/挂载可见）；空串时 Send 禁用；输入后 Send → `answers[0].wasCustom === true`，`answer` 为输入文本。
4. 取消（Cancel / Escape）→ `details.cancelled === true, reason: "cancelled"`；Stop 按钮同样关闭卡片（`extension_ui_closed`）。
5. 非 plan 的 select（`/mcp` 菜单、`confirm` 档的权限门）仍是旧弹窗；confirm / input / editor 不受影响。
6. 刷新页面（SSE 重连）：待答的卡片重放后仍是卡片。
7. ≤480px（DevTools 手机视口）：按钮满宽不溢出，textarea 弹出键盘不被顶出；Other 按钮可点。
8. 2 题问卷：第一题作答后第二题在**同一位置**出现（新挂载），焦点落在首按钮；中间的卸载/挂载闪烁程度记录到 §8（v1 接受，v1.1 决定是否消除）。

## 6. 风险与权衡

| 风险 | 对策 |
|---|---|
| pi-tui-kit / pi-plan-mode 改格式（序号、em dash、Other 文案、工具名、title 拼法）| 特征不中 → 不打标 → 自动退回 select 弹窗，答案协议不变；T1 单测把三个格式常量钉在一处；升级 pi-plan-mode 时 `npm pack` grep 三处（§3.1）|
| 并行工具期其他扩展的 select 恰好同格式 | 需同时满足工具名活跃 + 全部特征，概率极低；即便误判，回传值仍是原串，协议不变 |
| 嵌套调用（codemode 内调 `plan_mode_question`）不被 `activeToolEvents` 跟踪（`:854`）| 漏判 → 通用弹窗；可接受，文档注明 |
| tracker 残留 `lastSelectTitle` 导致无关 editor 被打标 | 条件「工具仍活跃 + `lastSelectTitle.endsWith(\": \" + title)`」；后果仅视觉 |
| 同一批并行调用两次 `plan_mode_question`（模型违反 "Prefer 1"）| 两个 select 同时挂起，tracker 的 `lastSelectTitle` 被后一个覆盖 → 先作答的那个问卷若选 Other，editor 可能不打标、显示为通用 editor；仅视觉，不处理 |
| 请求间外壳卸载/挂载的闪烁（respond 即移出队列，§2.3）| v1 接受；v1.1 候选「卡片挂起直到下一请求或超时」（§7）|
| 与上游字段名碰撞 | 已收敛为单一自带命名空间的 `planQuestion?`（§3.2），不与上游可能新增的 `source` / `question` 撞 |
| 卡片自带方向键导航复制了外壳 12 行 | 不再多一处触点；若上游改导航逻辑会漂移——登记在 touchpoints 的 What 列，合并时核对 |
| 空串自由输入 = pi-plan-mode 视为取消 | Send 在 `!draft.trim()` 时禁用；Escape/Cancel 保持取消语义 |
| 4000 字超限重开 editor | 走现有 notify 通路显示 warning；卡片以 `prefill` 初始化；> 3600 字显示提示 |
| 旧客户端 / 其他消费者收到新字段 | 字段可选、JSON 兼容；`ExtensionUiRequestBody` 是开放记录类型；旧客户端按通用 select 渲染 |
| 回滚 | 三处触点各自可独立摘除：去掉 `tagSelect/tagEditor` 展开 → 请求不带 `source` → 客户端自动退回旧弹窗；去掉 ChatWindow 触点 → 新字段被忽略；fork-local 文件无其他引用 |

## 7. 待拍板（v2：reviewer 意见已给，主会话按推荐拍板；用户有异议再改）

1. **识别条件是否加 plan-mode 状态读取**（`derivePlanState(...).status ∈ {planning, ready}`）作为第三道保险——推荐**不加**（§3.1 理由；reviewer 同意：工具入口 `index.ts:2157` 已蕴含 enabled）。→ **不加**。
2. 是否把外壳小字「Extension request」换成 `harness.planQuestion.request`（+1 触点，`:1877`）——推荐 v1 不换（reviewer 同意）。→ **不换，JSON 不放 `request` key**。
3. 「已答摘要 / 第 N 题」与「挂起消除闪烁」——v1 不做；v1.1 若要，路径是「卡片在 respond 后保持挂起直到下一请求/超时」的客户端逻辑（改 `useAgentSession` 队列语义，独立设计），**不是** v1 写的「同 key 存活 hook」（前提错误，已删）。→ **v1 不做**。
4. Other 按钮文案：显示本地化「Other…」还是保留 kit 原文「Other (free-form)」——推荐本地化显示、原串回传（reviewer 同意；测试按 S5 挪到 T4）。→ **本地化显示、原串回传**。
5. 任务单是否合并 T2+T4——推荐不合并（reviewer 反对合并；T3 类型来源改为交叉类型后 W2 并行成立，T4 保持独立）。→ **不合并**。
6. **（新增）Extension compatibility 豁免的记录方式**：`docs/fork-upstream-touchpoints.md` What 列写明「服务端推导的展示元数据，扩展不可设置/感知，不得作为先例」；是否还要在 `AGENTS.md` 该原则下加一行指向本豁免——推荐**只记 touchpoints**（AGENTS.md 是上游文件，少一行是一行）。→ **只记 touchpoints**。

## 8. 进度

| 日期 | 项 | 状态 |
|---|---|---|
| 2026-12-03 | v1 方案落盘：§2 全部锚点在 HEAD `8a5ec880` 复核；pi 1.7.0 `tool_execution_start.toolName` 类型定位（`pi-agent-core/dist/types.d.ts:482-486`、`pi-coding-agent/dist/core/extensions/types.d.ts:880-887`）；外部协议由 `npm pack` 解包核实并修正简报两处（0.75.0 对空串不循环；空串由 pi-plan-mode 判为取消；0.64.0 每个 option 必须有 description）；`tsc --noEmit` exit 0 | ✅ |
| 2026-12-03 | **reviewer 独立评审 v1**（结论「修改后可实施」）：锚点抽查 16 条 15 ✓ 1 ✗（`lib/types.ts` 无 import 区）；§2.1 全部断言核实 ✓；运行时顺序「`tool_execution_start` 先于 `execute`」在 `agent-loop.js:385-391` 坐实。**阻断 B1** 固定 key 的「同实例切换」前提不成立（`:1504` respond 即移出队列 → 卸载）；**B2** T3 ∥ T2 的类型依赖不成立（`request.question` 是 T2 才加的）。**建议 S1** 字段收敛为单一 `planQuestion?`；**S2** `lib/types.ts` 零 import、形状内联避免循环；**S3** Extension compatibility 应写「字面偏离、目的满足」的有记录豁免；**S4** tracker 匹配改 `endsWith(": " + title)`（header 含冒号免疫）；**S5** T3 的本地化断言挪到合并后；**S6** 任务书补验证命令 / 偏离容忍 / 优先级三项；**S7** `key` 由父级设。**可选 N1–N7**：JSON 不放未拍板 key、收起摘要/aria 列 v1.1、`scrollMargin: 14`、架构图 `.values()`、外部包行号修正 3 处、header 显示前 trim、Other 态 Escape 语义差距写进 harness.md。**Residual**：并行两次 `plan_mode_question` 的 tracker 覆盖（已补 §6）。 | ✅ |
| 2026-12-03 | **v2**：B1/B2/S1–S7/N1–N7 全部并入（§1 不做项 +1、§2.1 行号修正、§2.2 坐实 + 零 import、§2.3 respond 即卸载、§2.4 合并脚本全量 key、§3 图、§3.2 字段与豁免措辞、§3.3 endsWith、§3.4 独立挂载、§3.6 触点 7→6 + scrollMargin + trim、§3.7 types.ts 3→2、§3.8 删 `request` key、§3.9 登记、§4 T1 交叉类型 / T3 依赖 T1 only / T4 补本地化断言 + 共同条款、§5-3/8 改写、§6 三行、§7 六条按推荐拍板）；`tsc --noEmit` 不受影响（纯文档） | ✅ |
| 2026-12-03 | 用户确认 §7（按推荐拍板）→ 派 W1 T1（engineer） | ✅ |
| 2026-12-03 | T1 engineer 写完 `lib/harness/plan-question.ts` 后撞 provider **429（7 天上限，code 1310）**，测试没写；会话中断 | ⚠️ |
| 2026-12-07 | 另一个会话把计划 v2 + 半成品 `plan-question.ts` 提交 `da18b529 docs(harness): Phase 2 plan for the plan_mode_question card, with its first module`（提交信息已注明锚点因 v0.21.0 合并漂移）；其后合并上游 v0.21.0（`5ba8c0af`）、发 0.21.1 / 0.21.2 | ✅ |
| 2026-12-08 | 会话恢复（用户「继续」）。主会话核验半成品对照 v2 §3.1–3.3：实现正确。**T1 收尾**：主会话写 `lib/harness/plan-question.test.mjs`（24 条）；单文件测试 24/24、eslint 0、tsc 0 → **`d0ad9139`**。派 Explore 重定位锚点再撞 **429（速率限制，code 1302）**→ 主会话自己做 | ✅ |
| 2026-12-08 | **v3**：全部锚点在 HEAD `b690f5e0` 重定位（§2.2 / §2.3 / §3.6 / §3.7 / §3.9）。两个改变结论的新事实：① 上游把 Wrapper / ExtensionUiHost 拆开，`activeToolEvents` 与 `createExtensionUiContext()` 分属两个上游文件 → 触点改为 Host 5 行 + Wrapper 1 行（经 `ExtensionUiHostOptions.runningToolEvents()` 回调，照 `toolNameOfCall` 模式）+ types 2 行；② i18n key 强类型化后未合并的 key 直接 tsc 失败（探针坐实）→ 合并从 T4 提前到 T3；locale 包四语。pi 1.8.0 的 start-before-execute 复核不变 | ✅ |
| 2026-12-08 | **W2 T2 `bb3f2fe2`**（8 行触点逐字照 §3.7，`fork:` 标记 2/5/1；集成测试 9 条，直接 `new ExtensionUiHost` + 回调桩）∥ **T3 `8d68dc73`**（i18n JSON 四 key → 合并四语各 +4 → `PlanQuestionCard.tsx` 219 行 → SSR 9 条）。主会话亲跑：42/42 + 上游回归 12/12 + tsc 0 + lint 0 | ✅ |
| 2026-12-08 | **W3 T4 `78aba6cc`**（`ChatWindow.tsx` 6 行触点 numstat 6/4；触点 3 注释改 `/* */` 放花括号内——`//` 在 JSX children 区会被 lint 判为文本；touchpoints Phase 2b 小表 / AGENTS.md +2−1 / harness.md +19）。主会话亲跑 54/54 + tsc 0 + lint 0 | ✅ |
| 2026-12-08 | **reviewer 独立审 T2+T3**（结论均「可合入」，**无阻断**）。建议 S1 T2 测试 ⑧ 名为 Stop 实测的是 `cancelExtensionUi`（destroy 路径 → resolve undefined），真实 Stop 走 `stopExtensionUi` → reject；S2 ⑦ 只读 Map 未经 SSE 重放；S3 T3 测试 ③「本地化」只在 en（SSR 恒 en）；S4 prompt 不 trim；S5 T3 样本与解析器同源。可选 N1 注释过时；N2 `parsePlanQuestionSelect` 对非字符串会 throw（违背「nothing here throws」）；N3 守卫不交叉校验 `options` / `otherIndex` 长度；N4 `data-plan-question` 规格外 | ✅ |
| 2026-12-08 | **收尾修正（主会话）**：S1 ⑧ 改名 shutdown + 新增 ⑩ Stop → `assert.rejects` + closed；S3 ③ 改名 + 新增 ⑩ 直调 `translateMessage` 断言 zh-CN / zh-TW / ko；S5 新增 ⑪ 手写 `planQuestion` 字面量样本；N1 注释改措辞；N2 `typeof` 守卫（新增 ㉕）；N3 `options.length ≤ request.options.length` + `otherIndex` 整数且在范围内（新增 ㉖）。三口径：26 + 10 + 11 + 上游 12 + 9 = **68/68**、tsc 0、lint 0 | ✅ |
| — | T5：`npm test` 基线比对 + dev server 手测 8 条 | ⏳ |

**v3 未完成项**：① `npm test` 基线数字未重跑（T5 先在干净 HEAD 记录）；② 手测全部待 T5；③ 请求间闪烁是否消除留 v1.1；④ S2（SSE 重放）靠 T5 §5-6 刷新页面手测覆盖；⑤ S4（prompt trim）留 T5 手测后定。
