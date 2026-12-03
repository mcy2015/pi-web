# Fork touchpoints in upstream files

Every change this fork makes to a file that upstream `agegr/pi-web` also has. After merging upstream, re-check each row against the merged file. Keep each touch a registration point (≤ 10 lines; `file-index` ≤ 30) and end it with a `// fork: <module>` comment so a merge conflict shows what it belongs to. Fork-local files are not listed here; they are in [agents/harness.md](agents/harness.md).

Anchors are the lines after each change on `personal/main` (the base was `e2bb5f04`, upstream v0.20.0 merged); re-locate by the `// fork:` marker when the file has moved on.

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/rpc-manager.ts` | `:76` import; `:3884` in the normal-session factory array, right after `createReadOnlyMcpPolicyExtension()` | `createExecutionModeGateExtension(), // fork: execution-mode` (inline, `hidden:true`; rides every non-Chat-only session of the main tree — subagents build their own factories, a side chat without a recorded mode reads as `default`) | 2 | done (T2, 2026-12-01) |
| `lib/builtin-extensions.ts` | `:23` import; `:275` `BUILTIN_EXTENSION_NAMES` + `"plan-files"`; `:523` `builtin("plan-files", createPlanFilesExtension())` | the plan-files built-in (`-builtin:plan-files` is a valid switch like the others) | 3 | done (T6, 2026-12-01) |
| `lib/builtin-extensions.test.mjs` | the `readBuiltinExtensionSwitches` literals (`:257`, `:261`, `:266-271`, `:272-277`, `:283`, `:286`, `:313`) | `"plan-files"` added beside `todo` in every expected switches record | 8 | done (T6; the list of built-ins is what these assert) |
| `app/api/agent/new/route.ts` | `:11` import; `:48` destructure (the rest goes to `session.send`); `:56-59` validation; `:66` `pinnedToolNames`; `:71` entry append after start | take `mode`, map to `toolNames` when absent, record the entry; never sends `/plan start` | 8 | done (T1, 2026-12-01) |
| `lib/file-access.ts` | `:2` import; `:33` after the `getAdditionalAllowedRoots()` loop in `getAllowedFileRoots` | `for (const root of allWorkspaceRoots()) roots.add(root); // fork: workspace-roots` | 2 | done (T7, 2026-12-01) |
| `app/api/file-index/route.ts` | `:13-16` imports; `:145-162` listing (cache key = cwd + the project's extra roots) | `mergeRootListings(cwd, extraRoots, …)` — the project's extra roots join the `@` index under their folder name | 19 | done (T8a, 2026-12-01) |
| `hooks/useAgentSession.ts` | `:30-31` imports; `:1170-1171` and `:1180` new-session body (`mode` from the stored preference when the preset pins nothing); `:1204-1212` a session created as `plan` gets `/plan start` before its first prompt (`markPlanStartPending` as the fallback); `:3329-3350` `handleExecutionModeSwitched` (refreshes tools and preset after every switch; a rebuilt wrapper also reopens the stream and re-reads state as `set_tools` does); `:3826` exported | the client half of a mode switch: `closeEvents` is not reachable from components | 27 (over the 10-line budget, accepted) | done (T3, 2026-12-01; review fixes) |
| `components/ChatInput.tsx` | `:50-51` imports; `:103-104` the `executionMode` prop; `:999` destructure; `:2205-2211` Shift+Tab branch before the argument-completion block (fires only while no completion menu is open); `:2368` the keydown callback's deps; `:3802` `<ExecutionModeSelector/>` left of the preset dropdown | the selector and the cycle | 14 (over the 10-line budget, accepted) | done (T3/T3b, 2026-12-01) |
| `components/ChatWindow.tsx` | `:25` import; `:1471` after `<TodoPanel/>` | `<PlanPanel sessionId onOpenFile refreshKey cwd/>` | 2 | done (T5, 2026-12-01) |
| `components/ChatWindow.tsx` (second point) | `:26` import; `:332` `handleExecutionModeSwitched` in the `useAgentSession` destructure; `:924-933` `useExecutionMode({...})`; `:970` `executionMode={executionMode}` on `ChatInput` | the controller ChatInput renders | 14 | done (T3, 2026-12-01) |
| `components/SettingsPanel.tsx` | `:46` import; `:104` `GeneralSettings` takes `cwd`; `:606` `<WorkspaceRootsSettings cwd/>` after the built-in tools block; `:982` the call passes `cwd` | Workspace folders block (the block lives in `GeneralSettings`, which had no `cwd`) | 4 | done (T8c, 2026-12-01) |

Phase 2 (editable files and diff review, `pi-web-phase2-edit-review-plan.zh-CN.md`):

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `package.json` / `package-lock.json` | `dependencies` | CodeMirror 6 packages, pinned exactly (R0) | 13 entries | done (2026-12-03) |
| `app/api/files/[...path]/route.ts` | `:43` import; `:184` dispatch after `MANAGE_TYPES`, before `getUploadDirectory`; `:763-785` `writeFileEntry` appended at the end | `POST ?type=write` — the editor's save (JSON, `FileWriteError.status` → HTTP); the handler stays in the route because `lib/` has no `next/server` precedent (25 lines, over the 10-line budget, accepted: the conflict surface is the import and dispatch lines, the rest is an append) | 25 | done (R1, 2026-12-03) |
| `components/FileViewer.tsx` | `:560` `export function DiffView(` | the review page renders the same diff view the viewer uses | 1 | done (R7, 2026-12-03) |
| `proxy.ts` | `:105` matcher + `"/review/:path*"` | the review page behind the web password, like `/files` | 1 | done (R7, 2026-12-03) |
| `lib/i18n/messages/{en,zh-CN,zh-TW}.ts` | after `messages: {` | the `harness.*` keys, written by `scripts/merge-harness-i18n.mjs` from `lib/harness/i18n-*.json` (never edited by hand) | 17 + 28 + 9 = 54 | done (T3, T5, T8c) |
| `AGENTS.md` | Fork scope section under the title; harness.md in Topic Notes | fork positioning, links | — | done (T0, 2026-12-01) |

Deliberately untouched in Phase 1: `components/AppShell.tsx` (no right-panel tab), `lib/panel-*.ts`, `lib/settings-navigation.ts` (no new section), `lib/session-ui-state*.ts`, `components/FileExplorer.tsx`, `lib/subagent-runtime.ts`.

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

### 配置

| File | What the fork changed (one line) | Approx. size (+/-) | Merge risk |
|---|---|---|---|
| `package.json` | rebrand as `@mcy2015/pi-web`, fork deps (CodeMirror 6, speech, …) | +18/-5 | 低 |
| `proxy.ts` | `/files` in the route matcher | +1/-1 | 低 |

### Notes

- Files already fully or partly covered by the Phase 1 table above (do not double-register on merge): `lib/rpc-manager.ts`, `lib/builtin-extensions.ts` (+ `.test.mjs`), `app/api/agent/new/route.ts`, `app/api/file-index/route.ts`, `lib/file-access.ts`, `hooks/useAgentSession.ts`, `components/ChatInput.tsx`, `components/ChatWindow.tsx`, `components/SettingsPanel.tsx`, `lib/i18n/messages/{en,zh-CN,zh-TW}.ts`.
- Files whose diff could not be attributed to a specific fork commit (only merge commits touch them; possibly conflict-resolution residue rather than intentional fork change): `app/globals.css`, `components/SessionSidebar.tsx`, `lib/git-changes.ts`.
