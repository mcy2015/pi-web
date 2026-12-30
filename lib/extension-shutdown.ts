import type { AgentSessionLike } from "./pi-types";

type ExtensionRunner = AgentSessionLike["extensionRunner"];
type ShutdownEvent = { type: "session_shutdown"; reason: "quit" };
type Handler = (...args: unknown[]) => unknown;

/**
 * The SDK's loaded extensions, each with its handlers by event (`Extension` in its
 * `types.d.ts`). The SDK keeps `extensions` private on the runner, so it cannot be a
 * member of `ExtensionRunnerLike` without `AgentSession` ceasing to be assignable to
 * `AgentSessionLike`: it is read at run time, which is what the guard below expects.
 */
type HandlerListing = {
  extensions?: ReadonlyArray<{ path: string; handlers: Map<string, ReadonlyArray<Handler>> }>;
};

/** What the SDK's `emit` reports for a handler that threw: the error as text, never the value itself. */
export interface ExtensionHandlerError {
  extensionPath: string;
  event: string;
  error: string;
  stack?: string;
}

/** The page's notice for a failed extension handler (`extension_error` in lib/agent-events.ts). */
export interface ExtensionErrorNotice {
  type: "extension_error";
  extensionPath: string;
  event: string;
  error: string;
}

/**
 * The wrapper's reporter: a line on the server console — by the time `destroy()` emits it has
 * unsubscribed, so the runner's own `emitError` would reach nobody — and the page's
 * `extension_error` notice, which the runner's path gave a session closed through `shutdown()`
 * while its listeners were still attached.
 */
export function shutdownHandlerReporter(
  forward: (notice: ExtensionErrorNotice) => void,
): (error: ExtensionHandlerError) => void {
  return (error) => {
    console.error(`[pi-web] ${error.extensionPath}: ${error.event} handler failed: ${error.error}`);
    forward({ type: "extension_error", extensionPath: error.extensionPath, event: error.event, error: error.error });
  };
}

/**
 * `session_shutdown` to every extension that handles it, each handler started at
 * once and none waiting for another.
 *
 * The SDK's `emit` awaits one handler before it calls the next. Past the wrapper's
 * deadline (`SESSION_SHUTDOWN_DEADLINE_MS`) `destroy()` disposes the session under
 * the handlers still queued: the runner is invalidated, and each later handler
 * throws "stale" at its first `ctx` access, so its cleanup is skipped. An
 * `fs.watch` one extension never closed that way kept the whole session alive.
 * Started together, every handler gets the whole deadline; what one touches on
 * `ctx` after its own await past the deadline still throws, which the deadline
 * makes unavoidable.
 *
 * A handler's throw or rejection goes to `reportError` in the SDK's shape and is
 * nobody else's business: the returned promise resolves once every handler has
 * settled, whatever came of them. Without a reporter of the caller's, the
 * runner's own `emitError` hears of it, or `console.error` when there is none.
 *
 * A runner that lists no extensions or makes no context is talked to the SDK's
 * way, `emit(event)`, and so is one whose `emit` is a property of its own: the
 * SDK keeps `emit` on the prototype, so an instance property is a host or a test
 * that took the dispatch over (upstream's wrapper tests hold a session's
 * shutdown by replacing `emit`), and it is not bypassed. A runner that can do
 * neither is a rejection (the caller's `.catch`).
 */
export async function emitToEachExtension(
  runner: ExtensionRunner,
  event: ShutdownEvent,
  reportError?: (error: ExtensionHandlerError) => void,
): Promise<void> {
  const { extensions } = runner as ExtensionRunner & HandlerListing;
  // An `emit` of the runner's own owns the dispatch (see the module comment).
  const ownsEmit = Object.prototype.hasOwnProperty.call(runner, "emit");
  if (ownsEmit || !Array.isArray(extensions) || typeof runner.createContext !== "function") {
    if (typeof runner.emit !== "function") throw new Error("the extension runner can neither list its handlers nor emit");
    await runner.emit(event);
    return;
  }
  const report = reportError ?? reportThrough(runner);
  const ctx = runner.createContext();
  const settled: Array<Promise<void>> = [];
  for (const { ext, handlers } of snapshotEventHandlers(extensions, event.type)) {
    // Not queued: each call starts its handler here, before the loop goes on.
    for (const handler of handlers) settled.push(settleHandler(handler, event, ctx, ext.path, report));
  }
  await Promise.allSettled(settled);
}

/** The SDK's own (`snapshotEventHandlers` in its `runner.js`): each extension's handlers for the event, copied. */
function snapshotEventHandlers(
  extensions: NonNullable<HandlerListing["extensions"]>,
  eventType: string,
): Array<{ ext: { path: string }; handlers: ReadonlyArray<Handler> }> {
  return extensions.map((ext) => ({ ext, handlers: ext.handlers.get(eventType)?.slice() ?? [] }));
}

/** One handler's run: a synchronous throw and a rejection alike are reported and end there. */
async function settleHandler(
  handler: Handler,
  event: ShutdownEvent,
  ctx: unknown,
  extensionPath: string,
  report: (error: ExtensionHandlerError) => void,
): Promise<void> {
  try {
    await handler(event, ctx);
  } catch (err) {
    report({
      extensionPath,
      event: event.type,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  }
}

function reportThrough(runner: ExtensionRunner): (error: ExtensionHandlerError) => void {
  const { emitError } = runner;
  if (typeof emitError === "function") return (error) => emitError.call(runner, error);
  return (error) => console.error(`[pi-web] ${error.extensionPath}: ${error.event} handler failed: ${error.error}`);
}
