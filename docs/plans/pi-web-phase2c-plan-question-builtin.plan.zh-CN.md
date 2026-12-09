# pi-web fork — Phase 2c 计划：内置 `plan-question` 扩展接管 `plan_mode_question`（ADR 0008 web card）

> 仓库 `/Volumes/Data Vault/PiSpace/projects/pi-web`，分支 `personal/main`，HEAD `4f0760a1`（v0.21.2 + Phase 2b 的 6 个提交未 push）。前案 `pi-web-phase2-plan-question-card.plan.zh-CN.md`（v1–v3）：在 `select` / `editor` 请求上打标——**T5 手测证明前提失效**：上游 v0.21.0 `8856ba23` 把扩展绑定改成 `ctx.mode === "tui"`（`lib/agent-session-wrapper.ts:311` `EXTENSION_MODE = "tui"`，ADR 0008 第 10 点），pi-tui-kit 因此走 `runTuiQuestionnaire` → `ctx.ui.custom(factory)`，pi-web 用 `ExtensionCustomPanel`（headless 渲染 + 转发按键）显示问卷，根本不经过 `select` / `editor`。
> 状态：**v4 = 本文件（2026-12-08）**。用户拍板：「不依赖 `@narumitw/pi-tui-kit`，做成 pi-web 内部功能」。样板：仓库自带的 `examples/pi-ask-user`（ADR 0008 的「问用户」参考实现）。

## 1. 目标与边界

**目标**：pi-web 自带一个内置扩展 `plan-question`，在 pi-web 会话里**接管** `plan_mode_question` 工具的执行——同一份参数 schema、同一形状的 `details` 结果，但 UI 是 pi-web 自己的 ADR 0008 web card（真正的选项卡片），不再经过 pi-tui-kit 的 TUI 组件。

**做法（一句话）**：pi 的扩展重名规则是 first registration wins（`runner.js:418` `getAllRegisteredTools`、`resource-loader.js` `toolOwners` 冲突报错），pi-web 已有 `extensionsOverride` 链 + 4 个 `prefer*` 先例（todo / bash / powershell / subagent）→ 新增 `preferPiWebPlanQuestionExtension`：对 pi-plan-mode 的 `Extension.tools`（公开 Map，`extensions/types.d.ts:1795`）`.delete("plan_mode_question")`，再由 pi-web 自己的扩展注册同名工具。**该扩展必须是 named inline（`{ name: "plan-question", factory }`，`rpc-manager.ts` `extensionFactories`），不能是 `builtin()`**：pi 的 `omitReplacedExtensions`（`resource-loader.js:86-115`）在 `extensionsOverride` **之前**把 `replaceable: true` 的扩展（`builtin()` 的产物）整个 omit——当它与某个非 replaceable 扩展（npm 包）重名——所以 builtin 从未到达 prefer（T1' 的 `builtin("plan-question")` 因此在 reviewer 审核时被撤回）。工具 execute 照 `pi-ask-user`：`ctx.ui.custom` factory 第一个 await 前 `pi.events.emit("pi-web/v1/claim-ui", { toolCallId })`，加载时 `emit("pi-web/v1/tool-card", { tool: "plan_mode_question", entry })` 挂 fork 自己的 card 模块。

**明确不做**：
- 不改 `@narumitw/pi-plan-mode` / `@narumitw/pi-tui-kit`；不碰 `plan_mode_complete`（它不需要 UI）；不碰 pi-plan-mode 的 plan 档契约、状态 entry、`/plan*` 命令。
- 不改 pi 的 `ctx.mode` 绑定（上游为 web cards 改成 `tui`，别的扩展依赖它）。
- 不做 Phase 2b v1–v3 的 select/editor 打标——**相关触点 revert**（§4 T3'）。
- 不改 `package.json` version。

