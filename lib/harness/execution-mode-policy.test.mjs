import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Only the pure classifier is under test here: nothing below reaches the session files, the
// harness settings, or rpc-manager (those paths go through execution-mode-extension.test.mjs).
const {
  DEFAULT_TRUSTED_CHECKS,
  READ_ONLY_COMMANDS,
  classifyShellCommand,
  classifyToolCall,
  redirectTargets,
  splitShellSegments,
} = await createJiti(import.meta.url).import("./execution-mode-policy.ts");

const MODES = ["default", "ask", "plan", "confirm", "auto-edit", "full"];

function action(command, trustedChecks) {
  return classifyShellCommand(command, trustedChecks).action;
}

test("READ_ONLY_COMMANDS holds the read-only names, each with an argument rule or none to need", () => {
  for (const name of ["ls", "cat", "grep", "rg", "find", "sed", "git", "node", "npm", "gh", "go", "cargo", "dotnet", "python3", "echo", "env", "jq"]) {
    assert.ok(READ_ONLY_COMMANDS.includes(name), name);
  }
  for (const name of ["rm", "mv", "cp", "mkdir", "touch", "chmod", "curl", "wget", "tee", "xargs", "perl", "ruby", "sh", "bash", "make", "docker", "awk"]) {
    assert.ok(!READ_ONLY_COMMANDS.includes(name), name);
  }
  assert.deepEqual([...DEFAULT_TRUSTED_CHECKS], ["npm test", "npm run lint", "npm run typecheck", "npx tsc --noEmit", "go test", "dotnet test"]);
});

test("splitShellSegments: operators outside quotes split, text inside single or double quotes stays whole", () => {
  assert.deepEqual(splitShellSegments('echo "a;rm"'), ['echo "a;rm"']);
  assert.deepEqual(splitShellSegments("echo 'a|b'"), ["echo 'a|b'"]);
  assert.deepEqual(splitShellSegments("ls && rm x"), ["ls", "rm x"]);
  assert.deepEqual(splitShellSegments("ls;git status"), ["ls", "git status"]);
  assert.deepEqual(splitShellSegments("ls | grep x"), ["ls", "grep x"]);
  assert.deepEqual(splitShellSegments("ls || cat f"), ["ls", "cat f"]);
  assert.deepEqual(splitShellSegments("ls\nrm x"), ["ls", "rm x"]);
  assert.deepEqual(splitShellSegments("ls & cat f"), ["ls", "cat f"]);
  // `2>&1` and `&>` are redirections, not separators.
  assert.deepEqual(splitShellSegments("ls 2>&1"), ["ls 2>&1"]);
  assert.deepEqual(splitShellSegments("ls &> /dev/null"), ["ls &> /dev/null"]);
  assert.deepEqual(splitShellSegments("ls 2>&1 | grep x"), ["ls 2>&1", "grep x"]);
  // `>|` is bash's clobber redirect, not a `>` followed by a pipe.
  assert.deepEqual(splitShellSegments("echo x >| cat"), ["echo x >| cat"]);
  assert.deepEqual(splitShellSegments("echo x >|cat"), ["echo x >|cat"]);
  assert.deepEqual(splitShellSegments("ls &>| cat"), ["ls &>| cat"]);
  assert.deepEqual(splitShellSegments("echo x >| cat | grep x"), ["echo x >| cat", "grep x"]);
  assert.deepEqual(splitShellSegments("echo '>| not a redirect'"), ["echo '>| not a redirect'"]);
  // Whitespace-only segments are dropped; an escaped separator is text.
  assert.deepEqual(splitShellSegments("ls ;;  ;  "), ["ls"]);
  assert.deepEqual(splitShellSegments("echo a\\;b"), ["echo a\\;b"]);
  assert.deepEqual(splitShellSegments("echo \"q\\\"; rm x\""), ['echo "q\\"; rm x"']);
  assert.deepEqual(splitShellSegments(""), []);
  assert.deepEqual(splitShellSegments("   "), []);
});

