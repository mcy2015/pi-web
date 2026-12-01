import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// The hook, compiled to run in a sandbox whose only import is React — here a
// minimal hooks runtime (a render calls the hook over its slots in order and
// runs the effects it scheduled) — with the timers and fetch it uses under
// the test's control. The plan-state module is imported for its types only,
// so nothing of node:fs loads here. Clocks do not advance on their own: a
// poll fires when the test fires it.
const script = new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL("./usePlanState.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);

function createHooks() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const sameDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useState(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { value: typeof init === "function" ? init() : init };
      const slot = slots[i];
      return [slot.value, (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; }];
    },
    useRef(init) {
      const i = cursor++;
      slots[i] ??= { current: init };
      return slots[i];
    },
    useMemo(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !sameDeps(slots[i].deps, deps)) slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useCallback(fn, deps) {
      return react.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const slot = slots[i] ??= { deps: undefined, next: undefined, cleanup: undefined };
      if (!sameDeps(slot.deps, deps)) {
        slot.deps = deps;
        slot.next = fn;
        effects.push(slot);
      }
    },
  };
  return {
    react,
    // One render: the hook's slots, then the effects whose deps changed (the
    // previous cleanups first, as a re-run or an unmount would do them).
    render(component, props) {
      cursor = 0;
      effects = [];
      const value = component(props);
      for (const slot of effects) {
        slot.cleanup?.();
        slot.cleanup = slot.next();
      }
      return value;
    },
    unmount() {
      for (const slot of slots) slot?.cleanup?.();
    },
  };
}

const ok = (state) => ({ status: 200, body: { success: true, data: state } });
/** A sandboxed object as a plain one: strict deep equality does not cross the realm. */
const plain = (value) => JSON.parse(JSON.stringify(value));

/** A sandboxed hook over queued fetch replies, fake timers and a hooks runtime. */
function fixture(replies = []) {
  const hooks = createHooks();
  const timers = new Map();
  const fetches = [];
  const queue = [...replies];
  let nextTimerId = 1;
  const context = createContext({
    Error,
    Date,
    console,
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    async fetch(url, init) {
      fetches.push({ url, init });
      const reply = queue.shift() ?? ok({ status: "off" });
      if (reply.throw) throw reply.throw;
      return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
    },
  });
  const moduleExports = {};
  const require = (id) => {
    if (id === "react") return hooks.react;
    throw new Error(`Unexpected import ${id}`);
  };
  script.runInContext(context)(moduleExports, require);
  const api = moduleExports;

  const pending = () => [...timers.values()];
  /** Fires the oldest poll, as its delay passing would. */
  const fire = () => {
    const [id, timer] = [...timers.entries()][0];
    timers.delete(id);
    timer.fn();
  };
  /** Lets the read under way (fetch, json, the tick's continuation) settle. */
  const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const render = (props) => hooks.render((p) => api.usePlanState(p.sessionId, { refreshKey: p.refreshKey }), props);
  return { api, fetches, pending, fire, settle, render, unmount: hooks.unmount };
}

test("the interval follows the status: seconds while planning, rarely once kept, never off", () => {
  const { api } = fixture();
  assert.equal(api.PLANNING_POLL_MS, 4000);
  assert.equal(api.SETTLED_POLL_MS, 20000);
  assert.equal(api.planPollIntervalMs("planning"), 4000);
  for (const status of ["ready", "saved", "implementing", "unknown"]) {
    assert.equal(api.planPollIntervalMs(status), 20000, status);
  }
  assert.equal(api.planPollIntervalMs("off"), null);
  assert.equal(api.planPollIntervalMs(undefined), null);
  // From a read's outcome: a failure retries at the settled pace, a gone session never.
  assert.equal(api.planPollDelayMs({ state: { status: "planning" } }), 4000);
  assert.equal(api.planPollDelayMs({ state: null, error: "boom", errorStatus: 500 }), 20000);
  assert.equal(api.planPollDelayMs({ state: null, error: "Session not found", errorStatus: 404 }), null);
  assert.equal(api.planPollDelayMs({ state: null }), null);
});

test("a failure's outcome keeps the plan on screen unless the session is gone", () => {
  const { api } = fixture();
  const plan = { status: "ready", planMarkdown: "# Plan" };
  assert.deepEqual(plain(api.planReadFailure(new api.PlanStateError("Session not found", 404), plan)), {
    state: null, error: "Session not found", errorStatus: 404,
  });
  assert.deepEqual(plain(api.planReadFailure(new api.PlanStateError("boom", 500), plan)), {
    state: plan, error: "boom", errorStatus: 500,
  });
  assert.deepEqual(plain(api.planReadFailure(new Error("Failed to fetch"), plan)), { state: plan, error: "Failed to fetch" });
  assert.deepEqual(plain(api.planReadFailure(new Error("Failed to fetch"), null)), { state: null, error: "Failed to fetch" });
  assert.equal(api.planErrorMessage("plain"), "plain");
  assert.equal(api.isPlanSessionNotFound(new api.PlanStateError("x", 404)), true);
  assert.equal(api.isPlanSessionNotFound(new api.PlanStateError("x", 500)), false);
  assert.equal(api.isPlanSessionNotFound(new Error("x")), false);
});

