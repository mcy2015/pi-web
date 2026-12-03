# pi-web fork — Phase 2 计划：(b) 可编辑文件 + Diff 审查

> 仓库：`/Volumes/Data Vault/PiSpace/pi-web`，分支 `personal/main` @ `8f7fd968`（Phase 1 harness 层五个提交，未 push）。约定沿用 Phase 1 计划（`pi-web-ide-plan.zh-CN.md` §3 隔离纪律）：新功能只进 fork-local 文件，上游文件只留注册点并登记 `docs/fork-upstream-touchpoints.md`，**不改 `components/AppShell.tsx`、`components/TabBar.tsx`、`components/file-tab-state.ts`**（后两者经核实是上游文件）。
> 状态：**v2 定稿（2026-12-03）**——v1 经 reviewer 独立评审（阻断 4 / 建议 6 / 可选 5，全部并入，见 §8）。定稿即归档，实施期以代码 + 任务书为准。
> 对标：Codex app 的「可视化 Diff 审查 + 行内编辑」、ZCode 的文件管理器编辑。

## 1. 目标与边界

Phase 2a（本计划）交付三件事：
1. **可编辑文件**：`/files` 页的文件 tab 可切换为编辑模式（CodeMirror 6，**不进 SSR 模块图**），存盘经新的 `POST /api/files/[...path]?type=write`（原子写 + 版本冲突检测）；其它已打开的查看器靠现有 watch SSE 自动刷新。
2. **Diff 审查页** `/review?cwd=`：列出工作区改动（staged / unstaged / untracked 分组），右侧显示所选文件的 diff（复用 FileViewer 的 `DiffView`/`SplitDiffView`），支持按文件 Stage / Unstage / Discard，**仅对 unstaged-only 文件**按 hunk Discard（`git apply -R` 单 hunk，patch 由服务端同一条命令产出），「在编辑器中打开」跳 `/files` 编辑模式。
3. **写文件 API 与审查 API** 的安全边界与既有文件管理 op 同级（allow-list、绝对路径授权、realpath、`.git` 拒绝、原子写、`--literal-pathspecs`）。

不在 2a（留 2b）：diff 视图内**行内编辑**（`@codemirror/merge` 可编辑 MergeView）、右栏（AppShell）审查 tab、「让 agent 修这个 hunk」、LSP 诊断、staged 变更的 hunk 级操作、多仓聚合、编辑态持久化。

## 2. 现状结论（行号 `8f7fd968`，reviewer 复核 30 处后修正）

### 2.1 查看
- `components/FileViewer.tsx`（2360 行，**上游文件**）按媒体类型分发，文本走 `TextFileViewer`（`:1524`），react-syntax-highlighter prism-light；`interface Props` `:49-68`；state `{displayMode:"source"|"preview"|"diff", wrapLines, scrollTop, scrollLeft}`（`lib/file-viewer-state.ts:5-11`）。
- **diff 已有**：`fetchGitDiff`（`:1656`，`:1668` 打 `/api/git/diff`）→ `lib/patch.ts:25 parseUnifiedPatch` → `diffLines()`（`:373`，unified）与 `diffRows()`（`:467`，split）→ **模块级** `DiffView`/`SplitDiffView`（`:560/:684`，只依赖模块级助手与 `useI18n`；先例 `export function getFileApiUrl` `:284`）。只读；**丢掉 hunk 头**（`:467-470`、`lib/patch.ts:170`）→ hunk 级操作要每个 hunk 单独渲染一个 `<DiffView patch={hunkPatch(i)}/>` 并自带 hunk 头行。`SplitDiffView` 必填 `language/prismReady/isDark` → 接 `hooks/usePrismLanguages.ts:11`、`hooks/useTheme.ts:114`。
- `/api/git/diff` = `getGitFileDiff`（`lib/git-changes.ts:315`）→ 已跟踪文件 `git diff HEAD -- path`（`:271-280`，**staged+unstaged 合并**），untracked 用 `createAddedFilePatch` 合成（`:238`）。→ 审查页显示的 diff 与 hunk 丢弃的 patch **不是同一基准**（见 §3.3 规则）。
- 内容分块 `lib/text-preview.ts`（256 KB；前 8000 字节 NUL 判二进制）；版本 `size:mtime`（`lib/file-version.ts:14`，无 hash）；`shownVersionRef`（`:1559`）按版本跳过重载；`type=meta`（route `:568-584`）返回 `{size,mtime,language,mime,previewKind}`。
- **watch**：`type=watch`（route `:617-720`）SSE，每个订阅者一个 `fs.watch` 目录监听（`:643`，无数量上限，`changedName` 过滤后才 `statSync`），事件 `{mtime,size}`（`toISOString()`，`:664`），30 s 心跳；客户端 `useWatchRecovery`（FileViewer `:318`）重连，`TextFileViewer :1707-1756` 收到 change 即 `synchronize()`。→ 保存后所有已开查看器自动刷新；**编辑器自己的保存也会触发自己的 watch**（rename 改 ino），SSE 事件可能先于 POST 响应到达 → 保存进行中忽略 change。浏览器 HTTP/1.1 每源 6 连接是既有约束，编辑器多占一条。

