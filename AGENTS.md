# Pi Web - Development Notes

## Fork scope (mcy2015/pi-web)

This fork is a personal Agent Development Environment (ADE) built on pi, not the light front end upstream describes. Upstream's out-of-scope list (IDE / Git client / multi-pane / editing) does not apply here, but the fork keeps merging upstream, so:

- New features live in fork-local files (`lib/harness/*`, `app/api/harness/**`, `app/api/sessions/[id]/{mode,plan}/route.ts`, the harness components). Upstream files get registration points only (≤ 10 lines each), listed in [docs/fork-upstream-touchpoints.md](docs/fork-upstream-touchpoints.md); re-check that list after every upstream merge and mark each point with a trailing `// fork: <module>` comment.
- Session state goes in `pi-web:` custom entries; global fork state goes in `~/.pi/pi-web-harness.json`, never in new keys of `~/.pi/pi-web-session-state.json`.
- Approvals are `tool_call` gate extensions (inline factories for security gates, never `builtin()`), never replacements of pi's built-in tools.
- Harness layer notes: [docs/agents/harness.md](docs/agents/harness.md). The plan lives outside the repo (`pi-web-ide-plan.zh-CN.md` in the workspace root).

## Quick Start

```bash
npm run dev   # port 30141
```

Typecheck: `node_modules/.bin/tsc --noEmit` · Lint: `npm run lint`

**Never run `next build` during dev**: it pollutes `.next/` and breaks `npm run dev`.

### Dev server troubleshooting

- First run `lsof -nP -iTCP:30141 -sTCP:LISTEN` and reuse a healthy Pi Web process. A second `next dev` on another port is no workaround: both contend for `.next/dev/lock`.
- A browser-only `Module ... factory is not available` overlay usually means that tab has a stale Turbopack/HMR graph, not a broken server or source. Use the browser's explicit reload, then compare the server log and a direct HTTP/API request.
- Restart only when the failure reproduces from a fresh page and the server-side checks fail too: stop that exact dev process gracefully, move `.next` into a `mktemp -d` backup, restart with `npm run dev`.
- Never fall back to `next dev --webpack`: the dev graph can fail on `undici` imports such as `node:console`. Development uses Turbopack.
- `next dev` may append a generated `BEGIN:nextjs-agent-rules` block to `AGENTS.md`. It is tooling output: check `git status` and keep it out of unrelated commits.

### Upgrading pi

The published pi-web ships no lockfile, so its dependencies resolve afresh on install, and pi up to 1.2.0 linked its own packages with `^` ranges. Install every `@earendil-works/*` package the tree holds, the SDK's own dependencies included (`pi-codemode`, `pi-mcp`, `pi-telemetry`, …), with `npm install --save-exact`, so npm reuses those exact versions for the SDK's ranges. `lib/pi-packages.test.mjs` fails on any pi package that is not pinned that way.

---

## Architecture

- **Browsing** (read-only, no AgentSession): `GET /api/sessions` lists `~/.pi/agent/sessions/`; `GET /api/sessions/[id]` reads the `.jsonl` through SDK `SessionManager` helpers and `lib/session-reader.ts`, or an open wrapper's in-memory `SessionManager`. `GET /api/agent/running` snapshots the running ids.
- **Sending**: `POST /api/agent/[id]` → `startRpcSession()` (`lib/rpc-manager.ts`) creates the AgentSession in-process and its `AgentSessionWrapper` (`lib/agent-session-wrapper.ts`) (`createAgentSessionFromServices()`); `session.send(cmd)` → `session.prompt()`.
- **Events**: `GET /api/agent/[id]/events` streams SSE `data: {...}` from `session.onEvent()`, fed by `session.subscribe()`.
- **`demo/` is frozen**: the GitHub Pages demo keeps its own copies of the UI files, taken in November 2026, and is no longer synced with the app. A change to `components/`, `hooks/` or `lib/` never needs a matching change in `demo/`; leave it alone unless a task is about the demo itself.
- **Product scope**: a light web wrapper around pi, not an IDE or a platform of its own. Before adding a feature, check the out-of-scope list in [CONTRIBUTING.md](CONTRIBUTING.md).
- **Extension compatibility (principle)**: extensions written for the pi CLI must behave the same here. Fix display problems in the web client; never add pi-web-only options or fields to the extension API (`ctx.ui.*` options, `extension_ui_request`). The one exception is a web card's two `pi-web/v1/*` messages on pi's event bus, which the CLI ignores ([ADR 0008](docs/adr/0008-web-plugins.md)); a field the server sets on an event for its own page, which no extension sets or reads (`webCard`), is display, not extension API. pi's TUI (`node_modules/@earendil-works/pi-tui`) is the reference for what an extension asking for something means.

## UI Copy

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

## Bug Fixes

Fix a bug at its cause, reasoning from first principles and established best practice. Do not patch over the symptom.

---

## API Routes

