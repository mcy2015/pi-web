import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createJiti } from "jiti";

import { emitToEachExtension } from "./extension-shutdown.ts";

// The wrapper is the one caller: the case that was the bug goes through its own destroy().
const jiti = createJiti(import.meta.url, { moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

const event = { type: "session_shutdown", reason: "quit" };

/** A runner shaped like the SDK's: its extensions with their handlers, `createContext`, `emitError`. */
function fakeRunner(extensions, { emitError } = {}) {
  const contexts = [];
  return {
    extensions: extensions.map((ext) => ({ path: ext.path, handlers: new Map(Object.entries(ext.handlers)) })),
    createContext() {
      const ctx = { tag: "ctx" };
      contexts.push(ctx);
      return ctx;
    },
    emitError,
    contexts,
  };
}

/** A handler that records it ran in `calls` and returns `result()`. */
function recording(calls, name, result = () => undefined) {
  return () => {
    calls.push(name);
    return result();
  };
}

test("every extension's handler starts at once: a slow one holds none back", async () => {
  // The SDK's `emit` awaits each handler before calling the next, so under it "b" would
  // only be called once "a" settled. Here it is called while "a" is still pending,
  // before the caller's first await.
  const calls = [];
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const runner = fakeRunner([
    { path: "/ext/a.ts", handlers: { session_shutdown: [recording(calls, "a", () => pending)] } },
    { path: "/ext/b.ts", handlers: { session_shutdown: [recording(calls, "b")] } },
  ]);
  let settled = false;
  const done = emitToEachExtension(runner, event).then(() => {
    settled = true;
  });
  assert.deepEqual(calls, ["a", "b"], "both handlers were called before any await");
  assert.equal(settled, false, "and the returned promise waits for the slow one");
  release();
  await done;
  assert.equal(runner.contexts.length, 1, "one ctx for every handler, as the SDK's emit makes");
});

test("a handler that throws or rejects is reported with the SDK's error shape and stops nobody", async () => {
  const calls = [];
  const errors = [];
  const thrown = new Error("throws synchronously");
  const rejected = new Error("rejects later");
  const runner = fakeRunner([
    {
      path: "/ext/a.ts",
      handlers: {
        session_shutdown: [
          () => {
            calls.push("a");
            throw thrown;
          },
        ],
      },
    },
    {
      path: "/ext/b.ts",
      handlers: {
        session_shutdown: [
          () => {
            calls.push("b");
            return Promise.reject(rejected);
          },
        ],
      },
    },
    {
      path: "/ext/c.ts",
      handlers: {
        session_shutdown: [
          async (received, ctx) => {
            calls.push("c");
            assert.equal(received, event);
            assert.equal(ctx, runner.contexts[0]);
            await delay(5);
            calls.push("c done");
          },
        ],
      },
    },
    { path: "/ext/d.ts", handlers: { session_shutdown: [() => Promise.reject("a string")] } },
  ]);
  await emitToEachExtension(runner, event, (error) => errors.push(error));
  assert.deepEqual(calls, ["a", "b", "c", "c done"], "every handler ran, and the failing ones did not cut the others short");
  assert.deepEqual(errors, [
    { extensionPath: "/ext/a.ts", event: "session_shutdown", error: "throws synchronously", stack: thrown.stack },
    { extensionPath: "/ext/b.ts", event: "session_shutdown", error: "rejects later", stack: rejected.stack },
    { extensionPath: "/ext/d.ts", event: "session_shutdown", error: "a string", stack: undefined },
  ]);
});

test("an extension without a handler for the event is skipped, and the promise resolves once every handler has", async () => {
  const calls = [];
  const runner = fakeRunner([
    { path: "/ext/other-event.ts", handlers: { session_start: [recording(calls, "session_start")] } },
    { path: "/ext/none.ts", handlers: {} },
    {
      path: "/ext/two.ts",
      handlers: {
        session_shutdown: [
          recording(calls, "two 1", () => delay(10).then(() => calls.push("two 1 done"))),
          recording(calls, "two 2"),
        ],
      },
    },
  ]);
  let settled = false;
  const done = emitToEachExtension(runner, event).then(() => {
    settled = true;
  });
  await delay(0);
  assert.deepEqual(calls, ["two 1", "two 2"], "both handlers of one extension, none of another event's");
  assert.equal(settled, false, "not yet: a handler is still running");
  await done;
  assert.deepEqual(calls, ["two 1", "two 2", "two 1 done"]);

  await emitToEachExtension(fakeRunner([]), event);
});

test("a runner that lists no extensions falls back to emit, and one that cannot emit either rejects", async () => {
  // The fake runners of lib/rpc-manager-extension-shutdown.test.mjs and its kin: `emit` only.
  const emitted = [];
  await emitToEachExtension(
    {
      async emit(received) {
        emitted.push(received);
      },
    },
    event,
  );
  assert.deepEqual(emitted, [event]);

  // One of the two is not enough: without a context to hand the handlers, or without
  // the handlers themselves, `emit` is the only way.
  for (const runner of [{ extensions: [] }, { createContext: () => ({}) }]) {
    const seen = [];
    await emitToEachExtension({ ...runner, emit: (received) => void seen.push(received) }, event);
    assert.deepEqual(seen, [event]);
  }

  // Neither: a rejection for the caller's `.catch`, never a synchronous throw.
  await assert.rejects(emitToEachExtension({}, event), /neither/);
  // A fallback emit that throws synchronously rejects too (the SDK's is async and never does).
  await assert.rejects(
    emitToEachExtension(
      {
        emit() {
          throw new Error("emit threw");
        },
      },
      event,
    ),
    /emit threw/,
  );

  // A runner that lists its handlers needs no emit at all.
  const calls = [];
  await emitToEachExtension(fakeRunner([{ path: "/ext/a.ts", handlers: { session_shutdown: [recording(calls, "a")] } }]), event);
  assert.deepEqual(calls, ["a"]);
});

test("an emit of the runner's own owns the dispatch: the handlers are left to it", async () => {
  // The SDK keeps `emit` on the runner's prototype. A property on the instance is a host or a
  // test that took the dispatch over (upstream's wrapper tests hold a session's shutdown by
  // replacing `emit`): it is talked to the SDK's way, not bypassed.
  const calls = [];
  const emitted = [];
  const replaced = fakeRunner([{ path: "/ext/a.ts", handlers: { session_shutdown: [recording(calls, "a")] } }]);
  replaced.emit = async (received) => void emitted.push(received);
  await emitToEachExtension(replaced, event);
  assert.deepEqual(emitted, [event]);
  assert.deepEqual(calls, [], "the handler is the replaced emit's to call, not this module's");

  // The prototype's `emit` is no override: there the handlers are started here.
  class Runner {
    emit() {
      throw new Error("the prototype's emit must not run");
    }
  }
  const plain = new Runner();
  Object.assign(plain, fakeRunner([{ path: "/ext/b.ts", handlers: { session_shutdown: [recording(calls, "b")] } }]));
  await emitToEachExtension(plain, event);
  assert.deepEqual(calls, ["b"]);
});

test("without a reporter the errors go to the runner's emitError, or to console.error when there is none", async (t) => {
  const throwing = [
    {
      path: "/ext/a.ts",
      handlers: {
        session_shutdown: [
          () => {
            throw new Error("boom");
          },
        ],
      },
    },
  ];

  const errors = [];
  await emitToEachExtension(fakeRunner(throwing, { emitError: (error) => errors.push(error) }), event);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].extensionPath, "/ext/a.ts");
  assert.equal(errors[0].error, "boom");
  assert.equal(typeof errors[0].stack, "string");

  const logged = [];
  const original = console.error;
  console.error = (...args) => {
    logged.push(args.join(" "));
  };
  t.after(() => {
    console.error = original;
  });
  await emitToEachExtension(fakeRunner(throwing), event);
  console.error = original;
  assert.equal(logged.length, 1);
  assert.match(logged[0], /\/ext\/a\.ts/);
  assert.match(logged[0], /boom/);
});