### 2.2 `/files` 页与 tab
- `components/FilesPage.tsx` + `components/files-page-state.ts`（**fork-local**）：URL `?cwd=&path=`（`:68-70`，无 `?line=`/`?edit=`）；tabs 存 sessionStorage，`restoreFilesPageTabs` 是字段白名单（`files-page-state.ts:48-58`，连 `lines` 都不还原）；渲染分支 `:383-419`：只挂 **active** tab 的 `FileViewer`（`:385-386`，切 tab 即卸载）。
- `components/TabBar.tsx:10-26` `Tab{…kind?:"terminal"|"agent"|"side"|"git-graph"}` 与 `components/file-tab-state.ts:55 openFileTab`/`:131 saveFileViewerState` 是**上游文件** → 编辑态**不进 `Tab`**，用 FilesPage 本地状态（§3.1）。`openFileTab` 支持 `lines` → `initialLines` → `scrollToSourceLines`（FileViewer `:164`）。

### 2.3 写通路
- POST：`isApiRequestAllowed`（route `:174`）+ `hasJsonContentType`（`:140-143`）→ `allowLinkedDirectory`（`:110`）→ `MANAGE_TYPES` dispatch（`:182`）→ **`:184` 已调 `getUploadDirectory`**（POST 缺省 type 是 `"upload"`，`:180`）→ `upload-check`（`:190`）/ `upload`。**无 `write`**。→ `write` dispatch 插在 `:182` 之后、`:184` 之前。
- `lib/file-manage.ts` **只导出** `FileManageError`(`:12`)/`resolveManagedDirectory`(`:44`)/`createDirectory`/`moveEntry`/`deleteEntry`；`refuseGitPath`(`:24`)、`resolveManagedEntry`(`:70`) **私有**。原子写：`writeFileAtomicSync`（`lib/atomic-file.ts:10`，temp + `wx`(`:21`) + rename）；`writeSessionFileAtomicSync`（`:53`）**blind `realpathSync` 跟随符号链接**（`:55-56`）不复查根；`writeFileExactModeAtomicSync`（`:66`）按 mode 写。`isGitName` 在 `lib/file-upload.ts:26`。
- `lib/git-changes.ts` **只导出** `getGitStatus`(`:168`)/`getGitFileDiff`(`:315`)；`git()`（`:29`）、`findRepositoryRoot`（`:38`）私有；仓库里已有 7 份同形 `execFile("git")` 执行器（`git-commit.ts:20-30` 等）；`--literal-pathspecs` 先例 `lib/git-changes.ts:91`。`getGitStatus` 按 cwd 子树过滤（`:196`）；R/C 状态带 `originalPath`（`:202-204`）；冲突 `lib/git-status.ts:72`。
- 授权：`getAllowedFileRoots`（`lib/file-access.ts:23-33`）= 会话 cwd + `projectRoot` + 工作区根；`isExistingFilePathAllowed`（`:45`）；已删除文件的「最近存在祖先」写法见 `app/api/git/diff/route.ts:9-25 isDiffPathAllowed`。

### 2.4 依赖与兼容
- 仓库**无任何编辑器依赖**；`next.config.ts:47` `transpilePackages`（两个 bundler 都生效）；browserslist Safari/iOS 16.2；AGENTS.md `:197-200`：禁 client 代码写 RegExp lookbehind、一个 chunk 解析失败即白页。CM6 未安装，R0 实扫。`@codemirror/view` 在模块求值期读 `document/navigator` → **必须 `ssr:false`**（`FilesPage` 是 `"use client"` 但 Next 仍在服务端渲染 client 组件）。

## 3. 架构设计

