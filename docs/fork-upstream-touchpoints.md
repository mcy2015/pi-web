# Fork touchpoints in upstream files

Every change this fork makes to a file that upstream `agegr/pi-web` also has. After merging upstream, re-check each row against the merged file. Keep each touch a registration point (≤ 10 lines; `file-index` ≤ 30) and end it with a `// fork: <module>` comment so a merge conflict shows what it belongs to. Fork-local files are not listed here; they are in [agents/harness.md](agents/harness.md).

Anchors are `personal/main` @ `e2bb5f04` (upstream v0.20.0 merged).

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/rpc-manager.ts` | `:76` import; `:3884` in the normal-session factory array, right after `createReadOnlyMcpPolicyExtension()` | `createExecutionModeGateExtension(), // fork: execution-mode` (inline, `hidden:true`; rides every non-Chat-only session of the main tree — subagents build their own factories, a side chat without a recorded mode reads as `default`) | 2 | done (T2, 2026-12-01) |
| `lib/builtin-extensions.ts` | `:23` import; `:275` `BUILTIN_EXTENSION_NAMES` + `"plan-files"`; `:523` `builtin("plan-files", createPlanFilesExtension())` | the plan-files built-in (`-builtin:plan-files` is a valid switch like the others) | 3 | done (T6, 2026-12-01) |
| `lib/builtin-extensions.test.mjs` | the `readBuiltinExtensionSwitches` literals (`:257`, `:261`, `:266-271`, `:272-277`, `:283`, `:286`, `:313`) | `"plan-files"` added beside `todo` in every expected switches record | 8 | done (T6; the list of built-ins is what these assert) |
| `app/api/agent/new/route.ts` | `:11` import; `:48` destructure (the rest goes to `session.send`); `:56-59` validation; `:66` `pinnedToolNames`; `:71` entry append after start | take `mode`, map to `toolNames` when absent, record the entry; never sends `/plan start` | 8 | done (T1, 2026-12-01) |
| `lib/file-access.ts` | `:2` import; `:33` after the `getAdditionalAllowedRoots()` loop in `getAllowedFileRoots` | `for (const root of allWorkspaceRoots()) roots.add(root); // fork: workspace-roots` | 2 | done (T7, 2026-12-01) |
| `app/api/file-index/route.ts` | `:13-16` imports; `:145-162` listing (cache key = cwd + the project's extra roots) | `mergeRootListings(cwd, extraRoots, …)` — the project's extra roots join the `@` index under their folder name | 19 | done (T8a, 2026-12-01) |
| `hooks/useAgentSession.ts` | `:30` import; `:1169-1170` and `:1179` new-session body (`mode` from the stored preference when the preset pins nothing); `:1202` `markPlanStartPending(realId)` for a session started in `plan`; `:3320-3335` `handleExecutionModeRecreated` (reopens the stream as `set_tools` does); `:3806` exported | the client half of a mode switch: `closeEvents` is not reachable from components, so the rebuilt-wrapper handling lives here | 21 (over the 10-line budget, accepted) | done (T3, 2026-12-01) |
| `components/ChatInput.tsx` | `:50-51` imports; `:103-104` the `executionMode` prop; `:999` destructure; `:2205-2211` Shift+Tab branch before the argument-completion block (fires only while no completion menu is open); `:2368` the keydown callback's deps; `:3802` `<ExecutionModeSelector/>` left of the preset dropdown | the selector and the cycle | 14 (over the 10-line budget, accepted) | done (T3/T3b, 2026-12-01) |
| `components/ChatWindow.tsx` | `:25` import; `:1459` after `<TodoPanel/>` | `<PlanPanel sessionId onOpenFile refreshKey cwd/>` | 2 | done (T5, 2026-12-01) |
| `components/ChatWindow.tsx` (second point) | `:26` import; `:332` `handleExecutionModeRecreated` in the `useAgentSession` destructure; `:924-933` `useExecutionMode({...})`; `:970` `executionMode={executionMode}` on `ChatInput` | the controller ChatInput renders | 14 | done (T3, 2026-12-01) |
| `components/SettingsPanel.tsx` | `:46` import; `:104` `GeneralSettings` takes `cwd`; `:606` `<WorkspaceRootsSettings cwd/>` after the built-in tools block; `:982` the call passes `cwd` | Workspace folders block (the block lives in `GeneralSettings`, which had no `cwd`) | 4 | done (T8c, 2026-12-01) |
| `lib/i18n/messages/{en,zh-CN,zh-TW}.ts` | after `messages: {` | the `harness.*` keys, written by `scripts/merge-harness-i18n.mjs` from `lib/harness/i18n-*.json` (never edited by hand) | 17 + 36 + 9 = 62 | done (T3, T5, T8c) |
| `AGENTS.md` | Fork scope section under the title; harness.md in Topic Notes | fork positioning, links | — | done (T0, 2026-12-01) |

Deliberately untouched in Phase 1: `components/AppShell.tsx` (no right-panel tab), `lib/panel-*.ts`, `lib/settings-navigation.ts` (no new section), `lib/session-ui-state*.ts`, `components/FileExplorer.tsx`, `lib/subagent-runtime.ts`.
