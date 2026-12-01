# Harness layer (fork-local)

The fork's agent-harness features on top of pi: execution modes, the Plan panel with plan files, and workspace roots. Plan and decisions live outside the repo (`pi-web-ide-plan.zh-CN.md` in the workspace root). Upstream touchpoints: [../fork-upstream-touchpoints.md](../fork-upstream-touchpoints.md).

## State

- **Session entries** carry a `version` field and are read like `readSessionToolSelection` in `lib/session-tool-selection.ts` (latest valid entry on the branch wins): `pi-web:execution-mode` `{ version: 1, mode }`; Phase 1.5 adds `pi-web:execution-mode-allowlist`.
- **Global file** `~/.pi/pi-web-harness.json` (`lib/harness/harness-settings-file.ts`): `{ version: 1, workspaceRoots?: { [projectKey]: string[] }, planDir?: string, trustedChecks?: string[] }`, unknown keys preserved, written with `writePrivateFileAtomicSync` (0600) under a `proper-lockfile` lock. Never add keys to `~/.pi/pi-web-session-state.json`.
- **Plan state is read, never written.** It follows `@narumitw/pi-plan-mode`'s session protocol: custom entry `plan-mode-state` whose data is `PlanModeState` (`enabled`, `latestPlan`, `awaitingAction`, `savedPlan.plan`, `activeImplementation.plan`, …; no top-level version), custom message `plan-mode-transition` with `details.mode`, and the `plan_mode_complete` tool result `details` `{ version: 1, source: "plan_mode_complete", plan }`. Unknown shapes read as `unknown`, never throw.

## Execution modes

| Mode | Tool pin | Approval gate | Plan |
|---|---|---|---|
| `default` | none (follows `defaultTools`) | none | off |
| `ask` | `PRESET_READ_ONLY` | gate asks for `bash`, `powershell`, `Agent`, non-readOnly MCP | off |
| `plan` | `PRESET_READ_ONLY` + `bash` | plan-mode's own policy plus the gate in confirm mode | on |
| `confirm` | none | gate asks for `edit`/`write`, non-whitelisted shell, `Agent`, non-readOnly MCP | off |
| `auto-edit` | none | like `confirm` but `edit`/`write` pass | off |
| `full` | none | none | off |

The gate is an inline extension (`hidden: true`) in the normal session's factory array, never `builtin()`, and is not injected into subagent sessions: spawning a subagent is itself confirmed in the parent. Switching modes appends the entry, applies the pin through `setRpcSessionTools`, and sends `/plan start` / `/plan exit` only when the plan-mode state requires it (`/plan exit` clears a saved plan, so it is never sent while a plan is merely saved or being implemented). The displayed mode is `plan` whenever plan-mode is active, whatever the user's selection says.

The shell classifier has one pass path: every pipeline segment's first word is in the read-only whitelist (or `trustedChecks`), and the whole command has no `$(…)`, backticks or `<(…)`, and redirects only to `/dev/*`. Everything else asks. `powershell` always asks in gated modes. This is a policy guard, not a sandbox.

## Plan panel and plan files

`lib/harness/plan-state.ts` derives `off | planning | ready | saved | implementing | unknown` from the entries above. The panel (`components/PlanPanel.tsx`) is mounted beside `TodoPanel` in `ChatWindow`, acts through `/plan …` prompts, and opens the plan file as a normal file tab. The built-in `plan-files` extension writes an approved plan to `<cwd>/.pi/plans/<YYYY-MM-DD>_<sessionId>.md` (front-matter: session, date, status, source) and updates the status when it is saved or moves to implementation. `.gitignore` is left to the project.

## Workspace roots

`workspaceRoots` maps a project key (`lib/project-identity.ts`) to extra directories that join `getAllowedFileRoots()`. `/files` shows one `FileExplorer` per root through `components/WorkspaceExplorer.tsx` without changing `FileExplorer`; the sidebar file panel stays single-root; the `@` index lists every root. Nothing is added automatically: roots are added explicitly in Settings › General › Workspace folders and are auditable and removable there.