Each route's methods and parameters; code elsewhere is found by name (`ls lib components hooks`) and through the topic notes' file lists.

```
app/share/[code]/page.tsx         GET the public, login-free share page: server component, no API
app/files/page.tsx                GET the file panel as its own route (fork-local, components/FilesPage.tsx; proxy-matched, web password) — ?edit=1 opens the ?path= tab in the CodeMirror editor, ?line=N scrolls the viewer
app/review/page.tsx               GET the diff review as its own route (fork-local, components/ReviewPage.tsx; proxy-matched): changed files by group, the selected file's diff, hunk and file actions through /api/harness/review
app/api/
  sessions/route.ts                GET list all sessions
  sessions/[id]/route.ts           GET/PATCH/DELETE a session
  sessions/[id]/context/route.ts   GET ?leafId=&tail=&before= a page of a leaf's context (tail defaults to 50; before pages upward; leafId defaults to pi's leaf, named in the reply); also answers the session's cwd
  sessions/[id]/export/route.ts    GET exported HTML
  sessions/[id]/share/route.ts     GET share state | POST create/refresh the snapshot | DELETE revoke (lib/share-store.ts)
  shares/route.ts (fork-local)        GET the Settings › Shares list | POST { action: revoke, ids } or { action: renew, sessionId, durationDays }
  sessions/[id]/fork/route.ts      POST copy the session's current branch into a new session, { side: true } a side chat, or { cwd } a session whose folder is gone into that folder (never starts an AgentSession)
  sessions/[id]/mode/route.ts      GET the execution mode { mode, effectiveMode, planEnabled } | PUT { mode } switch it: pin, entry and the /plan start or /plan exit the plan-mode state needs (lib/harness/execution-mode-service)
  sessions/[id]/plan/route.ts      GET the Plan panel's state { status, planMarkdown?, transition?, planFile? } derived from the branch (lib/harness/plan-state)
  sessions/delete/route.ts         POST { ids } delete sessions and their subagents (a project's Delete all sessions); running ones kept
  sessions/stats/route.ts          POST { ids } each session's tokens, cost, tool calls, active time (the agent switcher's rows)
  sessions/[id]/state/route.ts     GET live wrapper state while running
  sessions/ui-state/route.ts       GET/POST sidebar pins, archive, project order and names, read times (set, restore, pin-project, add-projects, move-project, rename-project, read)
  sessions/[id]/auto-name/route.ts POST generate a session title
  auto-title/route.ts (fork-local)   GET { enabled } the switch for naming a session after its first answer (lib/auto-session-title.ts) | PUT { enabled }
  sessions/search/route.ts         GET session search
  agent/new/route.ts               POST { cwd, type: prompt|ensure_session (start only), message?, toolNames?, provider?, modelId?, thinkingLevel? }
  agent/[id]/route.ts              GET state (?systemPrompt=0: without the prompt) | POST any command
  agent/[id]/events/route.ts       GET SSE stream
  agent/[id]/lease/route.ts        POST reset the selected session's idle timer (with or without its stream; never starts one); reply: running, awaitingInput, subagentsActive
  agent/running/route.ts           GET running + awaiting-input session ids, sidebar pins/archive revision, the server's clock
  usage/route.ts                   GET ?range=7|30|90|all the Usage panel's aggregated local session history (lib/usage-aggregate, incremental per-file cache)
  agent/debug/route.ts             GET ?session= the Debug panel's read-only snapshot: wrappers, streams, subagents, MCP, terminals, file watches
  auth/api-key/[provider]/route.ts POST/DELETE stored provider API key
  auth/login/[provider]/route.ts   GET OAuth/device-code SSE | POST manual code
  auth/logout/[provider]/route.ts  POST OAuth logout
  auth/providers/route.ts          GET OAuth and API-key provider lists
  cwd/validate/route.ts            POST validate/select a cwd
  cwd/browse/route.ts              GET browse any readable directory for the cwd picker | POST create child directory
  default-cwd/route.ts             POST create ~/pi-cwd/YYYYMMDD (local date)
  home/route.ts                    GET user home directory
  open-in-explorer/route.ts        GET availability | POST { cwd } open a folder, or { reveal } show an entry in its folder, in the OS file manager (loopback only)
  files/[...path]/route.ts         GET ?type=list|read|download|meta|preview|watch | POST ?type=upload|upload-check|allow-link|mkdir|move|delete|write (the file viewer's in-place edit, ADR 0009) | save (fork-local: the CodeMirror editor tab's save, lib/harness/file-write.ts)
  file-index/route.ts              GET file list for @-mentions
  file-index/browse/route.ts       GET ?cwd=&path= one directory's file and folder names for the @ menu, under the typed prefix | reply { entries, truncated }
  harness/workspace-roots/route.ts GET ?cwd= (or ?projectKey=) a project's extra workspace roots with its projectKey (all of them without either) | PUT/DELETE set or remove them (lib/harness/workspace-roots)
  harness/review/route.ts       GET ?cwd&path&hunks=1 the file's worktree hunks { patch, hunks } | POST { cwd, path, action: stage|unstage|discard|discardHunk, hunkIndex?, confirm? } (lib/harness/git-review)
  git/status/route.ts              GET changed files for a cwd, with per-file additions/deletions vs HEAD
  git/diff/route.ts                GET diff of one changed file
  git/commit/route.ts              POST commit selected changed files, optionally push (fork-local; lib/git-commit)
  git/graph/route.ts               GET the git graph of a folder's history (lib/git-graph, allowed roots checked)
  automations/route.ts             GET automations + recent runs (with the Telegram picklist) | POST preview/create/update/delete/set-enabled/run-now (lib/automations/*)
  worktrees/route.ts               GET/POST/DELETE git worktrees
  terminal/route.ts                POST create a terminal session
  terminal/[id]/route.ts           GET { id, cwd } (404 once closed; stream at [id]/events) | POST input/resize | DELETE kill
  mcp/route.ts                     GET [?cwd=] Settings › MCP overview, files only | POST add/enable/disable/remove/undo/set-enabled/set-exposure/set-in-project/sign-out
  mcp/test/route.ts                POST { scope, name, cwd? } test one server once (entry read from its file)
  mcp/sign-in/route.ts             POST { scope, name, cwd? } start or join an OAuth sign-in
  mcp/sign-in/[flowId]/route.ts    GET flow state (polled) | POST { redirectUrl } | DELETE cancel
  project-trust/route.ts           GET trust status + project .pi/mcp.json servers (files only) | POST trust, rebuild the cwd's wrappers
  tools/settings/route.ts          GET/PUT defaultTools switches: PowerShell (Windows), Code mode automatic/always; codemode.mode, codemode.inlineBudget
  notices/route.ts                 GET/PUT { key, shown } pi's global notices.* (Settings › General)
  http-proxy/route.ts              GET global httpProxy state and sources | PUT { enabled, httpProxy? } save and apply
  queue-modes/route.ts             GET/PUT pi's global steeringMode and followUpMode (Settings › General), applied to open sessions
  models/route.ts                  GET ?cwd= { models, modelList, defaultModel, … }
  models/enabled/route.ts          GET/PUT enabledModels switches
  models/default/route.ts          PUT default model / reasoning level for new sessions
  models/refresh/route.ts          POST fetch provider catalogs from pi.dev on demand
  models-config/route.ts           GET/PUT ~/.pi/agent/models.json
  models-config/catalog/route.ts   GET models.dev pricing presets
  models-config/discover/route.ts  POST fetch a configured provider's upstream model list
  models-config/test/route.ts      POST test a configured model/provider
  plugins/route.ts                 GET/POST package plugin management
  plugins/check/route.ts           POST check plugin package updates
  skills/route.ts                  GET/PATCH loaded skills, disable-model-invocation
  skills/content/route.ts          GET one loaded skill's bounded Markdown source, or ?document= a Markdown file in its folder
  skills/install/route.ts          POST install skills via npx skills add
  skills/search/route.ts           POST skills.sh search
  subagents/settings/route.ts      GET/PUT built-in subagent switch and maxConcurrent
  web-auth/route.ts                GET status | POST login | DELETE logout (browser password)
  channels/route.ts                GET the Channels status (token as a last-4 hint) | POST set/remove token, enable, default cwd, allow/remove chat, per-chat cwd, test send (lib/telegram/*)
  provider-usage/query/route.ts    POST provider usage quotas
  push/config/route.ts             GET VAPID public key
  push/subscribe/route.ts          POST register a push subscription
  app-update/route.ts              GET current vs latest published pi-web version
  web-plugins/route.ts             GET ?session=&cwd= the session's web card tools | &tool= one card's module | ?session=&request= an open command card's module (ADR 0008)
```