### 3.1 编辑器（`/files` 页）
- 依赖（运行时，版本精确钉死）：`@codemirror/state @codemirror/view @codemirror/language @codemirror/commands @codemirror/search @lezer/highlight` + `@codemirror/lang-javascript -json -markdown -python -css -html -yaml`（语言包 `import()` 懒加载，按 `meta.language`/扩展名映射）。`@codemirror/merge` 留 2b。
- `components/FileEditor.tsx`（fork-local，`"use client"`）：props `{cwd, filePath, draft?: string, onDraftChange(text), version, onSaved(version), onDirtyChange(dirty)}`；FilesPage 用 `dynamic(() => import("./FileEditor"), { ssr: false })` 挂载——CM6 核心**整体**懒加载，不进 SSR 图、不进首屏 chunk。加载 = `GET ?type=download` → `TextDecoder("utf-8",{fatal:true})`（非 UTF-8 拒绝编辑）；上限 `EDIT_MAX_BYTES = 2 MB`；`meta.previewKind` 非文本或含 NUL → 只读提示。保存 = `POST ?type=write` `{content, expectedVersion}`：200 → 新版本；409 → 「文件已被外部修改」（重新加载 / 覆盖）；保存进行中忽略 watch change，响应后把 `version` 与事件 `{mtime,size}`（同为 `toISOString()`）比对，不同且缓冲区干净 → 自动重载，脏 → 顶部提示条。主题：`EditorView.theme` 读 `app/globals.css` 变量。⌘S/Ctrl+S 保存。
- FilesPage（fork-local）：编辑态 = `Record<tabId, { draft?: string; loadedVersion?: string }>` 存 FilesPage 内存（`components/files-page-state.ts` 加类型，**不持久化**——`restoreFilesPageTabs` 是白名单）；顶栏「Edit / Done」切换；编辑态渲染 `<FileEditor/>` 代替 `<FileViewer/>`；切 tab 不卸载草稿（内存 Map），关闭 tab / 离开编辑态时脏草稿 `confirm`；`?edit=1` 直接进编辑态；`?line=` 走 `openFileTab` 的 `lines`。

### 3.2 写 API（`lib/harness/file-write.ts`，fork-local，不碰 `lib/file-manage.ts`）
- `POST /api/files/[...path]?type=write` body `{content: string, expectedVersion?: string}`，dispatch 插 route `:182` 之后、`:184` 之前（≤ 8 行，`// fork: file-write`）。
- `writeFileContent({ path, content, expectedVersion, allowedRoots })`：① `resolveManagedDirectory(dirname(path), allowedRoots)`（已导出；`hasParentDirectorySegment` + `isPathWithinRoots` + stat + realpath 复检）得真实父目录；② `lstat(join(parent, basename))`：**必须是普通文件**（symlink 一律拒绝）；③ `isGitName` 任一路径段 → 403；④ `Buffer.byteLength(content) > EDIT_MAX_BYTES` → 413；⑤ `expectedVersion` 给了且 ≠ 当前 `size:mtime` → **409** `{error, currentVersion}`；⑥ `writeFileExactModeAtomicSync(target, content, stat.mode & 0o777)`（保留可执行位；temp+rename 会断硬链接/改 owner/丢 xattr，文档注明）；⑦ 200 `{success, data:{version}}`。handler 前置 `isApiRequestAllowed` + `hasJsonContentType`。

### 3.3 审查页 `/review` 与审查 API（fork-local）
- `app/review/page.tsx`（照 `app/files/page.tsx:14` 包 `I18nProvider`——`useI18n` 无 Provider 即抛，`hooks/useI18n.tsx:82`）→ `components/ReviewPage.tsx`：左栏 `GET /api/git/status` 分组 **staged**（`indexStatus` 非空格且非 `?`）/ **unstaged**（`worktreeStatus` 非空格且非 `?`；`MM` 文件两组都列，hunk 操作禁用）/ **untracked**（`??`）；右栏所选文件：
  - 显示：`GET /api/git/diff`（HEAD 基准，与 FileViewer 一致）→ `parseUnifiedPatch` → 每个文件一个 `DiffView`（unified）或 `SplitDiffView`（split，可切）。
  - hunk 操作（**仅 `indexStatus === " "` 且 `worktreeStatus ∉ {" ", "?"}`**）：hunk 列表来自 **`GET /api/harness/review?cwd&path&hunks=1`** 返回的 `{patch}`（服务端 `git diff -U3 -- path`，`encoding:"buffer"` 取、UTF-8 严格解码），前端用 `lib/review-patch.ts` 切 hunk 并逐个渲染 + hunk 头行「Discard this hunk」→ `POST /api/harness/review {action:"discardHunk", hunkIndex}`，服务端**重新取同一条 patch** 再切第 N 个 hunk（避免前端篡改 patch 文本）→ `git apply -R --recount --whitespace=nowarn`（不 `--unidiff-zero`）。
  - 文件级：`stage` = `git add --literal-pathspecs -- path`；`unstage` = `git reset -q --literal-pathspecs -- path`；`discard` = 已跟踪 `git checkout --literal-pathspecs -- path`（**worktree ← index，不是 HEAD**；staged-only 文件是 no-op → UI 只给 Unstage），untracked → `unlink`（二次确认）；二进制（无 `@@`）、R/C、冲突文件 2a 只读。
  - 「在编辑器中打开」→ `/files?cwd&path&edit=1`。
