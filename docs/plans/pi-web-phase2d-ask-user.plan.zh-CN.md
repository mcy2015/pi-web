# pi-web fork — Phase 2d 计划：通用 `ask_user` 工具（任何模式可用）+ 卡片 1:1 对齐 ZCode 的 elicitation

> 仓库 `/Volumes/Data Vault/PiSpace/projects/pi-web`，分支 `personal/main`，HEAD `9710e7c2`（Phase 2c 的 12 个提交未 push）。前案：`pi-web-phase2c-plan-question-builtin.plan.zh-CN.md`（内置 `plan-question` 扩展接管 `plan_mode_question`，ADR 0008 web card）。
> 用户拍板（2026-12-09）：① **非 plan 模式也要可用**——同一内置扩展再注册通用工具 `ask_user`；② `ask_user` 的 schema **照 `examples/pi-ask-user`**（1–4 题、2–4 选项、description 必填、`multiSelect`；不做 preview）；③ 卡片样式 1:1 对齐 ZCode 4.2.0 的 `ElicitationDialog`（§2）。外壳 / 位置（去工具卡标题栏、浮在 chat 底部）与侧栏「等待确认」badge **不在本阶段**（动 pi-web 上游 `PluginToolCard` / 侧栏，另议）。

## 1. 目标与边界

**目标**：
1. `lib/harness/plan-question-extension.ts` 再注册 **`ask_user`**：任何执行模式可用（无 plan 检查），schema / description / promptGuidelines / 校验 / `details` / content 文本**逐字照 `examples/pi-ask-user/extension.ts` + `answers.ts`**（去掉 `preview`）；模型在非 plan 档用它问结构化问题。
2. 两个工具共用一张 card（`public/web-cards/plan-question/card.ts`）和一个 TUI fallback（`lib/harness/plan-question-questionnaire.ts`）；card 与 fallback 的输出统一为 **pi-ask-user 的 `Answer[] | undefined`**（`Answer = { selected: string[], other?: string }`，按题位置、长度 = 题数、每题至少一项、单选至多一项；`undefined` = 取消 / 拒绝）。`plan_mode_question` 侧把 `Answer[]` 映射成 pi-plan-mode 的 `answerFor`（`selected[0]` → `wasCustom:false` + `optionIndex` = 该 label 在 options 里的位置 + 1；`other` → `wasCustom:true`）。
3. card 重写：以 `examples/pi-ask-user/web/ask-user.ts`（409 行，已含 tab / 单选 / 多选 / Other / done 摘要）为底，样式对齐 §2 的 ZCode 结构。

**明确不做**：preview 选项；ZCode 的倒计时自动继续（pi-plan-mode 的 `signal` 取消路径已覆盖）；外壳 / 位置 / 侧栏 badge；不改 `package.json` version。

**行为约束**：card 的「提交」只在**所有题都答**时可用（pi-ask-user 的 `complete()` 与 pi-plan-mode 的 `mapQuestionnaireResult` 都要求每题有答案）；「继续」只是翻页。`ask_user` 与 `plan_mode_question` 在 plan 档并存时，pi-plan-mode 的契约仍要求模型用后者。

## 2. ZCode 4.2.0 `ElicitationDialog` 的样式结构（从 `app.asar` 解出，Tailwind 原文 → pi-web 变量）

来源：`/Applications/ZCode.app` 4.2.0，`out/renderer/assets/styles-Cwfo78n0.js`（`data-elicitation-dialog-card`），i18n `chat.elicitation.*`。ZCode 是 Apache-2.0 开源，参考其结构与令牌合规。

