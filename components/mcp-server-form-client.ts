import type { FreshFolderTrustBreadth, McpScope, ProjectTrustStatus } from "@/lib/api-types";
import type { McpFormFieldProblem, McpServerForm } from "@/lib/mcp-form";
import type { McpSaveFailureBody, McpSaveSuccessBody, McpStoredSecret } from "@/lib/mcp-form-route";
import { MCP_ACTION_TIMEOUT_MS, withinDeadline, type FetchLike } from "./mcp-config-helpers";
import type { McpFormStores } from "./mcp-server-form-helpers";

// The Settings › MCP form's requests (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §8): the save, `POST /api/mcp
// { action: "save" }`, and the secret stores' availability, `GET
// /api/mcp/form`. The form sends its own requests and keeps its own busy
// state; upstream's `McpActionRequest` and `runAction` are not extended.
// `lib/mcp-form-route.ts` is imported for its types only: it is server-only.

export const MCP_FORM_STORES_PATH = "/api/mcp/form";

export type McpSaveOutcome =
  | { ok: true; data: McpSaveSuccessBody }
  | { ok: false; failure: McpSaveFailureBody; status: number; timedOut: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isFieldProblem(value: unknown): value is McpFormFieldProblem {
  return isRecord(value) && typeof value.field === "string" && typeof value.problem === "string";
}

/** The overview after the save, with what was saved: the answer of `handleMcpSave()` on success. */
function isSaveSuccessBody(value: unknown): value is McpSaveSuccessBody {
  if (!isRecord(value) || !isRecord(value.mcp) || !isRecord(value.codemode)) return false;
  if (!Array.isArray(value.files) || !Array.isArray(value.servers)) return false;
  const saved = value.saved;
  return isRecord(saved) && (saved.scope === "global" || saved.scope === "project") && typeof saved.name === "string" && typeof saved.path === "string";
}

/** A refusal's body as the form reads it: every field the save's refusals carry, the field problems included; the HTTP status when the body has none. */
function readFailure(data: unknown, status: number): McpSaveFailureBody {
  const body = isRecord(data) ? data : {};
  const error = typeof body.error === "string" ? body.error : `HTTP ${status}`;
  const reason = typeof body.reason === "string" ? (body.reason as McpSaveFailureBody["reason"]) : "internal";
  const rawFields = Array.isArray(body.fields) ? body.fields : undefined;
  // `secret-global-only` names paths; `form-invalid` and `secret-invalid` send the field problems. Anything else is left out.
  const fields = rawFields === undefined ? undefined
    : rawFields.every((field) => typeof field === "string") ? (rawFields as string[])
      : rawFields.filter(isFieldProblem);
  const storedSecrets = Array.isArray(body.storedSecrets)
    ? body.storedSecrets.filter((item): item is McpStoredSecret => isRecord(item) && typeof item.service === "string" && typeof item.account === "string")
    : undefined;
  const breadth = body.breadth as Partial<FreshFolderTrustBreadth> | undefined;
  const trust = body.trust as Partial<ProjectTrustStatus> | undefined;
  return {
    error,
    reason,
    ...(typeof body.path === "string" ? { path: body.path } : {}),
    ...(typeof body.name === "string" ? { name: body.name } : {}),
    ...(typeof body.suggestedName === "string" ? { suggestedName: body.suggestedName } : {}),
    ...(fields && fields.length > 0 ? { fields } : {}),
    ...(storedSecrets && storedSecrets.length > 0 ? { storedSecrets } : {}),
    ...(Array.isArray(body.names) && body.names.every((name) => typeof name === "string") ? { names: body.names as string[] } : {}),
    ...(typeof breadth?.kind === "string" && typeof breadth.path === "string" ? { breadth: breadth as FreshFolderTrustBreadth } : {}),
    ...(typeof trust?.requiresTrust === "boolean" && typeof trust.trusted === "boolean" ? { trust: trust as ProjectTrustStatus } : {}),
    ...(body.trustKept === true ? { trustKept: true } : {}),
  };
}

/** One save request; `init` carries no signal on purpose: the save must run to its end on the server, whatever the page does. */
async function requestSave(body: Record<string, unknown>, fetchImpl: FetchLike): Promise<McpSaveOutcome> {
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl("/api/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  } catch (error) {
    return { ok: false, failure: { error: error instanceof Error ? error.message : String(error), reason: "internal" }, status: 0, timedOut: false };
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { ok: false, failure: { error: `HTTP ${response.status}`, reason: "internal" }, status: response.status, timedOut: false };
  }
  if (response.ok && isSaveSuccessBody(data)) return { ok: true, data };
  return { ok: false, failure: readFailure(data, response.status), status: response.status, timedOut: false };
}

/**
 * Sends the form to `POST /api/mcp`. `cwd` is the panel's project, sent only
 * when there is one (a project server needs it, as for every change). The
 * request is never aborted: the deadline only ends the wait, and the answer
 * then says `timedOut` while the server completes the save. The page does not
 * check whether it landed: it keeps the form with the timeout sentence, and
 * reloads the listing as after any refused change, so a save that lands late
 * shows in it — never an orphan nobody knows about.
 */
export async function postMcpSave(
  request: { action: "save"; scope: McpScope; form: McpServerForm; trustFolder?: true },
  cwd: string | null,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  timeoutMs: number = MCP_ACTION_TIMEOUT_MS,
): Promise<McpSaveOutcome> {
  const body: Record<string, unknown> = { ...request, ...(cwd ? { cwd } : {}) };
  return withinDeadline<McpSaveOutcome>(
    () => requestSave(body, fetchImpl),
    () => ({ ok: false, failure: { error: `POST /api/mcp did not answer within ${timeoutMs} ms`, reason: "internal" }, status: 0, timedOut: true }),
    timeoutMs,
    undefined,
    { abortAtDeadline: false },
  );
}

function isFormStores(value: unknown): value is McpFormStores {
  if (!isRecord(value) || !isRecord(value.stores)) return false;
  const keychain = value.stores.keychain;
  return isRecord(keychain) && typeof keychain.available === "boolean"
    && (keychain.reason === undefined || keychain.reason === "not-macos" || keychain.reason === "tool-missing");
}

/**
 * Whether the login keychain can be written here (`GET /api/mcp/form`, which
 * spawns nothing); null on any failure — a network error, a refusal, a body
 * of another shape, no answer within `timeoutMs` — in which case the form
 * offers no keychain.
 */
export async function fetchMcpFormStores(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  timeoutMs: number = MCP_ACTION_TIMEOUT_MS,
): Promise<McpFormStores | null> {
  return withinDeadline<McpFormStores | null>(
    async (signal) => {
      try {
        const response = await fetchImpl(MCP_FORM_STORES_PATH, { signal, cache: "no-store" });
        if (!response.ok) return null;
        const data: unknown = await response.json();
        return isFormStores(data) ? data : null;
      } catch {
        return null;
      }
    },
    () => null,
    timeoutMs,
  );
}
