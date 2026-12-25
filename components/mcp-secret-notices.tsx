"use client";

import { useCallback, useEffect, useRef, useState, type Ref } from "react";
import type { McpScope } from "@/lib/api-types";
import type { Translate } from "@/lib/i18n/types";
import { useI18n } from "@/hooks/useI18n";
import { displayMcpPath, revealHiddenCharacters } from "@/lib/mcp-server-display";
import {
  MCP_ACTION_TIMEOUT_MS,
  requestMcpJson,
  withinDeadline,
  type FetchLike,
  type McpActionFailure,
} from "./mcp-config-helpers";
import { ConfigButton, ConfigNotice } from "./SettingsUi";

// The two notices a save from the form leaves in the panel (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §5.6): the edit's own
// Undo, which puts the entry an edit replaced back where it stood, and the
// keychain items a removal or an edit left behind, kept so an Undo can
// restore their reference, with a Forget for each once nothing reads it. Both
// go through the fork-local `POST /api/mcp/form`, not upstream's
// `runAction`, whose undo only re-inserts a removed entry. The state changes
// are pure functions, so the request paths can be tested without a renderer.

// ---------------------------------------------------------------------------
// Pure state
// ---------------------------------------------------------------------------

/** A keychain item as the page names it, without its value. */
export interface McpSecretIdentity {
  service: string;
  account: string;
}

/** One keychain item left in the login keychain, and where Forget stands for it. */
export interface McpKeptSecretItem extends McpSecretIdentity {
  /** Left by a removal (Undo may put the reference back) or by an edit (the entry reads something else now). */
  origin: "removed" | "edited";
  /** The server whose removal kept it (`mcpServerKey()`), so an undo of that removal drops it where another removed entry's stay; absent when the answer did not say. */
  serverKey?: string;
  state: "kept" | "forgetting" | "forgotten" | "failed";
  /** `state: "failed"`: why, already in words (`mcpForgetFailureText()`). */
  error?: string;
}

/** What happens to a kept item: Forget is pressed (or pressed again), the request is on its way, the route forgot it, or it refused with the reason in words. */
export type McpKeptSecretEvent = "forget" | "forgetting" | "forgotten" | { failed: string };

/** The identity of an item as a React key and a Set member. */
export function mcpKeptSecretKey(service: string, account: string): string {
  return `${service}\0${account}`;
}

/** The item as the list names it — its service, account, origin and, for a removal's, the server — without its state or its last error. */
function keptSecretIdentity({ service, account, origin, serverKey }: McpKeptSecretItem): Omit<McpKeptSecretItem, "state" | "error"> {
  return { service, account, origin, ...(serverKey !== undefined ? { serverKey } : {}) };
}

/**
 * `items` with the secrets of one answer added: an item already listed keeps
 * its place and its state (a second answer naming it says nothing new), a new
 * one starts `kept` under the origin the answer came with, and under the
 * server it belongs to when the answer says (`serverKey`, a removal's entry).
 * Within the answer, a repeated identity is listed once.
 */
export function mcpKeptSecretAdd(
  items: readonly McpKeptSecretItem[],
  secrets: ReadonlyArray<McpSecretIdentity>,
  origin: McpKeptSecretItem["origin"],
  serverKey?: string,
): McpKeptSecretItem[] {
  const known = new Set(items.map(({ service, account }) => mcpKeptSecretKey(service, account)));
  const added: McpKeptSecretItem[] = [];
  for (const { service, account } of secrets) {
    const key = mcpKeptSecretKey(service, account);
    if (known.has(key)) continue;
    known.add(key);
    added.push({ service, account, origin, state: "kept", ...(serverKey !== undefined ? { serverKey } : {}) });
  }
  return added.length > 0 ? [...items, ...added] : [...items];
}

/**
 * Where an event leaves a kept item. Forgetting is in flight from `kept` or
 * `failed` on either `forget` (the press) or `forgetting` (the request
 * starting), which also drops the last error; `forgotten` is final, and
 * nothing changes it or asks for it again. What the item is — its origin and,
 * for a removal's, its server — stays through every state.
 */
