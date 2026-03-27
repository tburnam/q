/**
 * Advanced hook tests — lifecycle hooks, notify commands,
 * hook extraction, hook merging, and event filtering.
 */
import { describe, expect, test } from "bun:test";
import {
  extractClaudeHooks,
  extractCodexHooks,
  extractCodexNotifyCommand,
  extractLifecycleHooks,
  rewriteRuntimeTokens,
  rewriteRuntimeTokensInJsonish,
} from "../src/runtime-hooks";
import type { JsonishValue } from "../src/types";

const CTX = {
  bundleRoot: "/bundle",
  claudePluginRoot: "/plugin",
  codexHome: "/codex",
};

// ---------------------------------------------------------------------------
// extractClaudeHooks — shared event extraction
// ---------------------------------------------------------------------------

describe("extractClaudeHooks", () => {
  test("returns undefined for undefined input", () => {
    expect(extractClaudeHooks(undefined, CTX)).toBeUndefined();
  });

  test("returns undefined for null input", () => {
    expect(extractClaudeHooks(null, CTX)).toBeUndefined();
  });

  test("returns undefined for empty object", () => {
    expect(extractClaudeHooks({}, CTX)).toBeUndefined();
  });

  test("extracts shared PascalCase event hooks", () => {
    const hooks = {
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "echo test" }] },
        ],
      },
    };
    const result = extractClaudeHooks(hooks, CTX) as any;
    expect(result).toBeDefined();
    expect(result.hooks.PreToolUse).toBeDefined();
  });

  test("extracts Claude-specific nested hooks", () => {
    const hooks = {
      claude: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "echo claude" }] },
        ],
      },
    };
    const result = extractClaudeHooks(hooks, CTX) as any;
    expect(result).toBeDefined();
    expect(result.hooks.PreToolUse).toBeDefined();
  });

  test("skips reserved keys (before_run, after_run, codex, notify)", () => {
    const hooks = {
      before_run: [{ command: "echo before" }],
      after_run: [{ command: "echo after" }],
      codex: { SessionStart: [{ type: "command", command: "echo codex" }] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [] }],
      },
    };
    const result = extractClaudeHooks(hooks, CTX) as any;
    expect(result.hooks.PreToolUse).toBeDefined();
    // before_run, after_run should not appear
    expect(result.before_run).toBeUndefined();
    expect(result.after_run).toBeUndefined();
    expect(result.codex).toBeUndefined();
  });

  test("merges shared and claude-specific hooks", () => {
    const hooks = {
      hooks: {
        PreToolUse: [{ matcher: "Read", hooks: [] }],
      },
      claude: {
        PostToolUse: [{ matcher: "Write", hooks: [] }],
      },
    };
    const result = extractClaudeHooks(hooks, CTX) as any;
    expect(result.hooks.PreToolUse).toBeDefined();
    expect(result.hooks.PostToolUse).toBeDefined();
  });

  test("explicit override is merged on top", () => {
    const shared = {
      hooks: {
        PreToolUse: [{ matcher: "Read", hooks: [] }],
      },
    };
    const explicit = {
      SessionStart: [{ type: "command", command: "echo override" }],
    };
    const result = extractClaudeHooks(shared, CTX, explicit) as any;
    expect(result.hooks.PreToolUse).toBeDefined();
    expect(result.hooks.SessionStart).toBeDefined();
  });

  test("rewrites runtime tokens in hook commands", () => {
    const hooks = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              { type: "command", command: "${AGENT_BUNDLE_ROOT}/scripts/check.sh" },
            ],
          },
        ],
      },
    };
    const result = extractClaudeHooks(hooks, CTX) as any;
    const cmd = result.hooks.PreToolUse[0].hooks[0].command;
    expect(cmd).toBe("/bundle/scripts/check.sh");
  });
});

// ---------------------------------------------------------------------------
// extractCodexHooks — Codex event filtering
// ---------------------------------------------------------------------------