## Fork-local Files

Modules upstream `agegr/pi-web` does not have; everything else is found by name and through the topic notes.

```
lib/
  share-store.ts             pi-web-shares.json: one share per session, locked atomic writes, corrupt file set aside
  share-snapshot.ts          the frozen projection a share serves: active branch, inline media, 25 MB cap
  share-types.ts             client-safe share types and the share-code pattern
  telegram/                  the Telegram channel: bot-api (fetch Bot API client, sendRichMessage), config-store (pi-web-channels.json + state, one section per channel, locked atomic writes, legacy pi-web-telegram.json migrated once), message-text (4096 chunking, Markdown→Telegram HTML, pipe-table detection → vertical lists, rich-Markdown underscore protection), rich-send (outgoing replies: rich message → HTML → plain, returns the sent message ids), session-bridge (chat↔pi session), briefings (automation briefings recorded per chat: the next dispatched turn quotes the unseen ones, a reply to an announce quotes that one), menus (inline-keyboard scaffolding: `m:` callback encoding + pending-menu registry), command-model (/model, /think), command-reply (/reply), command-project (/project), prefs (per-chat reply modes: stream/final/tools in the state file), model-listing (cached model list mirroring /api/models), runtime (long-poll singleton restarted with the config)
  automations/               scheduled tasks: cron-schedule (zero-dep wall-clock cron + tz, DST-safe), store (pi-web-automations.json: definitions + capped run history, notify channels, startup reaping of stale running runs), runner (30s ticker singleton, reaps interrupted runs on boot, fires isolated sessions, records sessionId early, waits for prompt_done/shutdown, skips when busy, no catch-up), archive (a finished run's session archived through the sidebar's own state when the automation's archiveSession is on), notify (OpenClaw-style announce: a finished run's full reply to each Telegram target, recorded as a quotable briefing in the channels state)
  todo-extension.ts         builtin:todo — TodoWrite/TodoRead snapshot tools, details envelope, branch replay, rpiv-todo suppression
  todo-panel-prefs.ts       per-browser collapsed state of the todo panel
  todo-state.ts             client-safe: newest todo snapshot derived from tool results (built-in envelope + legacy rpiv list)
  bash-written-files.ts     conservative shell parsing: the files a command writes (redirects, tee, touch, mv/cp, sed -i, truncate, dd of=)
  subagent-written-files.ts a settled subagent's written files, fetched from its own transcript and cached per session id
  harness/                   the fork's harness layer (docs/agents/harness.md): execution-mode-state / execution-mode-service (the `pi-web:execution-mode` entry and mode switches), execution-mode-policy / execution-mode-extension (the `tool_call` approval gate), plan-state (plan-mode status read from the session), harness-settings-file (`~/.pi/agent/pi-web-harness.json`), workspace-roots + workspace-index (extra roots that join the file allow-list and the `@` index), plan-files-extension (the built-in that writes approved plans to <cwd>/.pi/plans/), file-write (the `POST /api/files ?type=save` save: lstat-only, 409 on a version mismatch; `write` is upstream's in-place edit since v0.21.0), file-write-client + file-editor-state (the editor's client and pure state machine), git-review (the review actions and their authorization chain), plan-question-extension / -answers / -questionnaire / -prefer (the named inline extension that takes over plan_mode_question in web sessions and adds ask_user on every mode: pi-plan-mode's and pi-ask-user's schemas and details, one ADR 0008 card in public/web-cards/plan-question/ laid out as ZCode's elicitation dialog, a pi-tui fallback), i18n-*.json
  review-patch.ts            git diff raw text split into header and hunks; one hunk rebuilt for `git apply -R` (docs/agents/harness.md)
  review-status.ts           client-safe: which review groups a git status entry belongs to, whether hunk actions apply (UI copy merged into the locale packages by scripts/merge-harness-i18n.mjs)
components/
  ExecutionModeSelector.tsx    the composer's mode chip and menu (desktop dropdown, phone bottom sheet)
  PlanPanel.tsx                 the plan-mode bar above the composer: status, actions, the plan, the plan file link (hooks/usePlanState.ts, lib/plan-panel-prefs.ts)
  WorkspaceExplorer.tsx         the /files page's tree: one FileExplorer per workspace root
  WorkspaceRootsSettings.tsx    Settings › General › Workspace folders
hooks/
  useExecutionMode.ts          the mode controller: reads and switches the session's mode, sends the /plan command the server left to the client, the new-session preference
components/
  AutomationsConfig.tsx         Settings › Automations: task list with next-run badges, schedule editor (cron/every/at + live preview), prompt, history linking into each run's session
  GitGraphPanel.tsx           the git graph tab's view (lib/git-graph-layout draws the lanes)
  ChannelsConfig.tsx            Settings › Channels: the shared split view; Telegram's pane: token (write-only, last-4 hint), enable switch, default cwd, chat allowlist with one-click pairing
  UsagePanel.tsx                 the Usage top panel beside Debug (Usage button): read-only aggregates of the local session history — stats, trend chart, heatmap, bar lists (charts in components/usage-charts.tsx, data from lib/usage-aggregate.ts)
  SharePanel.tsx             session row's Share menu body: disclosure, link, copy/refresh/stop
  SharedSessionView.tsx      the public /share/<code> page's read-only view (MessageView reused, passive props only)
  TodoPanel.tsx            the session's todo list above the composer: collapsed summary bar, expandable read-only checklist
  FilesPage.tsx            the fork-local /files route: FileExplorer + the right panel's tab machinery (file and terminal tabs), state in components/files-page-state.ts
hooks/
  useSubagentWrittenFiles.ts per subagent session id, the child's written files (cached; arrives a moment after the turn ends)
  useGitFileStats.ts       per-file +n −m working-tree counts for written-file chips: one /api/git/status fetch per cwd per 10 s
public/
  web-cards/plan-question/card.ts   the plan-question inline extension's ADR 0008 web card for both ask_user and plan_mode_question (lib/harness/plan-question-extension.ts opens the ctx.ui.custom request it claims), in ZCode's elicitation layout — pill, pager, borderless rows, the own answer as the last row, Dismiss / Continue / Submit: one self-contained module — no imports, erasable TypeScript, old Safari 16.2 syntax — served from public/ for `<inline:plan-question>`; its wording follows navigator.language
```