test("redirectTargets: every redirection's target, except duplicated descriptors", () => {
  assert.deepEqual(redirectTargets("ls > out.txt"), ["out.txt"]);
  assert.deepEqual(redirectTargets("ls > /dev/null"), ["/dev/null"]);
  assert.deepEqual(redirectTargets("ls >> out.txt"), ["out.txt"]);
  assert.deepEqual(redirectTargets("ls 2> err.txt"), ["err.txt"]);
  assert.deepEqual(redirectTargets("ls 2>> /dev/null"), ["/dev/null"]);
  assert.deepEqual(redirectTargets("ls &> out.txt"), ["out.txt"]);
  assert.deepEqual(redirectTargets("ls &>> out.txt"), ["out.txt"]);
  assert.deepEqual(redirectTargets("ls 2>&1"), []);
  assert.deepEqual(redirectTargets("ls 2>&1 > /dev/null"), ["/dev/null"]);
  assert.deepEqual(redirectTargets("ls 2>& 1"), ["&"], "`2>& 1` is an ambiguous redirect, never /dev/*");
  assert.deepEqual(redirectTargets("ls > /dev/null 2>&1"), ["/dev/null"]);
  assert.deepEqual(redirectTargets("echo '> not a redirect'"), []);
  assert.deepEqual(redirectTargets('echo "> not a redirect"'), []);
  assert.deepEqual(redirectTargets("cat <<< here"), []);
  assert.deepEqual(redirectTargets("cat <<EOF"), []);
  assert.deepEqual(redirectTargets("ls 1>/dev/null"), ["/dev/null"]);
  assert.deepEqual(redirectTargets("ls >out"), ["out"]);
  assert.deepEqual(redirectTargets("ls > 'out file'"), ["'out file'"]);
  assert.deepEqual(redirectTargets('ls > "out file"'), ['"out file"']);
  assert.deepEqual(redirectTargets("echo x >| cat"), ["cat"], "the `|` of `>|` is part of the operator");
  assert.deepEqual(redirectTargets("echo x >|cat"), ["cat"]);
  assert.deepEqual(redirectTargets("ls &>| cat"), ["cat"]);
  assert.deepEqual(redirectTargets("echo x >>| cat"), ["cat"]);
  assert.deepEqual(redirectTargets("echo x 2>| cat"), ["cat"]);
  assert.deepEqual(redirectTargets("ls > /dev/null >| cat"), ["/dev/null", "cat"]);
  assert.deepEqual(redirectTargets("ls >|/dev/null"), ["/dev/null"]);
  assert.deepEqual(redirectTargets("ls"), []);
});

test("classifyShellCommand: the §6 list", () => {
  const confirm = [
    'bash -c "rm x"',
    "xargs rm",
    "find . -exec rm {} \\;",
    'node -e "..."',
    'python3 -c "import os"',
    "perl -e 1",
    "git config alias.x '!rm'",
    "echo $(rm x)",
    "`rm x`",
    "ls && rm x",
    "tsc",
    "go build",
    "git branch -D x",
    "git -C /other status",
    "sed -i s/a/b/ f",
    "ls > out.txt",
    "",
    "   ",
    "rm -rf build",
    "tee f",
    "mkdir x",
    "git commit -S",
    "npm run build",
  ];
  const allow = [
    "npm test",
    "npx tsc --noEmit",
    "go test",
    "git branch",
    "git -C . status",
    "sed -n 1p f",
    "ls > /dev/null",
    "ls 2>&1",
    'echo "a;rm"',
  ];
  for (const command of confirm) assert.equal(action(command), "confirm", command);
  for (const command of allow) assert.equal(action(command), "allow", command);
});

test("reviewer bypass samples: git's subcommand is the first non-option word, never a later argument", () => {
  const confirm = [
    "git commit -m log", "git commit -m diff", "git push origin status", "git checkout -b log", "git checkout branch",
    "git checkout -- log", "git switch log", "git reset --hard status", "git tag log", "git tag -d status", "git rm diff",
    "git add status", "git merge log", "git apply status",
  ];
  for (const command of confirm) assert.equal(action(command), "confirm", command);
  assert.match(classifyShellCommand("git commit -m log").reason, /git: commit/);
  assert.match(classifyShellCommand("git push origin status").reason, /git: push/);
  for (const command of ["git status", "git -C . status", "git -C. status", "git --no-pager log", "git -C . --no-pager status", "git log --oneline -3"]) {
    assert.equal(action(command), "allow", command);
  }
});

test("reviewer bypass samples: git log/diff/show with --ext-diff or --textconv runs what the repository configures", () => {
  for (const command of ["git log --ext-diff", "git diff --textconv", "git show --ext-diff HEAD", "git diff --ext-diff --textconv"]) {
    assert.equal(action(command), "confirm", command);
  }
  assert.equal(action("git diff --no-ext-diff HEAD~1"), "allow");
});