test("a session is read at once without the HTTP cache, then polled by its status", async () => {
  const f = fixture([
    ok({ status: "planning" }),
    ok({ status: "ready", planMarkdown: "# Plan", transition: "plan", planFile: "/w/.pi/plans/2026-12-01_s1.md" }),
    ok({ status: "off" }),
  ]);
  let value = f.render({ sessionId: "s1" });
  assert.equal(value.loading, true, "nothing shown while the first read is under way");
  assert.equal(value.state, null);
  await f.settle();
  value = f.render({ sessionId: "s1" });
  assert.equal(value.loading, false);
  assert.equal(value.error, undefined);
  assert.deepEqual(plain(value.state), { status: "planning" });
  assert.equal(f.fetches.length, 1);
  assert.equal(f.fetches[0].url, "/api/sessions/s1/plan");
  assert.equal(f.fetches[0].init.cache, "no-store");
  assert.deepEqual(f.pending().map((timer) => timer.delay), [4000]);

  f.fire();
  assert.equal(f.pending().length, 0, "one poll at a time");
  await f.settle();
  value = f.render({ sessionId: "s1" });
  assert.equal(value.state.status, "ready");
  assert.equal(value.state.planFile, "/w/.pi/plans/2026-12-01_s1.md");
  assert.equal(f.fetches.length, 2);
  assert.deepEqual(f.pending().map((timer) => timer.delay), [20000], "a plan that waits on the user is read rarely");

  f.fire();
  await f.settle();
  value = f.render({ sessionId: "s1" });
  assert.equal(value.state.status, "off");
  assert.equal(f.pending().length, 0, "off stops the loop");
  assert.equal(f.fetches.length, 3);
});

test("off is read again when the refresh key changes or the panel refreshes", async () => {
  const f = fixture([ok({ status: "off" }), ok({ status: "planning" }), ok({ status: "planning" }), ok({ status: "ready" })]);
  f.render({ sessionId: "s1", refreshKey: 0 });
  await f.settle();
  assert.equal(f.fetches.length, 1);
  assert.equal(f.pending().length, 0);

  // The transcript grew (the user typed /plan): read again, and follow the plan.
  f.render({ sessionId: "s1", refreshKey: 1 });
  await f.settle();
  let value = f.render({ sessionId: "s1", refreshKey: 1 });
  assert.equal(f.fetches.length, 2);
  assert.equal(value.state.status, "planning");
  assert.deepEqual(f.pending().map((timer) => timer.delay), [4000]);

  // A panel action's refresh: at once, behind what is shown, then the loop again.
  value.refresh();
  value = f.render({ sessionId: "s1", refreshKey: 1 });
  assert.equal(f.pending().length, 0, "the old poll is dropped for the refresh's own loop");
  assert.equal(value.loading, false, "a refresh runs behind what is shown");
  assert.equal(value.state.status, "planning");
  await f.settle();
  value = f.render({ sessionId: "s1", refreshKey: 1 });
  assert.equal(f.fetches.length, 3);
  assert.equal(value.state.status, "planning");
  assert.deepEqual(f.pending().map((timer) => timer.delay), [4000]);
  f.fire();
  await f.settle();
  value = f.render({ sessionId: "s1", refreshKey: 1 });
  assert.equal(value.state.status, "ready");
  assert.equal(f.fetches.length, 4);

  // A render alone (the same key, the same session) reads nothing.
  f.render({ sessionId: "s1", refreshKey: 1 });
  await f.settle();
  assert.equal(f.fetches.length, 4);
});

test("without a session nothing is read or shown", () => {
  const f = fixture();
  const value = f.render({ sessionId: undefined });
  assert.equal(value.state, null);
  assert.equal(value.loading, false);
  assert.equal(value.error, undefined);
  assert.equal(f.fetches.length, 0);
});

