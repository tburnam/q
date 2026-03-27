import { describe, expect, test } from "bun:test";
import {
  ALL_CLAUDE_HOOK_EVENTS,
  ALL_CODEX_HOOK_EVENTS,
  SHARED_HOOK_EVENTS,
  CLAUDE_ONLY_HOOK_EVENTS,
} from "../src/field-map";
import {
  extractClaudeHooks,
  extractCodexHooks,
  extractCodexNotifyCommand,
  extractLifecycleHooks,
  rewriteRuntimeTokens,
  rewriteRuntimeTokensInJsonish,
} from "../src/runtime-hooks";
import type { JsonishValue } from "../src/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CLAUDE_CTX = { bundleRoot: "/bundle", claudePluginRoot: "/plugin" };
const CODEX_CTX = { bundleRoot: "/bundle", codexHome: "/codex-home" };
const MINIMAL_CTX = { bundleRoot: "/bundle" };

/** Build a hooks object with a single event containing one hook entry. */
function singleEventHooks(event: string, matcher?: string): Record<string, JsonishValue> {
  const hookEntry: Record<string, JsonishValue> = { command: "echo test" };
  if (matcher) {
    hookEntry.matcher = matcher;
  }
  return { [event]: [hookEntry] };
}

/** Extract just the hook event names from extraction output. */
function eventNames(result: JsonishValue | undefined): string[] {
  if (!result || typeof result !== "object" || Array.isArray(result)) return [];
  const hooks = (result as Record<string, JsonishValue>).hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return [];
  return Object.keys(hooks as Record<string, JsonishValue>);
}

// =========================================================================
// 1. Field Map Consistency (single source of truth)
// =========================================================================

describe("1. Field Map Consistency", () => {
  test("ALL_CLAUDE_HOOK_EVENTS has exactly 25 entries", () => {
    expect(ALL_CLAUDE_HOOK_EVENTS).toHaveLength(25);
  });

  test("ALL_CODEX_HOOK_EVENTS has exactly 5 entries", () => {
    expect(ALL_CODEX_HOOK_EVENTS).toHaveLength(5);
  });

  test("SHARED_HOOK_EVENTS equals ALL_CODEX_HOOK_EVENTS", () => {
    expect(SHARED_HOOK_EVENTS).toBe(ALL_CODEX_HOOK_EVENTS);
  });

  test("CLAUDE_ONLY_HOOK_EVENTS has exactly 20 entries", () => {
    expect(CLAUDE_ONLY_HOOK_EVENTS).toHaveLength(20);
  });

  test("every Codex event is in the Claude list (Codex is a subset)", () => {
    for (const event of ALL_CODEX_HOOK_EVENTS) {
      expect(ALL_CLAUDE_HOOK_EVENTS).toContain(event);
    }
  });

  test("no duplicates in ALL_CLAUDE_HOOK_EVENTS", () => {
    const unique = new Set(ALL_CLAUDE_HOOK_EVENTS);
    expect(unique.size).toBe(ALL_CLAUDE_HOOK_EVENTS.length);
  });

  test("no duplicates in ALL_CODEX_HOOK_EVENTS", () => {
    const unique = new Set(ALL_CODEX_HOOK_EVENTS);
    expect(unique.size).toBe(ALL_CODEX_HOOK_EVENTS.length);
  });

  test("no duplicates in CLAUDE_ONLY_HOOK_EVENTS", () => {
    const unique = new Set(CLAUDE_ONLY_HOOK_EVENTS);
    expect(unique.size).toBe(CLAUDE_ONLY_HOOK_EVENTS.length);
  });

  test("CLAUDE_ONLY + SHARED = ALL_CLAUDE (set math)", () => {
    const combined = new Set([...CLAUDE_ONLY_HOOK_EVENTS, ...SHARED_HOOK_EVENTS]);
    const allClaude = new Set(ALL_CLAUDE_HOOK_EVENTS);
    expect(combined).toEqual(allClaude);
  });

  test("every event is PascalCase", () => {
    for (const event of ALL_CLAUDE_HOOK_EVENTS) {
      expect(event).toMatch(/^[A-Z][a-zA-Z]*$/);
    }
    for (const event of ALL_CODEX_HOOK_EVENTS) {
      expect(event).toMatch(/^[A-Z][a-zA-Z]*$/);
    }
  });

  test("CLAUDE_ONLY and SHARED are disjoint", () => {
    const sharedSet = new Set<string>(SHARED_HOOK_EVENTS);
    for (const event of CLAUDE_ONLY_HOOK_EVENTS) {
      expect(sharedSet.has(event)).toBe(false);
    }
  });
});

// =========================================================================
// 2. Every Claude event passes through extractClaudeHooks
// =========================================================================

describe("2. Every Claude event passes through extractClaudeHooks", () => {
  for (const event of ALL_CLAUDE_HOOK_EVENTS) {
    test(`Claude event "${event}" is extracted by extractClaudeHooks`, () => {
      const hooks = singleEventHooks(event);
      const result = extractClaudeHooks(hooks, CLAUDE_CTX);
      expect(result).toBeDefined();
      expect(eventNames(result)).toContain(event);
    });
  }
});

// =========================================================================
// 3. Every Codex event passes through extractCodexHooks
// =========================================================================

describe("3. Every Codex event passes through extractCodexHooks", () => {
  for (const event of ALL_CODEX_HOOK_EVENTS) {
    test(`Codex event "${event}" is extracted by extractCodexHooks`, () => {
      const hooks = singleEventHooks(event);
      const result = extractCodexHooks(hooks, CODEX_CTX);
      expect(result).toBeDefined();
      expect(eventNames(result)).toContain(event);
    });
  }
});