test("reviewer bypass samples: a `$` outside single quotes refuses a ruled command's arguments", () => {
  const confirm = [
    "find . -delete$Z", "find . -exec$Z rm {} +", "find . ${u:--delete}", "sed -i$Z s/a/b/ f", "sed --in-place$Z s/a/b/ f",
    "sed ${u:--i} s/a/b/ f", "git log --output$Z=x", "git ${u:--c} core.sshCommand=x remote show origin",
    "git ${u:---exec-path}=/x status", "rg --pre$X rm x", "yq -i$X .a=1 f.yaml", 'sed "$HOME/x" s/a/b/',
  ];
  for (const command of confirm) assert.equal(action(command), "confirm", command);
  assert.match(classifyShellCommand("find . -delete$Z").reason, /find: argument contains "\$"/);
  for (const command of ["sed 's/$//' f", "sed s/\\$// f", "ls \"$HOME\"", "cat $f", "echo $HOME", "git log --format='%h %s'"]) {
    assert.equal(action(command), "allow", command);
  }
});

test("reviewer bypass samples: whitelisted commands that can execute or write", () => {
  const confirm = [
    // awk runs system(), pipes into sh and writes files; it is not a read-only command any more.
    "awk 'BEGIN{system(\"rm x\")}'", 'awk "BEGIN{print 1 | \\"sh\\"}"', "awk 'BEGIN{print \"x\" > \"out.txt\"}'", "awk 1 f",
    // fd -x/-X/--exec/--exec-batch run a command; getopt clusters (-HIx) and attached values (-xrm) too.
    "fd -x rm", "fd -X rm", "fd --exec rm", "fd -xrm", "fd -HIx rm", "fd --exec-batch rm", "fd --exec=rm",
    // rg --pre and --hostname-bin run a command.
    "rg --pre rm x", "rg --pre=rm x", "rg --hostname-bin rm x", "rg --hostname-bin=rm x",
    // yq -i writes the file back; tree -o and file -C write a file; sed -I/-i edit in place.
    "yq -i .a=1 f.yaml", "yq --in-place .a=1 f.yaml", "yq -Pi .a=1 f.yaml",
    "tree -o x", "tree --output x", "tree -ao x", "tree -ox",
    "file -C magic", "file -zC magic", "file -Cmagic",
    "sed -I s/a/b/ f", "sed --in-place s/a/b/ f", "sed -ibak s/a/b/ f", "sed -ni s/a/b/ f",
  ];
  for (const command of confirm) assert.equal(action(command), "confirm", command);
  assert.match(classifyShellCommand("awk 1 f").reason, /"awk" is not a read-only command/);
  assert.match(classifyShellCommand("fd -x rm").reason, /fd: -x/);
  for (const command of [
    "fd rm", "fd -e ts -H", "rg -n x src", "rg --pcre2 x", "yq .x f.yaml", "yq -o json .x f",
    "tree -I node_modules", "tree -L 2", "file f", "file -b f", "sed -n 1p f", "sed -e s/a/b/ f",
  ]) {
    assert.equal(action(command), "allow", command);
  }
});

test("reviewer bypass samples: `>|` is a redirection, not a pipe", () => {
  for (const command of ["echo x >| cat", "echo x >|cat", "ls &>| cat", "echo x >>| cat", "echo x 2>| cat", "ls > /dev/null >| cat"]) {
    assert.equal(action(command), "confirm", command);
  }
  assert.match(classifyShellCommand("echo x >| cat").reason, /redirects to cat/);
  assert.equal(action("ls >| /dev/null"), "allow");
});