**只影响 pi-web 会话**：扩展经 `rpc-manager.ts` 正常会话的 `extensionFactories` 注入（subagent / chatOnly / sideChat 会话是别的 factory 列表，没有它），与 execution-mode gate 同一注入方式；终端 pi 宿主里 pi-plan-mode 原样工作。**既有 bug（另开一单）**：同一 `omitReplacedExtensions` 让 `preferPiWebTodoExtension` 在 pi 1.8.0 下失效——本机装了 rpiv-todo 时 `builtin:todo` 被 omit。

## 2. 现状结论（HEAD `4f0760a1`；本轮逐条核实）

### 2.1 pi-plan-mode 0.59.2（本机）对 `plan_mode_question` 的引用——删工具注册后是否仍正常
- `index.ts:1115` 注册工具；`:1149` 注册 `plan_mode_complete`。
- `index.ts:923-926` `REQUIRED_PLAN_MODE_TOOL_NAMES = [plan_mode_question, plan_mode_complete]`，`planModeHelperToolsAvailable(toolNames)` 只按 **active toolName** 检查——pi-web 的同名工具在 plan 档是 active（`executionModeToolNames("plan")` 已 pin）→ 通过。
- `index.ts:1465` `requiredHelper = event.toolName === PLAN_MODE_QUESTION_TOOL_NAME`——`tool_execution_end` 按 **toolName** 过滤 → pi-web 的工具同名 → 事件照常触发。
- `index.ts:2278` / `interactive-ui:610` `getAllTools().filter(tool => tool.name !== PLAN_MODE_QUESTION_TOOL_NAME)`——工具选择列表里排除它 → 同名仍被排除。
- **结论：pi-plan-mode 的其余逻辑只认 toolName，删它的工具注册、换 pi-web 的同名工具，不影响。** `details` 形状必须保持：answered `{ cancelled: false, questions, answers: [{ questionId, answer, wasCustom, optionIndex? }] }`；cancelled `{ cancelled: true, reason, questions }`；未开启 `{ cancelled: true, reason: "plan_mode_inactive", questions }`（前案 §2.1 已逐字核实；T1' 的单测钉死）。
- **参数校验**：`normalizePlanModeQuestionParams`——1–3 题、每题 `id` / `header`（非空）/ `question`（非空）/ `options` 2–4 个且**每个必须有 description**（0.64.0；0.59.2 同）→ pi-web 版用同一 schema（TypeBox），校验失败返回同样的错误文本（T1' 先 `npm pack` 0.59.2 对照 `dist/index.ts:1100-1160`）。

