import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

// Reached through SettingsUi, the panel's layout modules are CSS; under node each answers its class names as themselves.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export default new Proxy({}, { get: (_, key) => String(key) });",
    };
  },
});

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const {
  MCP_FORM_PATH,
  McpEditUndoNotice,
  McpKeptSecretsNotice,
  mcpEditUndoTransition,
  mcpForgetFailureText,
  mcpFormFailureText,
  mcpKeptSecretAdd,
  mcpKeptSecretClear,
  mcpKeptSecretKey,
  mcpKeptSecretTransition,
  postMcpForget,
  postMcpFormUndo,
} = await jiti.import("./mcp-secret-notices.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const { translateMessage } = await jiti.import("@/lib/i18n/format.ts");

const h = React.createElement;
const messages = enLocale.messages;
const m = (key, params = {}) => messages[key].replace(/\{(\w+)\}/g, (_, name) => params[name]);
/** The `t` the components use under node: the English pack. */
const t = (key, params) => translateMessage("en", key, { en: messages }, params);

function render(element) {
  return renderToStaticMarkup(h(I18nProvider, null, element));
}

function decode(html) {
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** The text of the markup, tags dropped, entities decoded. */
function text(html) {
  return decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

const A = { service: "pi-web.mcp.github.7f3a2c", account: "headers.Authorization" };
const B = { service: "pi-web.mcp.github.a1b2c3", account: "env.API_KEY" };
const PATH = "/Users/me/.pi/agent/mcp.json";

/** A fetch that answers `status` with `body`, and records what it was asked. */
function fetchAnswering(status, body) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init: { ...init, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body } });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, calls };
}

// ---------------------------------------------------------------------------
// Kept secrets: pure state
// ---------------------------------------------------------------------------

test("a kept item is keyed by service and account", () => {
  assert.equal(mcpKeptSecretKey(A.service, A.account), `${A.service}\0${A.account}`);
  assert.notEqual(mcpKeptSecretKey(A.service, A.account), mcpKeptSecretKey(A.service, B.account));
});

test("kept items merge an answer: new ones start kept under the answer's origin, known ones keep their state, repeats are listed once", () => {
  assert.deepEqual(mcpKeptSecretAdd([], [A], "removed"), [{ ...A, origin: "removed", state: "kept" }]);
  const forgotten = { ...B, origin: "edited", state: "forgotten" };
  const failing = { service: "pi-web.mcp.x.000000", account: "env.T", origin: "edited", state: "failed", error: "why" };
  const merged = mcpKeptSecretAdd([forgotten, failing], [A, B, A], "removed");
  assert.deepEqual(merged, [
    forgotten,
    failing,
    { ...A, origin: "removed", state: "kept" },
  ]);
  // Nothing new: equal content, in a new array, so a React state setter sees a change.
  const input = [forgotten];
  const same = mcpKeptSecretAdd(input, [B], "removed");
  assert.deepEqual(same, input);
  assert.notStrictEqual(same, input);
  assert.deepEqual(mcpKeptSecretAdd(input, [], "edited"), input);
  // A removal's answer names its server too, so its Undo can tell the item from another removed entry's; without a key, the item carries none at all.
  const keyed = mcpKeptSecretAdd([], [A], "removed", "global\0github");
  assert.deepEqual(keyed, [{ ...A, origin: "removed", state: "kept", serverKey: "global\0github" }]);
  assert.equal("serverKey" in mcpKeptSecretAdd([], [A], "removed")[0], false);
  // An item already listed keeps its place, state and server: a second answer under another key says nothing new.
  assert.deepEqual(mcpKeptSecretAdd(keyed, [A], "removed", "global\0lint"), keyed);
});