test("reviewer bypass samples: the retained allow path still allows", () => {
  const allow = [
    "npm test", "npm run lint", "go test", "dotnet test", "npx tsc --noEmit", "npm test -- --watch",
    "ls -la", "git status", "git -C . status", "git --no-pager log", "git branch", "git branch --list", "git remote -v",
    "git remote show origin", "sed -n 1p f", "ls > /dev/null", "ls 2>&1", "ls 2>&1 | grep x", "ls >/dev/null; cat f",
    "echo 'a;rm'", "echo 'a$b'", "echo 'a`b'", "git log --format='%h %s'", "ls | grep x",
  ];
  for (const command of allow) assert.equal(action(command), "allow", command);
  // The retained confirm path.
  const confirm = [
    "tsc", "go build", "npm run build", "mkdir", "tee f", "rm", "mv", "cp", "xargs rm", 'node -e "..."', 'python3 -c "import os"',
    'perl -e 1', "git commit -S", "git push", "git checkout b", "git switch b", "git reset --hard", "git rebase", "git merge b",
    "git revert", "git tag v1", "git stash push", "git config alias.x '!rm'", "git add .", "git rm f", "git -C /elsewhere status",
    "git -c x=y status", "echo $(rm x)", "`rm x`", "<(rm x)", "ls && rm x", "ls | sh", "ls\nrm x", "ls && \\\n rm x", "rm \\\n x",
  ];
  for (const command of confirm) assert.equal(action(command), "confirm", command);
});

test("classifyShellCommand: a reason names what was refused", () => {
  assert.match(classifyShellCommand("ls && rm x").reason, /"rm" is not a read-only command/);
  assert.match(classifyShellCommand("echo $(rm x)").reason, /command substitution/);
  assert.match(classifyShellCommand("ls > out.txt").reason, /redirects to out\.txt/);
  assert.match(classifyShellCommand("git branch -D x").reason, /git: branch/);
  assert.match(classifyShellCommand("sed -i s/a/b/ f").reason, /sed: -i/);
  assert.match(classifyShellCommand("").reason, /empty command/);
  assert.equal(classifyShellCommand("ls").reason, "read-only command");
});

test("classifyShellCommand: substitution is refused wherever the shell expands it", () => {
  for (const command of ["echo $(date)", "echo \"$(date)\"", "echo `date`", "cat <(rm x)", "ls $(rm x)"]) {
    assert.equal(action(command), "confirm", command);
  }
  assert.equal(action("echo '$(date)'"), "allow", "single quotes keep the text");
  assert.equal(action("echo 'a`b'"), "allow", "single quotes keep the backtick");
});

test("classifyShellCommand: redirections go to /dev/* only", () => {
  for (const target of ["/dev/null", "/dev/stdout", "/dev/stderr"]) {
    assert.equal(action(`ls > ${target}`), "allow", target);
    assert.equal(action(`ls 2> ${target}`), "allow", target);
    assert.equal(action(`ls &> ${target}`), "allow", target);
    assert.equal(action(`ls >> ${target}`), "allow", target);
  }
  for (const target of ["out.txt", "/tmp/x", "~/x", "dev/null"]) {
    assert.equal(action(`ls > ${target}`), "confirm", target);
    assert.equal(action(`ls 2>> ${target}`), "confirm", target);
    assert.equal(action(`ls &>> ${target}`), "confirm", target);
  }
  assert.equal(action("ls 2>&1"), "allow");
  assert.equal(action("ls 2>&1 | grep x"), "allow");
  assert.equal(action("ls 2>& 1"), "confirm", "stderr to a file named 1");
  assert.equal(action("ls >/dev/null; cat f"), "allow");
});