### 2.2 pi-web 侧
- `lib/rpc-manager.ts:915-921` 正常会话的 `resourceLoaderOptions.extensionFactories: [llamaCppExtension, ...(builtins?.extensions ?? []), createReadOnlyMcpPolicyExtension(), createExecutionModeGateExtension(), …]`——**named inline 的注入点**：pi 对 `extensionFactories` 里 `{ factory, name }` 形式的条目（`InlineExtension`，`extensions/types.d.ts:1577`）给 path `<inline:<name>>`、`replaceable = isNamed && input.replaceable === true`（默认 false，`resource-loader.js:895-903`）；先例 `lib/exact-system-prompt.ts:19-30` `createExactSystemPromptExtension()` 返回 `{ name, hidden: true, factory }`。**不能用 `builtin()`**（`lib/builtin-extensions.ts:388` 返回 `replaceable: true`）：见 §1 的 `omitReplacedExtensions`。
- `lib/rpc-manager.ts:936-942` `extensionsOverride: (base) => preferPiWebTodoExtension(preferUserPowerShellExtension(preferUserBashExtension(preferPiWebSubagentExtension(…))))`——**链上再包一层 `preferPiWebPlanQuestionExtension`**（放在最外层：先让 pi-plan-mode 的工具注册消失，再由 inline factory 注册）。`lib/todo-extension.ts:1-40` `preferPiWebTodoExtension` 是照抄模式（按 `sourceInfo.source` / 路径段识别目标包，过滤 `base.extensions` / `base.errors`）；`preferUserToolExtension`（bash / powershell）展示「冲突 error 形如 `Tool "x" conflicts with <path>`，过滤掉它」——**本方案不删 pi-plan-mode 整个扩展，只 `tools.delete("plan_mode_question")`**（它的 `plan_mode_complete`、命令、事件监听都要留）。
- **web card 的 root**（`lib/web-plugins.ts:139-150` `webCardRoot`）：package 扩展取 `baseDir`；文件/目录扩展取其目录；**`builtin:<name>` / `<inline>` 是 synthetic → `null` → 无 card**（`:185-191` `resolveWebCardModule` 对 `null` root 直接返回 null）。→ **待拍板 §7-1**：(d') 给 `webCardRoot` 加一条 `builtin:plan-question` → 固定目录（上游文件 `lib/web-plugins.ts` 触点 ≤ 4 行，ADR 0008 amend 一句）；(c) 把扩展做成仓库内的真 pi package 目录（`packages/plan-question/`），pi-web 以文件路径加载它，`package.json` `files` 加一行——零 `web-plugins.ts` 触点但要定位包根。**推荐 (d')**，前提是 card 目录在运行时可定位（`bin/pi-web.js:76` `pkgDir = join(__dirname, "..")` 只在 launcher 知道；server 侧要核实 `process.cwd()` 在 `next start` 下是否 = 包根，或 Next 有无公开的包根定位）。
- ADR 0008 card 模块契约（`examples/pi-ask-user/web/ask-user.ts:1-22`）：`export default function card(initial: { el, tool: { toolCallId, args, status, result }, waiting, done(value), cancel() })`；自包含无 import、可擦除 TS、旧 Safari 16.2 语法；`card.done(answers)` 把答案送回扩展 `ctx.ui.custom` 的 `done`。
- 扩展侧契约（`examples/pi-ask-user/extension.ts:64-86`）：`ctx.ui.custom<Answer[]>(factory)`，factory 内**第一个 await 前** `pi.events.emit("pi-web/v1/claim-ui", { toolCallId })`，返回 TUI 组件（fallback）；`pi.events.emit("pi-web/v1/tool-card", { tool, entry })` 在扩展加载时发。TUI fallback 组件 `examples/pi-ask-user/questionnaire.ts`（230 行）只依赖 `@earendil-works/pi-tui` + `./answers`，**不依赖 pi-tui-kit**，可复制进 fork 适配。
- plan 档活跃检查：`lib/harness/plan-state.ts:75` `derivePlanState(entries)`（读 `plan-mode-state` entry，`planning` / `ready` = enabled）——扩展里 `ctx.sessionManager.getBranch()` 取 entries（先例 `lib/harness/execution-mode-extension.ts:68`）。

### 2.3 Phase 2b 的产物（本 HEAD）
- `lib/harness/plan-question.ts`（解析器 + tracker + 守卫）、`lib/extension-ui-host-plan-question.test.mjs`、`components/PlanQuestionCard.tsx` + `.test.mjs`、`lib/harness/i18n-plan-question.json` + 四语 locale；触点：`lib/types.ts` 2 行、`lib/extension-ui-host.ts` 5 行、`lib/agent-session-wrapper.ts` 1 行、`components/ChatWindow.tsx` 6 行（均带 `// fork: plan-question-card`）。
- **处置**：触点全部 revert（`git revert -n bb3f2fe2 78aba6cc 4f0760a1` 后只留不该回滚的部分，或手工摘除——以 `rg "fork: plan-question-card"` 归零为准）；`PlanQuestionCard.tsx` 的样式与 i18n 文案**迁入 card 模块**（card 在 sandboxed frame 里，不能用 `useI18n`，文案自带）；`plan-question.ts` 的解析器 / tracker / 守卫不再需要，类型 `PlanQuestionSelect` 等可并入扩展；四语 locale 的四个 key 若 card 不再用则一并撤回（`merge-harness-i18n.mjs --check` 会报缺 key——确认无引用后删）。

## 3. 架构设计