test("a kept item goes kept → forgetting → forgotten or failed, a failure can be retried, and forgotten is final", () => {
  const kept = { ...A, origin: "removed", state: "kept" };
  const forgetting = mcpKeptSecretTransition(kept, "forget");
  assert.deepEqual(forgetting, { ...A, origin: "removed", state: "forgetting" });
  assert.deepEqual(mcpKeptSecretTransition(kept, "forgetting"), forgetting);
  const forgotten = mcpKeptSecretTransition(forgetting, "forgotten");
  assert.deepEqual(forgotten, { ...A, origin: "removed", state: "forgotten" });
  // Final: no event changes it, not even a late failure.
  assert.strictEqual(mcpKeptSecretTransition(forgotten, "forget"), forgotten);
  assert.strictEqual(mcpKeptSecretTransition(forgotten, { failed: "late" }), forgotten);
  assert.deepEqual(mcpKeptSecretTransition(forgotten, "forgotten"), forgotten);
  // A failure keeps the item with its reason, and drops the old error when asked again.
  const failed = mcpKeptSecretTransition(forgetting, { failed: mcpForgetFailureText({ error: "x", reason: "secret-missing" }, t) });
  assert.deepEqual(failed, { ...A, origin: "removed", state: "failed", error: m("mcpForm.notice.reason.secret-missing") });
  const retried = mcpKeptSecretTransition(failed, "forget");
  assert.deepEqual(retried, { ...A, origin: "removed", state: "forgetting" });
  // A press on a kept item with no error in flight is the same state.
  assert.deepEqual(mcpKeptSecretTransition(mcpKeptSecretTransition(kept, { failed: "e" }), "forgetting"), retried);
  // The server whose removal kept the item stays through every state, so its Undo finds it there.
  const ofGithub = { ...kept, serverKey: "global\0github" };
  assert.deepEqual(mcpKeptSecretTransition(ofGithub, "forgetting"), { ...A, origin: "removed", state: "forgetting", serverKey: "global\0github" });
  assert.deepEqual(mcpKeptSecretTransition(ofGithub, { failed: "why" }), { ...ofGithub, state: "failed", error: "why" });
  assert.deepEqual(mcpKeptSecretTransition(mcpKeptSecretTransition(ofGithub, "forgetting"), "forgotten"), { ...A, origin: "removed", state: "forgotten", serverKey: "global\0github" });
});

test("clearing the kept items drops the whole list without an origin, and with one only the items that origin kept, as they were", () => {
  const removedKept = { ...A, origin: "removed", state: "kept" };
  const removedForgotten = { ...B, origin: "removed", state: "forgotten" };
  const editedKept = { service: "pi-web.mcp.x.000000", account: "env.T", origin: "edited", state: "kept" };
  const editedFailed = { service: "pi-web.mcp.y.000000", account: "env.U", origin: "edited", state: "failed", error: "why" };
  const items = [removedKept, editedKept, removedForgotten, editedFailed];
  // No origin (the panel closes, or reloads from scratch): everything goes, forgotten or not, in a new array.
  assert.deepEqual(mcpKeptSecretClear(items), []);
  assert.deepEqual(mcpKeptSecretClear([]), []);
  // An undo of the removal: only what the removal kept; the edit's items keep their place and their state.
  assert.deepEqual(mcpKeptSecretClear(items, "removed"), [editedKept, editedFailed]);
  assert.deepEqual(mcpKeptSecretClear(items, "edited"), [removedKept, removedForgotten]);
  // An origin the list holds nothing of changes nothing; the input is never touched.
  const onlyEdited = [editedKept, editedFailed];
  const same = mcpKeptSecretClear(onlyEdited, "removed");
  assert.deepEqual(same, onlyEdited);
  assert.notStrictEqual(same, onlyEdited);
  assert.deepEqual(onlyEdited, [editedKept, editedFailed]);
  assert.deepEqual(items, [removedKept, editedKept, removedForgotten, editedFailed]);
  assert.deepEqual(mcpKeptSecretClear([], "edited"), []);
  // Remove A, Remove B, Undo B: only B's go, and A's wait for A's own Undo — kept or forgotten alike.
  const aKept = { ...removedKept, serverKey: "global\0a" };
  const aForgotten = { ...removedForgotten, serverKey: "global\0a" };
  const bKept = { ...removedKept, service: "pi-web.mcp.b.000000", serverKey: "global\0b" };
  assert.deepEqual(mcpKeptSecretClear([aKept, bKept, editedKept, aForgotten], "removed", "global\0b"), [aKept, editedKept, aForgotten]);
  assert.deepEqual(mcpKeptSecretClear([aKept, bKept], "removed", "global\0a"), [bKept]);
  // A key nothing was kept under changes nothing, in a new array; an item the answer gave no server is no key's to clear.
  const untouched = mcpKeptSecretClear([aKept, bKept], "removed", "global\0c");
  assert.deepEqual(untouched, [aKept, bKept]);
  assert.notStrictEqual(untouched, [aKept, bKept]);
  assert.deepEqual(mcpKeptSecretClear([aKept, removedKept], "removed", "global\0a"), [removedKept]);
  // No origin still clears everything, whatever the key; the edit's items are never a removal's to clear.
  assert.deepEqual(mcpKeptSecretClear([aKept], undefined, "global\0a"), []);
  const editedOfA = { ...editedKept, serverKey: "global\0a" };
  assert.deepEqual(mcpKeptSecretClear([editedOfA, aKept], "removed", "global\0a"), [editedOfA]);
});