- `lib/harness/git-review.ts`（fork-local）：自有 `git()` 执行器（照 `lib/git-commit.ts:20-30` + `projectGitEnvironment()` + 超时 + `--no-pager`），自有 `findRepositoryRoot`（`rev-parse --show-toplevel`）；`reviewAction({cwd, path, action, hunkIndex, allowedRoots})`。**授权链**：① `cwd` 在允许根；② `repositoryRoot` = `rev-parse`（**`cwd` 必须在 `repositoryRoot` 之内或等于它**；cwd 是子目录时只列出 cwd 子树下的文件，与 `getGitStatus` 的过滤一致）；③ `path` 规范化后相对 `cwd`/`repositoryRoot`、无 `..`、不触碰 `.git`；④ 目标绝对路径 `isExistingFilePathAllowed`（已删除文件走最近存在祖先，照 `isDiffPathAllowed`）——这一步兜住「cwd 是子目录、仓库根不在允许根」的情况；⑤ 所有 git 命令 `--literal-pathspecs -C repositoryRoot`。
- `lib/review-patch.ts`（纯函数 + 测试）：`splitHunks(patchText): {header, hunks: string[]}`、`hunkPatch(patchText, index)`——切**原文**（`parseUnifiedPatch` 丢弃 `diff --git`/`index`/`---`/`+++`，`lib/patch.ts:78-91`），只按 `\n` 切、保留 `\r`。

### 3.4 上游触点穷举（Phase 2a）
| 文件 | 触点 | 行数 | 风险 |
|---|---|---|---|
| `package.json` / `package-lock.json` | 新依赖（精确版本） | — | 低 |
| `next.config.ts` | 仅当 CM 含 `static {`/lookbehind 时进 `transpilePackages` | 1 | 低 |
| `app/api/files/[...path]/route.ts` | `write` dispatch（`:182` 后、`:184` 前） | ≤ 8 | 低 |
| `components/FileViewer.tsx` | `export` `DiffView`/`SplitDiffView`（先例 `:284`） | 2 | 低 |
| `lib/i18n/messages/*` | `harness.editor.*` / `harness.review.*`（合并脚本） | — | 低 |
| `docs/`、`AGENTS.md` | 登记 | — | 低 |
| **不碰**：`AppShell.tsx`、`TabBar.tsx`、`file-tab-state.ts`、`FileExplorer.tsx`、`lib/file-manage.ts`、`lib/git-changes.ts`、`lib/panel-*.ts` | | | |

另：`docs/fork-upstream-touchpoints.md` 目前只登记 Phase 1；fork 在上游文件上的旧触点有 40+ 处（`git diff --stat upstream/main...HEAD`，`upstream/main` @ `ec920b1f`）——R0b 单独补登。