test("classifyShellCommand: read-only commands with argument rules", () => {
  const cases = [
    ["sed -n 1p f", "allow"], ["sed -e s/a/b/ f", "allow"], ["sed -i s/a/b/ f", "confirm"],
    ["sed --in-place s/a/b/ f", "confirm"], ["sed -i.bak s/a/b/ f", "confirm"],
    ["find . -name x", "allow"], ["find . -delete", "confirm"], ["find . -exec rm {} +", "confirm"],
    ["find . -ok rm {} \\;", "confirm"], ["find . -fprint0 list", "confirm"], ["find . -fprintf f %p", "confirm"],
    ["find . -execdir rm {} +", "confirm"],
    ["env", "allow"], ["env FOO=bar ls", "confirm"], ["env | grep PATH", "allow", "env piped is still env"],
    ["git status", "allow"], ["git log --oneline -5", "allow"], ["git diff HEAD~1", "allow"], ["git show HEAD", "allow"],
    ["git rev-parse HEAD", "allow"], ["git ls-files", "allow"], ["git describe --tags", "allow"], ["git blame f", "allow"],
    ["git shortlog", "allow"], ["git remote -v", "allow"], ["git remote show origin", "allow"], ["git remote", "allow"],
    ["git remote add x y", "confirm"], ["git remote remove x", "confirm"],
    ["git branch", "allow"], ["git branch --list", "allow"], ["git branch -a", "allow"], ["git branch -r", "allow"],
    ["git branch -v", "allow"], ["git branch --show-current", "allow"], ["git branch -D x", "confirm"], ["git branch -m new", "confirm"],
    ["git branch x", "confirm"], ["git stash list", "allow"], ["git stash", "confirm"], ["git stash pop", "confirm"],
    ["git commit -S", "confirm"], ["git push", "confirm"], ["git config alias.x '!rm'", "confirm"], ["git add .", "confirm"],
    ["git -c core.x=1 status", "confirm"], ["git --exec-path=/x status", "confirm"], ["git -C /other status", "confirm"],
    ["git -C . status", "allow"], ["git -C. status", "allow"], ["git --no-pager log", "allow"], ["git --git-dir x status", "confirm"],
    ["git log --output=x", "confirm"], ["git diff --output x", "confirm"],
    ["node --version", "allow"], ["node -v", "allow"], ["node -V", "allow"], ["node version", "allow"], ["node script.js", "confirm"],
    ["node -e 1", "confirm"], ["npm --version", "allow"], ["npm ls", "allow"], ["npm view pkg", "allow"], ["npm outdated", "allow"],
    ["npm install", "confirm"], ["npm i", "confirm"], ["npm run build", "confirm"], ["npm test", "allow"], ["npm run lint", "allow"],
    ["npx tsc --noEmit", "allow"], ["npx tsc", "confirm"], ["npx --version", "allow"], ["npx foo", "confirm"],
    ["cargo --version", "allow"], ["cargo build", "confirm"], ["cargo test", "confirm"],
    ["go version", "allow"], ["go env", "allow"], ["go env -w x", "confirm"], ["go build", "confirm"], ["go test", "allow"],
    ["dotnet --version", "allow"], ["dotnet build", "confirm"], ["dotnet test", "allow"],
    ["python3 --version", "allow"], ["python3 -V", "allow"], ["python3 -c 1", "confirm"], ["python3 x.py", "confirm"],
    ["gh pr view 1", "allow"], ["gh pr list", "allow"], ["gh issue view 1", "allow"], ["gh issue list", "allow"],
    ["gh pr create", "confirm"], ["gh issue create", "confirm"], ["gh repo clone x", "confirm"], ["gh --version", "allow"],
    ["date", "allow"], ["date -s x", "confirm"], ["date --set=x", "confirm"],
    ["echo anything at all", "allow"], ["echo 'a;rm'", "allow"], ["echo $(rm x)", "confirm"],
    ["cat f", "allow"], ["grep -rn x src", "allow"], ["rg -n x src", "allow"], ["ls -la", "allow"], ["ps aux", "allow"],
    ["lsof -i :3000", "allow"], ["jq .x f", "allow"], ["yq .x f", "allow"], ["diff a b", "allow"], ["stat f", "allow"],
    ["FOO=bar ls", "confirm"], ["FOO=bar", "confirm"],
  ];
  for (const [command, expected] of cases) assert.equal(action(command), expected, command);
});

test("classifyShellCommand: every segment must be read-only", () => {
  assert.equal(action("ls | grep x"), "allow");
  assert.equal(action("ls | xargs rm"), "confirm");
  assert.equal(action("ls;git status"), "allow");
  assert.equal(action("ls;git push"), "confirm");
  assert.equal(action("git status && rm x"), "confirm");
  assert.equal(action("ls && "), "allow", "a trailing operator leaves nothing to refuse");
  assert.equal(action("&"), "confirm", "only an operator");
  assert.equal(action("ls\nrm x"), "confirm");
});

test("classifyShellCommand: trusted checks", () => {
  for (const check of DEFAULT_TRUSTED_CHECKS) assert.equal(action(check), "allow", check);
  assert.equal(action("npm run lint --silent"), "allow", "a trusted check with extra arguments");
  assert.equal(action("npm test -- --watch"), "allow");
  assert.equal(action("npm run lintx"), "confirm", "a longer name is not the check");
  assert.equal(action("npm run lin"), "confirm", "a prefix of the check is not the check");
  assert.equal(action("rm -rf / ; npm test"), "confirm", "the other segment still counts");
  assert.equal(action("npm test; npm run build"), "confirm");
  assert.equal(action("tsc"), "confirm", "bare tsc is not a trusted check");
  // Custom trusted checks replace the defaults.
  assert.equal(action("npm test", ["npm run check"]), "confirm", "the default is gone with a custom list");
  assert.equal(action("npm run check", ["npm run check"]), "allow");
  assert.equal(action("npm run check --x", ["npm run check"]), "allow", "prefix match");
  assert.equal(action("npm run checking", ["npm run check"]), "confirm");
  assert.equal(action("npx tsc --noEmit", []), "allow", "npx tsc --noEmit is read-only by its own rule too");
  assert.equal(action("go test", []), "confirm", "go test is only trusted by default");
  assert.equal(action("dotnet test", []), "confirm", "dotnet test is only trusted by default");
});

