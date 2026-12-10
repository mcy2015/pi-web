import type { ExecutionMode } from "./execution-mode-state";
import { SUBAGENT_CONTROL_TOOL_NAMES } from "../subagents";

/**
 * The fork's approval gate classifier (docs/agents/harness.md, "Execution modes"). Pure: given a
 * tool call and the session's mode it says `allow` or `confirm`; the extension
 * (`execution-mode-extension.ts`) turns `confirm` into a dialog or a block. The gate errs toward
 * confirming: a call is allowed only on the one path spelled out below, everything else asks.
 */

/** The commands bash may run in `confirm` mode; the ones with arguments that matter have a rule below. */
export const READ_ONLY_COMMANDS: readonly string[] = [
  "ls", "cat", "head", "tail", "wc", "file", "stat", "du", "df", "which", "echo", "pwd", "whoami",
  "date", "uname", "env", "grep", "rg", "find", "fd", "tree", "diff", "sed", "sort", "uniq",
  "jq", "yq", "ps", "lsof", "netstat", "node", "npm", "gh", "git", "cargo", "go", "dotnet", "python3",
];

/** The checks `confirm` runs without asking when the harness settings name none (T7's `trustedChecks`). */
export const DEFAULT_TRUSTED_CHECKS: readonly string[] = [
  "npm test",
  "npm run lint",
  "npm run typecheck",
  "npx tsc --noEmit",
  "go test",
  "dotnet test",
];

export interface ToolCallClassificationInput {
  toolName: string;
  command?: string;
  mode: ExecutionMode;
  isMcp?: boolean;
  readOnlyHint?: boolean;
  trustedChecks?: readonly string[];
}

export interface ToolCallClassification {
  action: "allow" | "confirm";
  reason: string;
}

// ---------------------------------------------------------------------------
// Quoting
// ---------------------------------------------------------------------------

/** Where the quote starting at `text[index]` (a `"` or `'`) closes; `text.length` when unterminated. */
function closingQuote(text: string, index: number): number {
  const quote = text[index];
  let cursor = index + 1;
  while (cursor < text.length) {
    if (quote === '"' && text[cursor] === "\\") {
      cursor += 2;
      continue;
    }
    if (text[cursor] === quote) return cursor;
    cursor += 1;
  }
  return text.length;
}

/** The first index of `needle` in text a shell would expand: outside single quotes, or inside double quotes. */
function expandableIndexOf(text: string, needle: string): number {
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === "'") {
      index = closingQuote(text, index) + 1;
      continue;
    }
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (text.startsWith(needle, index)) return index;
    index += 1;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Shell segmentation
// ---------------------------------------------------------------------------

/** Splits a segment into words the way a shell does: whitespace outside quotes, backslash escapes. */
function splitWords(segment: string): string[] {
  const words: string[] = [];
  let current = "";
  let index = 0;
  while (index < segment.length) {
    const char = segment[index];
    if (char === "'" || char === '"') {
      const end = closingQuote(segment, index);
      current += segment.slice(index + 1, Math.min(end, segment.length));
      index = end + 1;
      continue;
    }
    if (char === "\\" && index + 1 < segment.length) {
      current += segment[index + 1];
      index += 2;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) words.push(current);
      current = "";
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  if (current.length > 0) words.push(current);
  return words;
}

/** `&` that starts a redirection (`>&`, `&>`) rather than `&&` or a background `&`. */
function isRedirectionAmpersand(command: string, index: number): boolean {
  const next = command[index + 1];
  const previous = command[index - 1];
  return (next === ">" || previous === ">") && next !== "&" && previous !== "&";
}

/**
 * Splits a shell command at `;`, `|`, `&`, `&&`, `||` and newlines (the operators are not kept).
 * Text inside single or double quotes stays whole (`echo "a;rm"` is one segment); a backslash
 * outside quotes escapes the next character; the `&` of `2>&1` and `&>` and the `|` of bash's
 * clobber redirect `>|` are not separators. Whitespace-only segments are dropped.
 */
export function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let index = 0;
  while (index < command.length) {
    const char = command[index];
    if (char === "'" || char === '"') {
      const end = closingQuote(command, index);
      current += command.slice(index, Math.min(end + 1, command.length));
      index = end + 1;
      continue;
    }
    if (char === "\\" && index + 1 < command.length) {
      current += command.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char === "&" && isRedirectionAmpersand(command, index)) {
      current += char;
      index += 1;
      continue;
    }
    // `>|`, `>>|`, `&>|`: the `|` belongs to the redirect (`>| cat` writes a file named cat).
    if (char === "|" && command[index - 1] === ">") {
      current += char;
      index += 1;
      continue;
    }
    if (char === ";" || char === "|" || char === "&" || char === "\n") {
      segments.push(current);
      current = "";
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter((segment) => segment.length > 0);
}

// ---------------------------------------------------------------------------
// Redirections
// ---------------------------------------------------------------------------

const ALLOWED_REDIRECT_TARGETS: ReadonlySet<string> = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);

/** The word after a redirection operator: a duplicated descriptor (`>&1`) or a file name, quoted or not. */
const REDIRECT_TARGET = /^>&[0-9]+|^"[^"]*"|^'[^']*'|^[^\s;&|]+/;