test("destroy() starts every extension's session_shutdown handler at once and logs the one that fails itself", async (t) => {
  const started = [];
  const order = [];
  const reported = [];
  const inner = {
    sessionId: "extension-shutdown",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    agent: { state: {} },
    sessionManager: { getCwd: () => process.cwd(), getSessionName: () => undefined, getEntries: () => [] },
    // The SDK's runner keeps `emit` on its prototype (an instance property would own the
    // dispatch, see emitToEachExtension); destroy() still looks for it before emitting.
    extensionRunner: Object.assign(
      Object.create({ emit: () => assert.fail("the SDK's serial emit: not for a runner that lists its handlers") }),
      {
        extensions: [
          {
            path: "/ext/slow.ts",
            handlers: new Map([
              [
                "session_shutdown",
                [
                  () => {
                    started.push("slow");
                    return delay(30).then(() => order.push("slow done"));
                  },
                ],
              ],
            ]),
          },
          {
            path: "/ext/throws.ts",
            handlers: new Map([
              [
                "session_shutdown",
                [
                  (_event, ctx) => {
                    started.push("throws");
                    assert.equal(ctx.tag, "ctx");
                    throw new Error("boom");
                  },
                ],
              ],
            ]),
          },
        ],
        createContext: () => ({ tag: "ctx" }),
        emitError: (error) => reported.push(error),
      },
    ),
    subscribe: () => () => {},
    dispose: () => order.push("dispose"),
  };
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const logged = [];
  const original = console.error;
  console.error = (...args) => {
    logged.push(args.join(" "));
  };
  t.after(() => {
    console.error = original;
  });

  wrapper.destroy();
  assert.deepEqual(started, ["slow", "throws"], "both handlers had started by the time destroy() returned, the slow one still running");
  assert.deepEqual(order, [], "and disposal waits for them");
  await delay(60);
  assert.deepEqual(order, ["slow done", "dispose"]);
  assert.equal(wrapper.isAlive(), false);
  // destroy() has unsubscribed by now: the runner's emitError has nobody to tell, so the failure is logged here.
  assert.deepEqual(reported, []);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /\/ext\/throws\.ts.*boom/);
});