test("classifyToolCall: default and full allow everything", () => {
  const tools = [
    { toolName: "edit" }, { toolName: "write" }, { toolName: "bash", command: "rm -rf /" }, { toolName: "powershell", command: "rm x" },
    { toolName: "Agent" }, { toolName: "get_subagent_result" }, { toolName: "steer_subagent" }, { toolName: "stop_subagent" },
    { toolName: "mcp__x__write", isMcp: true }, { toolName: "mcp__x__read", isMcp: true, readOnlyHint: true }, { toolName: "read" },
  ];
  for (const mode of ["default", "full"]) {
    for (const tool of tools) assert.equal(classifyToolCall({ ...tool, mode }).action, "allow", `${mode}: ${tool.toolName}`);
  }
});

test("classifyToolCall: ask and plan confirm whatever can change things, MCP writes included", () => {
  for (const mode of ["ask", "plan"]) {
    for (const toolName of ["bash", "powershell", "edit", "write", "Agent"]) {
      assert.equal(classifyToolCall({ toolName, mode, command: "ls" }).action, "confirm", `${mode}: ${toolName}`);
    }
    assert.equal(classifyToolCall({ toolName: "mcp__x__write", mode, isMcp: true }).action, "confirm", `${mode}: mcp write`);
    assert.equal(classifyToolCall({ toolName: "mcp__x__write", mode, isMcp: true, readOnlyHint: false }).action, "confirm");
    assert.equal(classifyToolCall({ toolName: "mcp__x__read", mode, isMcp: true, readOnlyHint: true }).action, "allow", `${mode}: mcp read`);
    assert.equal(classifyToolCall({ toolName: "read", mode }).action, "allow", `${mode}: read`);
    assert.equal(classifyToolCall({ toolName: "grep", mode }).action, "allow", `${mode}: grep`);
    assert.equal(classifyToolCall({ toolName: "get_subagent_result", mode }).action, "allow");
    assert.equal(classifyToolCall({ toolName: "steer_subagent", mode }).action, "allow");
    assert.equal(classifyToolCall({ toolName: "stop_subagent", mode }).action, "allow");
  }
});

test("classifyToolCall: confirm classifies bash and confirms the rest", () => {
  const mode = "confirm";
  assert.equal(classifyToolCall({ toolName: "bash", mode, command: "ls" }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "bash", mode, command: "npm test" }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "bash", mode, command: "rm x" }).action, "confirm");
  assert.equal(classifyToolCall({ toolName: "bash", mode, command: "npm run build" }).action, "confirm");
  assert.equal(classifyToolCall({ toolName: "bash", mode }).action, "confirm", "no command");
  assert.equal(classifyToolCall({ toolName: "bash", mode, command: "npm run build", trustedChecks: ["npm run build"] }).action, "allow");
  for (const toolName of ["edit", "write", "powershell", "Agent"]) {
    assert.equal(classifyToolCall({ toolName, mode }).action, "confirm", toolName);
  }
  assert.equal(classifyToolCall({ toolName: "powershell", mode, command: "ls" }).action, "confirm", "powershell is not classified");
  assert.equal(classifyToolCall({ toolName: "mcp__x__write", mode, isMcp: true }).action, "confirm");
  assert.equal(classifyToolCall({ toolName: "mcp__x__read", mode, isMcp: true, readOnlyHint: true }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "read", mode }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "get_subagent_result", mode }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "steer_subagent", mode }).action, "allow");
  assert.match(classifyToolCall({ toolName: "bash", mode, command: "rm x" }).reason, /"rm" is not a read-only command/);
});

