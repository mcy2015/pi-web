# Fork touchpoints in upstream files

Every change this fork makes to a file that upstream `agegr/pi-web` also has. After merging upstream, re-check each row against the merged file. Keep each touch a registration point (≤ 10 lines; `file-index` ≤ 30) and end it with a `// fork: <module>` comment so a merge conflict shows what it belongs to. Fork-local files are not listed here; they are in [agents/harness.md](agents/harness.md).

Anchors are `personal/main` @ `e2bb5f04` (upstream v0.20.0 merged).

| File | Anchor | What | Lines | Status |
|---|---|---|---|---|
| `lib/rpc-manager.ts` | `:3879-3893` normal-session factory array, next to `createReadOnlyMcpPolicyExtension()` at `:3882` | inline `createExecutionModeGateExtension(...)` (`hidden:true`) | 1–3 | planned (T2) |
| `lib/builtin-extensions.ts` | `:274` `BUILTIN_EXTENSION_NAMES`; `:387` `builtin()` | `+ "plan-files"`, `builtin("plan-files", …)` | ~3 | planned (T6) |
| `app/api/agent/new/route.ts` | `:11` import; `:48` destructure (the rest goes to `session.send`); `:56-59` validation; `:66` `pinnedToolNames`; `:71` entry append after start | take `mode`, map to `toolNames` when absent, record the entry; never sends `/plan start` | 8 | done (T1, 2026-12-01) |
| `lib/file-access.ts` | `:2` import; `:33` after the `getAdditionalAllowedRoots()` loop in `getAllowedFileRoots` | `for (const root of allWorkspaceRoots()) roots.add(root); // fork: workspace-roots` | 2 | done (T7, 2026-12-01) |
| `app/api/file-index/route.ts` | `:107-143` listing | list per workspace root, merged with root prefixes | ≤ 30 | planned (T8) |
| `components/ChatInput.tsx` | `:3794-3854` preset dropdown; before the Tab handling at `:2208` | `<ExecutionModeSelector/>`; Shift+Tab cycle | ~6 | planned (T3) |
| `components/ChatWindow.tsx` | `:1457` `<TodoPanel/>` | `<PlanPanel/>` | ~3 | planned (T5) |
| `components/SettingsUi.tsx` | General blocks | Workspace folders block (`<WorkspaceRootsSettings/>`) | ~4 | planned (T8) |
| `AGENTS.md` | Fork scope section under the title; harness.md in Topic Notes | fork positioning, links | — | done (T0, 2026-12-01) |

Deliberately untouched in Phase 1: `components/AppShell.tsx` (no right-panel tab), `lib/panel-*.ts`, `lib/settings-navigation.ts` (no new section), `lib/session-ui-state*.ts`, `components/FileExplorer.tsx`, `lib/subagent-runtime.ts`.