// =========================================================================
// 4. Claude-only events are FILTERED from extractCodexHooks
// =========================================================================

describe("4. Claude-only events are filtered from extractCodexHooks", () => {
  for (const event of CLAUDE_ONLY_HOOK_EVENTS) {
    test(`Claude-only event "${event}" is NOT in extractCodexHooks output`, () => {
      const hooks = singleEventHooks(event);
      const result = extractCodexHooks(hooks, CODEX_CTX);
      // Should be undefined since the only event is filtered out
      if (result) {
        expect(eventNames(result)).not.toContain(event);
      } else {
        expect(result).toBeUndefined();
      }
    });
  }
});

// =========================================================================
// 5. Mixed hooks: shared + Claude-only
// =========================================================================

describe("5. Mixed hooks: shared + Claude-only", () => {
  const mixedHooks: Record<string, JsonishValue> = {
    SessionStart: [{ command: "echo session" }],
    PreToolUse: [{ command: "echo pre" }],
    PermissionRequest: [{ command: "echo perm" }],
    TaskCreated: [{ command: "echo task" }],
  };

  test("extractClaudeHooks returns ALL mixed events", () => {
    const result = extractClaudeHooks(mixedHooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).toContain("PreToolUse");
    expect(names).toContain("PermissionRequest");
    expect(names).toContain("TaskCreated");
  });

  test("extractCodexHooks returns ONLY shared events", () => {
    const result = extractCodexHooks(mixedHooks, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).toContain("PreToolUse");
    expect(names).not.toContain("PermissionRequest");
    expect(names).not.toContain("TaskCreated");
  });

  test("Claude-only events are absent from Codex output", () => {
    const result = extractCodexHooks(mixedHooks, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    for (const event of CLAUDE_ONLY_HOOK_EVENTS) {
      expect(names).not.toContain(event);
    }
  });
});

// =========================================================================
// 6. Harness-specific blocks
// =========================================================================

describe("6. Harness-specific blocks", () => {
  test("PreToolUse in claude: block appears in Claude extraction", () => {
    const hooks = {
      claude: {
        PreToolUse: [{ command: "echo claude-pre" }],
      },
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("PreToolUse");
  });

  test("PreToolUse in codex: block appears in Codex extraction", () => {
    const hooks = {
      codex: {
        PreToolUse: [{ command: "echo codex-pre" }],
      },
    };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("PreToolUse");
  });

  test("PermissionRequest in codex: block DOES appear in Codex extraction (nested blocks use allowPascalCaseEvents: true)", () => {
    // The nested block normalizer uses allowPascalCaseEvents: true,
    // which means any PascalCase key with an array value passes through.
    // The event filter (sharedAllowedEvents) only applies to the shared layer,
    // not to the nested harness-specific block.
    const hooks = {
      codex: {
        PermissionRequest: [{ command: "echo perm" }],
      },
    };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    // The nested block uses allowPascalCaseEvents: true, so PermissionRequest
    // passes through even though it's not a valid Codex event.
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("PermissionRequest");
  });

  test("Claude-only event in claude: block is available for Claude", () => {
    const hooks = {
      claude: {
        Elicitation: [{ command: "echo elicit" }],
      },
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("Elicitation");
  });

  test("Unknown PascalCase event in codex: block passes through (allowPascalCaseEvents: true)", () => {
    const hooks = {
      codex: {
        CustomEvent: [{ command: "echo custom" }],
      },
    };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("CustomEvent");
  });

  test("Event in both shared and harness block merges (Claude)", () => {
    const hooks = {
      SessionStart: [{ command: "echo shared" }],
      claude: {
        SessionStart: [{ command: "echo claude" }],
      },
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX) as Record<string, JsonishValue>;
    expect(result).toBeDefined();
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.SessionStart as JsonishValue[];
    // Arrays merge (concatenation)
    expect(entries).toHaveLength(2);
  });
});

// =========================================================================
// 7. Three-layer merge precedence with new events
// =========================================================================

describe("7. Three-layer merge precedence", () => {
  test("shared + claude nested + explicit override all merge for Claude", () => {
    const hooks = {
      PreToolUse: [{ command: "echo shared", matcher: "Bash" }],
      claude: {
        PreToolUse: [{ command: "echo nested", matcher: "Edit" }],
      },
    };
    const explicit = {
      PreToolUse: [{ command: "echo explicit", matcher: "Write" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX, explicit) as Record<string, JsonishValue>;
    expect(result).toBeDefined();
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries).toHaveLength(3);
    const matchers = entries.map((e) => e.matcher);
    expect(matchers).toContain("Bash");
    expect(matchers).toContain("Edit");
    expect(matchers).toContain("Write");
  });

  test("shared + codex nested merge for Codex (explicit also merges)", () => {
    const hooks = {
      PreToolUse: [{ command: "echo shared", matcher: "Bash" }],
      codex: {
        PreToolUse: [{ command: "echo codex-nested", matcher: "Edit" }],
      },
    };
    const explicit = {
      PreToolUse: [{ command: "echo explicit", matcher: "Write" }],
    };
    const result = extractCodexHooks(hooks, CODEX_CTX, explicit) as Record<string, JsonishValue>;
    expect(result).toBeDefined();
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries).toHaveLength(3);
  });

  test("Claude-only event in shared layer is filtered for Codex, but nested codex block passes it through", () => {
    const hooks = {
      PermissionRequest: [{ command: "echo shared-perm" }],
      codex: {
        PermissionRequest: [{ command: "echo codex-perm" }],
      },
    };
    const result = extractCodexHooks(hooks, CODEX_CTX) as Record<string, JsonishValue>;
    // Shared layer filters PermissionRequest. Nested codex block allows it.
    expect(result).toBeDefined();
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PermissionRequest as Array<Record<string, JsonishValue>>;
    // Only the nested entry passes through (shared is filtered)
    expect(entries).toHaveLength(1);
  });

  test("explicit override alone is sufficient for Claude", () => {
    const explicit = {
      PreToolUse: [{ command: "echo explicit-only" }],
    };
    const result = extractClaudeHooks(undefined, CLAUDE_CTX, explicit);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("PreToolUse");
  });

  test("explicit override alone is sufficient for Codex", () => {
    const explicit = {
      PreToolUse: [{ command: "echo explicit-only" }],
    };
    const result = extractCodexHooks(undefined, CODEX_CTX, explicit);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("PreToolUse");
  });
});

// =========================================================================
// 8. PreToolUse/PostToolUse: the new shared events
// =========================================================================

describe("8. PreToolUse/PostToolUse shared events", () => {
  test("PreToolUse in shared hooks appears in both Claude and Codex", () => {
    const hooks = singleEventHooks("PreToolUse");
    const claude = extractClaudeHooks(hooks, CLAUDE_CTX);
    const codex = extractCodexHooks(hooks, CODEX_CTX);
    expect(eventNames(claude)).toContain("PreToolUse");
    expect(eventNames(codex)).toContain("PreToolUse");
  });

  test("PostToolUse in shared hooks appears in both Claude and Codex", () => {
    const hooks = singleEventHooks("PostToolUse");
    const claude = extractClaudeHooks(hooks, CLAUDE_CTX);
    const codex = extractCodexHooks(hooks, CODEX_CTX);
    expect(eventNames(claude)).toContain("PostToolUse");
    expect(eventNames(codex)).toContain("PostToolUse");
  });

  test("PreToolUse with matcher 'Bash' in shared hooks is kept for Codex", () => {
    const hooks = singleEventHooks("PreToolUse", "Bash");
    const result = extractCodexHooks(hooks, CODEX_CTX) as Record<string, JsonishValue>;
    expect(result).toBeDefined();
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].matcher).toBe("Bash");
  });

  test("PreToolUse with matcher 'Edit' in shared hooks is kept for Codex (no tool-name filtering at extraction)", () => {
    const hooks = singleEventHooks("PreToolUse", "Edit");
    const result = extractCodexHooks(hooks, CODEX_CTX) as Record<string, JsonishValue>;
    expect(result).toBeDefined();
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].matcher).toBe("Edit");
  });

  test("Stop event is shared between Claude and Codex", () => {
    const hooks = singleEventHooks("Stop");
    const claude = extractClaudeHooks(hooks, CLAUDE_CTX);
    const codex = extractCodexHooks(hooks, CODEX_CTX);
    expect(eventNames(claude)).toContain("Stop");
    expect(eventNames(codex)).toContain("Stop");
  });

  test("UserPromptSubmit is shared between Claude and Codex", () => {
    const hooks = singleEventHooks("UserPromptSubmit");
    const claude = extractClaudeHooks(hooks, CLAUDE_CTX);
    const codex = extractCodexHooks(hooks, CODEX_CTX);
    expect(eventNames(claude)).toContain("UserPromptSubmit");
    expect(eventNames(codex)).toContain("UserPromptSubmit");
  });
});