// ---------------------------------------------------------------------------
// Edit undo: pure state
// ---------------------------------------------------------------------------

const info = { token: "tok", name: "github", path: PATH, expiresInMs: 60_000 };

test("the edit's undo notice is shown by a save's answer, which replaces any notice before it", () => {
  assert.deepEqual(mcpEditUndoTransition(null, { show: info }), { token: "tok", name: "github", path: PATH, expiresInMs: 60_000, undoing: false });
  const stale = { token: "old", name: "x", path: PATH, expiresInMs: 1, undoing: true, error: "e", unavailable: true };
  assert.deepEqual(mcpEditUndoTransition(stale, { show: info }), { token: "tok", name: "github", path: PATH, expiresInMs: 60_000, undoing: false });
});

test("undoing, a failure and expiry act on the notice shown; undone and expiry end it; nothing without a notice", () => {
  const notice = mcpEditUndoTransition(null, { show: info });
  const undoing = mcpEditUndoTransition(notice, "undoing");
  assert.deepEqual(undoing, { ...notice, undoing: true });
  // A press again while undoing stays undoing.
  assert.deepEqual(mcpEditUndoTransition(undoing, "undoing"), undoing);
  const failed = mcpEditUndoTransition(undoing, { failed: "Could not undo: locked" });
  assert.deepEqual(failed, { ...notice, undoing: false, error: "Could not undo: locked" });
  const gone = mcpEditUndoTransition(undoing, { failed: "The removal can no longer be undone.", unavailable: true });
  assert.deepEqual(gone, { ...notice, undoing: false, error: "The removal can no longer be undone.", unavailable: true });
  // Once the route has nothing left to undo, it stays that way: no later answer brings the button back.
  assert.deepEqual(mcpEditUndoTransition(gone, { failed: "other" }), { ...notice, undoing: false, error: "other", unavailable: true });
  assert.deepEqual(mcpEditUndoTransition(gone, "undoing"), { ...notice, undoing: true, error: "The removal can no longer be undone.", unavailable: true });
  assert.equal(mcpEditUndoTransition(failed, "undone"), null);
  assert.equal(mcpEditUndoTransition(failed, "expired"), null);
  assert.equal(mcpEditUndoTransition(null, "undoing"), null);
  assert.equal(mcpEditUndoTransition(null, "undone"), null);
  assert.equal(mcpEditUndoTransition(null, { failed: "x" }), null);
  assert.equal(mcpEditUndoTransition(null, "expired"), null);
});

// ---------------------------------------------------------------------------
// Failure text
// ---------------------------------------------------------------------------

test("a refused forget says which entries still read the item, or that it is gone or not Pi Web's, in the notice's words", () => {
  const inUse = { error: "diagnostic", reason: "secret-in-use", names: ["global:github", "project:github"] };
  assert.equal(mcpForgetFailureText(inUse, t), m("mcpForm.notice.reason.secret-in-use", { names: "global:github, project:github" }));
  // Without names, the sentence still reads.
  assert.equal(mcpForgetFailureText({ error: "d", reason: "secret-in-use" }, t), m("mcpForm.notice.reason.secret-in-use", { names: "" }));
  assert.equal(mcpForgetFailureText({ error: "d", reason: "secret-missing" }, t), m("mcpForm.notice.reason.secret-missing"));
  assert.equal(mcpForgetFailureText({ error: "d", reason: "secret-not-managed" }, t), m("mcpForm.notice.reason.secret-not-managed"));
  assert.equal(mcpForgetFailureText({ error: "d", reason: "mcp-off" }, t), m("mcp.reason.mcp-off"));
});