---

## Topic Notes

Design decisions and traps live in `docs/agents/`, one note per area. Read every note whose files a change touches before making it. Add new notes to the area's file, not here.

- [sessions.md](docs/agents/sessions.md): AgentSession lifecycle, `!` commands, fork and branching, session file reads and rewrites, SSE reconnect and running state, history caches, the Debug panel. Files: `lib/rpc-manager.ts`, `lib/agent-session-wrapper.ts`, `lib/extension-ui-host.ts`, `lib/extension-frame.ts`, `lib/rpc-session-lifecycle.ts`, `lib/startup-issues.ts`, `lib/session-reader.ts`, `lib/session-fork*.ts`, `lib/session-file-write.ts`, `lib/session-delete.ts`, `lib/normalize.ts`, `lib/types.ts`, `lib/image-content.ts`, `lib/idle-message-read.ts`, `lib/session-view-cache.ts`, `lib/session-view-prefetch.ts`, `lib/highlight-queue.ts`, `hooks/useAgentSession.ts`, `hooks/useExtensionUi.ts`, `hooks/useSessionEventStream.ts`, `app/api/agent/**`, `app/api/sessions/**`, `components/BranchNavigator.tsx`, `lib/debug-*.ts`, `lib/chat-toolbar-feed.ts`, `lib/agent-events.ts`, `app/debug-panel.css`, `app/session-info.css`, `lib/stream-client.ts`, `lib/page-stream-registry.ts`, `lib/page-debug.ts`, `lib/file-watch-registry.ts`, `components/DebugPanel.tsx`, `components/debug-panel-state.ts`.
- [chat-transcript.md](docs/agents/chat-transcript.md): the chat transcript's rendering (messages, tool cards and their SSE events, Markdown, code, math, diagrams, notices, streaming, turn grouping, row performance) and the composer's focus and auto-grow. Files: `components/MessageView.tsx`, `lib/message-display.ts`, `lib/message-keys.ts`, `lib/patch.ts`, `components/FileViewer.tsx` (diffs), `lib/file-viewer-source.ts`, `components/MarkdownBody.tsx`, `lib/markdown.ts`, `lib/markdown-blocks.ts`, `lib/streaming-message.ts`, `hooks/useStreamingSelector.ts`, `hooks/useSkipOffscreenRows.ts`, `lib/turn-duration.ts`, `lib/tool-clock.ts`, `lib/tool-fields.ts`, `components/MermaidBlock.tsx`, `components/SvgBlock.tsx`, `lib/prism-languages.ts`, `lib/prism-language-table.ts`, `hooks/usePrismLanguages.ts`, `components/CodemodeToolView.tsx`, `components/ExpandableBlock.tsx`, `components/ExtensionStatusBar.tsx`, `components/ExtensionWidgets.tsx`, `components/CustomUiKeyInput.tsx`, `lib/extension-ui-theme.ts`, `components/AnsiText.tsx`, `lib/transcript-notices*.ts`, `lib/notice-queue.ts`, `hooks/useNoticeQueue.ts`, `components/TranscriptNotices.tsx`, `app/api/notices/**`, `lib/draft-store.ts`, `components/ChatWindow.tsx`, `lib/chat-lazy-load.ts`, `lib/chat-drop.ts`, `hooks/useTranscriptScroll.ts`, `components/ChatInput.tsx`, `lib/composer-*.ts`, `hooks/useTokenMenu.ts`, `lib/file-fuzzy.ts`, `lib/at-path.ts`, `hooks/useDebouncedQuery.ts`.
- [session-sidebar.md](docs/agents/session-sidebar.md): the session sidebar (project groups, pins, archive, rows, toolbar and layouts), session search, the new-session bar, `#` session mentions, a session or folder that is gone. Files: `lib/session-tree.ts`, `lib/session-ui-state*.ts`, `lib/unread-markers.ts`, `hooks/useDropReadMarks.ts`, `lib/user-attention.ts`, `lib/sidebar-prefs.ts`, `lib/sidebar-actions.ts`, `lib/forget-requested-cwd.ts`, `lib/panel-tab-order.ts`, `lib/sidebar-menus.ts`, `lib/sidebar-open.ts`, `lib/session-links.ts`, `lib/session-search*.ts`, `lib/session-reference*.ts`, `lib/session-markdown.ts`, `lib/session-fuzzy.ts`, `lib/session-drag.ts`, `components/SessionReferenceBlock.tsx`, `components/open-session-context.ts`, `lib/favicon-badge.ts`, `lib/new-session-context.ts`, `lib/initial-navigation.ts`, `lib/tab-session.ts`, `hooks/useSessionUiState.ts`, `hooks/useSessionCatalog.ts`, `hooks/useWorktreeListing.ts`, `hooks/useCustomProjectPath.ts`, `hooks/useSidebarMotion.ts`, `hooks/useGroupDrag.ts`, `hooks/useFilesPlacement.ts`, `hooks/useResizablePanel.ts`, `components/SessionSidebar.tsx`, `components/PiWebTitle.tsx`, `components/SessionTree.tsx`, `components/SidebarMenu.tsx`, `components/SidebarToast.tsx`, `components/SidebarIcons.tsx`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/WorktreeCreateForm.tsx`, `handleNewSession`, `handleSelectSession` and the bar's handlers in `components/AppShell.tsx`.
- [tools.md](docs/agents/tools.md): tool presets and Chat only, exact system prompts, tool exposure, the codemode / tool-search / mcp built-ins, the read-only MCP policy, the Code mode and PowerShell switches. Files: `lib/tool-presets.ts`, `lib/tool-preset-preference.ts`, `lib/chat-only.ts`, `lib/exact-system-prompt.ts`, `lib/builtin-extensions.ts`, `lib/mcp-read-only-policy.ts`, `lib/codemode-settings.ts`, `lib/powershell-settings.ts`, `lib/global-settings-file.ts`, `app/api/agent/new/route.ts`, `app/api/tools/settings/route.ts`, tool selection in `lib/rpc-manager.ts` and `lib/agent-session-wrapper.ts`, `app/system-panels.css`.
- [mcp-runtime.md](docs/agents/mcp-runtime.md): the per-session MCP host and `/mcp` in the composer. Files: `lib/mcp-host.ts`, `lib/mcp-transport.ts`, `lib/mcp-status.ts`, `lib/mcp-command.ts`, `lib/mcp-config-key.ts`, MCP wiring in `lib/rpc-manager.ts`, `lib/agent-session-wrapper.ts` and `lib/builtin-extensions.ts`, `/mcp` handling in `hooks/useAgentSession.ts`.
- [mcp-settings.md](docs/agents/mcp-settings.md): Settings › MCP: reads that run nothing, masking, row states and notices, the Code mode choice, trust, every `mcp.json` write and undo. Files: `app/api/mcp/route.ts`, `app/api/project-trust/route.ts`, `lib/mcp-config-read.ts`, `lib/mcp-config-file.ts`, `lib/mcp-override.ts`, `lib/mcp-undo.ts`, `lib/mcp-secrets.ts`, `lib/mcp-server-display.ts`, `lib/mcp-json-error.ts`, `lib/project-trust.ts`, `lib/regular-file.ts`, `lib/stacked-dialog.ts`, `lib/settings-navigation.ts`, `components/McpConfig.tsx`, `components/mcp-config-helpers.ts`, `components/ProjectTrustDialog.tsx`, `components/SettingsPanel.tsx`.
- [mcp-test-sign-in.md](docs/agents/mcp-test-sign-in.md): Settings › MCP Test and OAuth sign-in / sign-out. Files: `app/api/mcp/test/**`, `app/api/mcp/sign-in/**`, `lib/mcp-test.ts`, `lib/mcp-entry-request.ts`, `lib/mcp-status.ts`, `lib/mcp-sign-in.ts`, `lib/mcp-sign-out.ts`, `components/McpSignIn.tsx`, `components/mcp-sign-in-helpers.ts`, `components/OAuthPastePanel.tsx`.
- [mcp-add.md](docs/agents/mcp-add.md): Settings › MCP add pane and the paste importer. Files: `lib/mcp-add.ts`, `lib/mcp-import*.ts`, `lib/shell-words.ts`, fresh-folder trust in `lib/project-trust.ts`, `components/McpAddServer.tsx`, `components/mcp-add-helpers.ts`, the `add` action of `app/api/mcp/route.ts`.
- [models.md](docs/agents/models.md): default model and reasoning level, provider catalogs and credentials, `enabledModels`, the models.json editor. Files: `hooks/useSessionModels.ts`, `app/api/models/**`, `app/api/models-config/**`, `app/api/auth/**`, `lib/model-runtime.ts`, `lib/default-preferences.ts`, `lib/model-scope.ts`, `lib/enabled-models*.ts`, `lib/model-context.ts`, `lib/model-image-limits.ts`, `lib/model-provider-check.ts`, `lib/model-catalog-refresh.ts`, `lib/deferred-provider-models.ts`, `lib/provider-listing*.ts`, `components/ModelsConfig.tsx`, `components/EnabledModelsSection.tsx`, `components/ModelContextWindow.tsx`, `components/ModelSelector.tsx`, `components/SelectorRow.tsx`.
- [files-and-access.md](docs/agents/files-and-access.md): the `/api/files` allow-list (the security boundary), worktrees and project grouping, the file tree, new folder / rename / move / delete, in-place text editing (ADR 0009), uploads and chat drops, file previews, web password throttling. Files: `app/api/files/**`, `app/api/cwd/**`, `app/api/worktrees/**`, `app/api/file-index/**`, `app/api/web-auth/**`, `proxy.ts`, `lib/path-security.ts`, `lib/file-access.ts`, `lib/linked-directory.ts`, `lib/session-file-references*.ts`, `lib/path-listing.ts`, `lib/file-tree-visibility.ts`, `lib/file-tree-expansion.ts`, `lib/file-upload-client.ts`, `lib/file-manage.ts`, `lib/file-manage-client.ts`, `lib/text-edit*.ts`, `lib/text-editor.ts`, `lib/file-drafts.ts`, `components/FileTextEditor.tsx`, `lib/file-version.ts`, `lib/file-languages.ts`, `lib/file-viewer-source.ts`, `lib/chat-drop.ts`, `lib/html-sandbox-polyfill.ts`, `lib/worktree.ts`, `hooks/useWorktreeListing.ts`, `hooks/useCustomProjectPath.ts`, `lib/paths.ts`, `lib/auth-throttle.ts`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/FileExplorer.tsx`, `hooks/useFileWatch.ts`, `lib/delimited-table.ts`, `components/DelimitedTable.tsx`, the table branch of `components/FileViewer.tsx`, `hooks/useDragDrop.ts`, `components/DirectoryPicker.tsx`.
- [settings-ui.md](docs/agents/settings-ui.md): General settings, the Plugins and Skills routes, sidebar group switches, the shared `SettingsUi` blocks. Files: `app/api/plugins/**`, `app/api/skills/**`, `app/api/queue-modes/**`, `lib/skills-service.ts`, `components/SettingsUi.tsx`, `components/settings-ui-helpers.ts`, `components/SkillsConfig.tsx`, `components/PluginsConfig.tsx`, `hooks/useFilesPlacement.ts`, `lib/settings-draft.ts`; also before adding a settings section or add pane.
- [side-sessions.md](docs/agents/side-sessions.md): side chats (ADR 0007): the fork copy, the tool allow-list, the hidden boundary message, the shared tab, usage. Files: `lib/side-session.ts`, `lib/session-fork.ts`, `lib/session-family.ts`, `lib/session-delete.ts`, `lib/session-reader.ts`, side handling in `lib/rpc-manager.ts` and `lib/agent-session-wrapper.ts`, `app/api/sessions/[id]/fork/route.ts`, `app/api/sessions/stats/route.ts`, `components/SessionChatPanel.tsx`, `components/TabBar.tsx`, `components/AgentSessionPanel.tsx`, `components/ChatInput.tsx`, `components/QuoteSelectionPopover.tsx`, `hooks/useAgentSession.ts`, `lib/side-chat-client.ts`, side handling in `components/AppShell.tsx`.
- [subagents.md](docs/agents/subagents.md): the built-in subagent setting, profiles, run status, completion notifications, the subagent tab, the Agents strip. Files: `lib/subagent*.ts`, `app/api/subagents/**`, `components/AgentsConfig.tsx`, `components/agents-config-helpers.ts`, `components/SessionChatPanel.tsx`, `components/AgentMiniStrip.tsx`, `lib/agent-strip-lock.ts`, `components/LockToggle.tsx`.
- [web-plugins.md](docs/agents/web-plugins.md): web cards for extension tools and commands (ADR 0008): registration and claims on the session's event bus, the card's root and module, the sandboxed frame, the fallback, a command card's placement and its right-panel tab. Files: `lib/web-plugins.ts`, `lib/web-card-shell.ts`, `app/api/web-plugins/**`, `components/WebCardFrame.tsx`, `components/PluginToolCard.tsx`, `components/PluginUiCard.tsx`, `components/LongLivedUiTab.tsx`, `lib/long-lived-ui-feed.ts`, `components/web-card-context.ts`, `hooks/useWebCards.ts`, `examples/pi-ask-user/**`, `examples/pi-tic-tac-toe/**`, the web card parts of `lib/rpc-manager.ts` and `lib/extension-ui-host.ts`, `hooks/useAgentSession.ts`, `hooks/useExtensionUi.ts`, `components/ChatWindow.tsx` (the floating panel, the tab feed) and `components/AppShell.tsx` (the `extension:` tabs), and `ToolCallBlock` in `components/MessageView.tsx`.
- [client-platform.md](docs/agents/client-platform.md): global shortcuts, hover and opening motion, the mobile keyboard and viewport, the terminal (shell, keys, paste, theme, font size), the completion sound, the launcher. Files: `hooks/useKeyboardShortcuts.ts`, `hooks/useViewportHeight.ts`, `lib/composer-paste.ts`, `hooks/useAudio.ts`, `lib/done-chime.ts`, the Motion block of `app/globals.css`, `applyDomTheme()` in `hooks/useTheme.ts`, `terminalShell()` in `lib/terminal-manager.ts`, `components/TerminalExtraKeys.tsx`, `lib/terminal-extra-keys.ts`, `lib/terminal-touch-paste.ts`, `lib/terminal-theme.ts`, `hooks/useTerminalTheme.ts`, `terminalFontSize()` in `hooks/useChatAppearance.ts`, the keyboard-open CSS, `bin/browser-opener.js`, the browser opening in `bin/pi-web.js`, `bin/process-lifecycle.js`, `lib/server-process.ts`.
- [channels.md](docs/agents/channels.md): the Telegram channel's outgoing pipeline: rich messages (Bot API 10.1 tables) → Telegram HTML (tables as vertical lists) → plain text; the rich-Markdown underscore trap; the streaming preview's rich finalize. Files: `lib/telegram/bot-api.ts`, `lib/telegram/message-text.ts`, `lib/telegram/rich-send.ts`, `lib/telegram/runtime.ts`, `lib/automations/notify.ts`.
- [todo.md](docs/agents/todo.md): the built-in todo list: TodoWrite/TodoRead snapshot tools, the details envelope, per-session branch replay, rpiv-todo plugin suppression, client-side snapshot derivation and the read-only panel above the composer. Files: `lib/todo-extension.ts`, `lib/todo-state.ts`, `lib/todo-panel-prefs.ts`, `components/TodoPanel.tsx`, the mounts in `components/ChatWindow.tsx` (which `components/SessionChatPanel.tsx` reuses in its panel) and `components/SharedSessionView.tsx`, `BUILTIN_EXTENSION_NAMES` in `lib/builtin-extensions.ts`, the `extensionsOverride` chain in `lib/rpc-manager.ts`.
- [harness.md](docs/agents/harness.md): the fork's harness layer: execution modes (the `pi-web:execution-mode` entry, the `tool_call` approval gate), the Plan panel and plan files (the `plan-mode-state` protocol of `@narumitw/pi-plan-mode`, `.pi/plans/`), workspace roots (`~/.pi/pi-web-harness.json`). Files: `lib/harness/*`, `components/ExecutionModeSelector.tsx`, `components/PlanPanel.tsx`, `components/WorkspaceExplorer.tsx`, `components/WorkspaceRootsSettings.tsx`, `app/api/harness/**`, `app/api/sessions/[id]/{mode,plan}/route.ts`, the registration points in `lib/rpc-manager.ts`, `lib/builtin-extensions.ts`, `lib/file-access.ts`, `app/api/file-index/route.ts`, `app/api/agent/new/route.ts`, `components/ChatInput.tsx`, `components/ChatWindow.tsx`, `components/SettingsPanel.tsx`.

---

## Old Safari (iOS 16.2)

- `/` renders entirely on the client, so one script chunk the browser cannot parse is a blank page. Next 16 targets Safari 16.4+; the `browserslist` in `package.json` lowers Safari and iOS to 16.2 so SWC turns class `static {}` blocks into private static fields. That covers Next's client runtime; other node_modules keep their syntax unless listed in `transpilePackages` (mermaid and `@mermaid-js/parser` are, for their lazy diagram chunks). Keep the other browserslist entries at Next's defaults.
- Never write a RegExp lookbehind (`(?<=`, `(?<!`) in client code: SWC cannot downlevel it and Safari parses it only from 16.4. `lib/markdown.ts` emulates its leading lookbehinds with `replaceNotPrecededBy()`. A lookbehind built at runtime (`new RegExp("(?<=…)")` in `try`) fails only when run; that is how `lib/gfm-autolink-email-loader.cjs` fixes `mdast-util-gfm-autolink-literal`'s email regex. The loader is registered for webpack and Turbopack in `next.config.ts` and fails the build if that regex changes upstream.

## Pi Session File Format

Location: `~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"/abs/path/to/parent.jsonl"}
{"type":"model_change","id":"<8hex>","parentId":null,"provider":"zenmux","modelId":"claude-sonnet-4-6","timestamp":"..."}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"user","content":"..."}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"assistant","content":[...],...}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"toolResult","toolCallId":"...","content":[...]}}
{"type":"compaction","id":"<8hex>","parentId":"<8hex>","summary":"...","firstKeptEntryId":"<8hex>","tokensBefore":N}
{"type":"session_info","id":"...","parentId":"...","name":"user-defined name"}
```

`SessionContext.entryIds[]` parallels `messages[]`: each displayed message's `.jsonl` entry id, used for fork and navigate_tree.

## CSS Variables (`app/globals.css`)

```
--bg --bg-panel --bg-hover --bg-selected --border
--text --text-muted --text-dim
--accent --user-bg --tool-bg
--danger --warning --success
--font-mono
```

Status text, icon strokes and borders use `--danger` / `--warning` / `--success` (Tailwind: `text-danger`, …), never a literal red, amber or green: each theme's value is readable on its background, and on a diff line's tint over it. A background under white text keeps its own color, since a light token there would not read. `app/status-color-contrast.test.mjs` checks both: the contrast per theme, and that no component sets a status color literally.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