## 4. 任务分解（窄单：一组件/模块 + 一触点；60 回合可完成；并发 ≤ 3）
| # | 单 | 产出 |
|---|---|---|
| R0 | 依赖与兼容 | `npm install --save-exact` CM6 包；扫 dist（`static\s*\{`、`\(\?<[=!]`、`v` 标志正则、`Object.hasOwn`、`.at(`、`findLast`、`??=`）决定 `transpilePackages`；三口径全绿；提交 |
| R0b | 触点回填 | `docs/fork-upstream-touchpoints.md` 补登 Phase 1 之前的旧触点（worker，只读代码只写文档） |
| R1 | 写 API | `lib/harness/file-write.ts` + 测试（tmp 目录：正常写、409、413、symlink 拒绝、`.git` 拒绝、可执行位保留）；route dispatch 触点 |
| R2 | 客户端 fetch + hook | `lib/harness/file-write-client.ts`、`hooks/useFileEditor.ts`（加载/脏/保存/409/watch 提示的纯逻辑 + 测试） |
| R3 | 编辑器组件 | `components/FileEditor.tsx`（`ssr:false` 懒加载、CM6、语言包 `import()`、主题变量、⌘S）；`hooks/useCodeMirror.ts` |
| R4 | FilesPage 接入 | 内存编辑态、顶栏切换、脏草稿守卫、`?edit=1`/`?line=`；i18n JSON |
| R5 | hunk 工具 | `lib/review-patch.ts` + 测试（原文切分、`\r` 保留、无 hunk 文件） |
| R6 | 审查 API | `lib/harness/git-review.ts` + `app/api/harness/review/route.ts` + 测试（临时 git 仓库：stage/unstage/discard/discardHunk 各一 + 授权链每个拒绝分支） |
| R7 | 审查页 | `app/review/page.tsx`、`components/ReviewPage.tsx`（分组、diff、hunk 操作、二次确认、跳编辑器）；`FileViewer` export 触点；i18n JSON |
| R8 | 集成 | 主会话：三口径、i18n 合并、登记、dev server 冒烟（playwright：编辑保存→查看器刷新；审查页 discard hunk） |

波次：W1 = {R0} → W2 = {R1, R5, R0b}（并行）→ W3 = {R2, R6} → W4 = {R3} → W5 = {R4, R7} → W6 = R8。

## 5. 验证
- 单测：file-write（409/413/symlink/.git/可执行位/原子）、review-patch（原文切分、`\r`、重建后可被 `git apply -R`）、git-review（临时仓库集成 + 授权链）、useFileEditor 纯逻辑（保存中忽略 change、版本比对、409 分支）。
- 口径：`npm test` / `tsc --noEmit` / `npm run lint` 全绿（基线失败清单同 Phase 1）。单测导入含参数属性的 TS 模块用 `createJiti`（`lib/file-access.test.mjs:9-13`）。
- 冒烟（dev server + playwright）：① `/files?cwd&path&edit=1` 打开编辑器（确认 CM chunk 懒加载、首屏无 CM）、改一行、⌘S → 200；另开查看器 tab 自动刷新；② 外部改 mtime 后保存 → 409 对话框；③ `/review?cwd=` 分组正确、Discard hunk 后 `git diff` 少一个 hunk、Stage 后移到 staged 组；④ 非 UTF-8 / 2 MB 以上 / 二进制不进编辑态；⑤ 首屏 HTML 不含 CM6 代码（`curl` 首页 grep）。

## 6. 风险
| 风险 | 对策 |
|---|---|
| CM6 与 Safari 16.2 语法 | R0 扫 dist；必要时 `transpilePackages`；旧 Safari 真机不在 2a 范围，文档标注 |
| 写 API 绕过 allow-list / 写进 `.git` / 跟随 symlink | 复用导出的 `resolveManagedDirectory` + `lstat` 普通文件 + `isGitName`；单测覆盖 symlink |
| 编辑覆盖 agent 的并发写入 | `expectedVersion` 409 + watch 提示；`size:mtime` 同秒同尺寸的并发写无法捕获（既有版本粒度，文档标注） |
| 审查 diff 基准不一致 | hunk 操作限 unstaged-only；patch 由服务端同一命令产出；`checkout --` 语义写明 |
| 审查 API 路径逃逸 | 五步授权链（§3.3）+ `--literal-pathspecs`；测试覆盖每个拒绝分支 |
| discard 误删未跟踪文件 | 二次确认；只删仓库内、非 `.git` |
| SSR 读 `document` 白页 | `ssr:false` + CM 核心整体懒加载 |

## 7. 已拍板
1. 编辑器 **CodeMirror 6**（约 14 个运行时依赖，精确版本；Monaco 不考虑）。
2. 审查面 = **独立 `/review` 页**。
3. 2a 范围：编辑仅在 `/files` 页；hunk 操作仅 unstaged-only 文件；行内编辑留 2b。