test("any other refusal is the route's reason in the panel's words, wrapped as a failed forget", () => {
  // An upstream reason has its `mcp.reason.*` sentence.
  const locked = { error: "raw", reason: "locked", path: PATH };
  assert.equal(mcpForgetFailureText(locked, t), m("mcpForm.notice.forgetFailed", { reason: m("mcp.reason.locked") }));
  // A fork-only reason the notice has no words for, an internal failure and a network error show the diagnostic.
  const store = { error: "The login keychain could not remove x", reason: "secret-store-unavailable" };
  assert.equal(mcpForgetFailureText(store, t), m("mcpForm.notice.forgetFailed", { reason: store.error }));
  assert.equal(mcpForgetFailureText({ error: "boom", reason: "internal" }, t), m("mcpForm.notice.forgetFailed", { reason: "boom" }));
  assert.equal(mcpForgetFailureText({ error: "fetch failed" }, t), m("mcpForm.notice.forgetFailed", { reason: "fetch failed" }));
  // A timeout says the request may have landed.
  assert.equal(mcpForgetFailureText({ error: "x", timedOut: true }, t), m("mcpForm.notice.forgetFailed", { reason: m("mcp.actionTimedOut") }));
  assert.equal(mcpFormFailureText({ error: "x", timedOut: true }, t), m("mcp.actionTimedOut"));
  assert.equal(mcpFormFailureText({ error: "x", reason: "undo-name-taken", name: "github" }, t), m("mcp.reason.undo-name-taken"));
  assert.equal(mcpFormFailureText({ error: "x", reason: "entry-changed" }, t), "x");
});

// ---------------------------------------------------------------------------
// Requests: POST /api/mcp/form
// ---------------------------------------------------------------------------

test("an edit's undo posts the token as JSON and reads the entry put back", async () => {
  const { fetchImpl, calls } = fetchAnswering(200, { servers: [], restored: { scope: "global", name: "github" } });
  const result = await postMcpFormUndo("tok", fetchImpl);
  assert.deepEqual(result, { ok: true, data: { restored: { scope: "global", name: "github" } } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, MCP_FORM_PATH);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.cache, "no-store");
  assert.deepEqual(calls[0].init.body, { action: "undo", token: "tok" });
});

test("an undo refused carries its reason, and an answer of another shape is a failure", async () => {
  const gone = await postMcpFormUndo("tok", fetchAnswering(410, { error: "Nothing to undo", reason: "undo-unavailable" }).fetchImpl);
  assert.deepEqual(gone, { ok: false, error: { error: "Nothing to undo", reason: "undo-unavailable" } });
  const taken = await postMcpFormUndo("tok", fetchAnswering(409, { error: "changed", reason: "undo-name-taken", path: PATH, name: "github" }).fetchImpl);
  assert.deepEqual(taken, { ok: false, error: { error: "changed", reason: "undo-name-taken", path: PATH, name: "github" } });
  const shape = await postMcpFormUndo("tok", fetchAnswering(200, { servers: [] }).fetchImpl);
  assert.deepEqual(shape, { ok: false, error: { error: "HTTP 200" } });
  const network = await postMcpFormUndo("tok", async () => { throw new TypeError("fetch failed"); });
  assert.deepEqual(network, { ok: false, error: { error: "fetch failed" } });
  // No answer within the deadline: the undo may still have landed, which `timedOut` says.
  const never = () => new Promise(() => {});
  const timedOut = await postMcpFormUndo("tok", never, 20);
  assert.deepEqual(timedOut, { ok: false, error: { error: `POST ${MCP_FORM_PATH} did not answer within 20 ms`, timedOut: true } });
});