// =========================================================================
// 9. Notify command (Codex-only)
// =========================================================================

describe("9. Notify command", () => {
  test("extracts notify from root level (string)", () => {
    const hooks = { notify: "echo hello" };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    expect(result![result!.length - 1]).toBe("echo hello");
  });

  test("prefers codex.notify over root notify", () => {
    const hooks = {
      notify: "echo root",
      codex: { notify: "echo codex" },
    };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    expect(result![result!.length - 1]).toBe("echo codex");
  });

  test("notify as array of strings", () => {
    const hooks = { notify: ["python3", "notify.py"] };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toEqual(["python3", "notify.py"]);
  });

  test("notify as object with command+args", () => {
    const hooks = { notify: { command: "python3", args: ["notify.py", "--verbose"] } };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toEqual(["python3", "notify.py", "--verbose"]);
  });

  test("notify as object with argv", () => {
    const hooks = { notify: { argv: ["python3", "notify.py"] } };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toEqual(["python3", "notify.py"]);
  });

  test("notify as object with command only (no args) uses shell", () => {
    const hooks = { notify: { command: "echo hello world" } };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    // Should wrap in shell: [SHELL, "-lc", "echo hello world"]
    expect(result!.length).toBe(3);
    expect(result![result!.length - 1]).toBe("echo hello world");
  });

  test("returns undefined when no notify present", () => {
    const hooks = { SessionStart: [{ command: "echo test" }] };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toBeUndefined();
  });

  test("returns undefined for null input", () => {
    expect(extractCodexNotifyCommand(null, CODEX_CTX)).toBeUndefined();
  });

  test("returns undefined for non-object input", () => {
    expect(extractCodexNotifyCommand("string", CODEX_CTX)).toBeUndefined();
  });

  test("notify string gets runtime token rewriting", () => {
    const hooks = { notify: "python3 ${Q_BUNDLE_ROOT}/scripts/notify.py" };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    expect(result![result!.length - 1]).toBe("python3 /bundle/scripts/notify.py");
  });

  test("notify argv gets runtime token rewriting", () => {
    const hooks = { notify: { argv: ["python3", "${Q_BUNDLE_ROOT}/scripts/notify.py"] } };
    const result = extractCodexNotifyCommand(hooks, CODEX_CTX);
    expect(result).toEqual(["python3", "/bundle/scripts/notify.py"]);
  });
});