## Files

W1 (2026-12-01):

- `lib/harness/execution-mode-state.ts` — the `pi-web:execution-mode` entry (`{ version: 1, mode }`): `readSessionExecutionMode` (latest valid entry on the branch wins, malformed ones skipped), `appendSessionExecutionMode` (`sessionManager.appendCustomEntry`), `parseExecutionMode`, `executionModeToolNames` (`ask` → `PRESET_READ_ONLY`, `plan` → `PRESET_READ_ONLY` + `bash`, the other modes pin nothing).
- `lib/harness/execution-mode-service.ts` — `planTransitionCommand(entries, next)` reads the newest `plan-mode-state` entry's `enabled` and asks for `/plan exit` only while it is `true` (saved and implementing plans survive a switch); `effectiveMode`; `getSessionExecutionMode` (live manager or file, as `sessions/[id]`); `setRpcSessionExecutionMode` applies the pin first through `setRpcSessionTools` (only when it differs — a refused switch leaves no entry), then appends the entry, then sends `/plan start` / `/plan exit` to a live session or returns it unsent as `planCommandSent: false`; `recreated` reports a rebuilt wrapper (Chat-only boundary), the client reopens its stream as after `set_tools`.
- `app/api/sessions/[id]/mode/route.ts` — GET `{ mode, effectiveMode, planEnabled }`; PUT `{ mode }` → `{ mode, recreated, planCommand?, planCommandSent }`, 400 on an invalid mode, 404 on an unknown session.
- `app/api/agent/new/route.ts` (registration point) — body `mode?` pins the mode's tools when `toolNames` is absent and records the entry after start; the client sends any `/plan start` itself.
- `lib/harness/plan-state.ts` — plan-mode status derived, never written: the newest `plan-mode-state` entry (`planning` while enabled without a plan, `ready` when awaiting action with `latestPlan`, `saved`, `implementing`), the newest `plan_mode_complete` tool result (`details { version: 1, plan }`, not an error) as the fallback, `unknown` for shapes it cannot read; `transition` is the newest `plan-mode-transition` message's `details.mode`. `findPlanFile(cwd, sessionId, planDir = ".pi/plans")` returns the newest `*_<sessionId>.md` there (mtime, then name). Server-side only (`node:fs`): client code takes the types.
- `app/api/sessions/[id]/plan/route.ts` — GET `{ status, planMarkdown?, transition?, planFile? }`; 404 when the session is gone.
- `lib/harness/harness-settings-file.ts` — `<agentDir>/pi-web-harness.json` (`PI_WEB_HARNESS_SETTINGS` redirects it, tests use that): `readHarnessSettings` (missing → `{ version: 1 }`; a corrupt or non-object file is set aside as `.corrupt-<ts>` and the defaults returned), `updateHarnessSettings(mutate)` under a `proper-lockfile` sync lock writing with `writePrivateFileAtomicSync` (0600); a lock held elsewhere throws `HarnessSettingsLockedError` (routes answer 503). Synchronous by design: no await between lock, read, write and unlock.
- `lib/harness/workspace-roots.ts` — `getWorkspaceRoots` / `setWorkspaceRoots` (absolute, `~` expanded, resolved, an existing directory, deduplicated by project identity key; an empty list removes the key) / `removeWorkspaceRoots` / `listWorkspaceRoots`; `allWorkspaceRoots()` is the union in `normalizeSlashes` form with a 5 s memory that every write and `invalidateAllowedRootsCache()` reset (the latter also empties `lib/file-access.ts`'s allowed-roots cache). `lib/file-access.ts` (registration point) adds the union to `getAllowedFileRoots()`.
- `app/api/harness/workspace-roots/route.ts` — GET `?projectKey=` → `{ roots }`, without it `{ rootsByKey }`; PUT `{ projectKey, roots }` (400 invalid, 503 locked) and DELETE `{ projectKey }` invalidate the allowed-roots cache.

Remaining (T2 gate, T3 selector, T5 plan panel, T6 plan files, T8 explorer and settings) as they land.