test("a forget posts the item as JSON, with the panel's cwd when there is one, and reads the item removed", async () => {
  const ok = fetchAnswering(200, { forgotten: true, service: A.service, account: A.account });
  assert.deepEqual(await postMcpForget(A.service, A.account, "/Users/me/repo", ok.fetchImpl), { ok: true, data: { forgotten: A } });
  assert.deepEqual(ok.calls[0].init.body, { action: "forget", service: A.service, account: A.account, cwd: "/Users/me/repo" });
  assert.equal(ok.calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(ok.calls[0].init.cache, "no-store");
  const globalOnly = fetchAnswering(200, { forgotten: true, service: A.service, account: A.account });
  await postMcpForget(A.service, A.account, null, globalOnly.fetchImpl);
  assert.deepEqual(globalOnly.calls[0].init.body, { action: "forget", service: A.service, account: A.account });
});

test("a forget refused carries its reason and names; a missing item is a failure too", async () => {
  const inUse = await postMcpForget(A.service, A.account, null, fetchAnswering(409, { error: "still read", reason: "secret-in-use", names: ["global:github"] }).fetchImpl);
  assert.deepEqual(inUse, { ok: false, error: { error: "still read", reason: "secret-in-use", names: ["global:github"] } });
  const missing = await postMcpForget(A.service, A.account, null, fetchAnswering(404, { error: "none", reason: "secret-missing" }).fetchImpl);
  assert.deepEqual(missing, { ok: false, error: { error: "none", reason: "secret-missing" } });
  const notManaged = await postMcpForget("pi-strata-hub-key", "henry", null, fetchAnswering(409, { error: "no", reason: "secret-not-managed" }).fetchImpl);
  assert.deepEqual(notManaged, { ok: false, error: { error: "no", reason: "secret-not-managed" } });
  const shape = await postMcpForget(A.service, A.account, null, fetchAnswering(200, { forgotten: false }).fetchImpl);
  assert.deepEqual(shape, { ok: false, error: { error: "HTTP 200" } });
  const timedOut = await postMcpForget(A.service, A.account, null, () => new Promise(() => {}), 20);
  assert.deepEqual(timedOut, { ok: false, error: { error: `POST ${MCP_FORM_PATH} did not answer within 20 ms`, timedOut: true } });
});

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

test("the edit's undo notice is a status banner with the saved entry, its path as the panel shows it, and an Undo button", () => {
  const html = render(h(McpEditUndoNotice, { notice: mcpEditUndoTransition(null, { show: info }), controlsBusy: false, onUndo() {} }));
  assert.match(html, /^<div role="status" class="config-notice has-action"><span class="config-notice-text">/);
  assert.ok(html.includes(m("mcpForm.notice.edited", { name: "github", path: "~/.pi/agent/mcp.json" })), html);
  assert.match(html, /<button type="button" class="config-button config-button-secondary config-button-small">Undo<\/button><\/div>$/);
  // No `alert`: the save itself was announced elsewhere.
  assert.doesNotMatch(html, /alert/);
  // Undoing: the button says so and is disabled; a busy panel disables it too.
  const undoing = render(h(McpEditUndoNotice, { notice: { ...info, undoing: true }, controlsBusy: false, onUndo() {} }));
  assert.match(undoing, /<button type="button" disabled="" class="[^"]*">Undoing…<\/button>/);
  assert.match(render(h(McpEditUndoNotice, { notice: { ...info, undoing: false }, controlsBusy: true, onUndo() {} })), /<button type="button" disabled="" class="[^"]*">Undo<\/button>/);
});

test("a refused undo keeps the notice and the button, with the reason; after `undo-unavailable` the button goes", () => {
  const failed = mcpEditUndoTransition(mcpEditUndoTransition(null, { show: info }), { failed: `${m("mcp.reason.undo-name-taken")}` });
  const html = render(h(McpEditUndoNotice, { notice: failed, controlsBusy: false, onUndo() {} }));
  assert.ok(text(html).includes(`${m("mcpForm.notice.edited", { name: "github", path: "~/.pi/agent/mcp.json" })} ${m("mcp.undoFailed")} ${m("mcp.reason.undo-name-taken")}`), html);
  assert.match(html, /<button[^>]*>Undo<\/button>/);
  const gone = render(h(McpEditUndoNotice, { notice: { ...info, undoing: false, error: m("mcp.reason.undo-unavailable"), unavailable: true }, controlsBusy: false, onUndo() {} }));
  assert.match(gone, /^<div role="status" class="config-notice">/);
  assert.ok(text(gone).endsWith(`${m("mcp.undoFailed")} ${m("mcp.reason.undo-unavailable")}`), gone);
  assert.doesNotMatch(gone, /<button/);
});

test("a name or path with a hidden character is shown escaped in the undo notice", () => {
  const html = render(h(McpEditUndoNotice, {
    notice: mcpEditUndoTransition(null, { show: { ...info, name: "git\u00A0hub", path: "/Users/me/a\u200Db/.pi/mcp.json" } }),
    controlsBusy: false,
    onUndo() {},
  }));
  assert.ok(html.includes("git\\u{00A0}hub"), html);
  // The home folder reads as `~`, as everywhere in the panel.
  assert.ok(html.includes("~/a\\u{200D}b/.pi/mcp.json"), html);
});

test("the kept-items notice says nothing when every item is forgotten, or when there is none", () => {
  assert.equal(render(h(McpKeptSecretsNotice, { items: [], controlsBusy: false, onForget() {} })), "");
  const forgotten = [{ ...A, origin: "removed", state: "forgotten" }];
  assert.equal(render(h(McpKeptSecretsNotice, { items: forgotten, controlsBusy: false, onForget() {} })), "");
});

test("kept items render one line each with a Forget button, under a sentence per origin the list holds", () => {
  const items = [
    { ...A, origin: "removed", state: "kept" },
    { ...B, origin: "edited", state: "kept" },
    { service: "pi-web.mcp.x.000000", account: "env.T", origin: "edited", state: "forgotten" },
  ];
  const html = render(h(McpKeptSecretsNotice, { items, controlsBusy: false, onForget() {} }));
  const shown = text(html);
  assert.match(html, /^<div role="status" class="config-notice"><span class="mcp-config-lines">/);
  assert.ok(shown.startsWith(m("mcpForm.notice.keptTitle")), shown);
  assert.ok(shown.includes(m("mcpForm.notice.keptAfterRemove")), shown);
  assert.ok(shown.includes(m("mcpForm.notice.keptAfterEdit")), shown);
  // Each item is a mono chip naming service › account, then its control.
  assert.match(html, new RegExp(`<code class="mcp-config-chip">${A.service.replace(/\./g, "\\.")} › ${A.account}</code><button type="button" class="config-button config-button-secondary config-button-small">Forget</button>`));
  assert.match(html, new RegExp(`<code class="mcp-config-chip">${B.service.replace(/\./g, "\\.")} › ${B.account}</code><button type="button" class="config-button config-button-secondary config-button-small">Forget</button>`));
  assert.equal((html.match(/<code class="mcp-config-chip">/g) ?? []).length, 2);
  // A busy panel disables Forget.
  assert.match(render(h(McpKeptSecretsNotice, { items: [items[0]], controlsBusy: true, onForget() {} })), /<button type="button" disabled="" class="[^"]*">Forget<\/button>/);
});

test("only the origins present are explained, one sentence each", () => {
  const removed = render(h(McpKeptSecretsNotice, { items: [{ ...A, origin: "removed", state: "kept" }, { ...B, origin: "removed", state: "kept" }], controlsBusy: false, onForget() {} }));
  const removedText = text(removed);
  assert.ok(removedText.includes(m("mcpForm.notice.keptAfterRemove")));
  assert.ok(!removedText.includes(m("mcpForm.notice.keptAfterEdit")));
  const edited = render(h(McpKeptSecretsNotice, { items: [{ ...A, origin: "edited", state: "kept" }], controlsBusy: false, onForget() {} }));
  const editedText = text(edited);
  assert.ok(editedText.includes(m("mcpForm.notice.keptAfterEdit")));
  assert.ok(!editedText.includes(m("mcpForm.notice.keptAfterRemove")));
});

test("a forget on its way shows a disabled button saying so; a refused one shows why, and Forget again", () => {
  const forgetting = render(h(McpKeptSecretsNotice, { items: [{ ...A, origin: "removed", state: "forgetting" }], controlsBusy: false, onForget() {} }));
  assert.match(forgetting, /<button type="button" disabled="" class="[^"]*">Forgetting…<\/button>/);
  assert.equal((forgetting.match(/<button/g) ?? []).length, 1);
  const reason = mcpForgetFailureText({ error: "x", reason: "secret-in-use", names: ["global:github"] }, t);
  const failed = render(h(McpKeptSecretsNotice, { items: [{ ...A, origin: "edited", state: "failed", error: reason }], controlsBusy: false, onForget() {} }));
  assert.match(failed, /<span class="mcp-config-line is-error">/);
  assert.ok(text(failed).includes(m("mcpForm.notice.forgetFailed", { reason })), failed);
  assert.match(failed, /<button type="button" class="config-button config-button-secondary config-button-small">Forget<\/button><\/span><\/span><\/div>$/);
  // A forgotten item among others is left out.
  const mixed = render(h(McpKeptSecretsNotice, { items: [{ ...A, origin: "removed", state: "forgotten" }, { ...B, origin: "removed", state: "kept" }], controlsBusy: false, onForget() {} }));
  assert.ok(text(mixed).includes(`${B.service} › ${B.account}`));
  assert.ok(!text(mixed).includes(`${A.service} › ${A.account}`));
});