// =========================================================================
// 10. Lifecycle hooks (before_run / after_run)
// =========================================================================

describe("10. Lifecycle hooks", () => {
  test("before_run extracts correctly (string)", () => {
    const hooks = { before_run: "echo before" };
    const result = extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX);
    expect(result).toHaveLength(1);
    expect(result[0].shell).toBe("echo before");
  });

  test("after_run extracts correctly (string)", () => {
    const hooks = { after_run: "echo after" };
    const result = extractLifecycleHooks(hooks, "after_run", MINIMAL_CTX);
    expect(result).toHaveLength(1);
    expect(result[0].shell).toBe("echo after");
  });

  test("token rewriting works in lifecycle hooks", () => {
    const hooks = { before_run: "python3 ${Q_BUNDLE_ROOT}/setup.py" };
    const result = extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX);
    expect(result[0].shell).toBe("python3 /bundle/setup.py");
  });

  test("array of strings becomes a single hook with argv", () => {
    const hooks = { before_run: ["python3", "setup.py"] };
    const result = extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX);
    expect(result).toHaveLength(1);
    expect(result[0].argv).toEqual(["python3", "setup.py"]);
  });

  test("array of objects becomes multiple hooks", () => {
    const hooks = {
      before_run: [
        { command: "echo first" },
        { command: "echo second" },
      ],
    };
    const result = extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX);
    expect(result).toHaveLength(2);
    expect(result[0].shell).toBe("echo first");
    expect(result[1].shell).toBe("echo second");
  });

  test("object with argv", () => {
    const hooks = { before_run: { argv: ["python3", "setup.py"] } };
    const result = extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX);
    expect(result).toHaveLength(1);
    expect(result[0].argv).toEqual(["python3", "setup.py"]);
  });

  test("object with command+args", () => {
    const hooks = { before_run: { command: "python3", args: ["setup.py", "--verbose"] } };
    const result = extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX);
    expect(result).toHaveLength(1);
    expect(result[0].argv).toEqual(["python3", "setup.py", "--verbose"]);
  });

  test("object with cwd and env", () => {
    const hooks = {
      before_run: {
        argv: ["echo", "test"],
        cwd: "${Q_BUNDLE_ROOT}/scripts",
        env: { MY_VAR: "${Q_BUNDLE_ROOT}/data" },
      },
    };
    const result = extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX);
    expect(result[0].cwd).toBe("/bundle/scripts");
    expect(result[0].env).toEqual({ MY_VAR: "/bundle/data" });
  });

  test("returns empty array for undefined input", () => {
    expect(extractLifecycleHooks(undefined, "before_run", MINIMAL_CTX)).toEqual([]);
  });

  test("returns empty array for non-object input", () => {
    expect(extractLifecycleHooks("string", "before_run", MINIMAL_CTX)).toEqual([]);
  });

  test("returns empty array when phase is missing", () => {
    const hooks = { after_run: "echo after" };
    expect(extractLifecycleHooks(hooks, "before_run", MINIMAL_CTX)).toEqual([]);
  });
});

// =========================================================================
// 11. Runtime token rewriting
// =========================================================================