| 元素 | ZCode（Tailwind） | card.ts 映射（沙箱 frame 内联样式，变量来自 `lib/web-card-shell.ts` 注入） |
|---|---|---|
| 容器 | `flex w-full max-h-[min(72dvh,42rem)] flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-xs`；内 `p-3 gap-3` | `border-radius: 16px; border: 1px solid var(--border); background: var(--bg-panel); box-shadow: 0 1px 2px rgb(0 0 0 / .05); max-height: min(72dvh, 42rem); padding: 12px; gap: 12px; display: flex; flex-direction: column` |
| 标题行 | `flex items-start justify-between gap-3`；左 `Badge variant=outline`（`border-border bg-input/20 text-foreground max-w-40 truncate`）+ 问题 `leading-6 text-foreground whitespace-pre-wrap` | pill：`border: 1px solid var(--border); background: color-mix(in srgb, var(--bg) 20%, transparent)`（旧 Safari 退化为 `var(--bg-hover)`）；问题 `line-height: 24px; color: var(--text); white-space: pre-wrap` |
| 分页器 | 右 `‹`（icon-xs ghost）`1 / 3`（`min-w-10 text-center tabular-nums text-foreground-subtlest`）`›`；首 / 末题箭头 `disabled` | 两个无边框小按钮 + `min-width: 40px; text-align: center; font-variant-numeric: tabular-nums; color: var(--text-dim)`；单题时整组不渲染 |
| 选项行 | `flex w-full cursor-text items-center gap-3 rounded-xl px-3 py-2 transition-colors`；选中 `bg-selected`、焦点 `bg-hover`、否则 `hover:bg-hover`；序号 `w-5 font-medium`（选中 `text-foreground` 否则 `text-foreground-subtlest`）；label `font-medium text-foreground`；description **同行** `ml-2 text-foreground-subtle`；多选时序号位显示 checkbox（`size-4 rounded-sm border`，选中 `bg-brand border-brand text-foreground-inverse`） | 无边框行：`display: flex; gap: 12px; border-radius: 12px; padding: 8px 12px; transition: background .15s`；序号 `width: 20px; font-weight: 500`（选中 `var(--text)` 否则 `var(--text-dim)`）；label `font-weight: 500; color: var(--text)`；description `margin-left: 8px; color: var(--text-muted)`；多选 checkbox `16px` 方框，选中 `background: var(--accent); border-color: var(--accent); color: var(--accent-contrast)` |
| 自定义输入 | **列表第 N+1 行**，同选项行结构；`Textarea rows=1 wrap=soft max-h-[5lh]` 无边框透明 `text-ui-base font-medium`；有内容时整行 `bg-selected`；placeholder「输入你的回答...」 | 末行：序号 + 自适应高度 `<textarea rows=1>`（`max-height: 5lh` ≈ 5 × 行高，`border: none; background: transparent; resize: none; padding: 0`），有内容时行 `background: var(--bg-selected)` |
| 列表 | `role=listbox`（多选 `group`）`space-y-1` | `role="listbox"` / `"group"`；`display: grid; gap: 4px` |
| footer | `flex items-center justify-between gap-2 px-1`；左 `ⓘ` + 「使用 Tab / 上下键选择，回车或空格选中」（`text-foreground-subtle`）；右 `忽略`（Button lg outline）+ `继续` / `提交`（Button lg `bg-brand text-foreground-inverse hover:bg-brand/80`；最后一题才叫「提交」） | 左提示 `color: var(--text-muted)`；右两个按钮 `height: 32px; border-radius: 8px; padding: 0 12px`：`忽略`（`border: 1px solid var(--border); background: transparent; color: var(--text)`）、主按钮（`background: var(--accent); color: var(--accent-contrast)`，未全答时 `disabled` + `opacity: .5`） |
| 键盘 | 焦点不在输入框时：`↑↓` / `Tab` / `Shift+Tab` 移焦点，`Enter` 提交（或空格切换多选），`Esc` 上一题（非首题）或忽略 | 同；输入框内 `Enter`（无 Shift）= 确认该题并翻页，`Esc` = 退出输入框 |
| 文案 | `chat.elicitation.*`（zh / en） | card 自带（`navigator.language`）：`自定义回答` / `输入你的回答...` / `使用 Tab / 上下键选择，回车或空格选中` / `忽略` / `继续` / `提交` / `上一题` / `下一题`；en：`Custom answer` / `Enter your answer...` / `Use Tab / ↑↓ to choose, Enter or Space to confirm` / `Dismiss` / `Continue` / `Submit` / `Previous` / `Next` |
| 字号 | `--ui-font-size` 14px | `14px` |

## 3. 现状结论（HEAD `9710e7c2`）