export function mcpKeptSecretTransition(item: McpKeptSecretItem, event: McpKeptSecretEvent): McpKeptSecretItem {
  if (item.state === "forgotten") return item;
  if (event === "forgotten") return { ...keptSecretIdentity(item), state: "forgotten" };
  if (typeof event === "object") return { ...item, state: "failed", error: event.failed };
  return { ...keptSecretIdentity(item), state: "forgetting" };
}

/**
 * `items` with the kept items of one origin dropped (an undo of the removal
 * that kept them: the entry reads its items again), or the whole list when
 * no origin is given (the panel closes, or reloads from scratch). With a
 * `serverKey` too, only the items that server's removal kept go: another
 * removed entry's stay, for its own Undo.
 */
export function mcpKeptSecretClear(items: readonly McpKeptSecretItem[], origin?: McpKeptSecretItem["origin"], serverKey?: string): McpKeptSecretItem[] {
  if (origin === undefined) return [];
  return items.filter((item) => item.origin !== origin || (serverKey !== undefined && item.serverKey !== serverKey));
}

/** What a save's answer says about undoing the edit (`McpFormUndoInfo` of `lib/mcp-form-route.ts`, which also carries `kind` and `scope`): the token, never the entry, which stays on the server. */
export interface McpEditUndoInfo {
  token: string;
  /** The server as it is stored now. */
  name: string;
  /** The configured path the edit wrote. */
  path: string;
  /** How long the route holds it, from when the answer was sent, in milliseconds. */
  expiresInMs: number;
}

/**
 * An edit that can still be undone, while its notice shows: the token the
 * route answered with, never the entry. `error` is the route's refusal in
 * words; `unavailable` marks the one refusal after which nothing is left to
 * undo (`undo-unavailable`), so no Undo is offered again.
 */
export interface McpEditUndoNotice {
  token: string;
  name: string;
  path: string;
  expiresInMs: number;
  undoing: boolean;
  error?: string;
  unavailable?: true;
}

export type McpEditUndoEvent =
  | { show: McpEditUndoInfo }
  | "undoing"
  | "undone"
  | { failed: string; unavailable?: true }
  | "expired";

/**
 * Where an event leaves the edit's undo notice. A new answer replaces whatever
 * notice stood (`show`); `undoing`, a failure and `expired` act on the notice
 * shown, and are nothing without one; `undone` and `expired` end it.
 */
export function mcpEditUndoTransition(notice: McpEditUndoNotice | null, event: McpEditUndoEvent): McpEditUndoNotice | null {
  if (typeof event === "object" && "show" in event) {
    const { token, name, path, expiresInMs } = event.show;
    return { token, name, path, expiresInMs, undoing: false };
  }
  if (!notice) return null;
  switch (event) {
    case "undone":
    case "expired":
      return null;
    case "undoing":
      return { ...notice, undoing: true };
    default: {
      const { failed, unavailable } = event;
      return { ...notice, undoing: false, error: failed, ...(unavailable ? { unavailable } : {}) };
    }
  }
}

/** The reasons the fork's form route answers that upstream's `mcp.reason.*` has no words for: their diagnostic is shown as is. */
const MCP_FORM_ONLY_REASONS: ReadonlySet<string> = new Set([
  "form-invalid",
  "secret-invalid",
  "secret-store-unavailable",
  "secret-store-conflict",
  "entry-changed",
  "secret-in-use",
  "secret-missing",
  "secret-not-managed",
]);

/**
 * A refusal of `/api/mcp/form` in words, as `McpConfig` words a refused
 * change (`actionFailureText()`, which is not exported): a route reason has
 * its `mcp.reason.*` sentence, a fork-only reason, an internal failure or a
 * network error shows its diagnostic, and a timeout says the request may
 * still have landed.
 */
export function mcpFormFailureText(failure: McpActionFailure, t: Translate): string {
  if (failure.timedOut) return t("mcp.actionTimedOut");
  if (failure.reason !== undefined && failure.reason !== "internal" && !MCP_FORM_ONLY_REASONS.has(failure.reason)) {
    return t(`mcp.reason.${failure.reason}`);
  }
  return failure.error;
}