describe("11. Runtime token rewriting", () => {
  test("${Q_BUNDLE_ROOT} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "python3 ${Q_BUNDLE_ROOT}/scripts/run.py",
      { bundleRoot: "/my/bundle" },
    );
    expect(result).toBe("python3 /my/bundle/scripts/run.py");
  });

  test("${AGENT_BUNDLE_ROOT} is rewritten (backward compat)", () => {
    const result = rewriteRuntimeTokens(
      "${AGENT_BUNDLE_ROOT}/scripts/run.py",
      { bundleRoot: "/my/bundle" },
    );
    expect(result).toBe("/my/bundle/scripts/run.py");
  });

  test("${CLAUDE_PLUGIN_ROOT} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "${CLAUDE_PLUGIN_ROOT}/hooks/check.sh",
      { bundleRoot: "/bundle", claudePluginRoot: "/plugin" },
    );
    expect(result).toBe("/plugin/hooks/check.sh");
  });

  test("${CLAUDE_PLUGIN_ROOT} falls back to bundleRoot when claudePluginRoot is undefined", () => {
    const result = rewriteRuntimeTokens(
      "${CLAUDE_PLUGIN_ROOT}/hooks/check.sh",
      { bundleRoot: "/bundle" },
    );
    expect(result).toBe("/bundle/hooks/check.sh");
  });

  test("${Q_CODEX_HOME} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "${Q_CODEX_HOME}/config.toml",
      { bundleRoot: "/bundle", codexHome: "/codex" },
    );
    expect(result).toBe("/codex/config.toml");
  });

  test("${AGENT_CODEX_HOME} is rewritten (backward compat)", () => {
    const result = rewriteRuntimeTokens(
      "${AGENT_CODEX_HOME}/config.toml",
      { bundleRoot: "/bundle", codexHome: "/codex" },
    );
    expect(result).toBe("/codex/config.toml");
  });

  test("${CODEX_HOME} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "${CODEX_HOME}/config.toml",
      { bundleRoot: "/bundle", codexHome: "/codex" },
    );
    expect(result).toBe("/codex/config.toml");
  });

  test("codex home tokens are NOT rewritten when codexHome is undefined", () => {
    const result = rewriteRuntimeTokens(
      "${Q_CODEX_HOME}/config.toml",
      { bundleRoot: "/bundle" },
    );
    expect(result).toBe("${Q_CODEX_HOME}/config.toml");
  });

  test("multiple tokens in one string", () => {
    const result = rewriteRuntimeTokens(
      "${Q_BUNDLE_ROOT}/bin --home ${Q_CODEX_HOME}",
      { bundleRoot: "/bundle", codexHome: "/codex" },
    );
    expect(result).toBe("/bundle/bin --home /codex");
  });

  test("rewriteRuntimeTokensInJsonish handles nested structures", () => {
    const input: JsonishValue = {
      hooks: {
        PreToolUse: [
          { command: "${Q_BUNDLE_ROOT}/check.sh", env: { HOME: "${Q_CODEX_HOME}" } },
        ],
      },
    };
    const result = rewriteRuntimeTokensInJsonish(input, {
      bundleRoot: "/bundle",
      codexHome: "/codex",
    }) as Record<string, JsonishValue>;

    const hooks = result.hooks as Record<string, JsonishValue>;
    const entries = hooks.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].command).toBe("/bundle/check.sh");
    expect((entries[0].env as Record<string, string>).HOME).toBe("/codex");
  });

  test("rewriteRuntimeTokensInJsonish handles arrays", () => {
    const input: JsonishValue = ["${Q_BUNDLE_ROOT}/a", "${Q_BUNDLE_ROOT}/b"];
    const result = rewriteRuntimeTokensInJsonish(input, { bundleRoot: "/bundle" });
    expect(result).toEqual(["/bundle/a", "/bundle/b"]);
  });

  test("rewriteRuntimeTokensInJsonish passes through non-string primitives", () => {
    expect(rewriteRuntimeTokensInJsonish(42, MINIMAL_CTX)).toBe(42);
    expect(rewriteRuntimeTokensInJsonish(true, MINIMAL_CTX)).toBe(true);
    expect(rewriteRuntimeTokensInJsonish(null, MINIMAL_CTX)).toBe(null);
  });

  test("tokens in hook commands within extractClaudeHooks are rewritten", () => {
    const hooks = {
      PreToolUse: [{ command: "${Q_BUNDLE_ROOT}/scripts/pre.sh" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].command).toBe("/bundle/scripts/pre.sh");
  });

  test("tokens in hook commands within extractCodexHooks are rewritten", () => {
    const hooks = {
      PreToolUse: [{ command: "${Q_BUNDLE_ROOT}/scripts/pre.sh" }],
    };
    const result = extractCodexHooks(hooks, CODEX_CTX) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].command).toBe("/bundle/scripts/pre.sh");
  });
});

// =========================================================================
// 12. Edge cases
// =========================================================================

describe("12. Edge cases", () => {
  test("empty hooks object -> undefined from extractClaudeHooks", () => {
    expect(extractClaudeHooks({}, CLAUDE_CTX)).toBeUndefined();
  });

  test("empty hooks object -> undefined from extractCodexHooks", () => {
    expect(extractCodexHooks({}, CODEX_CTX)).toBeUndefined();
  });

  test("null input -> undefined from extractClaudeHooks", () => {
    expect(extractClaudeHooks(null, CLAUDE_CTX)).toBeUndefined();
  });

  test("null input -> undefined from extractCodexHooks", () => {
    expect(extractCodexHooks(null, CODEX_CTX)).toBeUndefined();
  });

  test("undefined input -> undefined from extractClaudeHooks", () => {
    expect(extractClaudeHooks(undefined, CLAUDE_CTX)).toBeUndefined();
  });

  test("undefined input -> undefined from extractCodexHooks", () => {
    expect(extractCodexHooks(undefined, CODEX_CTX)).toBeUndefined();
  });

  test("hooks with no recognized events -> undefined", () => {
    const hooks = { someRandomKey: "value", anotherKey: 42 };
    expect(extractClaudeHooks(hooks, CLAUDE_CTX)).toBeUndefined();
    expect(extractCodexHooks(hooks, CODEX_CTX)).toBeUndefined();
  });

  test("hooks with only reserved keys (before_run, after_run) -> undefined for event extraction", () => {
    const hooks = {
      before_run: "echo before",
      after_run: "echo after",
    };
    expect(extractClaudeHooks(hooks, CLAUDE_CTX)).toBeUndefined();
    expect(extractCodexHooks(hooks, CODEX_CTX)).toBeUndefined();
  });

  test("hooks with only reserved keys (claude, codex, notify) and no events -> undefined", () => {
    const hooks = {
      claude: { someKey: "value" },
      codex: { someKey: "value" },
      notify: "echo notify",
    };
    expect(extractClaudeHooks(hooks, CLAUDE_CTX)).toBeUndefined();
    expect(extractCodexHooks(hooks, CODEX_CTX)).toBeUndefined();
  });

  test("unknown PascalCase event passes through for Claude (allowPascalCaseEvents)", () => {
    const hooks = { MyCustomEvent: [{ command: "echo custom" }] };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("MyCustomEvent");
  });

  test("unknown PascalCase event is FILTERED for Codex shared layer", () => {
    const hooks = { MyCustomEvent: [{ command: "echo custom" }] };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    // Codex shared layer uses allowedEvents filter, not allowPascalCaseEvents
    expect(result).toBeUndefined();
  });

  test("non-array value for a known event is ignored", () => {
    const hooks = { SessionStart: "not an array" };
    expect(extractClaudeHooks(hooks, CLAUDE_CTX)).toBeUndefined();
  });

  test("event with empty array is still extracted", () => {
    const hooks = { SessionStart: [] as JsonishValue[] };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    expect(eventNames(result)).toContain("SessionStart");
  });

  test("lowercase event name is not treated as a hook event", () => {
    const hooks = { sessionStart: [{ command: "echo lower" }] };
    expect(extractClaudeHooks(hooks, CLAUDE_CTX)).toBeUndefined();
  });

  test("number input -> undefined", () => {
    expect(extractClaudeHooks(42, CLAUDE_CTX)).toBeUndefined();
    expect(extractCodexHooks(42, CODEX_CTX)).toBeUndefined();
  });

  test("string input -> undefined", () => {
    expect(extractClaudeHooks("string", CLAUDE_CTX)).toBeUndefined();
    expect(extractCodexHooks("string", CODEX_CTX)).toBeUndefined();
  });

  test("array input -> undefined", () => {
    expect(extractClaudeHooks([], CLAUDE_CTX)).toBeUndefined();
    expect(extractCodexHooks([], CODEX_CTX)).toBeUndefined();
  });
});

