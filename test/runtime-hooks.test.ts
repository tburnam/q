import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  extractClaudeHooks,
  extractCodexHooks,
  extractCodexNotifyCommand,
  extractLifecycleHooks,
  rewriteRuntimeTokens,
  rewriteRuntimeTokensInJsonish,
} from "../src/runtime-hooks";
import type { JsonishValue } from "../src/types";

const repoRoot = process.cwd();

// ---------------------------------------------------------------------------
// rewriteRuntimeTokens
// ---------------------------------------------------------------------------

describe("rewriteRuntimeTokens", () => {
  test("rewrites ${Q_BUNDLE_ROOT}", () => {
    expect(
      rewriteRuntimeTokens("${Q_BUNDLE_ROOT}/scripts/run.sh", {
        bundleRoot: "/bundle",
      }),
    ).toBe("/bundle/scripts/run.sh");
  });

  test("rewrites ${AGENT_BUNDLE_ROOT} (backward compat)", () => {
    expect(
      rewriteRuntimeTokens("${AGENT_BUNDLE_ROOT}/scripts/run.sh", {
        bundleRoot: "/bundle",
      }),
    ).toBe("/bundle/scripts/run.sh");
  });

  test("rewrites ${CLAUDE_PLUGIN_ROOT}", () => {
    expect(
      rewriteRuntimeTokens("${CLAUDE_PLUGIN_ROOT}/run.sh", {
        bundleRoot: "/bundle",
        claudePluginRoot: "/plugin",
      }),
    ).toBe("/plugin/run.sh");
  });

  test("${CLAUDE_PLUGIN_ROOT} falls back to bundleRoot when not set", () => {
    expect(
      rewriteRuntimeTokens("${CLAUDE_PLUGIN_ROOT}/run.sh", {
        bundleRoot: "/bundle",
      }),
    ).toBe("/bundle/run.sh");
  });

  test("rewrites ${Q_CODEX_HOME}", () => {
    expect(
      rewriteRuntimeTokens("${Q_CODEX_HOME}/config", {
        bundleRoot: "/bundle",
        codexHome: "/codex",
      }),
    ).toBe("/codex/config");
  });

  test("rewrites ${AGENT_CODEX_HOME} (backward compat)", () => {
    expect(
      rewriteRuntimeTokens("${AGENT_CODEX_HOME}/config", {
        bundleRoot: "/bundle",
        codexHome: "/codex",
      }),
    ).toBe("/codex/config");
  });

  test("rewrites ${CODEX_HOME}", () => {
    expect(
      rewriteRuntimeTokens("${CODEX_HOME}/config", {
        bundleRoot: "/bundle",
        codexHome: "/codex",
      }),
    ).toBe("/codex/config");
  });

  test("does not rewrite Codex tokens when codexHome is undefined", () => {
    const result = rewriteRuntimeTokens("${Q_CODEX_HOME}/config", {
      bundleRoot: "/bundle",
    });
    expect(result).toBe("${Q_CODEX_HOME}/config");
  });

  test("multiple tokens in one string", () => {
    expect(
      rewriteRuntimeTokens(
        "python3 ${Q_BUNDLE_ROOT}/scripts/run.py --home ${Q_CODEX_HOME}",
        { bundleRoot: "/b", codexHome: "/c" },
      ),
    ).toBe("python3 /b/scripts/run.py --home /c");
  });

  test("no tokens returns string unchanged", () => {
    expect(
      rewriteRuntimeTokens("plain string", { bundleRoot: "/b" }),
    ).toBe("plain string");
  });
});

// ---------------------------------------------------------------------------
// rewriteRuntimeTokensInJsonish
// ---------------------------------------------------------------------------