test("another session's plan never shows, and a session returned to at once is painted from the last read", async () => {
  const f = fixture([ok({ status: "ready", planMarkdown: "# One" }), ok({ status: "saved", planMarkdown: "# Two" }), ok({ status: "ready", planMarkdown: "# One" })]);
  f.render({ sessionId: "s1" });
  await f.settle();
  let value = f.render({ sessionId: "s1" });
  assert.equal(value.state.planMarkdown, "# One");

  value = f.render({ sessionId: "s2" });
  assert.equal(value.state, null, "not s1's plan on s2");
  assert.equal(value.loading, true);
  assert.equal(f.pending().length, 0, "s1's poll ended with its session");
  await f.settle();
  value = f.render({ sessionId: "s2" });
  assert.equal(value.state.planMarkdown, "# Two");
  assert.equal(f.fetches[1].url, "/api/sessions/s2/plan");

  value = f.render({ sessionId: "s1" });
  assert.equal(value.state.planMarkdown, "# One", "the last read of s1 paints the switch back at once");
  assert.equal(value.loading, false);
  await f.settle();
  value = f.render({ sessionId: "s1" });
  assert.equal(value.state.planMarkdown, "# One", "then its own read confirms it");
  assert.equal(f.fetches.length, 3);
  assert.equal(f.fetches[2].url, "/api/sessions/s1/plan");
});

test("404: the session is gone — its plan goes, the error names the reason, nothing is read again", async () => {
  const f = fixture([ok({ status: "saved", planMarkdown: "# Plan" }), { status: 404, body: { error: "Session not found" } }]);
  f.render({ sessionId: "s1" });
  await f.settle();
  f.fire();
  await f.settle();
  const value = f.render({ sessionId: "s1" });
  assert.equal(value.state, null);
  assert.equal(value.error, "Session not found");
  assert.equal(value.loading, false);
  assert.equal(f.pending().length, 0);
});

test("a failed read keeps the plan on screen with the error, and is tried again later", async () => {
  const f = fixture([ok({ status: "ready", planMarkdown: "# Plan" }), { status: 500, body: { error: "boom" } }, { status: 503, body: {} }, { throw: new Error("Failed to fetch") }, ok({ status: "ready", planMarkdown: "# Plan" })]);
  f.render({ sessionId: "s1" });
  await f.settle();
  for (const error of ["boom", "HTTP 503", "Failed to fetch"]) {
    f.fire();
    await f.settle();
    const value = f.render({ sessionId: "s1" });
    assert.equal(value.state.planMarkdown, "# Plan", error);
    assert.equal(value.error, error);
    assert.equal(value.loading, false);
    assert.deepEqual(f.pending().map((timer) => timer.delay), [20000], `${error} is retried at the settled pace`);
  }
  f.fire();
  await f.settle();
  assert.equal(f.render({ sessionId: "s1" }).error, undefined);
});

test("a first read that fails shows nothing yet and is retried", async () => {
  const f = fixture([{ status: 500, body: { error: "boom" } }, ok({ status: "planning" })]);
  f.render({ sessionId: "s1" });
  await f.settle();
  let value = f.render({ sessionId: "s1" });
  assert.equal(value.state, null);
  assert.equal(value.loading, false);
  assert.equal(value.error, "boom");
  assert.deepEqual(f.pending().map((timer) => timer.delay), [20000]);
  f.fire();
  await f.settle();
  value = f.render({ sessionId: "s1" });
  assert.equal(value.state.status, "planning");
  assert.equal(value.error, undefined);
});

test("reads under way share one request; a later one reads again; a refused one is not remembered", async () => {
  const f = fixture([ok({ status: "saved" }), ok({ status: "saved" }), { status: 404, body: { error: "Session not found" } }, { status: 404, body: { error: "Session not found" } }]);
  const { api } = f;
  const [a, b] = await Promise.all([api.loadPlanState("s1"), api.loadPlanState("s1")]);
  assert.equal(a, b);
  assert.equal(f.fetches.length, 1);
  assert.deepEqual(plain(await api.loadPlanState("s1")), { status: "saved" });
  assert.equal(f.fetches.length, 2);

  await assert.rejects(api.loadPlanState("s9"), (error) => error instanceof api.PlanStateError && error.status === 404 && error.message === "Session not found");
  assert.equal(f.fetches.length, 3);
  await assert.rejects(api.loadPlanState("s9"), (error) => error.status === 404);
  assert.equal(f.fetches.length, 4, "a failure is not cached");
});

test("unmounting drops the poll and ignores the read under way", async () => {
  const f = fixture([ok({ status: "planning" })]);
  f.render({ sessionId: "s1" });
  await f.settle();
  assert.equal(f.pending().length, 1);
  f.unmount();
  assert.equal(f.pending().length, 0, "the poll is cleared");

  const g = fixture([ok({ status: "planning" })]);
  g.render({ sessionId: "s1" });
  g.unmount();
  await g.settle();
  assert.equal(g.pending().length, 0, "a read that lands after the unmount schedules nothing");
});