// =========================================================================
// 13. Constants cross-check
// =========================================================================

describe("13. Constants cross-check", () => {
  test("extractCodexHooks filters to exactly ALL_CODEX_HOOK_EVENTS from shared layer", () => {
    // Build hooks with all 25 Claude events
    const hooks: Record<string, JsonishValue> = {};
    for (const event of ALL_CLAUDE_HOOK_EVENTS) {
      hooks[event] = [{ command: `echo ${event}` }];
    }

    const result = extractCodexHooks(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);

    // Should contain exactly the Codex events
    const codexSet = new Set<string>(ALL_CODEX_HOOK_EVENTS);
    for (const name of names) {
      expect(codexSet.has(name)).toBe(true);
    }
    for (const event of ALL_CODEX_HOOK_EVENTS) {
      expect(names).toContain(event);
    }
  });

  test("extractClaudeHooks passes through all events in ALL_CLAUDE_HOOK_EVENTS", () => {
    const hooks: Record<string, JsonishValue> = {};
    for (const event of ALL_CLAUDE_HOOK_EVENTS) {
      hooks[event] = [{ command: `echo ${event}` }];
    }

    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);

    for (const event of ALL_CLAUDE_HOOK_EVENTS) {
      expect(names).toContain(event);
    }
  });

  test("extractClaudeHooks also passes through unknown PascalCase events", () => {
    const hooks: Record<string, JsonishValue> = {
      SessionStart: [{ command: "echo known" }],
      FutureEvent: [{ command: "echo future" }],
    };

    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).toContain("FutureEvent");
  });

  test("extractCodexHooks does NOT pass through unknown PascalCase events from shared layer", () => {
    const hooks: Record<string, JsonishValue> = {
      SessionStart: [{ command: "echo known" }],
      FutureEvent: [{ command: "echo future" }],
    };

    const result = extractCodexHooks(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).not.toContain("FutureEvent");
  });

  test("Codex event count from extraction matches field-map constant count", () => {
    const hooks: Record<string, JsonishValue> = {};
    for (const event of ALL_CLAUDE_HOOK_EVENTS) {
      hooks[event] = [{ command: `echo ${event}` }];
    }

    const result = extractCodexHooks(hooks, CODEX_CTX);
    const names = eventNames(result);
    expect(names.length).toBe(ALL_CODEX_HOOK_EVENTS.length);
  });

  test("all 25 Claude events are distinct strings", () => {
    for (const event of ALL_CLAUDE_HOOK_EVENTS) {
      expect(typeof event).toBe("string");
      expect(event.length).toBeGreaterThan(0);
    }
  });

  test("all 5 Codex events are distinct strings", () => {
    for (const event of ALL_CODEX_HOOK_EVENTS) {
      expect(typeof event).toBe("string");
      expect(event.length).toBeGreaterThan(0);
    }
  });
});

// =========================================================================
// 14. Hooks nested under "hooks" key
// =========================================================================