/**
 * The target of every redirection outside quotes: the first word after `>`, `>>`, `&>`, `2>`,
 * `2>>`… . A duplicated descriptor (`2>&1`) has no target and lists nothing; a here-string or
 * heredoc (`<<`, `<<<`) is not a redirection out and lists nothing either. The `|` of bash's
 * clobber redirect (`>|`, `>>|`, `&>|`) belongs to the operator and is skipped with it. The
 * operators inside single or double quotes do not redirect.
 */
export function redirectTargets(command: string): string[] {
  const targets: string[] = [];
  let index = 0;
  while (index < command.length) {
    const char = command[index];
    if (char === "'" || char === '"') {
      index = closingQuote(command, index) + 1;
      continue;
    }
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "<") {
      index += 1;
      continue;
    }
    if (char !== ">" && char !== "&" && !/[0-9]/.test(char)) {
      index += 1;
      continue;
    }
    const rest = command.slice(index);
    // `2>`, `&>`, `>`, `>>`, `2>>`, `&>>`: an optional descriptor, then `>` or `>>`, then
    // optionally the `|` of `>|`.
    const match = /^(?:[0-9]+|&)?>>?\|?/.exec(rest);
    if (!match || (rest[0] !== ">" && match[0].length < 2)) {
      index += 1;
      continue;
    }
    // `2>&1`: the descriptor is duplicated, nothing is written to a file.
    const operatorEnd = match[0].length;
    const after = rest.slice(operatorEnd).trimStart();
    if (/^&[0-9]/.test(after)) {
      index += operatorEnd;
      continue;
    }
    // `2>& file` is bash's ambiguous redirect, or a file named like the next word: never /dev/*.
    if (after.startsWith("&")) {
      targets.push(after.split(/\s/)[0]);
      index += operatorEnd;
      continue;
    }
    const target = REDIRECT_TARGET.exec(after)?.[0];
    if (target !== undefined && target.length > 0) targets.push(target);
    index += operatorEnd;
  }
  return targets;
}

// ---------------------------------------------------------------------------
// Command rules
// ---------------------------------------------------------------------------

/** Why a read-only command's arguments leave the read-only set, or undefined when they stay in it. */
type ArgumentRule = (args: readonly string[]) => string | undefined;

const VERSION_FLAGS: readonly string[] = ["--version", "-V", "-v", "version"];

/** Any of the arguments is one of these, `--flag=value`, or `-flag.suffix` (`sed -i.bak`). */
function refusesFlags(flags: readonly string[]): ArgumentRule {
  return (args) => args.find((arg) => flags.some((flag) => arg === flag || arg.startsWith(`${flag}=`) || (flag.startsWith("-") && !flag.startsWith("--") && arg.startsWith(`${flag}.`))));
}

