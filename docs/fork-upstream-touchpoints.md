# Fork touchpoints in upstream files

Every change this fork makes to a file that upstream `agegr/pi-web` also has. After merging upstream, re-check each row against the merged file. Keep each touch a registration point (≤ 10 lines; `file-index` ≤ 30) and end it with a `// fork: <module>` comment so a merge conflict shows what it belongs to. Fork-local files are not listed here; they are in [agents/harness.md](agents/harness.md).

Anchors are the lines after each change on `personal/main` (re-located after the v0.21.0 merge, 2026-12-06; upstream `2ca2638e`); the v0.22.0 and v0.22.2 merges moved them again — re-locate by the `// fork:` marker, and see [the v0.22.2 section](#touches-moved-or-added-by-the-v0222-sync) and [the v0.22.0 section](#touches-moved-or-added-by-the-v0220-sync) for what those merges changed.

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/rpc-manager.ts` | `:60` import; `:923` in the normal-session factory array, right after `createReadOnlyMcpPolicyExtension()` | `createExecutionModeGateExtension(), // fork: execution-mode` (inline, `hidden:true`; rides every non-Chat-only session of the main tree — subagents build their own factories, a side chat without a recorded mode reads as `default`) | 2 | done (T2, 2026-12-01) |
| `lib/builtin-extensions.ts` | `:23` import; `:279` `BUILTIN_EXTENSION_NAMES` + `"plan-files"`; `:527` `builtin("plan-files", createPlanFilesExtension())` | the plan-files built-in (`-builtin:plan-files` is a valid switch like the others) | 3 | done (T6, 2026-12-01) |
| `lib/builtin-extensions.test.mjs` | the `readBuiltinExtensionSwitches` literals (`:257`, `:261`, `:271-276`, `:284`, `:287`, `:314`) | `"plan-files"` added beside `todo` in every expected switches record | 8 | done (T6; the list of built-ins is what these assert) |
| `app/api/agent/new/route.ts` | `:11` import; `:50` destructure (the rest goes to `session.send`); `:54-60` validation (the fork's two refusals answer 400 as upstream's do); `:61` `pinnedToolNames`; `:73` entry append after start | take `mode`, map to `toolNames` when absent, record the entry; never sends `/plan start` | 8 | done (T1, 2026-12-01) |
| `lib/file-access.ts` | `:2` import; `:33` after the `getAdditionalAllowedRoots()` loop in `getAllowedFileRoots` | `for (const root of allWorkspaceRoots()) roots.add(root); // fork: workspace-roots` | 2 | done (T7, 2026-12-01) |
| `app/api/file-index/route.ts` | `:13-16` imports; `:145-162` listing (`mergeRootListings(` at `:151`; cache key = cwd + the project's extra roots) | `mergeRootListings(cwd, extraRoots, …)` — the project's extra roots join the `@` index under their folder name | 19 | done (T8a, 2026-12-01) |
| `hooks/useAgentSession.ts` | `:35-36` imports; `:953-963` new-session body (`mode` from the stored preference when the preset pins nothing); `:986-994` a session created as `plan` gets `/plan start` before its first prompt (`markPlanStartPending` as the fallback); `:2513-2537` `handleExecutionModeSwitched` (refreshes tools and preset after every switch; a rebuilt wrapper also reopens the stream and re-reads state as `set_tools` does — since v0.21.0 through `dropExtensionUiRequests()` / `applyExtensionDisplays()` of `useExtensionUi`); `:2759` exported | the client half of a mode switch: `closeEvents` is not reachable from components | 27 (over the 10-line budget, accepted) | done (T3, 2026-12-01; review fixes) |
| `components/ChatInput.tsx` | `:60-61` imports; `:142-143` the `executionMode` prop; `:573` destructure; `:1721-1722` the key state handed to `composerKeyAction` (`dictationSupported`, `executionMode`) and `:1730-1736` the two cases it carries out (`toggleDictation`, `cycleExecutionMode`) — the decision itself is the `lib/composer-keys.ts` row below; `:1806` the keydown callback's deps; `:3181` `<ExecutionModeSelector/>` left of the preset dropdown | the selector and the cycle | 14 (over the 10-line budget, accepted) | done (T3/T3b, 2026-12-01) |
| `components/ChatWindow.tsx` | `:52` import; `:1560` after `<TodoPanel/>` | `<PlanPanel sessionId onOpenFile refreshKey cwd/>` | 2 | done (T5, 2026-12-01) |
| `components/ChatWindow.tsx` (second point) | `:53` import; `:410` `handleExecutionModeSwitched` in the `useAgentSession` destructure; `:986-993` `useExecutionMode({...})`; `:1031` `executionMode={executionMode}` on `ChatInput` | the controller ChatInput renders | 14 | done (T3, 2026-12-01) |
| `components/ChatWindow.tsx` (third point) | `:24` import; `:1332` the `processHasSubstance` declaration; `:1347` the accumulation in the process loop; `:1371` the fold decision at the `collapsesProcessDetails()` call site | the fold stays open only when the process holds substance (`blocksHaveSubstantiveText()`) and the answer does not stand on its own (`answerStandsAlone()`), so a report before a trailing tool call is not hidden behind a one-line sign-off, while a full summary still folds the process (sessions 01a252f4 / 01a2588e) | 4 | done (2026-12-08; refined 2026-12-09) |
| `lib/plantuml.test.mjs` | the `decodeBytes`/`decode` split and the first test's body | the base64 references are pinned against their own bytes plus `decode()` and a round trip, not against Node's zlib: Node 26's deflate tree differs from plantuml-encoder's on longer inputs (51 vs 55 bytes), which made the exact-match assert fail on this host | ~30 | done (2026-12-08) |
| `lib/subagent-runtime.test.mjs` | the top of the file: `PI_CODING_AGENT_DIR` pointed at an empty temp dir, `after()` cleanup | hermetic profile resolution: a host `~/.pi/agent/agents/general-purpose.md` with `max_turns` installs the turn limiter, and the child mocks carry no `inner.agent` | 6 | done (2026-12-08) |
| `lib/subagent-package-scope.integration.test.mjs` | — (dropped 2026-12-13) | the fork's `previousHome`/`HOME` pair (2026-12-08) was superseded by upstream #2071, which isolates `HOME` and `USERPROFILE` itself and makes the fixture tree a git root; the file is upstream's again, no fork touch | 0 | superseded (2026-12-13, the v0.22.2 merge) |
| `lib/mcp-test.test.mjs` | the hang-fixture budgets in the two `HANG_FIXTURE` tests (`deadlineMs: 2_500` + its margin, entry `timeout: 2_000`); `readFixturePid()` and its three call sites | the fixture's node cold start loses a 600 ms/120 ms race under the suite's parallel load; the budgets now outlast it, every assertion's semantics unchanged. The same cold start came back as `ENOENT` on the fixture's pid file: a test whose request times out at 300 ms read the file before node had run, so the pid is now waited for (`readFixturePid`, 2026-12-10) | 6 + 20 | done (2026-12-08; pid wait 2026-12-10) |
| `components/SettingsPanel.tsx` | `:46` import; `:104` `GeneralSettings` takes `cwd`; `:606` `<WorkspaceRootsSettings cwd/>` after the built-in tools block; `:992` the call passes `cwd` | Workspace folders block (the block lives in `GeneralSettings`, which had no `cwd`) | 4 | done (T8c, 2026-12-01) |

Phase 2 (editable files and diff review, `pi-web-phase2-edit-review-plan.zh-CN.md`):

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `package.json` / `package-lock.json` | `dependencies` | CodeMirror 6 packages, pinned exactly (R0) | 13 entries | done (2026-12-03) |
| `app/api/files/[...path]/route.ts` | `:44` import; `:194` dispatch after `MANAGE_TYPES` and upstream's `write`, before `getUploadDirectory`; `:805-834` `writeFileEntry` appended at the end | `POST ?type=save` — the editor's save (the type was `write` until v0.21.0, where upstream took `write` for the file viewer's in-place edit, ADR 0009) (JSON, `FileWriteError.status` → HTTP); the handler stays in the route because `lib/` has no `next/server` precedent (25 lines, over the 10-line budget, accepted: the conflict surface is the import and dispatch lines, the rest is an append) | 25 | done (R1, 2026-12-03) |
| `components/FileViewer.tsx` | — (removed 2026-12-06) | the review page's `DiffView` export: upstream exports `DiffView` and `SplitDiffView` itself since v0.21.0, so the fork's `export { DiffView }` is gone and the file carries no fork touch | 0 | done (R7, 2026-12-03; dropped in the v0.21.0 merge) |
| `proxy.ts` | `:105` matcher + `"/review/:path*"` | the review page behind the web password, like `/files` | 1 | done (R7, 2026-12-03) |
| `lib/i18n/messages/{en,zh-CN,zh-TW,ko}.ts` | the top of each message object (`export const enMessages = {` in en.ts since v0.21.0; `messages: {` in the others) | the fork's keys ahead of upstream's: the `harness.*` ones are written by `scripts/merge-harness-i18n.mjs` from `lib/harness/i18n-*.json` (never edited by hand; a fragment without a `ko` string gives ko.ts the English text); the other 265 are the fork features' own, kept by hand | 359 keys per package | done (T3, T5, T8c; ko added 2026-12-06) |
| `AGENTS.md` | Fork scope section under the title; harness.md in Topic Notes | fork positioning, links | — | done (T0, 2026-12-01) |

Phase 2b (the Plan question card, `docs/plans/pi-web-phase2-plan-question-card.plan.zh-CN.md`; `@narumitw/pi-plan-mode`'s `plan_mode_question` shown as one card in the extension dialog shell) — **reverted (2026-12-08)**: upstream v0.21.0 binds extensions in `tui` mode, so the questionnaire never reaches `select` / `editor`; superseded by Phase 2c below. The table stays as history: none of these touches is in the tree, and the four upstream files are back at the upstream baseline (`b690f5e0`) at those lines.

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/types.ts` | select variant after `expiresAt?` (`:153`); editor variant after `expiresAt?` (`:181`) | `planQuestion?` optional field: display metadata the server derives from an extension's already-issued `ctx.ui.select` / `editor` call (`lib/harness/plan-question.ts`); an extension can neither set nor see it — its arguments, return value and `details` are the same in pi-web and in the TUI, an old client ignores the field. A recorded exemption from "never add pi-web-only fields to `extension_ui_request`", **not a precedent for a field extensions could read** | 2 | reverted (2026-12-08) |
| `lib/extension-ui-host.ts` | `:28` import; `:108` `ExtensionUiHostOptions.runningToolEvents()` after `toolNameOfCall`; `:125` `planQuestionTracker` field; `:702` the `select` request body; `:723` the `editor` request body | `...this.planQuestionTracker.tagSelect / tagEditor(title[, options], this.options.runningToolEvents())` spread into the request | 5 | reverted (2026-12-08) |
| `lib/agent-session-wrapper.ts` | `:467` in the `new ExtensionUiHost({ … })` object | `runningToolEvents: () => this.activeToolEvents.values()` | 1 | reverted (2026-12-08) |
| `components/ChatWindow.tsx` (fourth point) | `:23` import; the title line of `ExtensionDialog` (`:1952`); the body's first line (`:2011`); the `select` / `editor` guards (`:2015` / `:2090`); the footer Submit guard (`:2145`) | inside the same shell, `isPlanQuestionRequest(request)` swaps the title for `PlanQuestionTitle` and the body for `PlanQuestionBody` and hides the shell's own select, editor and Submit; **the card copies the shell's 12 arrow-key navigation lines (`:2017-2028`) — re-check them on a merge** | 6 | reverted (2026-12-08) |
| `lib/i18n/messages/{en,zh-CN,zh-TW,ko}.ts` | `harness.planQuestion.*` beside the other `harness.*` keys | written by `scripts/merge-harness-i18n.mjs` from `lib/harness/i18n-plan-question.json` (ko falls back to en) | 4 × 4 keys | reverted (2026-12-08; gone from the four packages, `--check` at 94 fragment keys) |
| `AGENTS.md` Fork-local Files, `docs/agents/harness.md` | the `lib/harness/` and `components/` rows; the plan question card section | `lib/harness/plan-question.ts`, `components/PlanQuestionCard.tsx` registered + the protocol traps | — | reverted (2026-12-08; the rows are gone, harness.md's section is Phase 2c's now) |
| **Untouched**: `hooks/useAgentSession.ts`, `hooks/useExtensionUi.ts`, `lib/extension-ui-queue.ts`, `lib/extension-dialog-fit.ts`, `lib/rpc-manager-extension-ui.test.mjs` (upstream's test; the new ones are separate files) | | | | |

Phase 2c (the `plan-question` named inline extension takes `plan_mode_question` over in web sessions, `docs/plans/pi-web-phase2c-plan-question-builtin.plan.zh-CN.md`; an ADR 0008 card answers the tool's `ctx.ui.custom` request, the pi-tui questionnaire is the fallback):

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/rpc-manager.ts` (extra) | `:31-32` imports; `:924` `createPlanQuestionExtension(), // fork: plan-question` in the normal session's `extensionFactories`, after the execution-mode gate; `:942` the `extensionsOverride` chain's outermost layer `preferPiWebPlanQuestionExtension(preferPiWebTodoExtension( // fork: plan-question`, and the `))` that closes it | the extension is a **named inline** one (`{ name: "plan-question", factory }`, pi lists it as `<inline:plan-question>`), not a `builtin()`: pi's `omitReplacedExtensions` drops a replaceable built-in that shares a tool name with a package before `extensionsOverride` runs (that is why T1's `builtin("plan-question")` was withdrawn). The prefer layer drops pi-plan-mode's registration of `plan_mode_question` (its `tools` map entry and the conflict diagnostic between the two) once the inline extension has registered its own, gated on `<inline:plan-question>` carrying the tool. Only normal sessions get the factory, so the terminal pi and subagent / Chat-only / side-chat sessions keep pi-plan-mode's own tool | 4 (+ the moved `)`) | done (T1' `360bcb12`, T1'' 2026-12-08) |
| `lib/web-plugins.ts` | `:3` `join` on the `node:path` import; `:134-136` the `webCardRoot` doc comment; `:142-147` the named-inline branch, first in `webCardRoot` | `<inline:<name>>` → `join(process.cwd(), "public", "web-cards", <name>)`: pi-web's own named inline extensions keep their cards under `public/web-cards/<name>/`, resolved from the package root (a `builtin:` path is not mapped: pi omits a replaceable built-in that shares a tool name with a package, so no fork card is a built-in's — the branch was withdrawn 2026-12-09) (**ADR 0008 amended 2026-12-08**, point 11); an unnamed `<inline>` / `<inline:N>` and an empty or numeric name still get `null`. `process.cwd()` is the package root: `bin/pi-web.js` spawns with `cwd: pkgDir`, and `npm run dev` runs from the repo | ~10 | done (T2' `ab7e826c`, T1'' 2026-12-08) |
| `lib/web-plugins.test.mjs` | the `webCardRoot` and `resolveWebCards` cases | `builtin:plan-question` and `<inline:plan-question>` → `public/web-cards/plan-question`; a `builtin:` tool with an entry resolves like a package's; `<inline>`, `<inline:1>`, `builtin:` stay `null` | ~20 | done (T2' `ab7e826c`, T1'' 2026-12-08) |
| `docs/adr/0008-web-plugins.md` | the Status section's amendments (after "Amended 2026-12-01"); point 11 after point 10 | "Amended 2026-12-08 (fork)": a named inline extension of pi-web's own keeps its cards in `public/web-cards/<name>/`, resolved from the package root (`webCardRoot`); built-ins do not | 9 | done (T3' 2026-12-08) |
| **Untouched**: `lib/types.ts`, `lib/extension-ui-host.ts`, `lib/agent-session-wrapper.ts`, `components/ChatWindow.tsx` (back at the upstream baseline since the Phase 2b revert), `hooks/*`, `package.json` (`files` already ships `public/`), `lib/extension-ui-host.ts`'s request body (the card is served through the ADR 0008 `webCard` field the host already sets on a claim) | | | | |

Phase 2d (2026-12-09, `ask_user` on every execution mode and the card in ZCode's elicitation layout, `docs/plans/pi-web-phase2d-ask-user.plan.zh-CN.md`). The second tool is registered inside the existing `lib/harness/plan-question-extension.ts`, the `ask` mode's tool list grows inside `lib/harness/execution-mode-state.ts`, and the card is fork-local under `public/`; the one thing that had to reach upstream files is the tool pin — a pin may now name `ask_user`:

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/tool-presets.ts` | after `PRESET_FULL`, with its JSDoc | `export const ASK_USER_TOOL_NAME = "ask_user";` — the fork's own tool's name lives in this pi-free module so `session-tool-selection.ts` can read the pinnable names without the extension's dependencies | 1 (+ the comment) | done (Phase 2d review B1, 2026-12-09) |
| `lib/session-tool-selection.ts` | `:2` import; the `BUILTIN_TOOL_NAMES` → `PINNABLE_TOOL_NAMES` constant and its use in `parseToolSelectionData`; the 400 text | a tool selection may contain `ask_user` beside pi's built-in names; without this the `ask` execution mode's pin (which now carries it) was refused with a 400 on every switch into the mode and on `agent/new` with `mode: "ask"` | 4 | done (2026-12-09) |
| `lib/session-tool-selection.test.mjs` | the "tool selections accept only built-in tools" case | `["read", "ask_user"]` accepted, `plan_mode_question` and other extension tools still refused, an entry carrying it round-trips | ~4 | done (2026-12-09) |
| `components/MessageView.tsx` | `:37` import; the web-card block of `ToolCallBlock` — `<PluginToolCard …/>` wrapped in `<WebCardDock active={webCard.requestId !== null} …>` | while a tool call's web card waits on an answer it is portalled into the dock above the composer and the tool card shows a one-line status (ZCode's elicitation placement); answered, it renders in place again | 2 (+ the moved `/>`) | done (2026-12-09, the dock) |
| `components/ChatWindow.tsx` | `:51` import; after `<TodoPanel …/>` | `<WebCardDockTarget />`: the slot itself, `#pi-web-web-card-dock`, above the composer beside the todo and plan panels | 2 | done (2026-12-09, the dock) |

The Phase 2c rows above are unchanged.

## Touches moved or added by the v0.22.2 sync

`personal/main` merged upstream `agegr/pi-web` `d556a360` (Release v0.22.2 plus four commits after it) on 2026-12-13: 28 upstream commits, 126 files (+8888 −947) over the v0.22.0 base, 11 conflicted files. The fork's own version stays **0.22.3**: it is already on npm, upstream's 0.22.2 is behind it, so the next fork release is 0.22.4 (`scripts/release-fork.sh`), not this merge. What the merge did to the fork's touches:

| File | Where | What | Lines | Status |
|---|---|---|---|---|
| `components/SettingsSectionIcon.tsx` (new) | after the `mcp` branch | upstream #2069 moved `SettingsSectionIcon` out of `SettingsPanel.tsx` into this file; a copy, not a rename, so git did not carry the fork's `channels` / `automations` / `shares` branches — they were replayed here, and `SettingsPanel.tsx` no longer defines the function | 4 | done (2026-12-13) |
| `components/AppShell.tsx` (imports) | the import block and the `next/dynamic` declarations at the top | `FileViewer`, `SettingsPanel`, `DebugPanel` and `TerminalPanel` are no longer statically imported: #2069 lazy-loads seven default-closed panels and `components/AppShell.lazy-panels.test.mjs` fails on a static value import of any of them. The fork's `UsagePanel` and `GitGraphPanel` stay static (fork-local, not on the test's list); `getFileApiUrl` from `@/hooks/useFileWatch` stays (only the fork's image copy / download uses it, with `fetchImageAsFile`) | −4 | done (2026-12-13) |
| `components/AppShell.tsx` (tab bar) | the right panel's tab bar, the two buttons after `TabBar` | the fork's open-in-page button (`handleOpenFilesPage`, `files.openInPage`) and upstream's expand button both take `right-panel-header-button file-panel-expand-button`: #2064 renamed the class and keeps `file-panel-expand-button` as the hook phones hide the buttons by | 2 | done (2026-12-13) |
| `components/MessageView.tsx` | the web card's wrapper `div` in `ToolCallBlock` | `borderTop: divider` — #2064's pending tone for a running tool card (neutral until its call has a final result) — around the fork's `<WebCardDock>` | 1 | done (2026-12-13) |
| `lib/builtin-extensions.ts` | `:532` in `createPiWebBuiltinExtensions`; `:553` in `createSideChatBuiltinExtensions()` | upstream's `codemodeBuiltin(sandbox)` first, then the fork's `todo` and `plan-files` built-ins. **The side chat's list (upstream #2072, new) is `codemode` plus the fork's `todo`**: the parent's transcript declares `TodoWrite` / `TodoRead` in the branch's first system message, and a `prepareLoadout` hook can hide only the declarations of tools the session itself has, so a side chat without the built-in kept declaring both while its parent's request, under `codemode.mode: "only"`, named `codemode` alone — the very difference #2072 set out to remove (its integration test failed on it). `todo` stays declared-but-not-runnable there: the side tool policy bounds the calls to `sideExecutableToolNames()` | 2 + 1 | done (2026-12-13) |
| `lib/builtin-extensions.test.mjs` (extra) | the case "a side chat's built-ins are codemode and the fork's todo (fork)" after the sandbox-cache test | the side chat's built-in names are exactly `codemode`, `todo` | 8 | done (2026-12-13) |
| `lib/rpc-manager-side-codemode.integration.test.mjs` (new, upstream #2072) | the `head` of the `direct` case | the parent's declared tools after the coding tools are the fork's: `TodoWrite`, `TodoRead`, `plan_mode_question`, `ask_user`. The other two cases pass unmodified: a side chat's request now equals its parent's | 2 | done (2026-12-13) |
| `lib/i18n/messages/ru.ts` (new) | `:8` the fork's block ahead of upstream's keys; `chatMinimap.noAssistantText` / `unloadedTurn` / `unloadedTurnStart` beside upstream's `chatMinimap.*`; `appUpdate.releaseNotes` | upstream #2044 added Russian and `MessageKey` is typed, so every fork key had to be there: 363 translated (a background subagent, spot-checked by hand), placed as `en.ts` places them; `appUpdate.releaseNotes` follows the fork's English ("Upstream Pi Web …"); upstream's `chatMinimap.lockPreview` / `unlockPreview`, keys the fork removed, dropped. `lib/i18n/registry.test.mjs` checks the five packs against English | 363 + 1 | done (2026-12-13) |
| `scripts/merge-harness-i18n.mjs` (fork-local) | `packages`, the fragment fallback | writes `ru.ts` too; a fragment without a `ru` string gives it the English text, as for `ko` | 4 | done (2026-12-13) |
| `lib/share-snapshot.ts`, `lib/telegram/command-task.ts`, `lib/telegram/menus.ts`, `lib/telegram/runtime.ts` | the title cut (`share-snapshot`), `sessionLabel`, `truncateButtonText`, the option button and the streaming preview (`runtime`) | upstream's lint rule `pi-web/no-unit-cut-ellipsis` (#2052) reaches fork-local files: five `x.slice(0, n) + "…"` display cuts now go through `lib/text-cut.ts` — `shortenText()` in four places, `sliceText()` in the share title — behind the same thresholds as before, with the same output on text without a surrogate pair; only an emoji is no longer cut in half. The merge commit had replaced the share title's and the option button's cuts with a bare `shortenText()` and so shortened titles of 81 units and options of 59–60; the review follow-up restored the old thresholds. `menus.ts` imports it by a relative path: its test loads the module through a bare jiti, without the `@/` alias | 10 | done (2026-12-13) |
| `lib/telegram/message-text.ts` | the italic pass of `markdownToTelegramHtml` | `no-restricted-syntax` bans a RegExp lookbehind in any `.ts` (#2053). `(^|[^\*])\*([^*\n]+)\*(?!\*)` with `$1<i>$2</i>` stands in for `(?<!\*)`: equivalent on every string of a six-character alphabet up to length 6 and on 200 000 random longer inputs (the file is server-only, the rule is global) | 1 (+3 comment) | done (2026-12-13) |
| `AGENTS.md` | the whole file | upstream #2053 cut it to 63 lines: what restated code left it (Architecture, the API routes table, Old Safari, the session file format, CSS variables, Upgrading pi) — now held by `app/build-targets.test.mjs`, `lib/pi-packages.test.mjs`, `app/status-color-contrast.test.mjs` and the lookbehind lint rule. The fork keeps Fork scope, Fork-local files and its three Topic Notes, and carries a short **Fork-local API routes** section (the fork's own routes and its three additions to upstream's) in place of the full table, which upstream no longer maintains | +33 −129 | done (2026-12-13) |
| `AGENTS.md`, `docs/agents/chat-transcript.md`, `docs/agents/harness.md`, `docs/agents/web-plugins.md` | the back-ticked repo paths | `lib/agent-docs.test.mjs` (#2053) fails on a back-ticked path under `app/`, `lib/`, `components/`, `hooks/`, `public/`, … that does not exist, and `existsSync` does not expand `{mode,plan}`: that path became the two real ones, and six paths naming deleted files (`lib/minimap-preview-lock.ts`, the Phase 2b module, its card and its fragment) or a `<name>` placeholder lost their back ticks | 9 | done (2026-12-13) |
| `docs/agents/chat-transcript.md`, `docs/agents/sessions.md` | the loading-older-history list; the set-session-name entry | upstream's lines taken (#2046 keeps the reader's position while an older page lands; #2053 spells pi's `session-name.ts` example as a full path), the fork's minimap line and its Auto-naming entry kept beside them | — | done (2026-12-13) |
| `package.json` / `package-lock.json` | `dependencies` | with upstream: pi 1.9.0 → **1.10.0** (eight packages, still each a direct dependency pinned exactly), next 16.5.1, react 19.3.1, tailwind 4.3.5. The lock was rebuilt from upstream's: besides the root entry it differs only by the fork's 13 CodeMirror / lezer dependencies and their 16 transitive packages; npm had re-resolved `@lezer/html`, `@lezer/javascript` and `@lezer/python` one patch up, and they are pinned back to the fork's versions so the merge carries no dependency drift of its own | — | done (2026-12-13) |

Anchors after this merge (`personal/main`, the merge commit): `lib/rpc-manager.ts` `:31-32` / `:65` imports, `:930-931` the gate and `createPlanQuestionExtension()`, `:949` the override chain; `lib/builtin-extensions.ts` `:23` / `:279` / `:532`; `app/api/agent/new/route.ts` `:11` / `:58-61` / `:61` / `:73`; `app/api/file-index/route.ts` `:14` / `:151`; `lib/file-access.ts` `:33`; `hooks/useAgentSession.ts` `:35-36`, `:973` / `:983`, `:2540` (`handleExecutionModeSwitched`, exported at `:2788`); `components/ChatInput.tsx` `:573`, `:1686`, `:1731` / `:1735`, `:1806`, `:3181`; `components/ChatWindow.tsx` `:1005` (`useExecutionMode`), `:1176` (`<ChatMinimap/>`), `:1145-1154` (the notices' box), `:1194-1196` (the scroll container's gutter) and `:1200-1201` (the list's padding) — the column —, `:1351` / `:1368` / `:1390` (the fold), `:1577-1579` (`PlanPanel`, the dock target, `TodoPanel`); `components/SettingsPanel.tsx` `:46` / `:80` / `:582`; `components/MessageView.tsx` `:38`; `components/AppShell.tsx` `:1467` (`handleOpenFilesPage`), `:1486` (`handleOpenGitGraph`), `:2696` (`top-bar-new-session`), `:3350` (`<GitGraphPanel/>`); `app/api/files/[...path]/route.ts` `:44` / `:194` / `:805`.

## Touches moved or added by the v0.22.0 sync

`personal/main` merged upstream `agegr/pi-web` `50ce24a3` (Release v0.22.0) on 2026-12-10 as `9b2f88d3`: 32 upstream commits, 150 files (+5656 −573) over the v0.21.0 base, 8 conflicted files. What the merge did to the fork's touches:

| File | Where | What | Lines | Status |
|---|---|---|---|---|
| `components/ChatWindow.tsx` (column) | the notices' box `right` `:1126`; the scroll container's `scrollbarGutter: "stable both-edges"` `:1177`; the list's padding `:1182`; the scroll-to-bottom button's box `right` `:1509`; the new-session hero's `style` `:1538` | anchors re-located. Upstream's own answer to the same alignment bug (#2019, `35f5d333`) is **not taken**: its `chatRootRef` + ResizeObserver measuring the scrollbar gutter into `--chat-scrollbar`, its `CHAT_MINIMAP_WIDTH` wrapper keeping the minimap's room, and the composer's `calc(52px + var(--chat-scrollbar))` were dropped with `components/ChatWindow.column-align.test.mjs`; `ChatColumn.test.mjs` pins the geometry that stays, and `docs/agents/chat-transcript.md` says why | −40 (plus the deleted test) | done (2026-12-10) |
| `components/ChatInput.tsx` (column) | `:1980` | anchor re-located (+31): still a comment where upstream's `paddingRight` line stands | 1 | done (2026-12-10) |
| `components/ChatMinimap.tsx` | the imports; where upstream's `previewRemarkPlugins` / `getPreviewHeadingIndex` sat | upstream's only change here was `markdownPreviewRemarkPlugins` → `markdownRemarkPlugins` (#2012). The merge left those upstream preview helpers without their `remarkPreviewOutline` or their CSS (the fork's rail card previews plain text), so the dangling definitions and the `react-markdown` / `rehype-katex` imports went | 0 against the fork's parent (`git diff d871b737 9b2f88d3 -- components/ChatMinimap.tsx` is empty: the removal only undid what the conflict state had added) | done (2026-12-10) |
| `components/AppShell.tsx` (extra) | `:34` the `terminal-tab-state` import (`nextTerminalNumber`, `terminalTabLabel`); `:1479` the fork's `handleOpenGitGraph` and `:1487` upstream's `handleNewTerminal` side by side | both sides' handlers kept; `gitGraphTabs` still closes through upstream's `panelTabAfterClosing` rule at `:1668` | 2 | done (2026-12-10) |
| `docs/agents/subagents.md` | the Agents-strip row | kept as ours (upstream rewrote it around the minimap's hover lock, which the fork's rail has no equivalent of); upstream's new rows (`stop_subagent` #2029, the settled row's Delete #1893, the `inherit_context` rewrite #2005) are taken | — | done (2026-12-10) |
| `lib/builtin-extensions.ts` | `:279` `BUILTIN_EXTENSION_NAMES` | anchor re-located (+4) | 0 | done (2026-12-10) |

Fork-local files are not touches, but one had to follow an upstream signature change: `components/FilesPage.tsx` (the `/files` route) now passes `TerminalPanel`'s `onNew` (required since upstream #2000, a second shell in the same folder) — it numbers the tab with `nextTerminalNumber()`, keeps `n` in `sessionStorage` and in `terminalTabLabel()`, and a restart reuses the tab's own `n`.

## Touches moved or added by the v0.21.0 sync

Upstream v0.21.0 moved code the fork had touched into new files; git does not follow copies, so those fork changes were replayed by hand (`git merge-file <upstream's new file> <base source> <fork source>`) and each now counts as a touch of the new file. Line numbers are as of the merge commit; re-locate by the summary.

| File | Where | What | Lines | Status |
|---|---|---|---|---|
| `lib/agent-session-wrapper.ts` | `:126` `ephemeral?` in `AgentSessionWrapperOptions`; `:180-200` `EPHEMERAL_SESSION_IDLE_TIMEOUT_MS` + `withoutMemoryRecordingExtensions`; `:300` `ephemeral?` in `RpcSessionStartOptions`; `:400` `readonly ephemeral`; `:482` set in the constructor; `:1212-1217` `setActiveToolSelection` follows an in-place tool change; `:1369` the idle fallback; `:2059` `get_state` reports it | the class half of ephemeral sessions, carried out of `rpc-manager.ts` by upstream #1906 and replayed here (the registry half stayed in `rpc-manager.ts`, see the pre-Phase-1 table) | 45 (over the 10-line budget, accepted: it is one feature's state on the class upstream moved) | done (2026-12-06) |
| `lib/rpc-manager.ts` (extra) | `:18` `autoNameSessionAfterRun` import; `:78` and `:87` `withoutMemoryRecordingExtensions` imported for `startRpcSession` and re-exported (the fork's tests and routes import it from here, as upstream keeps the wrapper's public names importable) | the registry half of ephemeral sessions and the auto-naming hook | 3 + the pre-Phase-1 ephemeral logic | done (2026-12-06) |
| `lib/composer-keys.ts` | `:16-17` `dictate?` on `ComposerKeyEvent`; `:58-61` `dictationSupported?` / `executionMode?` on `ComposerKeyState`; `:92-95` the two actions; `:120-124` the dictation decision (after the IME guard); `:133-137` the Shift+Tab decision (no menu open) | the fork's two composer keys decided where upstream now decides every key (#1944); ChatInput names the dictation key (`dictate: isDictateShortcut(e)`) and carries the actions out | 15 (over the 10-line budget, accepted) | done (2026-12-06) |
| `components/ChatInput.tsx` (extra) | `:46` `isDictateShortcut` import; `:1686` `dictate: isDictateShortcut(e)` | the caller's half of the row above | 2 | done (2026-12-06) |
| `components/ChatInput.tsx` (column) | `:1949`, where upstream's `paddingRight: … 52` line stands | the line is a comment (`fork: chat-column`): upstream pads 36px more on the right for its minimap on the right, while the fork's rail floats on the left, so the composer pads `0 16px 8px` and sits on the chat's centre (`components/ChatColumn.test.mjs`) | 1 (+1/−1) | done (2026-12-09) |
| `lib/sidebar-menus.ts` | `:24-25` `"share"` / `"copy"` in `SidebarMenuIcon`; `:69-70` and `:85-86` the two session actions' labels and icons; `:109` only Delete gets the extra ellipsis; `:113-115` `run(id, shiftKey, select)` so an action can keep the menu open | the row menu's Share… and Copy session ID (the menu builders moved here by upstream #1942); SessionSidebar's `runSessionAction` reads `select.keepOpen` | 9 | done (2026-12-06) |
| `components/SessionSidebar.tsx` (extra) | `:373-374` `share` / `copy` in `MENU_ICONS`; `:2424` `sessionMenuItems(row, t, (id, shiftKey, select) => …)`; `:2425-2438` the share body replaces the entries (`menuEntries = undefined`) | the share body in the row menu | 4 + the body | done (2026-12-06) |
| `components/AppShell.tsx` (extra) | `:14` `getFileApiUrl` from `@/hooks/useFileWatch` (upstream moved it out of FileViewer); `:1151-1160` `startNewSessionInCwd` now starts where the sidebar's "+" would (#1875) and serves the top bar's New and Ctrl+Alt+N alike; `:1668` a closed graph tab drops out of `gitGraphTabs` inside upstream's `panelTabAfterClosing` rule; `:3335-3342` `<GitGraphPanel/>` mounted before the terminal tabs | the git-graph tab and the top bar's New inside upstream's rewritten panel/shortcut code | 14 | done (2026-12-06) |
| `lib/git-changes.ts` (extra) | `:131-165` `readTrackedLineStats(repositoryRoot, cwd, signal)` returns `byPath` beside the totals (upstream's name and signal, the fork's per-file parse) | per-file +n −m for the written-file chips (`hooks/useGitFileStats.ts`) | the pre-Phase-1 row, reshaped | done (2026-12-06) |
| `docs/agents/{sessions,chat-transcript,session-sidebar,client-platform,harness}.md` | the fork's notes moved with upstream's split of `sessions.md` (#1899): written-file chips → `chat-transcript.md`; share links and the toolbar row's New button → `session-sidebar.md`; the Usage panel and auto-naming → `sessions.md`; the dictation key → `client-platform.md`; the editor's save type → `harness.md` | notes stay with their area | — | done (2026-12-06) |

Deliberately untouched in Phase 1: `components/AppShell.tsx` (no right-panel tab), `lib/panel-*.ts`, `lib/settings-navigation.ts` (no new section), `lib/session-ui-state*.ts`, `components/FileExplorer.tsx`, `lib/subagent-runtime.ts`.

Chat minimap restyle (ZCode-style rail, 2026-12-04) — a rework of an upstream component's render, not a registration point; a merge conflict in these files is resolved as ours, and upstream's fixes to the measuring/navigation code are re-applied by hand:

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `components/ChatMinimap.tsx` + `ChatMinimap.module.css` | the whole render (from `if (!visible) return null;`), the imports | a ruler rail on the chat's left edge, measured off ZCode (2026-12-07; the 12-04 form was a hairline, dots and a thumb): a 2px tick per turn 10px apart, centred, lengthening around the pointer; one hover card (`previewText`); a wheel over the rail scrolls the list (2026-12-09, as `hooks/useHorizontalStrip.ts` does for a strip); the list panel, heading jumps, serial numbers and the hover lock are gone; since 2026-12-09 the rail is absolute over the list (it takes no space of its own) and exports `MINIMAP_RAIL_WIDTH`; since the same day a page that opens inside a turn gets a leading tick for it (`measureTurns`, `turnsAbove`, tested in `components/ChatMinimap.test.mjs`) | ~+600/−700 | done (2026-12-04, ruler 2026-12-07) |
| `components/ChatWindow.tsx` | `:55` the `ChatMinimap` import (`MINIMAP_RAIL_WIDTH`); `<ChatMinimap/>` moved before the scroll container (upstream mounts it after the list); the scroll container's `style` (`:1177`; upstream: a `[scrollbar-gutter:stable]` class on it); the list's padding line (`:1182`) under its `fork` comment; the notices' box `right` (`:1126`; upstream: `isMobile ? 0 : CHAT_MINIMAP_WIDTH`) and the scroll-to-bottom button's box `right` (`:1509`; upstream: a `calc()` on the minimap's width); the new-session hero's `style` (`:1538`) | the rail sits on the left, the scrollbar keeps the right; the column sits on the chat's centre (2026-12-09): the list's `scrollbarGutter: "stable both-edges"`, its padding `CHAT_COLUMN_PADDING + MINIMAP_RAIL_WIDTH` on each side, the hero's `0 16px`, the two floating layers over the row whole (`components/ChatColumn.test.mjs`); each point carries `fork: chat-column` | 12 moved; +19/−7 (2026-12-09) | done (2026-12-04; centred 2026-12-09) |
| `lib/minimap-preview-lock.ts` (+ `.test.mjs`) | deleted | the lock's storage went with it; `lib/agent-strip-lock.test.mjs` lost its "separate choices" case | −2 files | done (2026-12-04) |
| `lib/i18n/messages/{en,zh-CN,zh-TW,ko}.ts` | `chatMinimap.*` (in the fork block at the top of each pack) | `noAssistantText`, `unloadedTurn` and `unloadedTurnStart` added; `lockPreview`/`unlockPreview` removed | 4 × (+3/−2) | done (2026-12-04; ko 2026-12-06) |
| `e2e/run.mjs` | `readMinimapTurn`, the compaction jump | read the first turn's card (user text + earlier row) instead of the list; jump through the card's reply row | ~25 | done (2026-12-04) |
| `components/AgentMiniStrip.tsx`, `components/LockToggle.tsx`, `lib/browser-flag.ts`, `lib/types.ts`, `lib/session-reader.ts` | comments naming the minimap | comments only | 5 × 1 | done (2026-12-04) |

Fork-adapted upstream e2e (2026-12-10, found on the first e2e run after the v0.22.0 merge) — upstream's `e2e/missing-cwd-new-session.mjs` (#1961, #1966) clicks `.sidebar-new-button`, which this fork hides (`app/sidebar.css`, `52a24483`), so the check cannot pass here at any viewport. The reachable entry is the chat top bar's New (`components/AppShell.tsx`), whose `startNewSessionInCwd()` delegates to `sidebarControlRef.current?.startNewSession()` — the same gone-folder behavior, another button:

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `components/AppShell.tsx` | `:2689` the top-bar New's `className="top-bar-new-session"` (locate by the `fork: new-session-entry` comment) | the e2e handle for this fork's only New entry | 1 | done (2026-12-10) |
| `e2e/missing-cwd-new-session.mjs` | the `newButton` / `topBarNew` locator pair, the four clicks, and `cancelKeeps`'s opener | clicks go through the top bar's New; the sidebar button's `title` / `isEnabled` assertions stay, because that is where the gone-folder state is computed | 6 | done (2026-12-10) |

E2E on this host must run the CI way — `npm run build`, then `E2E_SERVER_MODE=start npm run test:e2e`. In `dev` mode a cold Turbopack compile of `/?session=…` alone takes ~20 s, which overruns the script's 30 s `waitForResponse` budget (the routes answer 200; nothing is broken).

## Pre-Phase-1 fork touches (backfilled 2026-12-03 from `git diff upstream/main...HEAD`, upstream/main @ ec920b1f)

These predate the harness layer and the touchpoint discipline; each is listed with what the fork changed there, so an upstream merge knows where to look. Line numbers are not tracked for them — locate by the summary. Phase 1 的触点见上表；这些文件中已被上表登记的部分不在此重复，下表只写该文件里 Phase 1 之外的改动。

### app

| File | What the fork changed (one line) | Approx. size (+/-) | Merge risk |
|---|---|---|---|
| `app/settings.css` | styles for the Shares settings page and other fork settings blocks | +214/-2 | 高 |
| `app/sidebar-menu.css` | sidebar menu entries for fork panels (Usage, Shares, files page) | +155/0 | 中 |
| `app/globals.css` | accumulated fork styles carried across merges (usage panel etc.; only merge commits touch it) | +66/0 | 中 |
| `app/api/sessions/ui-state/route.ts` | expose the `ephemeral` privacy-session flag | +15/0 | 低 |
| `app/api/file-index/route.ts` | extra workspace roots join the `@` index — *also in Phase 1 table* | +16/-3 | 低 |
| `app/api/agent/new/route.ts` | `mode` param → tool names — *also in Phase 1 table* | +12/-2 | 低 |
| `app/api/app-update/route.ts` | update notice points at the fork's npm package instead of upstream's | +3/-3 | 低 |
| `app/api/sessions/[id]/context/route.ts` | turn written-file records included in context payload | +8/-1 | 低 |
| `app/api/sessions/[id]/auto-name/route.ts` | refuse auto-naming for ephemeral sessions | +6/-1 | 低 |
| `app/api/sessions/[id]/fork/route.ts` | refuse forking ephemeral sessions | +6/-1 | 低 |
| `app/api/sessions/[id]/export/route.ts` | refuse exporting ephemeral sessions | +6/0 | 低 |
| `app/sidebar.css` | hide the sidebar toolbar's New (the chat top bar carries one) + 8-key flex fix | +13/-4 | 低 |

### components

| File | What the fork changed (one line) | Approx. size (+/-) | Merge risk |
|---|---|---|---|
| `components/AppShell.tsx` | top-bar New button, Usage/Files top panels, share/git-graph/fork mounts | +223/-24 | 高 |
| `components/ChatInput.tsx` | execution-mode selector + Shift+Tab cycle (Phase 1), speech dictate entry | +293/-3 | 高 |
| `components/MessageView.tsx` | written-file chips, tool-call folding summary, streaming fade-in of new blocks | +139/-28 | 中 |
| `components/ModelsConfig.tsx` | fork provider/model entries in the models settings | +163/-16 | 中 |
| `components/FileExplorer.tsx` | commit-and-push in the changes view, git-graph entry | +181/-4 | 高 |
| `components/ChatWindow.tsx` | PlanPanel mount + execution-mode controller (Phase 1) | +70/-9 | 高 |
| `components/SettingsPanel.tsx` | Workspace folders block (Phase 1) + Shares settings entry | +65/-2 | 中 |
| `components/SessionSidebar.tsx` | carried merge-resolution changes only (no fork-feature commit found) | +54/-5 | 中 |
| `components/TurnWrittenFiles.tsx` | git badges and polish on written-file chips | +36/-2 | 低 |
| `components/SidebarIcons.tsx` | icons for fork panels (Usage, Shares, git graph, …) | +34/0 | 低 |
| `components/MessageView.test.mjs` | tests for folding / chips / fade-in | +165/0 | 中 |
| `components/SessionSidebar.test.mjs` | adapted expectations | +19/-11 | 低 |
| `components/TurnWrittenFiles.test.mjs` | tests for git badges | +22/0 | 低 |
| `components/ChatInput.test.mjs` | mode-selector expectations | +7/-1 | 低 |
| `components/DebugPanel.test.mjs` | adapted expectations | +6/-5 | 低 |
| `components/FileViewer.tsx` | image actions (copy/download) hook-in | +9/-3 | 高 |
| `components/SessionTree.tsx` | ephemeral marker in the tree | +5/0 | 低 |
| `components/TabBar.tsx` | files/git-graph tab kinds | +6/-2 | 低 |
| `components/SessionSidebar.tabs.test.mjs` | git-graph tab expectation | +4/-2 | 低 |
| `components/MarkdownBody.test.mjs` | streaming fade-in expectation | +4/0 | 低 |
| `components/ProviderIcon.tsx` | Strata provider icon | +4/0 | 低 |
| `components/MarkdownBody.tsx` | `is-streaming` class while a reply streams | +1/-1 | 低 |
| `components/AppShell.side-tabs.test.mjs` | adapted expectation | +1/0 | 低 |

### hooks

| File | What the fork changed (one line) | Approx. size (+/-) | Merge risk |
|---|---|---|---|
| `hooks/useAgentSession.ts` | mode-switch client half + plan start (Phase 1), ephemeral handling | +88/-3 | 高 |
| `hooks/useKeyboardShortcuts.ts` | dictate (speech) shortcut | +17/0 | 低 |
| `hooks/useKeyboardShortcuts.test.mjs` | dictate shortcut expectation | +20/-1 | 低 |

### lib

| File | What the fork changed (one line) | Approx. size (+/-) | Merge risk |
|---|---|---|---|
| `lib/i18n/messages/en.ts` | `harness.*` keys (Phase 1, generated) | +317/-1 | 高 |
| `lib/i18n/messages/zh-CN.ts` | `harness.*` keys (Phase 1, generated) | +317/-1 | 高 |
| `lib/i18n/messages/zh-TW.ts` | `harness.*` keys (Phase 1, generated) | +317/-1 | 高 |
| `lib/rpc-manager.ts` | ephemeral sessions skip the memory extension; gate extension (Phase 1) | +92/-9 | 中 |
| `lib/turn-written-files.ts` | bash/codemode written-file records with git badges | +85/-16 | 中 |
| `lib/rpc-manager.test.mjs` | ephemeral expectations | +140/-1 | 中 |
| `lib/git-types.ts` | commit/push and git-graph types | +60/0 | 低 |
| `lib/git-changes.ts` | carried merge-resolution changes only (no fork-feature commit found) | +46/-25 | 中 |
| `lib/git-status.ts` | git-badge data for written files | +30/0 | 低 |
| `lib/turn-written-files.test.mjs` | written-file record tests | +45/-2 | 低 |
| `lib/app-update.ts` | npm-registry update source, fork homepage | +20/-2 | 低 |
| `lib/app-update.test.mjs` | rebrand expectations | +17/-2 | 低 |
| `lib/git-changes.test.mjs` | adapted expectations | +15/0 | 低 |
| `lib/sidebar-actions.test.mjs` | copy-session-id expectations | +15/-5 | 低 |
| `lib/tool-names.ts` | display names for fork tools | +11/0 | 低 |
| `lib/sidebar-actions.ts` | copy a session's id from its row menu | +12/-2 | 低 |
| `lib/session-delete.ts` | ephemeral sessions need no disk cleanup | +12/-3 | 低 |
| `lib/builtin-extensions.ts` | plan-files built-in (Phase 1) | +9/-2 | 低 |
| `lib/builtin-extensions.test.mjs` | plan-files switch expectations (Phase 1) | +9/-7 | 低 |
| `lib/pi-web-cli-commands.test.mjs` | rebrand expectations | +8/-10 | 低 |
| `lib/settings-navigation.ts` | Usage/Shares nav entries | +4/-1 | 低 |
| `lib/types.ts` | `ephemeral` session flag | +4/0 | 低 |
| `lib/session-stats-format.ts` | format counts ≥ 1B as B | +3/-2 | 低 |
| `lib/session-stats-format.test.mjs` | B-formatting expectation | +4/0 | 低 |
| `lib/file-access.ts` | workspace roots in allowed roots (Phase 1) | +2/0 | 低 |
| `lib/web-push.ts` | fork homepage in push payload | +2/-1 | 低 |
| `lib/web-auth-proxy.test.mjs` | `/files` route expectation | +9/0 | 低 |

### Project defaults (2026-12-18)

Each marked `// fork: project-defaults`; plan: `docs/plans/pi-web-project-default-model.plan.zh-CN.md`.

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/rpc-manager.ts` | `:66` import; `:983-991` `projectDefault` replaces `defaultProvider/defaultModelId/defaultModel`; `:1045` the deferred level chain; `:1055-1057` `startupThinkingLevel` | `resolveProjectDefault` with the session runtime's `scope.visible` + `findDeferredModel`; `projectStartupThinkingLevel` after `getModelThinkingLevel`, before `getDefaultThinkingLevel` | 17 | done (2026-12-18) |
| `app/api/models/route.ts` | `:15` import; `:59-78` the resolver, `savedDefaultModel`, `projectDefault`, the level chain | `defaultModel` is the project's when the folder has one; the star keeps `savedDefaultModel` | 24 | done (2026-12-18) |
| `lib/telegram/model-listing.ts` | the same resolver where the route builds its `defaultModel` | the `/model` menu's default marker matches what a dispatch starts | 20 | done (2026-12-18) |
| `lib/models-cache.ts` | `ModelsData` | `savedDefaultModel`, `projectDefault` | 8 | done (2026-12-18) |
| `hooks/useSessionModels.ts` | `ModelsResponse`; the new state; `handleSetProjectDefaultModel` / `handleClearProjectDefaultModel`; the star's shadowed notice | PUT/DELETE `/api/harness/project-defaults`, never the current chat's model; the unavailable notice de-duplicated | 90 | done (2026-12-18) |
| `hooks/useAgentSession.ts` | `:477` destructure; `:2768` return | passes the four through; `t` for the hook | 4 | done (2026-12-18) |
| `components/ChatWindow.tsx` | `:400` destructure; the `ChatInput` props | passes the four through | 4 | done (2026-12-18) |
| `components/ChatInput.tsx` | `:134` props; `:581` destructure; the `<ModelSelector>` props | `defaultValue` = `savedDefaultModel` (the star), the project row's callbacks | 8 | done (2026-12-18) |
| `components/ModelSelector.tsx` | `:41` props; `:463` the row above "Default" in the scrolling list | set / clear this project's default for the shown model; hidden under `showAll` or for an unlisted model | 45 | done (2026-12-18) |
| `components/SettingsPanel.tsx` | `:47` import; `Props.onProjectDefaultsChanged`; `:586` `<ProjectDefaultsSettings/>` after `WorkspaceRootsSettings` | the Settings › General block | 6 | done (2026-12-18) |
| `components/AppShell.tsx` | `:3421` on `<SettingsPanel>` | `onProjectDefaultsChanged` bumps `modelsRefreshKey` | 1 | done (2026-12-18) |

### 配置

| File | What the fork changed (one line) | Approx. size (+/-) | Merge risk |
|---|---|---|---|
| `package.json` | rebrand as `@mcy2015/pi-web`, fork deps (CodeMirror 6, speech, …) | +18/-5 | 低 |
| `proxy.ts` | `/files` in the route matcher | +1/-1 | 低 |

### Notes

- Files already fully or partly covered by the Phase 1 table above (do not double-register on merge): `lib/rpc-manager.ts`, `lib/builtin-extensions.ts` (+ `.test.mjs`), `app/api/agent/new/route.ts`, `app/api/file-index/route.ts`, `lib/file-access.ts`, `hooks/useAgentSession.ts`, `components/ChatInput.tsx`, `components/ChatWindow.tsx`, `components/SettingsPanel.tsx`, `lib/i18n/messages/{en,zh-CN,zh-TW}.ts`.
- Files whose diff could not be attributed to a specific fork commit (only merge commits touch them; possibly conflict-resolution residue rather than intentional fork change): `app/globals.css`, `components/SessionSidebar.tsx`, `lib/git-changes.ts`.