/**
 * Why Forget was refused, in the words of the kept-items notice. An item an
 * entry still reads names them (`names`, as `global:<name>` / `project:<name>`),
 * one already gone or not Pi Web's says so; MCP off reads as the switches do;
 * anything else is the route's diagnostic.
 */
export function mcpForgetFailureText(failure: McpActionFailure, t: Translate): string {
  const reason: string | undefined = failure.reason;
  switch (reason) {
    case "secret-in-use":
      return t("mcpForm.notice.reason.secret-in-use", { names: (failure.names ?? []).join(", ") });
    case "secret-missing":
      return t("mcpForm.notice.reason.secret-missing");
    case "secret-not-managed":
      return t("mcpForm.notice.reason.secret-not-managed");
    case "mcp-off":
      return t("mcp.reason.mcp-off");
    default:
      return t("mcpForm.notice.forgetFailed", { reason: mcpFormFailureText(failure, t) });
  }
}

// ---------------------------------------------------------------------------
// Requests: POST /api/mcp/form
// ---------------------------------------------------------------------------

export const MCP_FORM_PATH = "/api/mcp/form";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function jsonPost(body: Record<string, unknown>): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function isScope(value: unknown): value is McpScope {
  return value === "global" || value === "project";
}

export type McpFormUndoOutcome =
  | { ok: true; data: { restored: { scope: McpScope; name: string } } }
  | { ok: false; error: McpActionFailure };

/**
 * `POST /api/mcp/form { action: "undo", token }`: the entry an edit replaced,
 * put back where it stood (`lib/mcp-form-route.ts`). The answer's overview is
 * not read: the page reloads the listing as after any change. The request is
 * aborted at the deadline like any change, which says nothing of whether the
 * undo landed (`timedOut`).
 */
export async function postMcpFormUndo(
  token: string,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  timeoutMs: number = MCP_ACTION_TIMEOUT_MS,
): Promise<McpFormUndoOutcome> {
  return withinDeadline<McpFormUndoOutcome>(
    (signal) => requestMcpJson(MCP_FORM_PATH, { ...jsonPost({ action: "undo", token }), signal }, fetchImpl, (data) => {
      const restored = isRecord(data) ? data.restored : undefined;
      return isRecord(restored) && isScope(restored.scope) && typeof restored.name === "string"
        ? { restored: { scope: restored.scope, name: restored.name } }
        : undefined;
    }),
    () => ({ ok: false, error: { error: `POST ${MCP_FORM_PATH} did not answer within ${timeoutMs} ms`, timedOut: true } }),
    timeoutMs,
  );
}

export type McpForgetOutcome =
  | { ok: true; data: { forgotten: McpSecretIdentity } }
  | { ok: false; error: McpActionFailure };

/**
 * `POST /api/mcp/form { action: "forget", service, account, cwd? }`: a
 * keychain item nothing reads, removed. `cwd` is the panel's project, sent
 * when there is one: the route counts the references of the global file and
 * of that project's, so without it an item a project entry still reads could
 * be forgotten. Never aborted: a removal that outlasts the wait may still
 * land, and the answer's absence is no proof it did not.
 */