describe("14. Hooks nested under 'hooks' key", () => {
  test("events inside a 'hooks' sub-object are extracted for Claude", () => {
    const input = {
      hooks: {
        PreToolUse: [{ command: "echo nested-hook" }],
        SessionStart: [{ command: "echo start" }],
      },
    };
    const result = extractClaudeHooks(input, CLAUDE_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("PreToolUse");
    expect(names).toContain("SessionStart");
  });

  test("events inside a 'hooks' sub-object are extracted for Codex (valid events only)", () => {
    const input = {
      hooks: {
        PreToolUse: [{ command: "echo pre" }],
        PermissionRequest: [{ command: "echo perm" }],
      },
    };
    const result = extractCodexHooks(input, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("PreToolUse");
    expect(names).not.toContain("PermissionRequest");
  });

  test("events at root level and inside 'hooks' sub-object merge", () => {
    const input = {
      PreToolUse: [{ command: "echo root" }],
      hooks: {
        PreToolUse: [{ command: "echo nested" }],
        PostToolUse: [{ command: "echo post" }],
      },
    };
    const result = extractClaudeHooks(input, CLAUDE_CTX) as Record<string, JsonishValue>;
    expect(result).toBeDefined();
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    // PreToolUse should merge from both root and nested
    const preEntries = hooksMap.PreToolUse as JsonishValue[];
    expect(preEntries).toHaveLength(2);
    expect(eventNames(result)).toContain("PostToolUse");
  });
});

// =========================================================================
// 15. Additional merge and precedence scenarios
// =========================================================================

describe("15. Additional merge and precedence scenarios", () => {
  test("nested harness block overrides shared layer for same event (arrays concatenate)", () => {
    const hooks = {
      SessionStart: [{ command: "echo shared" }],
      claude: {
        SessionStart: [{ command: "echo claude" }],
      },
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.SessionStart as JsonishValue[];
    expect(entries).toHaveLength(2);
  });

  test("explicit override adds to merged shared+nested", () => {
    const hooks = {
      SessionStart: [{ command: "echo shared" }],
      claude: {
        SessionStart: [{ command: "echo nested" }],
      },
    };
    const explicit = {
      SessionStart: [{ command: "echo explicit" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX, explicit) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.SessionStart as JsonishValue[];
    expect(entries).toHaveLength(3);
  });

  test("multiple different events across layers", () => {
    const hooks = {
      SessionStart: [{ command: "echo shared-start" }],
      PreToolUse: [{ command: "echo shared-pre" }],
      claude: {
        PostToolUse: [{ command: "echo nested-post" }],
        Notification: [{ command: "echo nested-notify" }],
      },
    };
    const explicit = {
      Stop: [{ command: "echo explicit-stop" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX, explicit);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).toContain("PreToolUse");
    expect(names).toContain("PostToolUse");
    expect(names).toContain("Notification");
    expect(names).toContain("Stop");
  });

  test("codex nested block events that are not in shared layer pass through", () => {
    const hooks = {
      codex: {
        SessionStart: [{ command: "echo codex-start" }],
        PostToolUse: [{ command: "echo codex-post" }],
      },
    };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).toContain("PostToolUse");
  });
});

// =========================================================================
// 16. Complete event enumeration verification
// =========================================================================

describe("16. Complete event enumeration", () => {
  const expectedClaudeEvents = [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "Notification",
    "SubagentStart",
    "SubagentStop",
    "TaskCreated",
    "TaskCompleted",
    "Stop",
    "StopFailure",
    "TeammateIdle",
    "InstructionsLoaded",
    "ConfigChange",
    "CwdChanged",
    "FileChanged",
    "WorktreeCreate",
    "WorktreeRemove",
    "PreCompact",
    "PostCompact",
    "Elicitation",
    "ElicitationResult",
  ];

  const expectedCodexEvents = [
    "SessionStart",
    "PreToolUse",
    "PostToolUse",
    "UserPromptSubmit",
    "Stop",
  ];

  test("ALL_CLAUDE_HOOK_EVENTS contains all expected events", () => {
    for (const event of expectedClaudeEvents) {
      expect(ALL_CLAUDE_HOOK_EVENTS).toContain(event);
    }
  });

  test("ALL_CODEX_HOOK_EVENTS contains all expected events", () => {
    for (const event of expectedCodexEvents) {
      expect(ALL_CODEX_HOOK_EVENTS).toContain(event);
    }
  });

  test("ALL_CLAUDE_HOOK_EVENTS does not contain extra unexpected events", () => {
    const expected = new Set(expectedClaudeEvents);
    for (const event of ALL_CLAUDE_HOOK_EVENTS) {
      expect(expected.has(event)).toBe(true);
    }
  });

  test("ALL_CODEX_HOOK_EVENTS does not contain extra unexpected events", () => {
    const expected = new Set(expectedCodexEvents);
    for (const event of ALL_CODEX_HOOK_EVENTS) {
      expect(expected.has(event)).toBe(true);
    }
  });
});

// =========================================================================
// 17. Token rewriting within extracted hooks (integration)
// =========================================================================

describe("17. Token rewriting integration", () => {
  test("${CLAUDE_PLUGIN_ROOT} in Claude hook commands is rewritten", () => {
    const hooks = {
      PreToolUse: [{ command: "${CLAUDE_PLUGIN_ROOT}/hooks/pre.sh" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].command).toBe("/plugin/hooks/pre.sh");
  });

  test("${Q_CODEX_HOME} in Codex hook commands is rewritten", () => {
    const hooks = {
      PreToolUse: [{ command: "${Q_CODEX_HOME}/hooks/pre.sh" }],
    };
    const result = extractCodexHooks(hooks, CODEX_CTX) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].command).toBe("/codex-home/hooks/pre.sh");
  });

  test("tokens in deeply nested hook structures are rewritten", () => {
    const hooks = {
      PreToolUse: [
        {
          command: "${Q_BUNDLE_ROOT}/outer.sh",
          config: {
            path: "${Q_BUNDLE_ROOT}/inner",
            nested: {
              deep: "${AGENT_BUNDLE_ROOT}/deep",
            },
          },
        },
      ],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.PreToolUse as Array<Record<string, JsonishValue>>;
    expect(entries[0].command).toBe("/bundle/outer.sh");
    const config = entries[0].config as Record<string, JsonishValue>;
    expect(config.path).toBe("/bundle/inner");
    const nested = config.nested as Record<string, JsonishValue>;
    expect(nested.deep).toBe("/bundle/deep");
  });

  test("tokens in array values within hooks are rewritten", () => {
    const hooks = {
      SessionStart: [
        {
          command: "echo",
          args: ["${Q_BUNDLE_ROOT}/a", "${Q_BUNDLE_ROOT}/b"],
        },
      ],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX) as Record<string, JsonishValue>;
    const hooksMap = result.hooks as Record<string, JsonishValue>;
    const entries = hooksMap.SessionStart as Array<Record<string, JsonishValue>>;
    const args = entries[0].args as string[];
    expect(args).toEqual(["/bundle/a", "/bundle/b"]);
  });
});

// =========================================================================
// 18. Reserved key handling
// =========================================================================

describe("18. Reserved key handling", () => {
  test("before_run is not treated as a hook event", () => {
    const hooks = {
      before_run: [{ command: "echo setup" }],
      SessionStart: [{ command: "echo start" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).not.toContain("before_run");
  });

  test("after_run is not treated as a hook event", () => {
    const hooks = {
      after_run: [{ command: "echo teardown" }],
      SessionStart: [{ command: "echo start" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    const names = eventNames(result);
    expect(names).not.toContain("after_run");
  });

  test("notify is reserved at root level for Codex", () => {
    const hooks = {
      notify: "echo notify",
      SessionStart: [{ command: "echo start" }],
    };
    // notify should not be treated as a hook event for extraction
    const result = extractCodexHooks(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("SessionStart");
    expect(names).not.toContain("notify");
  });

  test("claude is reserved at root level (not treated as event)", () => {
    const hooks = {
      claude: { PreToolUse: [{ command: "echo in-claude" }] },
      SessionStart: [{ command: "echo start" }],
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    const names = eventNames(result);
    expect(names).not.toContain("claude");
    expect(names).toContain("SessionStart");
    expect(names).toContain("PreToolUse");
  });

  test("codex is reserved at root level (not treated as event)", () => {
    const hooks = {
      codex: { PreToolUse: [{ command: "echo in-codex" }] },
      SessionStart: [{ command: "echo start" }],
    };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    const names = eventNames(result);
    expect(names).not.toContain("codex");
    expect(names).toContain("SessionStart");
    expect(names).toContain("PreToolUse");
  });

  test("notify inside codex block is reserved (not treated as event)", () => {
    const hooks = {
      codex: {
        notify: "echo notify",
        PreToolUse: [{ command: "echo pre" }],
      },
    };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    expect(result).toBeDefined();
    const names = eventNames(result);
    expect(names).toContain("PreToolUse");
    expect(names).not.toContain("notify");
  });
});

// =========================================================================
// 19. Symmetry and isolation tests
// =========================================================================

describe("19. Symmetry and isolation", () => {
  test("Claude extraction ignores codex nested block", () => {
    const hooks = {
      codex: {
        PreToolUse: [{ command: "echo codex-only" }],
      },
    };
    const result = extractClaudeHooks(hooks, CLAUDE_CTX);
    // No events from shared layer or claude block, so undefined
    expect(result).toBeUndefined();
  });

  test("Codex extraction ignores claude nested block", () => {
    const hooks = {
      claude: {
        PreToolUse: [{ command: "echo claude-only" }],
      },
    };
    const result = extractCodexHooks(hooks, CODEX_CTX);
    // No events from shared layer or codex block, so undefined
    expect(result).toBeUndefined();
  });

  test("same input produces different output for Claude vs Codex when Claude-only events present", () => {
    const hooks = {
      SessionStart: [{ command: "echo start" }],
      PermissionRequest: [{ command: "echo perm" }],
    };
    const claudeResult = extractClaudeHooks(hooks, CLAUDE_CTX);
    const codexResult = extractCodexHooks(hooks, CODEX_CTX);

    const claudeNames = eventNames(claudeResult);
    const codexNames = eventNames(codexResult);

    expect(claudeNames).toContain("PermissionRequest");
    expect(codexNames).not.toContain("PermissionRequest");
    expect(claudeNames).toContain("SessionStart");
    expect(codexNames).toContain("SessionStart");
  });

  test("extracting from the same hooks object twice produces identical results", () => {
    const hooks = {
      SessionStart: [{ command: "echo start" }],
      PreToolUse: [{ command: "echo pre" }],
    };
    const result1 = extractClaudeHooks(hooks, CLAUDE_CTX);
    const result2 = extractClaudeHooks(hooks, CLAUDE_CTX);
    expect(result1).toEqual(result2);
  });
});

// =========================================================================
// 20. Exhaustive individual Claude-only event verification
// =========================================================================

describe("20. Exhaustive Claude-only event verification", () => {
  const expectedClaudeOnly = [
    "SessionEnd",
    "PermissionRequest",
    "PostToolUseFailure",
    "Notification",
    "SubagentStart",
    "SubagentStop",
    "TaskCreated",
    "TaskCompleted",
    "StopFailure",
    "TeammateIdle",
    "InstructionsLoaded",
    "ConfigChange",
    "CwdChanged",
    "FileChanged",
    "WorktreeCreate",
    "WorktreeRemove",
    "PreCompact",
    "PostCompact",
    "Elicitation",
    "ElicitationResult",
  ];

  test("CLAUDE_ONLY_HOOK_EVENTS matches expected list", () => {
    const actual = new Set(CLAUDE_ONLY_HOOK_EVENTS);
    const expected = new Set(expectedClaudeOnly);
    expect(actual).toEqual(expected);
  });

  for (const event of expectedClaudeOnly) {
    test(`${event} is in CLAUDE_ONLY_HOOK_EVENTS`, () => {
      expect(CLAUDE_ONLY_HOOK_EVENTS).toContain(event);
    });

    test(`${event} is in ALL_CLAUDE_HOOK_EVENTS`, () => {
      expect(ALL_CLAUDE_HOOK_EVENTS).toContain(event);
    });

    test(`${event} is NOT in ALL_CODEX_HOOK_EVENTS`, () => {
      expect(ALL_CODEX_HOOK_EVENTS).not.toContain(event);
    });
  }
});