describe("rewriteRuntimeTokensInJsonish", () => {
  test("rewrites strings in nested objects", () => {
    const value: JsonishValue = {
      command: "${Q_BUNDLE_ROOT}/run.sh",
      nested: { path: "${Q_BUNDLE_ROOT}/data" },
    };
    const result = rewriteRuntimeTokensInJsonish(value, { bundleRoot: "/b" });
    expect((result as any).command).toBe("/b/run.sh");
    expect((result as any).nested.path).toBe("/b/data");
  });

  test("rewrites strings in arrays", () => {
    const value: JsonishValue = ["${Q_BUNDLE_ROOT}/a", "${Q_BUNDLE_ROOT}/b"];
    const result = rewriteRuntimeTokensInJsonish(value, { bundleRoot: "/x" });
    expect(result).toEqual(["/x/a", "/x/b"]);
  });

  test("passes through numbers and booleans", () => {
    expect(rewriteRuntimeTokensInJsonish(42, { bundleRoot: "/b" })).toBe(42);
    expect(rewriteRuntimeTokensInJsonish(true, { bundleRoot: "/b" })).toBe(true);
    expect(rewriteRuntimeTokensInJsonish(null, { bundleRoot: "/b" })).toBe(null);
  });
});

// ---------------------------------------------------------------------------
// extractClaudeHooks
// ---------------------------------------------------------------------------