describe("extractCodexHooks", () => {
  test("returns undefined for undefined input", () => {
    expect(extractCodexHooks(undefined, CTX)).toBeUndefined();
  });

  test("extracts only Codex-supported shared events", () => {
    const hooks = {
      hooks: {
        SessionStart: [{ type: "command", command: "echo start" }],
        PreToolUse: [{ matcher: "Bash", hooks: [] }],
        Stop: [{ type: "command", command: "echo stop" }],
        SubagentStart: [{ type: "command", command: "echo subagent" }],
      },
    };
    const result = extractCodexHooks(hooks, CTX) as any;
    // SessionStart, Stop, and PreToolUse are in KNOWN_CODEX_HOOK_EVENT_KEYS
    expect(result.hooks.SessionStart).toBeDefined();
    expect(result.hooks.Stop).toBeDefined();
    expect(result.hooks.PreToolUse).toBeDefined();
    // SubagentStart is NOT in KNOWN_CODEX_HOOK_EVENT_KEYS
    expect(result.hooks.SubagentStart).toBeUndefined();
  });

  test("extracts codex-specific nested hooks", () => {
    const hooks = {
      codex: {
        SessionStart: [{ type: "command", command: "echo codex-start" }],
      },
    };
    const result = extractCodexHooks(hooks, CTX) as any;
    expect(result).toBeDefined();
    expect(result.hooks.SessionStart).toBeDefined();
  });

  test("UserPromptSubmit is shared between both harnesses", () => {
    const hooks = {
      hooks: {
        UserPromptSubmit: [{ type: "command", command: "echo prompt" }],
      },
    };

    const claude = extractClaudeHooks(hooks, CTX) as any;
    const codex = extractCodexHooks(hooks, CTX) as any;

    expect(claude.hooks.UserPromptSubmit).toBeDefined();
    expect(codex.hooks.UserPromptSubmit).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// extractCodexNotifyCommand
// ---------------------------------------------------------------------------

describe("extractCodexNotifyCommand", () => {
  test("returns undefined for undefined input", () => {
    expect(extractCodexNotifyCommand(undefined, CTX)).toBeUndefined();
  });

  test("returns undefined for null input", () => {
    expect(extractCodexNotifyCommand(null, CTX)).toBeUndefined();
  });

  test("returns undefined when no notify field", () => {
    expect(extractCodexNotifyCommand({ hooks: {} }, CTX)).toBeUndefined();
  });

  test("extracts notify string command", () => {
    const result = extractCodexNotifyCommand(
      { notify: "echo done" },
      CTX,
    );
    expect(result).toBeDefined();
    expect(result!.length).toBe(3); // [shell, -lc, command]
    expect(result![2]).toBe("echo done");
  });

  test("extracts notify from codex.notify", () => {
    const result = extractCodexNotifyCommand(
      { codex: { notify: "echo codex-done" } },
      CTX,
    );
    expect(result).toBeDefined();
    expect(result![2]).toBe("echo codex-done");
  });

  test("codex.notify takes precedence over top-level notify", () => {
    const result = extractCodexNotifyCommand(
      {
        notify: "echo top",
        codex: { notify: "echo codex" },
      },
      CTX,
    );
    expect(result).toBeDefined();
    expect(result![2]).toBe("echo codex");
  });

  test("extracts notify array command", () => {
    const result = extractCodexNotifyCommand(
      { notify: ["python3", "notify.py"] },
      CTX,
    );
    expect(result).toEqual(["python3", "notify.py"]);
  });

  test("extracts notify with command+args object", () => {
    const result = extractCodexNotifyCommand(
      { notify: { command: "python3", args: ["${AGENT_BUNDLE_ROOT}/notify.py"] } },
      CTX,
    );
    expect(result).toEqual(["python3", "/bundle/notify.py"]);
  });

  test("extracts notify with argv object", () => {
    const result = extractCodexNotifyCommand(
      { notify: { argv: ["python3", "notify.py"] } },
      CTX,
    );
    expect(result).toEqual(["python3", "notify.py"]);
  });

  test("throws for unsupported notify format", () => {
    expect(() =>
      extractCodexNotifyCommand({ notify: 42 }, CTX),
    ).toThrow("Unsupported");
  });

  test("throws for empty argv array", () => {
    expect(() =>
      extractCodexNotifyCommand({ notify: { argv: [] } }, CTX),
    ).toThrow("empty");
  });

  test("rewrites tokens in notify commands", () => {
    const result = extractCodexNotifyCommand(
      { notify: "${Q_BUNDLE_ROOT}/scripts/notify.sh" },
      CTX,
    );
    expect(result![2]).toBe("/bundle/scripts/notify.sh");
  });
});

// ---------------------------------------------------------------------------
// extractLifecycleHooks
// ---------------------------------------------------------------------------

describe("extractLifecycleHooks", () => {
  test("returns empty array for undefined input", () => {
    expect(extractLifecycleHooks(undefined, "before_run", CTX)).toEqual([]);
  });

  test("returns empty array for null input", () => {
    expect(extractLifecycleHooks(null, "before_run", CTX)).toEqual([]);
  });

  test("returns empty array when phase not present", () => {
    expect(extractLifecycleHooks({ hooks: {} }, "before_run", CTX)).toEqual([]);
  });

  test("extracts before_run string command", () => {
    const result = extractLifecycleHooks(
      { before_run: "echo setup" },
      "before_run",
      CTX,
    );
    expect(result.length).toBe(1);
    expect(result[0].shell).toBe("echo setup");
  });

  test("extracts before_run array of strings as single argv hook", () => {
    const result = extractLifecycleHooks(
      { before_run: ["echo first", "echo second"] },
      "before_run",
      CTX,
    );
    // An all-string array is treated as a single argv, not multiple hooks
    expect(result.length).toBe(1);
    expect(result[0].argv).toEqual(["echo first", "echo second"]);
  });

  test("extracts after_run hooks", () => {
    const result = extractLifecycleHooks(
      { after_run: { command: "echo done" } },
      "after_run",
      CTX,
    );
    expect(result.length).toBe(1);
    expect(result[0].shell).toBe("echo done");
  });

  test("extracts command+args as argv", () => {
    const result = extractLifecycleHooks(
      { before_run: { command: "python3", args: ["setup.py"] } },
      "before_run",
      CTX,
    );
    expect(result.length).toBe(1);
    expect(result[0].argv).toEqual(["python3", "setup.py"]);
  });

  test("extracts argv format", () => {
    const result = extractLifecycleHooks(
      { before_run: { argv: ["bash", "-c", "echo hello"] } },
      "before_run",
      CTX,
    );
    expect(result.length).toBe(1);
    expect(result[0].argv).toEqual(["bash", "-c", "echo hello"]);
  });

  test("rewrites tokens in lifecycle hooks", () => {
    const result = extractLifecycleHooks(
      { before_run: "${AGENT_BUNDLE_ROOT}/scripts/preflight.sh" },
      "before_run",
      CTX,
    );
    expect(result[0].shell).toBe("/bundle/scripts/preflight.sh");
  });

  test("extracts cwd from hook object", () => {
    const result = extractLifecycleHooks(
      { before_run: { argv: ["ls"], cwd: "${Q_BUNDLE_ROOT}/src" } },
      "before_run",
      CTX,
    );
    expect(result[0].cwd).toBe("/bundle/src");
  });

  test("extracts env from hook object", () => {
    const result = extractLifecycleHooks(
      {
        before_run: {
          argv: ["echo", "hi"],
          env: { FOO: "${AGENT_BUNDLE_ROOT}/data" },
        },
      },
      "before_run",
      CTX,
    );
    expect(result[0].env).toEqual({ FOO: "/bundle/data" });
  });

  test("throws for empty argv", () => {
    expect(() =>
      extractLifecycleHooks({ before_run: { argv: [] } }, "before_run", CTX),
    ).toThrow("empty");
  });

  test("throws for hook object without command or argv", () => {
    expect(() =>
      extractLifecycleHooks({ before_run: { cwd: "/tmp" } }, "before_run", CTX),
    ).toThrow();
  });

  test("array of hook objects extracts all", () => {
    const result = extractLifecycleHooks(
      {
        before_run: [
          { command: "echo one" },
          { command: "echo two" },
          { argv: ["python3", "three.py"] },
        ],
      },
      "before_run",
      CTX,
    );
    expect(result.length).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// rewriteRuntimeTokens edge cases
// ---------------------------------------------------------------------------

describe("rewriteRuntimeTokens edge cases", () => {
  test("no tokens returns unchanged string", () => {
    expect(rewriteRuntimeTokens("plain text", CTX)).toBe("plain text");
  });

  test("multiple tokens in one string", () => {
    const result = rewriteRuntimeTokens(
      "${AGENT_BUNDLE_ROOT}/bin:${CLAUDE_PLUGIN_ROOT}/lib",
      CTX,
    );
    expect(result).toBe("/bundle/bin:/plugin/lib");
  });

  test("repeated same token", () => {
    const result = rewriteRuntimeTokens(
      "${Q_BUNDLE_ROOT}/${Q_BUNDLE_ROOT}",
      CTX,
    );
    expect(result).toBe("/bundle//bundle");
  });

  test("CODEX_HOME is not rewritten without codexHome in context", () => {
    const ctx = { bundleRoot: "/b" };
    const result = rewriteRuntimeTokens("${CODEX_HOME}/data", ctx);
    expect(result).toBe("${CODEX_HOME}/data");
  });

  test("all CODEX tokens are rewritten with codexHome", () => {
    const result = rewriteRuntimeTokens(
      "${CODEX_HOME} ${Q_CODEX_HOME} ${AGENT_CODEX_HOME}",
      CTX,
    );
    expect(result).toBe("/codex /codex /codex");
  });

  test("empty string returns empty string", () => {
    expect(rewriteRuntimeTokens("", CTX)).toBe("");
  });
});

// ---------------------------------------------------------------------------
// rewriteRuntimeTokensInJsonish edge cases
// ---------------------------------------------------------------------------

describe("rewriteRuntimeTokensInJsonish edge cases", () => {
  test("number passes through unchanged", () => {
    expect(rewriteRuntimeTokensInJsonish(42, CTX)).toBe(42);
  });

  test("boolean passes through unchanged", () => {
    expect(rewriteRuntimeTokensInJsonish(true, CTX)).toBe(true);
  });

  test("null passes through unchanged", () => {
    expect(rewriteRuntimeTokensInJsonish(null, CTX)).toBe(null);
  });

  test("nested object rewrites all string values", () => {
    const result = rewriteRuntimeTokensInJsonish(
      {
        command: "${AGENT_BUNDLE_ROOT}/bin/cmd",
        args: ["${Q_BUNDLE_ROOT}/file"],
        config: {
          path: "${CLAUDE_PLUGIN_ROOT}/cfg",
          count: 5,
        },
      } as JsonishValue,
      CTX,
    ) as any;
    expect(result.command).toBe("/bundle/bin/cmd");
    expect(result.args[0]).toBe("/bundle/file");
    expect(result.config.path).toBe("/plugin/cfg");
    expect(result.config.count).toBe(5);
  });

  test("deeply nested arrays rewrite correctly", () => {
    const result = rewriteRuntimeTokensInJsonish(
      [["${Q_BUNDLE_ROOT}/a"], [["${AGENT_BUNDLE_ROOT}/b"]]],
      CTX,
    ) as any;
    expect(result[0][0]).toBe("/bundle/a");
    expect(result[1][0][0]).toBe("/bundle/b");
  });
});

// ---------------------------------------------------------------------------
// Hook merging precedence
// ---------------------------------------------------------------------------

describe("hook merging precedence", () => {
  test("explicit hooks add to shared hooks", () => {
    const shared: JsonishValue = {
      hooks: {
        PreToolUse: [{ matcher: "Bash" }],
      },
    };
    const explicit: JsonishValue = {
      PostToolUse: [{ matcher: "Write" }],
    };
    const result = extractClaudeHooks(shared, CTX, explicit) as any;
    expect(result.hooks.PreToolUse.length).toBe(1);
    expect(result.hooks.PostToolUse.length).toBe(1);
  });

  test("same event in shared and claude sections merges arrays", () => {
    const hooks: JsonishValue = {
      hooks: {
        PreToolUse: [{ matcher: "Bash" }],
      },
      claude: {
        PreToolUse: [{ matcher: "Write" }],
      },
    };
    const result = extractClaudeHooks(hooks, CTX) as any;
    // Both entries should be merged
    expect(result.hooks.PreToolUse.length).toBe(2);
  });
});