test("shutdown() starts the handlers together as well, and its page still gets the extension_error notice", async (t) => {
  // Through shutdown() the listeners are attached while the handlers run: the runner's path used
  // to reach them with `extension_error`, and the wrapper's reporter keeps that.
  const started = [];
  const notices = [];
  const inner = {
    sessionId: "extension-shutdown-shutdown",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    agent: { state: {} },
    sessionManager: { getCwd: () => process.cwd(), getSessionName: () => undefined, getEntries: () => [] },
    extensionRunner: Object.assign(
      Object.create({ emit: () => assert.fail("the SDK's serial emit: not for a runner that lists its handlers") }),
      {
        extensions: [
          { path: "/ext/slow.ts", handlers: new Map([[
            "session_shutdown",
            [
              () => void started.push("slow"),
            ],
          ]]) },
          {
            path: "/ext/throws.ts",
            handlers: new Map([
              [
                "session_shutdown",
                [
                  () => {
                    started.push("throws");
                    throw new Error("boom");
                  },
                ],
              ],
            ]),
          },
        ],
        createContext: () => ({ tag: "ctx" }),
      },
    ),
    subscribe: () => () => {},
    dispose: () => {},
  };
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const logged = [];
  const original = console.error;
  console.error = (...args) => void logged.push(args.join(" "));
  t.after(() => {
    console.error = original;
  });
  wrapper.onEvent((agentEvent) => {
    if (agentEvent.type === "extension_error") notices.push(agentEvent);
  });

  const closing = wrapper.shutdown();
  assert.deepEqual(started, ["slow", "throws"], "both had started by the time shutdown() returned its promise");
  assert.equal(logged.length, 1);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].extensionPath, "/ext/throws.ts");
  assert.equal(notices[0].event, "session_shutdown");
  assert.equal(notices[0].error, "boom");
  await closing;
  assert.equal(wrapper.isAlive(), false);
});

test("the wrapper's reporter logs the failure and hands the page the extension_error notice", async (t) => {
  const { shutdownHandlerReporter } = await import("./extension-shutdown.ts");
  const logged = [];
  const forwarded = [];
  const original = console.error;
  console.error = (...args) => void logged.push(args.join(" "));
  t.after(() => {
    console.error = original;
  });
  const report = shutdownHandlerReporter((notice) => forwarded.push(notice));
  report({ extensionPath: "/ext/a.ts", event: "session_shutdown", error: "boom", stack: "Error: boom\n    at …" });
  assert.deepEqual(logged, ["[pi-web] /ext/a.ts: session_shutdown handler failed: boom"]);
  assert.deepEqual(forwarded, [{ type: "extension_error", extensionPath: "/ext/a.ts", event: "session_shutdown", error: "boom" }]);
});

test("the SDK's real runner: its handlers start together (the SDK changing shape would fall back to the serial emit unseen)", async () => {
  // The package exports its root only; the file URL reaches the module the way lib/codemode-settings.test.mjs does.
  const { ExtensionRunner } = await import(
    new URL("../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/runner.js", import.meta.url).href
  );
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const calls = [];
  const runner = new ExtensionRunner(
    [
      {
        path: "/ext/slow.ts",
        handlers: new Map([
          [
            "session_shutdown",
            [
              () => {
                calls.push("slow");
                return held;
              },
            ],
          ],
        ]),
      },
      { path: "/ext/next.ts", handlers: new Map([[
        "session_shutdown",
        [
          () => void calls.push("next"),
        ],
      ]]) },
    ],
    {},
    process.cwd(),
    undefined,
    undefined,
  );
  const done = emitToEachExtension(runner, event);
  assert.deepEqual(calls, ["slow", "next"], "started together, before either settled: the serial emit would have stopped at the slow one");
  release();
  await done;
});