export async function postMcpForget(
  service: string,
  account: string,
  cwd: string | null = null,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  timeoutMs: number = MCP_ACTION_TIMEOUT_MS,
): Promise<McpForgetOutcome> {
  const body = { action: "forget", service, account, ...(cwd ? { cwd } : {}) };
  return withinDeadline<McpForgetOutcome>(
    () => requestMcpJson(MCP_FORM_PATH, jsonPost(body), fetchImpl, (data) => (
      isRecord(data) && data.forgotten === true && typeof data.service === "string" && typeof data.account === "string"
        ? { forgotten: { service: data.service, account: data.account } }
        : undefined
    )),
    () => ({ ok: false, error: { error: `POST ${MCP_FORM_PATH} did not answer within ${timeoutMs} ms`, timedOut: true } }),
    timeoutMs,
    undefined,
    { abortAtDeadline: false },
  );
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/**
 * The edit's Undo: `show()` with a save's `undo` answer, `undo()` sends it to
 * `/api/mcp/form`, and `onUndone` gets the entry put back so the page can
 * reload the listing. The notice goes when the route's 60 seconds are up, as
 * a removal's does; a refusal keeps it with its reason, except
 * `undo-unavailable`, after which the Undo button goes too.
 */
export function useMcpEditUndo({ onUndone }: { onUndone: (restored: { scope: McpScope; name: string }) => void }) {
  const [notice, setNotice] = useState<McpEditUndoNotice | null>(null);
  const onUndoneRef = useRef(onUndone);
  onUndoneRef.current = onUndone;
  // The token whose undo request is out, so a second press before the re-render sends nothing.
  const pendingTokenRef = useRef<string | null>(null);
  const { t } = useI18n();

  const show = useCallback((info: McpEditUndoInfo) => {
    setNotice(mcpEditUndoTransition(null, { show: info }));
  }, []);

  const undo = useCallback(async () => {
    if (!notice || notice.undoing || notice.unavailable || pendingTokenRef.current === notice.token) return;
    const { token } = notice;
    pendingTokenRef.current = token;
    setNotice((current) => mcpEditUndoTransition(current, "undoing"));
    const result = await postMcpFormUndo(token);
    pendingTokenRef.current = null;
    if (result.ok) {
      setNotice((current) => (current?.token === token ? null : current));
      onUndoneRef.current(result.data.restored);
      return;
    }
    const unavailable = result.error.reason === "undo-unavailable" ? true : undefined;
    setNotice((current) => (current?.token === token ? mcpEditUndoTransition(current, { failed: mcpFormFailureText(result.error, t), ...(unavailable ? { unavailable } : {}) }) : current));
  }, [notice, t]);

  // The notice goes when the route lets the edit go.
  const token = notice?.token;
  const expiresInMs = notice?.expiresInMs;
  useEffect(() => {
    if (token === undefined || expiresInMs === undefined) return;
    const timer = setTimeout(() => setNotice((current) => (current?.token === token ? mcpEditUndoTransition(current, "expired") : current)), expiresInMs);
    return () => clearTimeout(timer);
  }, [token, expiresInMs]);

  return { notice, show, undo };
}

/**
 * The keychain items a removal or an edit left behind. `add()` merges an
 * answer's `storedSecrets` (or the removed entry's `secretSources`) under its
 * origin, a removal's under its server's key too (`serverKey`);
 * `forget()` sends one to `/api/mcp/form`, and the item shows the route's
 * answer; `clear()` drops the list, when the panel closes or reloads from
 * scratch, with an `origin` only the items that origin kept, as an undo of
 * the removal does, and with a `serverKey` besides only that server's, so
 * another removed entry's items wait for their own Undo. `cwd` is the
 * panel's project, which a forget's reference scan needs.
 */
export function useMcpKeptSecrets(cwd: string | null = null) {
  const [items, setItems] = useState<McpKeptSecretItem[]>([]);
  // The items whose forget request is out, so a second press before the re-render sends nothing.
  const inFlightRef = useRef(new Set<string>());
  const { t } = useI18n();

  const add = useCallback((secrets: ReadonlyArray<McpSecretIdentity>, origin: McpKeptSecretItem["origin"], serverKey?: string) => {
    setItems((current) => mcpKeptSecretAdd(current, secrets, origin, serverKey));
  }, []);

  const forget = useCallback(async (service: string, account: string) => {
    const key = mcpKeptSecretKey(service, account);
    if (inFlightRef.current.has(key)) return;
    inFlightRef.current.add(key);
    const update = (event: McpKeptSecretEvent) => setItems((current) => current.map((item) => (
      mcpKeptSecretKey(item.service, item.account) === key ? mcpKeptSecretTransition(item, event) : item
    )));
    update("forgetting");
    try {
      const result = await postMcpForget(service, account, cwd);
      update(result.ok ? "forgotten" : { failed: mcpForgetFailureText(result.error, t) });
    } finally {
      inFlightRef.current.delete(key);
    }
  }, [cwd, t]);

  const clear = useCallback((origin?: McpKeptSecretItem["origin"], serverKey?: string) => setItems((current) => mcpKeptSecretClear(current, origin, serverKey)), []);

  return { items, add, forget, clear };
}

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

/**
 * The edit's Undo notice, in the removal's own class and role (`role="status"`
 * from `ConfigNotice`, no alert: the save was told elsewhere). The Undo
 * button goes once the route says nothing is left to undo.
 */
export function McpEditUndoNotice({ notice, controlsBusy, onUndo, undoButtonRef }: {
  notice: McpEditUndoNotice;
  /** A change is on its way: every control of the panel waits. */
  controlsBusy: boolean;
  /** Sends the undo; the hook's `undo()`. */
  onUndo: () => void;
  undoButtonRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useI18n();
  return (
    <ConfigNotice
      action={notice.unavailable ? undefined : (
        <ConfigButton ref={undoButtonRef} size="small" onClick={onUndo} disabled={notice.undoing || controlsBusy}>
          {notice.undoing ? t("mcp.undoing") : t("mcp.undo")}
        </ConfigButton>
      )}
    >
      {t("mcpForm.notice.edited", { name: revealHiddenCharacters(notice.name), path: displayMcpPath(notice.path) })}
      {notice.error && <> {t("mcp.undoFailed")} {notice.error}</>}
    </ConfigNotice>
  );
}

/** The Forget button beside an item's chip; disabled while the panel is busy (the row's own request shows as the Forgetting… button instead). */
function ForgetButton({ item, controlsBusy, onForget }: {
  item: McpKeptSecretItem;
  controlsBusy: boolean;
  onForget: (service: string, account: string) => void;
}) {
  const { t } = useI18n();
  return (
    <ConfigButton size="small" disabled={controlsBusy} onClick={() => onForget(item.service, item.account)}>
      {t("mcpForm.notice.forget")}
    </ConfigButton>
  );
}

/**
 * The keychain items kept after a removal or an edit, one line each with its
 * Forget; nothing once every item is forgotten. Under the title, one sentence
 * per origin the list holds (a removal keeps an item for Undo, an edit left
 * one the entry no longer reads).
 */
export function McpKeptSecretsNotice({ items, controlsBusy, onForget }: {
  items: readonly McpKeptSecretItem[];
  /** A change is on its way: every control of the panel waits. */
  controlsBusy: boolean;
  /** Sends the forget; the hook's `forget()`. */
  onForget: (service: string, account: string) => void;
}) {
  const { t } = useI18n();
  const shown = items.filter((item) => item.state !== "forgotten");
  if (shown.length === 0) return null;
  const afterRemove = shown.some((item) => item.origin === "removed");
  const afterEdit = shown.some((item) => item.origin === "edited");
  return (
    <ConfigNotice>
      <span className="mcp-config-lines">
        <span className="mcp-config-line">{t("mcpForm.notice.keptTitle")}</span>
        {afterRemove && <span className="mcp-config-line is-dim">{t("mcpForm.notice.keptAfterRemove")}</span>}
        {afterEdit && <span className="mcp-config-line is-dim">{t("mcpForm.notice.keptAfterEdit")}</span>}
        {shown.map((item) => (
          <span key={mcpKeptSecretKey(item.service, item.account)} className="mcp-config-chips">
            <code className="mcp-config-chip">{revealHiddenCharacters(item.service)} › {revealHiddenCharacters(item.account)}</code>
            {item.state === "kept" && <ForgetButton item={item} controlsBusy={controlsBusy} onForget={onForget} />}
            {item.state === "forgetting" && (
              <ConfigButton size="small" disabled>{t("mcpForm.notice.forgetting")}</ConfigButton>
            )}
            {item.state === "failed" && (
              <>
                <span className="mcp-config-line is-error">{t("mcpForm.notice.forgetFailed", { reason: item.error ?? "" })}</span>
                <ForgetButton item={item} controlsBusy={controlsBusy} onForget={onForget} />
              </>
            )}
          </span>
        ))}
      </span>
    </ConfigNotice>
  );
}
