import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { MCP_FORM_STORES_PATH, fetchMcpFormStores, postMcpSave } = await jiti.import("./mcp-server-form-client.ts");
const { MCP_ACTION_TIMEOUT_MS } = await jiti.import("./mcp-config-helpers.ts");

const globalFile = { scope: "global", path: "/Users/me/.pi/agent/mcp.json", exists: true, problems: [] };
const overview = () => ({
  mcp: { available: true },
  codemode: { sandbox: { state: "available" }, builtinDisabled: false, preference: "automatic" },
  files: [globalFile],
  servers: [],
});

/** A fetch that answers each call in turn with `{ status, body }`, or throws the Error; every call is kept. */
function fakeFetch(responses) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    calls.push({ input, init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      json: async () => {
        if (next.body === undefined) throw new SyntaxError("Unexpected end of JSON input");
        return next.body;
      },
    };
  };
  return { calls, fetchImpl };
}

const save = { action: "save", scope: "global", form: { name: "docs", transport: "http", url: "https://docs.example.com/mcp" } };
const savedBody = { ...overview(), saved: { scope: "global", name: "docs", path: globalFile.path } };

test("the save is posted to the MCP route with the project's cwd, and answers the overview with what was saved", async () => {
  assert.equal(MCP_ACTION_TIMEOUT_MS, 15_000);
  const { calls, fetchImpl } = fakeFetch([{ status: 200, body: savedBody }]);
  const outcome = await postMcpSave(save, "/Users/me/repo", fetchImpl);
  assert.deepEqual(outcome, { ok: true, data: savedBody });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, "/api/mcp");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.cache, "no-store", "never a cached answer");
  assert.deepEqual(JSON.parse(calls[0].init.body), { ...save, cwd: "/Users/me/repo" });
  // Without a project, no cwd is sent at all rather than an empty one.
  const global = fakeFetch([{ status: 200, body: savedBody }]);
  assert.deepEqual(await postMcpSave(save, null, global.fetchImpl), { ok: true, data: savedBody });
  assert.deepEqual(JSON.parse(global.calls[0].init.body), save);
  // What a fresh folder's save carries travels as it is.
  const trust = fakeFetch([{ status: 200, body: { ...savedBody, saved: { scope: "project", name: "docs", path: "/Users/me/repo/.pi/mcp.json" }, trustedFolder: true } }]);
  const trusted = await postMcpSave({ ...save, scope: "project", trustFolder: true }, "/Users/me/repo", trust.fetchImpl);
  assert.equal(trusted.ok, true);
  assert.equal(trusted.data.trustedFolder, true);
  assert.deepEqual(JSON.parse(trust.calls[0].init.body), { ...save, scope: "project", trustFolder: true, cwd: "/Users/me/repo" });
});

test("a refusal answers with its reason and status, and the fields its body carries", async () => {
  const { calls, fetchImpl } = fakeFetch([{ status: 409, body: { error: "The login keychain did not answer", reason: "secret-store-unavailable" } }]);
  const outcome = await postMcpSave(save, null, fetchImpl);
  assert.deepEqual(outcome, { ok: false, failure: { error: "The login keychain did not answer", reason: "secret-store-unavailable" }, status: 409, timedOut: false });
  assert.equal(calls.length, 1);
  // A taken name keeps its name, file and the free one to suggest; a too-broad trust keeps its breadth; a write after trusting keeps the trust it could not take back.
  const taken = fakeFetch([{ status: 409, body: { error: "already", reason: "name-taken", path: globalFile.path, name: "docs", suggestedName: "docs-2" } }]);
  assert.deepEqual((await postMcpSave(save, null, taken.fetchImpl)).failure, { error: "already", reason: "name-taken", path: globalFile.path, name: "docs", suggestedName: "docs-2" });
  const breadth = { kind: "contains-agent-dir", path: "/Users/me/.pi/agent" };
  const broad = fakeFetch([{ status: 409, body: { error: "x", reason: "trust-too-broad", breadth } }]);
  assert.deepEqual((await postMcpSave(save, "/Users/me/repo", broad.fetchImpl)).failure, { error: "x", reason: "trust-too-broad", breadth });
  const trust = { requiresTrust: true, trusted: true, decision: true, decisionPath: "/Users/me/repo", inherited: false };
  const kept = fakeFetch([{ status: 500, body: { error: "x; the folder stays trusted", reason: "internal", trustKept: true, trust } }]);
  assert.deepEqual((await postMcpSave(save, "/Users/me/repo", kept.fetchImpl)).failure, { error: "x; the folder stays trusted", reason: "internal", trustKept: true, trust });
  // The field problems of a form refusal whole, and the keychain items a failed save left behind.
  const fields = [{ field: "env[0].value", problem: "value-invalid", detail: "empty" }];
  const invalid = fakeFetch([{ status: 400, body: { error: "Some fields of the form are invalid", reason: "form-invalid", fields } }]);
  assert.deepEqual((await postMcpSave(save, null, invalid.fetchImpl)).failure.fields, fields);
  const storedSecrets = [{ service: "pi-web.mcp.docs.a1b2c3", account: "env.API_KEY" }];
  const conflict = fakeFetch([{ status: 409, body: { error: "x", reason: "secret-store-conflict", storedSecrets } }]);
  assert.deepEqual((await postMcpSave(save, null, conflict.fetchImpl)).failure.storedSecrets, storedSecrets);
  // `secret-global-only` names paths; a path is not a field problem, and a field problem is not a path.
  const global = fakeFetch([{ status: 409, body: { error: "x", reason: "secret-global-only", fields: ["env.API_KEY", "url"] } }]);
  assert.deepEqual((await postMcpSave({ ...save, scope: "project" }, "/Users/me/repo", global.fetchImpl)).failure.fields, ["env.API_KEY", "url"]);
  const mixed = fakeFetch([{ status: 400, body: { error: "x", reason: "form-invalid", fields: [...fields, "env.API_KEY", { field: "url" }] } }]);
  const read = (await postMcpSave(save, null, mixed.fetchImpl)).failure.fields;
  assert.deepEqual(read, [{ field: "env[0].value", problem: "value-invalid", detail: "empty" }], "only what reads as a field problem, not a path or a half one");
});