test("classifyToolCall: auto-edit lets edit and write through, and is confirm for the rest", () => {
  const mode = "auto-edit";
  assert.equal(classifyToolCall({ toolName: "edit", mode }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "write", mode }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "bash", mode, command: "ls" }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "bash", mode, command: "rm x" }).action, "confirm");
  assert.equal(classifyToolCall({ toolName: "powershell", mode }).action, "confirm");
  assert.equal(classifyToolCall({ toolName: "Agent", mode }).action, "confirm");
  assert.equal(classifyToolCall({ toolName: "mcp__x__write", mode, isMcp: true }).action, "confirm");
  assert.equal(classifyToolCall({ toolName: "mcp__x__read", mode, isMcp: true, readOnlyHint: true }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "read", mode }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "get_subagent_result", mode }).action, "allow");
  assert.equal(classifyToolCall({ toolName: "steer_subagent", mode }).action, "allow");
});

test("classifyToolCall: the full matrix, six modes by eleven tools", () => {
  const expected = {
    default: { edit: "allow", write: "allow", bashAllow: "allow", bashConfirm: "allow", powershell: "allow", Agent: "allow", get: "allow", steer: "allow", stop: "allow", mcpRead: "allow", mcpWrite: "allow" },
    full: { edit: "allow", write: "allow", bashAllow: "allow", bashConfirm: "allow", powershell: "allow", Agent: "allow", get: "allow", steer: "allow", stop: "allow", mcpRead: "allow", mcpWrite: "allow" },
    ask: { edit: "confirm", write: "confirm", bashAllow: "confirm", bashConfirm: "confirm", powershell: "confirm", Agent: "confirm", get: "allow", steer: "allow", stop: "allow", mcpRead: "allow", mcpWrite: "confirm" },
    plan: { edit: "confirm", write: "confirm", bashAllow: "confirm", bashConfirm: "confirm", powershell: "confirm", Agent: "confirm", get: "allow", steer: "allow", stop: "allow", mcpRead: "allow", mcpWrite: "confirm" },
    confirm: { edit: "confirm", write: "confirm", bashAllow: "allow", bashConfirm: "confirm", powershell: "confirm", Agent: "confirm", get: "allow", steer: "allow", stop: "allow", mcpRead: "allow", mcpWrite: "confirm" },
    "auto-edit": { edit: "allow", write: "allow", bashAllow: "allow", bashConfirm: "confirm", powershell: "confirm", Agent: "confirm", get: "allow", steer: "allow", stop: "allow", mcpRead: "allow", mcpWrite: "confirm" },
  };
  const calls = {
    edit: { toolName: "edit" },
    write: { toolName: "write" },
    bashAllow: { toolName: "bash", command: "ls" },
    bashConfirm: { toolName: "bash", command: "rm -rf build" },
    powershell: { toolName: "powershell", command: "ls" },
    Agent: { toolName: "Agent" },
    get: { toolName: "get_subagent_result" },
    steer: { toolName: "steer_subagent" },
    stop: { toolName: "stop_subagent" },
    mcpRead: { toolName: "mcp__docs__search", isMcp: true, readOnlyHint: true },
    mcpWrite: { toolName: "mcp__docs__write", isMcp: true, readOnlyHint: false },
  };
  for (const mode of MODES) {
    for (const [key, call] of Object.entries(calls)) {
      assert.equal(classifyToolCall({ ...call, mode }).action, expected[mode][key], `${mode}: ${key}`);
    }
  }
});

test("classifyToolCall: a reason names the tool, the mode and why", () => {
  assert.match(classifyToolCall({ toolName: "edit", mode: "confirm" }).reason, /edit in confirm mode/);
  assert.match(classifyToolCall({ toolName: "bash", mode: "ask" }).reason, /bash in ask mode/);
  assert.match(classifyToolCall({ toolName: "mcp__x__w", mode: "plan", isMcp: true }).reason, /readOnlyHint/);
  assert.equal(classifyToolCall({ toolName: "get_subagent_result", mode: "ask" }).reason, "subagent control tool");
});

test("sort and uniq: an output file or a compressor asks, plain filtering passes", () => {
  for (const command of ["sort -o out.txt", "sort --output=out.txt", "sort --compress-program=rm x", "uniq a.txt b.txt", "sort -no out.txt"]) {
    assert.equal(classifyShellCommand(command).action, "confirm", command);
  }
  for (const command of ["sort x", "sort -n", "sort -u x", "uniq -c", "uniq a.txt"]) {
    assert.equal(classifyShellCommand(command).action, "allow", command);
  }
});