## 8. 评审记录（2026-12-03，reviewer 独立评审 v1，结论「修改后可实施」；主会话逐条核实后并入 v2）
- **阻断 1** 复用基元多为私有（`refuseGitPath`/`resolveManagedEntry`/`git()`/`findRepositoryRoot`）→ 改为 fork-local 自实现（已导出的 `resolveManagedDirectory` + `lstat` + `isGitName`；自有 `git()` 执行器），不加 `export` 触点。
- **阻断 2** 审查页 diff（`git diff HEAD`）与 discard patch（`git diff`）基准不一致 → hunk 操作限 unstaged-only 文件；patch 由 `GET /api/harness/review?hunks=1` 服务端产出、服务端重取后再切；`checkout --` = worktree←index 写明。
- **阻断 3** 审查 API 缺绝对路径授权环 → 五步授权链 + 已删除文件走最近存在祖先 + `--literal-pathspecs`。
- **阻断 4** CM6 进 SSR 图会读 `document` → `dynamic(…, {ssr:false})`，CM 核心整体懒加载。
- **建议 5** 原子写用 `writeFileExactModeAtomicSync` + `lstat` 普通文件；编辑器自己的保存触发自己的 watch → 保存中忽略 change、按同格式比对版本。
- **建议 6** `hasJsonContentType`；dispatch 插 `:182` 后 `:184` 前（POST 缺省是 upload）；`TextDecoder(fatal)` 拒非 UTF-8。
- **建议 7** hunk 切原文、只按 `\n`、保留 `\r`、`encoding:"buffer"`、`--recount --whitespace=nowarn`、不 `--unidiff-zero`；二进制/untracked/R/C/冲突 2a 只读。
- **建议 8** 编辑态不进 `Tab`（TabBar/file-tab-state 是上游）→ FilesPage 内存态；切 tab 不卸载草稿（内存 Map）。
- **建议 9** `DiffView`/`SplitDiffView` 可导出复用（2 行触点）；每 hunk 单独渲染；`SplitDiffView` 接 `usePrismLanguages`/`useTheme`；`/review` 包 `I18nProvider`。
- **建议 10** watch 每订阅一个 `fs.watch`、HTTP/1.1 6 连接限制——记入文档。
- **可选 11–15** R0 扫描清单；旧触点回填（R0b）；jiti 导入；幽灵依赖既有；已删除文件祖先校验。
- 锚点修正 9 处（§2 已更新）。

## 9. 进度
| 日期 | 项 | 状态 |
|---|---|---|
| 2026-12-03 | v1 → reviewer → v2 定稿 | ✅ |
| 2026-12-03 | R0 CM6 依赖 `2ec23301`（dist 实扫无 static-block/lookbehind/ES2022 API，`transpilePackages` 不需要） | ✅ |
| 2026-12-03 | W2 R1 写 API + R5 hunk 工具 + R0b 旧触点回填（50 文件）`b89771b2` | ✅ |
| 2026-12-03 | W3 R2 编辑器状态机 + R6 审查 API `fabaf109` | ✅ |
| 2026-12-03 | R3 FileEditor `3b479e15`；W5 R4 FilesPage 编辑态 + R7 审查页 `3e68af6d`（`DiffView` 用文件末尾 `export { DiffView }` 导出——上游测试用 AST 抠函数源码 `new Function()` 执行，行首 `export` 会炸；FileEditor 测试改为从 i18n 片段取英文断言） | ✅ |
| 2026-12-03 | R8 冒烟（dev server :30142 + curl + playwright）：首屏 HTML 0 处 CodeMirror；`.cm-editor` 懒加载后打字 + ⌘S 落盘、「Unsaved」消失；脏缓冲下外部改动 → 409 → 冲突条 → Overwrite 写回；非 UTF-8 / >2 MB 拒绝编辑；审查页三组、3 个 hunk 按钮 → 丢一个后磁盘 hunk 数 2；API：写 200/409/413/403(symlink,.git)/415，审查 stage/unstage/discard(确认)/discardHunk/越权 403 全对 | ✅ |
| — | 三口径：tsc 零错、lint 零问题、`npm test` 4365 用例 15 失败 = 基线 | ✅ |

**Phase 2a 代码状态**：`personal/main` 十个提交（Phase 1 五个 + Phase 2 五个），**未 push、未发版**。Phase 2b 候选：diff 内行内编辑（`@codemirror/merge`）、右栏审查 tab（需动 AppShell）、「让 agent 修这个 hunk」、编辑态 `?line=` 定位、staged 变更的 hunk 操作、多仓聚合、LSP 诊断、`useWatchRecovery` 指数退避移植到编辑器。