```
模型调 plan_mode_question（pi-plan-mode 的契约照旧要求它）
  → pi 工具表里这个名字是 pi-web 内置扩展注册的（preferPiWebPlanQuestionExtension 已删 pi-plan-mode 的注册）
  → lib/harness/plan-question-extension.ts execute：
      校验 schema（同 pi-plan-mode）→ 读 plan-mode-state entry：!enabled → 返回 { cancelled:true, reason:"plan_mode_inactive", questions }
      → ctx.ui.custom<Answers>(factory)；factory 第一个 await 前 emit("pi-web/v1/claim-ui",{toolCallId})；返回 TUI fallback 组件（pi-ask-user 的 Questionnaire 适配版）
  → pi-web：ExtensionUiHost 收到 custom 请求，claim-ui 命中 → webCard = 解析到的 card 模块（webCardRoot 对 builtin:plan-question 的映射）
  → 浏览器：PluginToolCard 在沙箱 frame 里加载 card 模块，读 tool.args.questions（结构化！），画卡片
  → 用户作答 → card.done(answers) → 扩展拿到 answers → 返回 { cancelled:false, questions, answers }（同 pi-plan-mode 形状）
  → pi-plan-mode 的 tool_execution_end 监听按 toolName 命中，后续（plan-mode-state 更新等）照常
```

**决策 1：接管而非并存**——模型在 plan 档按 pi-plan-mode 的契约只会调 `plan_mode_question`；并存一个 `ask_user` 要改契约，不可靠。
**决策 2：只删 `plan_mode_question` 的注册**——pi-plan-mode 其余功能全留；`prefer*` 函数里对 `base.extensions` 找到 pi-plan-mode（`sourceInfo.source` 含 `@narumitw/pi-plan-mode`），`ext.tools.delete("plan_mode_question")`，并过滤掉可能产生的冲突 error。
**决策 3：card 自带类型与文案**（ADR 0008：sandboxed frame、无 import）；T3 的样式（label/description 两行按钮、Other 按钮、editor 态 textarea + Send）照搬。
**决策 4：TUI fallback**——pi-web 以 tui mode 绑定，card 加载失败时 `ExtensionCustomPanel` 渲染 factory 返回组件的 lines；复制 pi-ask-user 的 `Questionnaire`（pi-tui 依赖，无 pi-tui-kit），答案形状对齐 pi-plan-mode 的 `answers`。

## 4. 任务分解（窄单：一模块 + 其触点；≤ 60 回合；同文件串行）