- `lib/harness/plan-question-extension.ts`：注册 `plan_mode_question`；`mapCardAnswers(questions, value: PlanQuestionCardAnswer[] | undefined)`（`{questionId, optionIndex?, text?}`）；`ctx.ui.custom` factory 返回 `PlanQuestionQuestionnaire`；一个 `tool-card` 注册。测试 `plan-question-extension.test.mjs` 17 条（①–⑭）。
- `lib/harness/plan-question-questionnaire.ts`：从 pi-ask-user 的 `questionnaire.ts` 复制时**去掉了 multiSelect / preview**，答案形状 `PlanQuestionCardAnswer[]`。
- `public/web-cards/plan-question/card.ts`：472 行，当前样式（带边框按钮块、独立 Other 按钮、一题一屏自动跳）；输出 `PlanQuestionCardAnswer[]`。`card.test.mjs` 13 条（自带 DOM 桩 `installDom` / `Element` / `mount`）。
- 参考：`examples/pi-ask-user/extension.ts`（`ask_user` 的 description / promptGuidelines / schema / execute / claim-ui / tool-card）、`answers.ts`（`Question` / `Answer` / `questionsProblem` / `normalizeAnswers` / `DECLINED` / `formatAnswers` / `MAX_OTHER_CHARS = 2000`）、`questionnaire.ts`（TUI，支持 multiSelect，230 行）、`web/ask-user.ts`（card，409 行，支持 multiSelect / tab / done 摘要）。
- `lib/web-card-shell.ts:7-27` 注入的变量：`--bg --bg-panel --bg-hover --bg-selected --bg-subtle --border --text --text-muted --text-dim --accent --accent-hover --accent-contrast --success --font-mono …`（以文件为准）。

## 4. 任务分解（窄单；同文件串行）

| # | 单 | 产出 | 预算 |
|---|---|---|---|
| T1 | 扩展：`ask_user` + 统一 `Answer[]` 接口 | `lib/harness/plan-question-extension.ts`：① 新增 `ask_user` 工具（名 / label / description / promptSnippet / promptGuidelines / schema 逐字照 pi-ask-user，去掉 `preview`；`execute`：`questionsProblem` → `!ctx.hasUI` → `ctx.ui.custom`（同一 fallback，claim-ui 在 factory 第一句）→ `normalizeAnswers` → `details: { questions, answers }`，文本 `formatAnswers` / `DECLINED`）；② `plan_mode_question` 的 `mapCardAnswers` 输入改 `Answer[] | undefined`（`selected[0]` → label + `optionIndex`，`other` → wasCustom）；③ 两个 `tool-card` emit（`plan_mode_question` 与 `ask_user` 同 `entry: "./card.ts"`）；④ `lib/harness/plan-question-questionnaire.ts` 改回 pi-ask-user 的原版（支持 multiSelect，输出 `Answer[] | undefined`）——直接从 `examples/pi-ask-user/questionnaire.ts` 复制、只改 import 路径与 `displayText` 清洗；⑤ 测试 `plan-question-extension.test.mjs` 改 ④⑤⑦ 的形状为 `Answer[]`，新增 `ask_user` 用例（schema 同 pi-ask-user / 无 plan 检查 / details / 文本 / 多选 / 拒绝 / 两个 tool-card） | 90 |
| T2 | card 重写 | `public/web-cards/plan-question/card.ts` 以 `examples/pi-ask-user/web/ask-user.ts` 为底重写：输出 `Answer[] | undefined`；样式按 §2 表；分页器 + 「继续 / 提交」（全答才可提交）；键盘按 §2；文案中英按 §2；`card.test.mjs` 重写（保留 DOM 桩；用例覆盖：无 import / 旧语法、单选行、同行 description、多选 checkbox、内联输入行、分页器禁用态、继续 / 提交禁用态、`done` 形状、取消、done 摘要、zh 文案、畸形 `args.questions`） | 100 |
| T3 | 文档 | `docs/agents/harness.md` 小节改为「两个工具一张卡」；`AGENTS.md` Fork-local Files；`docs/fork-upstream-touchpoints.md` Phase 2c 小表追加 Phase 2d 行（card 不在上游表；扩展无新触点——`ask_user` 注册在既有文件内）；前案文件顶部加「Phase 2d 见本文件」 | 主会话 |
| T4 | 集成验证 | 三口径 + dev server 手测：default 档让模型调 `ask_user`（单选 + 多选 + 自定义）；plan 档 `plan_mode_question` 仍对；截图对 ZCode | 主会话 |

波次：W1 = {T1, T2}（并行：T1 改 `lib/harness/*`，T2 只改 `public/web-cards/**`；接口 = `Answer[] | undefined`，两边各自的单测钉死形状）→ W2 = {T3, T4}。

**任务书共同条款**：单文件 `node --experimental-strip-types --test <file>` 全绿；`tsc --noEmit`；`npm run lint`；禁止 `next build`；不碰对方文件；先落地再验证；回合耗尽前交半成品 + 状态。