/**
 * Like `refusesFlags`, but a short flag is also refused inside a combined cluster (`-ni` for
 * `-i`) or with an attached value (`-ibak`, `-ox`), the way getopt reads them; `--flag` matches
 * itself and `--flag=value`.
 */
function refusesFlagsCombined(flags: readonly string[]): ArgumentRule {
  const patterns = flags.map((flag) => (flag.startsWith("--") ? new RegExp(`^${flag}(?:=|$)`) : new RegExp(`^-[^-]*${flag.slice(1)}`)));
  return (args) => args.find((arg) => patterns.some((pattern) => pattern.test(arg)));
}

/** Only these arguments, nothing else. */
function onlyFlags(flags: readonly string[]): ArgumentRule {
  return (args) => (args.every((arg) => flags.includes(arg)) ? undefined : args[0]);
}

const VERSION_ONLY: ArgumentRule = onlyFlags(VERSION_FLAGS);

/** `git` options before the subcommand that point it at another repository or run something else. */
const GIT_GLOBAL_OPTIONS: readonly string[] = ["-c", "--config-env", "--exec-path", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--list-cmds"];

function gitGlobalOption(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "-C") {
      if (args[index + 1] !== ".") return "-C elsewhere";
      index += 1;
      continue;
    }
    if (arg.startsWith("-C") && arg !== "-C.") return arg;
    if (GIT_GLOBAL_OPTIONS.some((option) => arg === option || arg.startsWith(`${option}=`))) return arg;
    if (!arg.startsWith("-")) break;
  }
  return undefined;
}

const GIT_READ_ONLY_SUBCOMMANDS: readonly string[] = ["status", "log", "diff", "show", "rev-parse", "ls-files", "remote", "describe", "blame", "shortlog", "branch", "stash"];

/** Where the subcommand starts: past the global options and `-C`'s argument, at the first word that is not an option. */
function gitSubcommandIndex(args: readonly string[]): number {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "-C") {
      index += 1;
      continue;
    }
    if (!arg.startsWith("-")) return index;
  }
  return -1;
}

/**
 * `git` whose subcommand reads, and writes or runs nothing: no `--output`, no `-c`/`--exec-path`/
 * `-C` elsewhere, no `--ext-diff`/`--textconv` (they run the external drivers the repository
 * configures). The subcommand is the first non-option word; a read-only name later in the line
 * (`git commit -m log`) is an argument.
 */
const GIT_RULE: ArgumentRule = (args) => {
  const global = gitGlobalOption(args);
  if (global) return global;
  const subcommandIndex = gitSubcommandIndex(args);
  if (subcommandIndex === -1) return args[0];
  const subcommand = args[subcommandIndex];
  if (!GIT_READ_ONLY_SUBCOMMANDS.includes(subcommand)) return subcommand;
  const rest = args.slice(subcommandIndex + 1);
  const refused = rest.find((arg) => arg === "--output" || arg.startsWith("--output=") || arg.startsWith("-o")
    || arg === "--ext-diff" || arg === "--textconv");
  if (refused) return refused;
  switch (subcommand) {
    case "remote":
      return rest.length === 0 || (rest.length === 1 && (rest[0] === "-v" || rest[0] === "show"))
        || (rest.length === 2 && rest[0] === "show")
        ? undefined : `remote ${rest[0] ?? ""}`.trim();
    case "branch":
      return rest.length === 0 || rest.every((arg) => ["--list", "-a", "-r", "-v", "--show-current"].includes(arg))
        ? undefined : `branch ${rest[0] ?? ""}`.trim();
    case "stash":
      return rest.length === 1 && rest[0] === "list" ? undefined : `stash ${rest[0] ?? ""}`.trim();
    case "rev-parse":
      return rest.every((arg) => !arg.startsWith("-")) || rest.every((arg) => ["--short", "--verify", "--abbrev-ref", "--is-inside-work-tree", "--show-toplevel", "--git-dir", "--quiet", "--sq", "--not", "--all", "--branches", "--tags", "--remotes", "--local-env-vars", "--absolute-git-dir"].includes(arg))
        ? undefined : rest.find((arg) => arg.startsWith("-"));
    case "ls-files":
      return rest.every((arg) => ["--cached", "--deleted", "--modified", "--others", "--exclude-standard", "--stage", "--full-name", "--abbrev", "--error-unmatch", "-c", "-d", "-m", "-o", "-s", "-u", "-k", "-z", "-v", "-t", "-i", "--eol", "--debug", "--deduplicate", "--sparse"].includes(arg) || !arg.startsWith("-"))
        ? undefined : rest.find((arg) => arg.startsWith("-"));
    default:
      // status, log, diff, show, describe, blame, shortlog: read-only with any arguments.
      return undefined;
  }
};

