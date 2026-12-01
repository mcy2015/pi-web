import type { ExtensionContext, InlineExtension, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { readHarnessSettings } from "./harness-settings-file";
import { isMcpTool } from "../mcp-read-only-policy";
import type { SessionEntry } from "../types";
import { classifyToolCall } from "./execution-mode-policy";
import { DEFAULT_TRUSTED_CHECKS } from "./execution-mode-policy";
import { readSessionExecutionMode } from "./execution-mode-state";

/**
 * The fork's approval gate (docs/agents/harness.md, "Execution modes"): an inline extension that
 * reads the session's execution mode at every `tool_call`, classifies the call
 * (`execution-mode-policy.ts`), and on `confirm` asks the user through `ctx.ui.confirm` — or
 * blocks outright when no dialog-capable UI is available. It never blocks in `default` and
 * `full`. It rides the factory array of every non-Chat-only session of the main
 * tree — subagents build their own (subagent-runtime.ts), and a side chat that never
 * recorded a mode reads as `default` — injected like `createReadOnlyMcpPolicyExtension`,
 * not through `builtin()`: the gate must not be a tool another extension can swap.
 */

export const EXECUTION_MODE_GATE_EXTENSION_NAME = "pi-web-execution-mode-gate";

export const EXECUTION_MODE_GATE_TITLE = "Execution mode: {mode}";
export const EXECUTION_MODE_GATE_MESSAGE = "{toolName}: {reason}. Allow once?";

export interface ExecutionModeGateOptions {
  /** The checks `confirm` mode runs without asking; defaults to the harness settings' `trustedChecks`. */
  trustedChecks?: () => readonly string[];
}

/** The dialog title: "Execution mode: confirm". */
export function executionModeGateTitle(mode: string): string {
  return EXECUTION_MODE_GATE_TITLE.replace("{mode}", mode);
}

/** The dialog message: the first line of the command, or the tool name, with the reason. */
export function executionModeGateMessage(toolName: string, reason: string, command?: string): string {
  const subject = command !== undefined && command.trim().length > 0 ? `${toolName} ${firstLine(command)}` : toolName;
  return EXECUTION_MODE_GATE_MESSAGE.replace("{toolName}", subject).replace("{reason}", reason);
}

function firstLine(text: string): string {
  const line = text.split("\n")[0].trim();
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

/** The trusted checks: the option's, else the harness settings', else the defaults; a failing read falls back. */
export function resolveTrustedChecks(options?: ExecutionModeGateOptions): readonly string[] {
  if (options?.trustedChecks) return options.trustedChecks();
  try {
    return readHarnessSettings().trustedChecks ?? DEFAULT_TRUSTED_CHECKS;
  } catch {
    return DEFAULT_TRUSTED_CHECKS;
  }
}

/** The mode a branch records, `default` when it records none. */
export function readExecutionModeFromBranch(branch: readonly unknown[]): string {
  return readSessionExecutionMode(branch as unknown as SessionEntry[]) ?? "default";
}

export function createExecutionModeGateExtension(options?: ExecutionModeGateOptions): InlineExtension {
  return {
    name: EXECUTION_MODE_GATE_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      // Nested calls (a codemode script's) pass through tool_call as well, with parentToolCallId set.
      pi.on("tool_call", async (event, ctx) => {
        const mode = readSessionExecutionMode(ctx.sessionManager.getBranch() as unknown as SessionEntry[]) ?? "default";
        if (mode === "default" || mode === "full") return undefined;
        const info = pi.getAllTools().find((candidate) => candidate.name === event.toolName);
        const isMcp = info !== undefined && isMcpTool(info);
        const readOnlyHint = info?.annotations?.readOnlyHint === true;
        const command = event.toolName === "bash" && typeof event.input.command === "string" ? event.input.command : undefined;
        const { action, reason } = classifyToolCall({
          toolName: event.toolName,
          command,
          mode,
          isMcp,
          readOnlyHint,
          trustedChecks: resolveTrustedChecks(options),
        });
        if (action === "allow") return undefined;
        if (!ctx.hasUI) return { block: true, reason };
        const ok = await ctx.ui.confirm(
          executionModeGateTitle(mode),
          executionModeGateMessage(event.toolName, reason, command),
        );
        return ok ? undefined : { block: true, reason };
      });
    },
  };
}

/** The handler the factory registers, for tests; `pi` and `ctx` are the real extension API shapes. */
export type ExecutionModeGateHandler = (
  event: ToolCallEvent,
  ctx: ExtensionContext,
) => Promise<{ block: true; reason: string } | undefined>;