test("an answer that is not a success is a failure with the HTTP status, and a thrown fetch a network failure; neither timed out", async () => {
  // 200 with a body of another shape: not the overview with `saved`, so not a success.
  const odd = fakeFetch([{ status: 200, body: { ...overview() } }]);
  assert.deepEqual(await postMcpSave(save, null, odd.fetchImpl), { ok: false, failure: { error: "HTTP 200", reason: "internal" }, status: 200, timedOut: false });
  // A body that is not JSON.
  const broken = fakeFetch([{ status: 502, body: undefined }]);
  assert.deepEqual(await postMcpSave(save, null, broken.fetchImpl), { ok: false, failure: { error: "HTTP 502", reason: "internal" }, status: 502, timedOut: false });
  // A refusal without a reason code keeps its diagnostic.
  const plain = fakeFetch([{ status: 403, body: { error: "Forbidden" } }]);
  assert.deepEqual(await postMcpSave(save, null, plain.fetchImpl), { ok: false, failure: { error: "Forbidden", reason: "internal" }, status: 403, timedOut: false });
  // A refusal with a reason and no diagnostic: the status stands in.
  const bare = fakeFetch([{ status: 409, body: { reason: "locked" } }]);
  assert.deepEqual(await postMcpSave(save, null, bare.fetchImpl), { ok: false, failure: { error: "HTTP 409", reason: "locked" }, status: 409, timedOut: false });
  // The network itself.
  const down = fakeFetch([new TypeError("fetch failed")]);
  assert.deepEqual(await postMcpSave(save, null, down.fetchImpl), { ok: false, failure: { error: "fetch failed", reason: "internal" }, status: 0, timedOut: false });
  // A thrown non-Error is named by its text, not by "[object Object]"-style diagnostics.
  const thrown = await postMcpSave(save, null, async () => { throw "boom"; });
  assert.deepEqual(thrown, { ok: false, failure: { error: "boom", reason: "internal" }, status: 0, timedOut: false });
});

test("a save that never answers ends at the deadline as timed out, and the request is never aborted: the server must run the save to its end", async () => {
  const calls = [];
  const hanging = (input, init) => {
    calls.push({ input, init });
    return new Promise(() => {});
  };
  const started = Date.now();
  const outcome = await postMcpSave(save, null, hanging, 20);
  assert.ok(Date.now() - started < 2_000, "the deadline, not the fetch, ended the wait");
  assert.deepEqual(outcome, {
    ok: false,
    failure: { error: "POST /api/mcp did not answer within 20 ms", reason: "internal" },
    status: 0,
    timedOut: true,
  });
  assert.equal(calls.length, 1);
  // No signal was handed to fetch, so nothing can abort the save on the server half-way: a keychain item
  // written with no entry referencing it, or a folder trusted with nothing added.
  assert.equal(calls[0].init.signal, undefined);
  assert.equal("signal" in calls[0].init, false);
});

test("the secret stores are read from the form's route and answered as they are, or null on any failure", async () => {
  const available = { stores: { keychain: { available: true } } };
  const { calls, fetchImpl } = fakeFetch([{ status: 200, body: available }]);
  assert.deepEqual(await fetchMcpFormStores(fetchImpl), available);
  assert.equal(MCP_FORM_STORES_PATH, "/api/mcp/form");
  assert.equal(calls[0].input, "/api/mcp/form");
  assert.equal(calls[0].init.method, undefined, "a GET: nothing is posted, and so nothing is spawned");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(typeof calls[0].init.signal, "object", "this read may be aborted at its deadline");
  const off = { stores: { keychain: { available: false, reason: "tool-missing" } } };
  assert.deepEqual(await fetchMcpFormStores(fakeFetch([{ status: 200, body: off }]).fetchImpl), off);
  // A refusal, a network error, a body of another shape, a body that is not JSON, and no answer in time: all null,
  // so the form offers no keychain rather than one it cannot write to.
  assert.equal(await fetchMcpFormStores(fakeFetch([{ status: 500, body: { error: "x", reason: "internal" } }]).fetchImpl), null);
  assert.equal(await fetchMcpFormStores(fakeFetch([new TypeError("fetch failed")]).fetchImpl), null);
  assert.equal(await fetchMcpFormStores(fakeFetch([{ status: 200, body: { stores: {} } }]).fetchImpl), null);
  assert.equal(await fetchMcpFormStores(fakeFetch([{ status: 200, body: { stores: { keychain: { available: "yes" } } } }]).fetchImpl), null);
  assert.equal(await fetchMcpFormStores(fakeFetch([{ status: 200, body: { stores: { keychain: { available: false, reason: "elsewhere" } } } }]).fetchImpl), null);
  assert.equal(await fetchMcpFormStores(fakeFetch([{ status: 200, body: undefined }]).fetchImpl), null);
  const hungCalls = [];
  const started = Date.now();
  const hung = await fetchMcpFormStores((input, init) => {
    hungCalls.push({ input, init });
    return new Promise(() => {});
  }, 20);
  assert.equal(hung, null);
  assert.ok(Date.now() - started < 2_000);
  assert.equal(hungCalls[0].init.signal.aborted, true, "unlike a save, this read is aborted once nobody waits for it");
});