## 5. 验证

三口径（基线 `npm test` 4616 / 0 fail）+ 手测：
1. default 档会话，prompt 让模型调 `ask_user` 问 2 题（一单选一多选）→ card 渲染（ZCode 样式：pill、分页器 `1 / 2`、无边框行、末行输入框、`忽略` / `继续`）→ 答第 1 题 → `继续` → 第 2 题多选两项 → `提交` → `details.answers = [{selected:[label]}, {selected:[a, b]}]`，content = `The user answered:\n- …`；
2. 自定义：末行输入 → `other`；
3. `忽略` → `details.answers = null`，content = `DECLINED`；
4. plan 档 `plan_mode_question` 仍对（`answerFor` 形状）；
5. 截图与 ZCode 截图并排。

## 6. 风险

| 风险 | 对策 |
|---|---|
| `ask_user` 让模型在任何模式下频繁提问 | description / promptGuidelines 照 pi-ask-user（"Do not use it for facts you can find out yourself…"）；用户可在工具选择里关掉它（`ask_user` 是普通工具名，可被 `--tools` / 预设排除） |
| 两个工具并存模型选错 | plan 档契约要求 `plan_mode_question`；default 档只有 `ask_user`；`ask` 档工具集看 `executionModeToolNames` 是否要加 `ask_user`（T4 核对） |
| card 重写破坏旧 Safari | 以 pi-ask-user card 语法为基准；`color-mix` 给退化值 |
| pi-ask-user 已安装的用户会重名 | pi-ask-user 是独立 npm 包，与内置同名 → 走 `omitReplacedExtensions`？内置是 inline 非 replaceable、包是非 replaceable → first-wins（packages 先于 inline → 包赢）；T1 加一条 `prefer` 分支处理 `@agegr/pi-ask-user`（同 pi-plan-mode 的做法：删包的 `ask_user` 注册，门控按 `<inline:plan-question>`） | 

## 7. 进度