| # | 单 | 产出 | 触点 | 依赖 |
|---|---|---|---|---|
| T1' | 内置扩展 + override + 单测 | `lib/harness/plan-question-extension.ts`（注册 `plan_mode_question`：schema、活跃检查、`ctx.ui.custom`、claim-ui、tool-card 注册、details 形状）；`lib/harness/plan-question-questionnaire.ts`（TUI fallback，从 `examples/pi-ask-user/questionnaire.ts` 复制适配）；`lib/harness/plan-question-prefer.ts`（`preferPiWebPlanQuestionExtension`：删 pi-plan-mode 的工具注册 + 过滤冲突 error）；`lib/rpc-manager.ts` 4 行（import ×2、`extensionFactories` 加 `createPlanQuestionExtension()`、override 链最外层包 `preferPiWebPlanQuestionExtension`）；单测 `lib/harness/plan-question-extension.test.mjs`（≥ 8 条：schema 校验错误文本同 pi-plan-mode / 未开启 → `plan_mode_inactive` / 开启 → 调 `ctx.ui.custom` 且 claim-ui 在 factory 第一个 await 前 emit / answers → details 形状 / undefined（取消）→ cancelled / prefer 函数删了 pi-plan-mode 的注册且 `plan_mode_complete` 仍在 / 冲突 error 被过滤 / 非 pi-plan-mode 包不受影响） | `rpc-manager.ts` 4 | — |
| T2' | card 模块 | `<card-dir>/plan-question.ts`（ADR 0008 契约；读 `tool.args.questions`；`card.done(answers)`；样式照 T3；自带 zh-CN / en 文案——按 `navigator.language` 或固定英文？card 在 frame 里能读 `navigator.language` → 中英切换 ≤ 10 行）；`lib/web-plugins.ts` 触点（(d')：`webCardRoot` 对 `builtin:plan-question` 返回 card 目录，≤ 4 行）；若 (d') 的运行时定位不可行则改走 (c)（§7-1） | `lib/web-plugins.ts` ≤ 4 | — |
| T3' | revert Phase 2b + 登记 | 摘除 `lib/types.ts` / `lib/extension-ui-host.ts` / `lib/agent-session-wrapper.ts` / `components/ChatWindow.tsx` 的 `fork: plan-question-card` 触点；删 `lib/extension-ui-host-plan-question.test.mjs`、`components/PlanQuestionCard.tsx` + test；`lib/harness/plan-question.ts` 按需瘦身或删；i18n 四 key 视 card 用不用决定留/撤（撤则 `merge-harness-i18n.mjs --check` 通过）；`docs/fork-upstream-touchpoints.md` Phase 2b 小表改为「reverted」+ 加 Phase 2c 小表；`AGENTS.md` Fork-local Files、`docs/agents/harness.md` 改写；前案文件顶部加「v3 失效，见 Phase 2c」 | 文档 | T1'、T2' |
| T4' | 集成验证 | 三口径 + dev server 手测（§5） | — | T3' |

波次：W1 = {T1', T2'}（并行：T1' 改 `lib/harness/*` + `builtin-extensions.ts` + `rpc-manager.ts`；T2' 新建 card 文件 + `web-plugins.ts`，无同文件冲突）→ W2 = {T3'} → W3 = {T4'}。

**每单任务书共同条款**（照前案 §4）：单文件 `node --experimental-strip-types --test <file>` 全绿；`tsc --noEmit` exit 0；`npm run lint` 零新增；禁止 `next build`；触点逐字照抄 + `// fork: plan-question` 尾注；先落地再验证；回合耗尽前交半成品 + 状态说明。

## 5. 验证

- **三口径**：`npm test`（基线：本 HEAD 4632 用例 0 失败）/ `tsc --noEmit` / `npm run lint`。
- **dev server 手测**（`npm run dev` 30141；plan 档会话；脚本 `/tmp/plan-q-smoke.mjs` 的流程：`agent/new {mode:"plan"}` → `/plan start` → prompt 让模型问 1 题 → SSE）：
  1. SSE 里 `extension_ui_request` 是 `method: "custom"` 且带 `webCard`（entry 指向 fork card），`claim` 命中；
  2. 浏览器（playwright，`/?session=<id>`）：`PluginToolCard` 渲染出卡片——header 小标签、prompt、label/description 两行按钮、Other；无 `"1. "` 前缀、无 ANSI；
  3. 选预设 → `toolResult.details.answers[0]` = `{ questionId, answer: <label>, wasCustom: false, optionIndex }`；
  4. 选 Other → 卡片内 textarea → Send → `wasCustom: true`；空串 Send 禁用；
  5. 取消（card 的 cancel / Escape）→ `details.cancelled === true, reason: "cancelled"`；
  6. 非 plan 档调 `plan_mode_question`（模型不会，手敲不可）→ 用 `/plan exit` 后再让模型调 → `reason: "plan_mode_inactive"`；
  7. card 加载失败（临时改坏 entry）→ fallback：`ExtensionCustomPanel` 显示 TUI 组件 lines，方向键 / Enter 仍能答；
  8. `/plan` 命令菜单（pi-plan-mode 的 select）仍是旧弹窗——证明没误伤别的 UI；
  9. 终端 pi（`pi -p`）里 pi-plan-mode 原样（内置扩展不加载）——可选，用户自测。

## 6. 风险

| 风险 | 对策 |
|---|---|
| pi-plan-mode 升级改 `plan_mode_question` 的 schema / details 形状 | pi-web 版与它同形状是**契约**；升级 pi-plan-mode 时 `npm pack` 对照（同前案 §3.1 的三处 grep）；单测钉死形状 |
| `Extension.tools.delete()` 操作 pi 内部结构 | `tools` 是公开字段（`types.d.ts:1795`，非 `#private`）；pi 1.8.0 核实；上游改字段名 → tsc 报错（`prefer` 函数用类型访问） |
| `builtin:` 扩展无 card root | §7-1 两解；选 (d') 则 `web-plugins.ts` 触点 + ADR 0008 amend；选 (c) 则 `files` + 包根定位 |
| card 在 sandboxed frame：无 i18n、无主题变量？ | pi-ask-user 的 card 已在 frame 里用 `var(--border)` 等（frame 继承 `--font-mono` 等？核实 `lib/web-card-shell.ts` 注入的变量）；文案中英按 `navigator.language` |
| 模型在 pi-web 里调 `plan_mode_question` 时 pi-plan-mode 的 `isCurrent` / `signal` 语义 | pi-web 版用 `ctx.signal` + `toolCallId`；取消 / Stop 走 pi-web `cancelExtensionUi` → `done(undefined)` → cancelled |
| 双实现漂移（TUI 宿主用 pi-plan-mode 的，pi-web 用自己的） | 只在 UI 层漂移；details 同形状；`docs/agents/harness.md` 写明 |

## 7. 已拍板（2026-12-08，主会话按核实结果定；用户有异议再改）

1. **card root = (d')，已泛化**：`lib/web-plugins.ts` `webCardRoot` 对 pi-web 自己的无目录路径——`builtin:<name>` **和** named `<inline:<name>>`（本扩展的形态）——返回 `join(process.cwd(), "public", "web-cards", name)`；空名 / 纯数字（匿名 `<inline:N>`）/ 含 `.` 或路径段的仍 `null`。**`process.cwd()` = 包根已坐实**：`bin/pi-web.js:131` `spawn(…, { cwd: pkgDir })`，dev 下 `npm run dev` 也是仓库根；card 由 `lib/web-plugins.ts` `realpathSync` + `readFileSync` 读出 serve。上游触点 ~10 行，ADR 0008 加 point 11 amend。
2. **card 位置**：`public/web-cards/plan-question/card.ts`（`package.json` `files` 已含 `public`，不改 files）。
3. **i18n 四 key 撤回**（card 在 sandboxed frame 里不能用 `useI18n`，文案自带；T3' 删 JSON + 四语 locale 各 −4 行，`merge-harness-i18n.mjs --check` 通过）。card 文案按 `navigator.language` 中英切换（zh* → 中文，其余英文）。
4. **扩展 ↔ card 的接口**（两个任务书共用）：`card.done(value)` 的 `value = PlanQuestionCardAnswer[] | undefined`，`PlanQuestionCardAnswer = { questionId: string; optionIndex?: number; text?: string }`（预设选项用 `optionIndex`，Other 用 `text`；`undefined` = 取消）。扩展映射成 pi-plan-mode 的 `answers`：`optionIndex` → `{ questionId, answer: options[i].label, wasCustom: false, optionIndex: i + 1 }`；`text` → `{ questionId, answer: text, wasCustom: true }`。
5. TUI fallback 完整复制 pi-ask-user 的 `questionnaire.ts` + `answers.ts`（230 + 71 行，仅依赖 pi-tui）并适配上述答案形状——card 加载失败时用户仍能作答。

## 8. 进度

| 日期 | 项 | 状态 |
|---|---|---|
| 2026-12-08 | Phase 2b T5 手测发现前提失效（上游 tui mode）；用户拍板 Phase 2c 方向；探针核实：pi first-registration-wins、`Extension.tools` 公开 Map、pi-plan-mode 其余逻辑只认 toolName、`webCardRoot` 对 builtin 返回 null、pi-ask-user 的扩展/card/TUI fallback 三件套不依赖 pi-tui-kit | ✅ |
| 2026-12-08 | v4 落盘；§7 五条按核实结果拍板（`process.cwd()` = 包根坐实 → (d')；card 落 `public/web-cards/plan-question/card.ts`；i18n 四 key 撤回；扩展 ↔ card 接口 `PlanQuestionCardAnswer[]`；TUI fallback 完整复制） | ✅ |
| 2026-12-08 | **W1 T1' `360bcb12`**（engineer 烧完 90 回合交半成品，主会话写 16 条测试 + 修 `planModeEnabled`）∥ **T2' `ab7e826c`**（472 行 card + 8 测试 + `webCardRoot` 触点）。**W2 T3' `79b4b76f`**（Phase 2b 四上游文件 revert 到基线 `b690f5e0`、删 6 文件、撤 i18n 四 key、登记） | ✅ |
| 2026-12-08 | **reviewer 审 T1'+T2'：B1 阻断**——pi `omitReplacedExtensions` 在 `extensionsOverride` 之前把 `replaceable` 的 `builtin:plan-question` 整个 omit（与 npm 包重名），prefer 门控恒 false，接管不生效；内存复现两种顺序。**B2 既有 bug**：同一缺陷让 `preferPiWebTodoExtension` 失效（另开一单）。建议 S1–S7 | ✅ |
| 2026-12-08 | **T1''（主会话）**：改走 named inline `{ name: "plan-question", factory }`（`rpc-manager.ts` `extensionFactories`，`replaceable` 默认 false）；prefer 门控改 `<inline:plan-question>`；`webCardRoot` 泛化到 `<inline:<name>>` + 空名 / 数字 / 路径段守卫（S6）+ 尾注补齐（S2）；`planModeEnabled` 找到最新 entry 即停（S4）；`builtin-extensions.ts` / `.test.mjs` 撤回；card `questionsOf` 过滤非对象项 + `headerOf` / `textOf` 可选链（reviewer E⑤）+ 缺 `args.questions` 用例（S7）；ADR 0008 amend（S1）、`web-plugins.md:8`、touchpoints / AGENTS.md / harness.md 改为 inline | ✅ |
| 2026-12-08 | **T4'（主会话）**：`npm test` 全量 **4616 / 4614 pass / 0 fail / 2 skipped**（首跑 1 个 flaky，连跑两次干净）；tsc 0；lint 0。**dev server 手测（真实 glm-5.4 plan 档会话 + SSE + playwright）**：① `/plan start` → 模型调 `plan_mode_question` → `extension_ui_request` 为 `method: "custom"`，`lines` 是 **fork 自己的 TUI fallback** 渲染（`› ( ) 1. SQLite`，不再是 pi-tui-kit 的 `→`）→ 接管生效；`webCard: { toolCallId }` → claim 命中；② `GET /api/web-plugins?session=` → `{"cards":["plan_mode_question"]}`，`&tool=` → 200、21 KB 模块 → `webCardRoot` 对 `<inline:plan-question>` 解析成功；③ **playwright 打开页面：卡片在沙箱 iframe 里渲染**——`Storage` 小标签 + prompt + `SQLite / zero-config, a single file` 两行按钮 + `Postgres / …` + `Other…` + `1–9 pick · Esc cancel` + `Cancel`，3 个选项按钮（截图 `/tmp/plan-q-1-question.png`）；④ **点预设** → 卡片消失 → `details.answers[0] = { id, header, question, answer: "SQLite", wasCustom: false, optionIndex: 1 }` → 模型接着 `plan_mode_complete`，plan 里写「Use **SQLite** (your answer)」→ 答案回到模型；⑤ **Other** → textarea，Send 在空 / 空白 draft 时 `disabled` → 输入 → Send → `answer` 为输入文本（`wasCustom: true` 由单测 ⑤ 钉）；⑥ **Cancel** → `cancelled: true, reason: "cancelled"`。§5 的 ⑥（`plan_mode_inactive`）/ ⑦（fallback 面板）/ ⑧（`/plan` 菜单）未单独跑：⑥ 由单测 ② 覆盖，⑦ 是 card 加载失败时的降级路径，⑧ 由「prefer 只删一个工具名」保证 | ✅ |