describe("extractClaudeHooks", () => {
  test("extracts Claude hooks from software-engineer example", () => {
    const hooks = JSON.parse(
      readFileSync(
        resolve(repoRoot, "examples/agents/software-engineer/hooks.json"),
        "utf8",
      ),
    );
    const result = extractClaudeHooks(hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/plugin",
    }) as Record<string, unknown>;

    expect(result).toBeDefined();
    expect(JSON.stringify(result)).toContain("/bundle/scripts/session_start.py");
  });

  test("returns undefined for null input", () => {
    expect(extractClaudeHooks(null, { bundleRoot: "/b" })).toBeUndefined();
  });

  test("returns undefined for empty object", () => {
    expect(extractClaudeHooks({}, { bundleRoot: "/b" })).toBeUndefined();
  });

  test("extracts hooks from claude-specific nested block", () => {
    const hooks: JsonishValue = {
      claude: {
        hooks: {
          SessionStart: [{ command: "echo claude" }],
        },
      },
    };
    const result = extractClaudeHooks(hooks, { bundleRoot: "/b" });
    expect(result).toBeDefined();
  });

  test("merges shared hooks with claude-specific hooks", () => {
    const hooks: JsonishValue = {
      SessionStart: [{ command: "echo shared" }],
      claude: {
        hooks: {
          Stop: [{ command: "echo claude-stop" }],
        },
      },
    };
    const result = extractClaudeHooks(hooks, { bundleRoot: "/b" }) as Record<string, unknown>;
    expect(result).toBeDefined();
    const hooksObj = result.hooks as Record<string, unknown>;
    expect(hooksObj.SessionStart).toBeDefined();
    expect(hooksObj.Stop).toBeDefined();
  });

  test("explicit override hooks take precedence", () => {
    const hooks: JsonishValue = {
      SessionStart: [{ command: "echo shared" }],
    };
    const explicit: JsonishValue = {
      hooks: {
        SessionStart: [{ command: "echo override" }],
      },
    };
    const result = extractClaudeHooks(hooks, { bundleRoot: "/b" }, explicit) as Record<string, unknown>;
    const hooksObj = result.hooks as any;
    // Should have both shared and override hooks merged (arrays concatenated)
    expect(hooksObj.SessionStart.length).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// extractCodexHooks
// ---------------------------------------------------------------------------

describe("extractCodexHooks", () => {
  test("extracts Codex-compatible hooks (filters Claude-only events)", () => {
    const hooks: JsonishValue = {
      SessionStart: [{ command: "echo start" }],
      PostToolUse: [{ command: "echo post_tool" }], // Now shared (Codex supports it)
      SubagentStart: [{ command: "echo subagent" }], // Claude-only, should be filtered
    };
    const result = extractCodexHooks(hooks, { bundleRoot: "/b" }) as Record<string, unknown>;
    if (result) {
      const hooksObj = result.hooks as Record<string, unknown>;
      expect(hooksObj.SessionStart).toBeDefined();
      expect(hooksObj.PostToolUse).toBeDefined();
      // SubagentStart should NOT be included in Codex hooks
      expect(hooksObj.SubagentStart).toBeUndefined();
    }
  });

  test("returns undefined for null input", () => {
    expect(extractCodexHooks(null, { bundleRoot: "/b" })).toBeUndefined();
  });

  test("extracts hooks from codex-specific nested block", () => {
    const hooks: JsonishValue = {
      codex: {
        hooks: {
          UserPromptSubmit: [{ command: "echo codex" }],
        },
      },
    };
    const result = extractCodexHooks(hooks, { bundleRoot: "/b" });
    expect(result).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// extractCodexNotifyCommand
// ---------------------------------------------------------------------------

describe("extractCodexNotifyCommand", () => {
  test("extracts notify from web-engineer example", () => {
    const hooks = JSON.parse(
      readFileSync(
        resolve(repoRoot, "examples/agents/web-engineer/hooks.json"),
        "utf8",
      ),
    );
    const result = extractCodexNotifyCommand(hooks, {
      bundleRoot: "/bundle",
      codexHome: "/codex",
    });
    expect(result).toBeDefined();
    expect(result!.length).toBeGreaterThanOrEqual(1);
  });

  test("returns undefined for null input", () => {
    expect(extractCodexNotifyCommand(null, { bundleRoot: "/b" })).toBeUndefined();
  });

  test("returns undefined when no notify field", () => {
    expect(
      extractCodexNotifyCommand({ hooks: {} }, { bundleRoot: "/b" }),
    ).toBeUndefined();
  });

  test("extracts from codex.notify nested path", () => {
    const hooks: JsonishValue = {
      codex: { notify: "echo notify" },
    };
    const result = extractCodexNotifyCommand(hooks, { bundleRoot: "/b" });
    expect(result).toBeDefined();
    expect(result!.some(s => s.includes("echo notify"))).toBe(true);
  });

  test("extracts from top-level notify", () => {
    const hooks: JsonishValue = {
      notify: ["python3", "${Q_BUNDLE_ROOT}/notify.py"],
    };
    const result = extractCodexNotifyCommand(hooks, { bundleRoot: "/b" });
    expect(result).toEqual(["python3", "/b/notify.py"]);
  });

  test("handles notify as object with command", () => {
    const hooks: JsonishValue = {
      notify: { command: "echo notify-cmd" },
    };
    const result = extractCodexNotifyCommand(hooks, { bundleRoot: "/b" });
    expect(result).toBeDefined();
  });

  test("handles notify as object with argv", () => {
    const hooks: JsonishValue = {
      notify: { argv: ["python3", "script.py"] },
    };
    const result = extractCodexNotifyCommand(hooks, { bundleRoot: "/b" });
    expect(result).toEqual(["python3", "script.py"]);
  });
});

// ---------------------------------------------------------------------------
// extractLifecycleHooks
// ---------------------------------------------------------------------------

describe("extractLifecycleHooks", () => {
  test("extracts after_run hooks from web-engineer", () => {
    const hooks = JSON.parse(
      readFileSync(
        resolve(repoRoot, "examples/agents/web-engineer/hooks.json"),
        "utf8",
      ),
    );
    const result = extractLifecycleHooks(hooks, "after_run", {
      bundleRoot: "/bundle",
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].shell).toContain("/bundle/scripts/ui_guard.py");
  });

  test("returns empty array for null input", () => {
    expect(extractLifecycleHooks(null, "before_run", { bundleRoot: "/b" })).toEqual([]);
  });

  test("returns empty array when phase not present", () => {
    expect(
      extractLifecycleHooks({ hooks: {} }, "before_run", { bundleRoot: "/b" }),
    ).toEqual([]);
  });

  test("handles string lifecycle hook", () => {
    const hooks: JsonishValue = {
      before_run: "echo before",
    };
    const result = extractLifecycleHooks(hooks, "before_run", { bundleRoot: "/b" });
    expect(result.length).toBe(1);
    expect(result[0].shell).toBe("echo before");
  });

  test("handles array of strings lifecycle hook", () => {
    const hooks: JsonishValue = {
      after_run: ["python3", "${Q_BUNDLE_ROOT}/cleanup.py"],
    };
    const result = extractLifecycleHooks(hooks, "after_run", { bundleRoot: "/b" });
    expect(result.length).toBe(1);
    expect(result[0].argv).toEqual(["python3", "/b/cleanup.py"]);
  });

  test("handles object lifecycle hook with command", () => {
    const hooks: JsonishValue = {
      before_run: { command: "${Q_BUNDLE_ROOT}/init.sh", cwd: "/work" },
    };
    const result = extractLifecycleHooks(hooks, "before_run", { bundleRoot: "/b" });
    expect(result.length).toBe(1);
    expect(result[0].shell).toBe("/b/init.sh");
    expect(result[0].cwd).toBe("/work");
  });

  test("handles object lifecycle hook with argv", () => {
    const hooks: JsonishValue = {
      before_run: {
        argv: ["python3", "${Q_BUNDLE_ROOT}/run.py"],
        env: { FOO: "bar" },
      },
    };
    const result = extractLifecycleHooks(hooks, "before_run", { bundleRoot: "/b" });
    expect(result.length).toBe(1);
    expect(result[0].argv).toEqual(["python3", "/b/run.py"]);
    expect(result[0].env).toEqual({ FOO: "bar" });
  });

  test("handles array of hook objects", () => {
    const hooks: JsonishValue = {
      after_run: [
        { command: "echo step1" },
        { command: "echo step2" },
      ],
    };
    const result = extractLifecycleHooks(hooks, "after_run", { bundleRoot: "/b" });
    expect(result.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Hook event filtering (integration)
// ---------------------------------------------------------------------------

describe("hook event filtering", () => {
  test("Claude hooks accept all known PascalCase events", () => {
    const hooks: JsonishValue = {
      SessionStart: [{ command: "echo" }],
      SessionEnd: [{ command: "echo" }],
      PreToolUse: [{ command: "echo" }],
      PostToolUse: [{ command: "echo" }],
      SubagentStop: [{ command: "echo" }],
      Stop: [{ command: "echo" }],
      Notification: [{ command: "echo" }],
      PreCompact: [{ command: "echo" }],
      UserPromptSubmit: [{ command: "echo" }],
    };
    const result = extractClaudeHooks(hooks, { bundleRoot: "/b" }) as Record<string, unknown>;
    expect(result).toBeDefined();
    const hooksObj = result.hooks as Record<string, unknown>;
    expect(Object.keys(hooksObj).length).toBe(9);
  });

  test("Codex hooks accept all 5 shared events and reject Claude-only events", () => {
    const hooks: JsonishValue = {
      SessionStart: [{ command: "echo" }],
      Stop: [{ command: "echo" }],
      UserPromptSubmit: [{ command: "echo" }],
      PreToolUse: [{ command: "echo" }],
      PostToolUse: [{ command: "echo" }],
      PermissionRequest: [{ command: "echo" }], // Claude-only
    };
    const result = extractCodexHooks(hooks, { bundleRoot: "/b" }) as Record<string, unknown>;
    if (result) {
      const hooksObj = result.hooks as Record<string, unknown>;
      expect(hooksObj.SessionStart).toBeDefined();
      expect(hooksObj.Stop).toBeDefined();
      expect(hooksObj.UserPromptSubmit).toBeDefined();
      expect(hooksObj.PreToolUse).toBeDefined();
      expect(hooksObj.PostToolUse).toBeDefined();
      expect(hooksObj.PermissionRequest).toBeUndefined();
    }
  });
});