| 日期 | 项 | 状态 |
|---|---|---|
| 2026-12-09 | ZCode 4.2.0 asar 逆向（`ElicitationDialog` 结构 + 令牌）；用户拍板 ①②③ | ✅ |
| 2026-12-09 | v5 落盘 | ✅ |
| 2026-12-09 | **W1 T1 `fbd806ee`**：`ask_user`（与 pi-ask-user 机械 diff 零差异，去 preview；⑮ 运行时加载 examples 对照）+ `plan-question-answers.ts`（answers.ts 逐字副本）+ `mapCardAnswers` 改 `Answer[]` + TUI fallback 换回多选版 + prefer 加 pi-ask-user 分支 + `ask` 档加 `ask_user`；扩展 27 条 + state 10 条 | ✅ |
| 2026-12-09 | **T1b `ae281902`**（主会话）：`nextToolPin` 兼容 Phase 2d 之前的旧 ask 档 pin（4 个工具）切出时仍释放；plan 档不放宽 | ✅ |
| 2026-12-09 | **W1 T2 `9159dcfd`**：card 537 行 ZCode 布局重写（pill / 分页器 / 无边框行 / 末行输入 / Dismiss·Continue·Submit / 多选 checkbox / 键盘）+ 24 条测试。engineer 烧完 60 回合前已提交，无报告 | ✅ |
| 2026-12-09 | **T4 手测（主会话）**：`npm test` 全量 **4637 / 4635 pass / 0 fail / 2 skipped**；dev server + 真实 glm-5.4 会话 + playwright 五条路径——① default 档 `ask_user` 2 题（单选 + 多选，分页器 `‹ 1 / 2 ›`，Continue → Submit）→ `details.answers = [{selected:["Concise"]},{selected:["Tests","Docs"]}]`，content `The user answered:\n- … → Concise\n- … → Tests; Docs`；② 多选 3 选项选 2 → `selected` 按 options 顺序；③ 自定义 "  Zephyr  " → trim → `other: "Zephyr"`，`(own words) "Zephyr"`；④ Dismiss → `answers: null` + `DECLINED`；⑤ plan 档 `plan_mode_question` 回归 → `answerFor` 形状不变。截图 `/tmp/ask-ask-1-open.png`（与 ZCode 截图并排：pill / 分页器 / 无边框行 / 末行输入 / footer 一致；差异只剩 pi-web 工具卡标题栏与位置——`PluginToolCard`，另议） | ✅ |
| 2026-12-09 | T3 文档：harness.md / AGENTS.md / touchpoints（本行所在文件 §7） | ✅ |
| 2026-12-09 | **reviewer 审 T1 + T1b + T2**（T1 REQUEST CHANGES，其余 APPROVE WITH NITS）。**B1 阻断**：`ask` 档 pin 带 `ask_user` 后，`lib/session-tool-selection.ts` 的 `validateSessionToolSelection` 只认 `PRESET_FULL` 七个内置名 → 切 ask 档 / `agent/new {mode:"ask"}` 一律 **400**；现有测试都是纯函数级、T4 五条路径没切过 ask 档，所以漏网。**R1** `plan_mode_question` 按 label 匹配、卡片回传原始 args 的 label、扩展侧 trim → 带空格的 label 读成「用户取消」；**R2** 重复 label（pi-plan-mode 不查）同样读成取消；**R3** T1b 的 legacy 集合与 read-only 预设重合（知情）。T2 交付核对 8/8 ✓；nit N1–N7 | ✅ |
| 2026-12-09 | **收尾（主会话）**：B1 → `ASK_USER_TOOL_NAME` 挪到 `lib/tool-presets.ts`（无 pi 依赖的叶子），`session-tool-selection.ts` 的允许集合改为 `PINNABLE_TOOL_NAMES = PRESET_FULL + ask_user`（两处上游触点 `// fork: plan-question`，登记 touchpoints Phase 2d 小表）+ 三条测试（含「每个模式的 pin 都过校验」）；R1/R2 → `mapCardAnswers` 改为**按位置**检查（不经 `normalizeAnswers`：精确 → trim → 首个同名选项），+2 条用例；N1 头注释 / N2 `Given.id` / N3 `render()` 后 `grow()` / N4 末题 Enter 前题未答回首行 / N5 自定义行留白聚焦 / N6 选中行焦点内描边。顺带：fork 的 mode route 把 refusal 的 409（运行中切模式）映射成 500 → 改用 `httpErrorStatus`。**全量 `npm test` 4638 / 4636 pass / 0 fail**；tsc 0；lint 0 | ✅ |
| 2026-12-09 | **T4 补测（API 层，dev server）**：`agent/new {mode:"ask"}` → **200**（修前 400）；ask 档 pin 下 `ask_user` 可调（SSE 收到 custom + webCard）；空闲会话 PUT default → 200 释放、PUT ask → 200；运行中 PUT → **409**（修前 500） | ✅ |
| 2026-12-09 | **用户在 30142 实测的两条反馈**：① 「随便向我提一个问题」模型**文字提问**、不调 `ask_user`（会话文件核实：第一轮 ASSISTANT 文字 + 无工具调用，第二轮按给定句式才调）→ `ask_user` 的 description / promptGuidelines 加一句「每当用户让你提问（向我提问 / 问我几个问题 / ask me）就用本工具，不要把问题写成文字、也不要在调用前后复述」，其余仍逐字同 pi-ask-user（⑮ 放宽为「前缀相同 + 这一句」）；两次探针复测均直接调工具、无文字。② 卡片在工具卡里（标题栏 + transcript 内位置）→ 新建 `components/WebCardDock.tsx`：等待中把 `PluginToolCard` portal 到 composer 上方的 `#pi-web-web-card-dock`，transcript 工具卡只留一行「正在询问」（`harness.webCardDock.asking`，四语），答完回原位；触点 `MessageView.tsx` 2 行 + `ChatWindow.tsx` 2 行。playwright（zh-CN）截图 `/tmp/dock-1-open.png`：卡片浮底、pill、忽略 / 提交、状态行——与 ZCode 截图一致，仅剩工具卡标题行（pi-web 统一工具卡样式）。全量 `npm test` 4638 / 0 fail | ✅ |
| 2026-12-09 | 用户：「控制一下宽度，和下方的部件一致」——dock 原按 TodoPanel 的 `padding: 0 16px` + `maxWidth: var(--chat-content-max-width)` 居中，比 composer 右偏 18px：composer 的 fieldset 右侧多留 36px（`ChatInput` `paddingRight: isMobile ? 16 : 52`，给 chat minimap 对齐）。`WebCardDockTarget` 改为同一套 gutter（`padding: 0 16px 8px` + `paddingRight: isMobile ? 16 : 52`，`useIsMobile`），playwright 量得 card 与 composer 同为 `{x: 658, w: 820}` | ✅ |