/** The read-only commands whose arguments decide, as `command -> rule over its arguments`. */
const ARGUMENT_RULES: ReadonlyMap<string, ArgumentRule> = new Map([
  ["sed", refusesFlagsCombined(["-i", "-I", "--in-place"])],
  ["find", refusesFlags(["-exec", "-ok", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls", "-execdir", "-okdir"])],
  ["rg", refusesFlags(["--pre", "--hostname-bin"])],
  ["fd", refusesFlagsCombined(["-x", "-X", "--exec", "--exec-batch"])],
  ["tree", refusesFlagsCombined(["-o", "--output"])],
  ["file", refusesFlagsCombined(["-C"])],
  ["yq", refusesFlagsCombined(["-i", "--in-place"])],
  ["sort", refusesFlagsCombined(["-o", "--output", "--compress-program"])],
  ["uniq", (args) => args[1]],
  ["env", (args) => args[0]],
  ["date", refusesFlags(["-s", "--set"])],
  ["git", GIT_RULE],
  ["node", VERSION_ONLY],
  ["npm", (args) => (args.length > 0 && ["ls", "view", "outdated"].includes(args[0]) ? undefined : VERSION_ONLY(args))],
  ["npx", (args) => (args.length === 2 && args[0] === "tsc" && args[1] === "--noEmit" ? undefined : VERSION_ONLY(args))],
  ["cargo", VERSION_ONLY],
  ["go", (args) => (args.length === 1 && (args[0] === "version" || args[0] === "env") ? undefined : VERSION_ONLY(args))],
  ["dotnet", VERSION_ONLY],
  ["python3", VERSION_ONLY],
  ["gh", (args) => (args.length >= 2 && ((args[0] === "pr" || args[0] === "issue") && ["view", "list"].includes(args[1]))
    ? undefined : VERSION_ONLY(args))],
]);

/** Read-only by name alone: any arguments go (`echo` included; substitution, redirection and `$` are checked globally). */
const NO_ARGUMENT_RULES: ReadonlySet<string> = new Set(READ_ONLY_COMMANDS.filter((name) => !ARGUMENT_RULES.has(name)));

/** Every read-only command either has an argument rule or is read-only by name alone. */
function isReadOnlyCommand(name: string): boolean {
  return ARGUMENT_RULES.has(name) || NO_ARGUMENT_RULES.has(name);
}

/** Matches a trusted check: the whole segment equals it, or starts with it followed by a space. */
function matchesTrustedCheck(segment: string, trustedChecks: readonly string[]): boolean {
  return trustedChecks.some((check) => {
    const trimmed = check.trim();
    return trimmed.length > 0 && (segment === trimmed || segment.startsWith(`${trimmed} `));
  });
}

/**
 * The one allow path: no `$(`, backtick or `<(` outside quotes; every redirection outside quotes
 * goes to `/dev/null`, `/dev/stdout` or `/dev/stderr`; each segment's command is a read-only
 * command whose arguments pass its rule, taken literally (no `$` outside single quotes, since an
 * expansion can complete a refused flag), or the whole segment is a trusted check (prefix match).
 */
export function classifyShellCommand(
  command: string,
  trustedChecks: readonly string[] = DEFAULT_TRUSTED_CHECKS,
): ToolCallClassification {
  if (command.trim().length === 0) return { action: "confirm", reason: "empty command" };
  // Substitution runs whatever it wraps, inside double quotes too; only single quotes keep it text.
  for (const marker of ["$(", "`", "<("]) {
    if (expandableIndexOf(command, marker) !== -1) return { action: "confirm", reason: `command substitution (${marker})` };
  }
  for (const target of redirectTargets(command)) {
    if (!ALLOWED_REDIRECT_TARGETS.has(target)) return { action: "confirm", reason: `redirects to ${target}` };
  }
  const segments = splitShellSegments(command);
  if (segments.length === 0) return { action: "confirm", reason: "empty command" };
  for (const segment of segments) {
    // A trusted check is matched on the whole segment, before the command's own rule.
    if (matchesTrustedCheck(segment, trustedChecks)) continue;
    const [name, ...args] = splitWords(segment);
    if (name === undefined || !isReadOnlyCommand(name)) {
      return { action: "confirm", reason: name === undefined ? "empty command" : `"${name}" is not a read-only command` };
    }
    const rule = ARGUMENT_RULES.get(name);
    // `-delete$Z`, `${u:--i}`, `--output$Z=x`: an argument the shell expands is not the one checked.
    if (rule !== undefined && expandableIndexOf(segment, "$") !== -1) {
      return { action: "confirm", reason: `${name}: argument contains "$"` };
    }
    const refused = rule?.(args);
    if (refused !== undefined) return { action: "confirm", reason: `${name}: ${refused}` };
  }
  return { action: "allow", reason: "read-only command" };
}

// ---------------------------------------------------------------------------
// The mode matrix
// ---------------------------------------------------------------------------

const SUBAGENT_ALWAYS_ALLOWED: ReadonlySet<string> = new Set(SUBAGENT_CONTROL_TOOL_NAMES.filter((name) => name !== "Agent"));
const WRITE_TOOLS: ReadonlySet<string> = new Set(["edit", "write"]);
const SHELL_OR_WRITE: ReadonlySet<string> = new Set(["bash", "powershell", "edit", "write"]);
const SHELL_TOOLS: ReadonlySet<string> = new Set(["bash", "powershell"]);

/**
 * The mode matrix. `default` and `full` allow everything; `ask` and `plan` confirm every tool
 * that can change anything (bash, powershell, Agent, edit, write, MCP tools without
 * `readOnlyHint`); `confirm` confirms the writes, Agent, powershell and MCP writes, and
 * classifies bash; `auto-edit` lets edit/write through and is `confirm` for the rest. The
 * subagent control tools other than Agent never ask (`Agent` is a write: it can
 * spawn anything, so the modes classify it).
 */
export function classifyToolCall(input: ToolCallClassificationInput): ToolCallClassification {
  const { toolName, mode } = input;
  if (SUBAGENT_ALWAYS_ALLOWED.has(toolName)) return { action: "allow", reason: "subagent control tool" };
  if (mode === "default" || mode === "full") return { action: "allow", reason: `${mode} mode` };

  const ask = (detail: string): ToolCallClassification => ({ action: "confirm", reason: `${toolName} in ${mode} mode: ${detail}` });
  if (input.isMcp) {
    return input.readOnlyHint === true
      ? { action: "allow", reason: `${toolName}: MCP tool marked read-only` }
      : ask("MCP tool without readOnlyHint");
  }
  if (toolName === "Agent") return ask("spawns a subagent");
  if (mode === "ask" || mode === "plan") {
    return SHELL_OR_WRITE.has(toolName) ? ask("can change things") : { action: "allow", reason: `${toolName}: read-only tool` };
  }
  if (toolName === "bash") return classifyShellCommand(input.command ?? "", input.trustedChecks);
  if (SHELL_TOOLS.has(toolName)) return ask("shell");
  if (WRITE_TOOLS.has(toolName)) {
    return mode === "auto-edit"
      ? { action: "allow", reason: "auto-edit mode allows edits" }
      : ask("writes");
  }
  return { action: "allow", reason: `${toolName}: read-only tool` };
}
