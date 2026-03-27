import { describe, expect, test } from "bun:test";
import {
  PERMISSION_MODE_TO_APPROVAL_POLICY,
  APPROVAL_POLICY_TO_PERMISSION_MODE,
  EFFORT_CLAUDE_TO_CODEX,
  EFFORT_CODEX_TO_CLAUDE,
  SANDBOX_MODE_TO_PERMISSION_MODE,
  MCP_FIELD_CLAUDE_TO_CODEX,
  MCP_FIELD_CODEX_TO_CLAUDE,
  startupTimeoutMsToSec,
  startupTimeoutSecToMs,
  SHARED_HOOK_EVENTS,
  CLAUDE_ONLY_HOOK_EVENTS,
  CODEX_FEATURE_TO_CLAUDE_TOOL,
  CLAUDE_TOOL_TO_CODEX_KEY,
} from "../src/field-map";

// ---------------------------------------------------------------------------
// Permission mode mapping
// ---------------------------------------------------------------------------

describe("permission mode <-> approval policy", () => {
  test("plan maps to suggest", () => {
    expect(PERMISSION_MODE_TO_APPROVAL_POLICY.plan).toBe("suggest");
  });

  test("default maps to on-request", () => {
    expect(PERMISSION_MODE_TO_APPROVAL_POLICY.default).toBe("on-request");
  });

  test("acceptEdits maps to auto-edit", () => {
    expect(PERMISSION_MODE_TO_APPROVAL_POLICY.acceptEdits).toBe("auto-edit");
  });

  test("bypassPermissions maps to full-auto", () => {
    expect(PERMISSION_MODE_TO_APPROVAL_POLICY.bypassPermissions).toBe("full-auto");
  });

  test("reverse: suggest maps to plan", () => {
    expect(APPROVAL_POLICY_TO_PERMISSION_MODE.suggest).toBe("plan");
  });

  test("reverse: on-request maps to default", () => {
    expect(APPROVAL_POLICY_TO_PERMISSION_MODE["on-request"]).toBe("default");
  });

  test("reverse: auto-edit maps to acceptEdits", () => {
    expect(APPROVAL_POLICY_TO_PERMISSION_MODE["auto-edit"]).toBe("acceptEdits");
  });

  test("reverse: full-auto maps to bypassPermissions", () => {
    expect(APPROVAL_POLICY_TO_PERMISSION_MODE["full-auto"]).toBe("bypassPermissions");
  });

  test("mappings are bidirectional", () => {
    for (const [claude, codex] of Object.entries(PERMISSION_MODE_TO_APPROVAL_POLICY)) {
      expect(APPROVAL_POLICY_TO_PERMISSION_MODE[codex]).toBe(claude);
    }
  });
});

// ---------------------------------------------------------------------------
// Effort level mapping
// ---------------------------------------------------------------------------

describe("effort level mapping", () => {
  test("low -> low (Claude to Codex)", () => {
    expect(EFFORT_CLAUDE_TO_CODEX.low).toBe("low");
  });

  test("medium -> medium (Claude to Codex)", () => {
    expect(EFFORT_CLAUDE_TO_CODEX.medium).toBe("medium");
  });

  test("high -> high (Claude to Codex)", () => {
    expect(EFFORT_CLAUDE_TO_CODEX.high).toBe("high");
  });

  test("max -> xhigh (Claude to Codex)", () => {
    expect(EFFORT_CLAUDE_TO_CODEX.max).toBe("xhigh");
  });

  test("low -> low (Codex to Claude)", () => {
    expect(EFFORT_CODEX_TO_CLAUDE.low).toBe("low");
  });

  test("medium -> medium (Codex to Claude)", () => {
    expect(EFFORT_CODEX_TO_CLAUDE.medium).toBe("medium");
  });

  test("high -> high (Codex to Claude)", () => {
    expect(EFFORT_CODEX_TO_CLAUDE.high).toBe("high");
  });

  test("xhigh -> max (Codex to Claude)", () => {
    expect(EFFORT_CODEX_TO_CLAUDE.xhigh).toBe("max");
  });

  test("effort mappings are bidirectional", () => {
    for (const [claude, codex] of Object.entries(EFFORT_CLAUDE_TO_CODEX)) {
      expect(EFFORT_CODEX_TO_CLAUDE[codex]).toBe(claude);
    }
  });
});

// ---------------------------------------------------------------------------
// Sandbox mode mapping
// ---------------------------------------------------------------------------

describe("sandbox mode mapping", () => {
  test("off maps to bypassPermissions", () => {
    expect(SANDBOX_MODE_TO_PERMISSION_MODE.off).toBe("bypassPermissions");
  });

  test("workspace-write maps to acceptEdits", () => {
    expect(SANDBOX_MODE_TO_PERMISSION_MODE["workspace-write"]).toBe("acceptEdits");
  });

  test("workspace-read maps to plan", () => {
    expect(SANDBOX_MODE_TO_PERMISSION_MODE["workspace-read"]).toBe("plan");
  });

  test("full maps to plan", () => {
    expect(SANDBOX_MODE_TO_PERMISSION_MODE.full).toBe("plan");
  });
});

// ---------------------------------------------------------------------------
// MCP field name conversions
// ---------------------------------------------------------------------------

describe("MCP field name conversions", () => {
  test("headers -> http_headers (Claude to Codex)", () => {
    expect(MCP_FIELD_CLAUDE_TO_CODEX.headers).toBe("http_headers");
  });

  test("type is skipped in Claude to Codex", () => {
    expect(MCP_FIELD_CLAUDE_TO_CODEX.type).toBe("_skip");
  });

  test("transport is skipped in Claude to Codex", () => {
    expect(MCP_FIELD_CLAUDE_TO_CODEX.transport).toBe("_skip");
  });

  test("http_headers -> headers (Codex to Claude)", () => {
    expect(MCP_FIELD_CODEX_TO_CLAUDE.http_headers).toBe("headers");
  });
});

// ---------------------------------------------------------------------------
// MCP timeout conversions
// ---------------------------------------------------------------------------

describe("MCP timeout conversions", () => {
  test("ms to sec: 1000ms -> 1s", () => {
    expect(startupTimeoutMsToSec(1000)).toBe(1);
  });

  test("ms to sec: rounds up", () => {
    expect(startupTimeoutMsToSec(1500)).toBe(2);
    expect(startupTimeoutMsToSec(100)).toBe(1);
  });

  test("ms to sec: 0ms -> 0s", () => {
    expect(startupTimeoutMsToSec(0)).toBe(0);
  });

  test("sec to ms: 1s -> 1000ms", () => {
    expect(startupTimeoutSecToMs(1)).toBe(1000);
  });

  test("sec to ms: 5s -> 5000ms", () => {
    expect(startupTimeoutSecToMs(5)).toBe(5000);
  });

  test("sec to ms: 0s -> 0ms", () => {
    expect(startupTimeoutSecToMs(0)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Hook events
// ---------------------------------------------------------------------------

describe("hook events", () => {
  test("shared events include all 5 Codex-supported events", () => {
    expect(SHARED_HOOK_EVENTS).toContain("SessionStart");
    expect(SHARED_HOOK_EVENTS).toContain("Stop");
    expect(SHARED_HOOK_EVENTS).toContain("UserPromptSubmit");
    expect(SHARED_HOOK_EVENTS).toContain("PreToolUse");
    expect(SHARED_HOOK_EVENTS).toContain("PostToolUse");
  });

  test("Claude-only events include SessionEnd, SubagentStop, etc. but not shared events", () => {
    expect(CLAUDE_ONLY_HOOK_EVENTS).toContain("SessionEnd");
    expect(CLAUDE_ONLY_HOOK_EVENTS).toContain("SubagentStop");
    expect(CLAUDE_ONLY_HOOK_EVENTS).toContain("Notification");
    expect(CLAUDE_ONLY_HOOK_EVENTS).toContain("PreCompact");
    expect(CLAUDE_ONLY_HOOK_EVENTS).not.toContain("PreToolUse");
    expect(CLAUDE_ONLY_HOOK_EVENTS).not.toContain("PostToolUse");
  });

  test("shared and Claude-only events have no overlap", () => {
    const shared = new Set(SHARED_HOOK_EVENTS);
    for (const event of CLAUDE_ONLY_HOOK_EVENTS) {
      expect(shared.has(event as any)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Tool/feature mappings
// ---------------------------------------------------------------------------

describe("tool/feature mappings", () => {
  test("Codex shell_tool -> Claude Bash", () => {
    expect(CODEX_FEATURE_TO_CLAUDE_TOOL.shell_tool).toBe("Bash");
  });

  test("Codex multi_agent -> Claude Agent", () => {
    expect(CODEX_FEATURE_TO_CLAUDE_TOOL.multi_agent).toBe("Agent");
  });

  test("Codex view_image -> Claude ViewImage", () => {
    expect(CODEX_FEATURE_TO_CLAUDE_TOOL.view_image).toBe("ViewImage");
  });

  test("Codex web_search -> Claude WebSearch", () => {
    expect(CODEX_FEATURE_TO_CLAUDE_TOOL.web_search).toBe("WebSearch");
  });

  test("Claude Bash -> Codex features.shell_tool", () => {
    expect(CLAUDE_TOOL_TO_CODEX_KEY.Bash).toEqual({
      section: "features",
      key: "shell_tool",
    });
  });

  test("Claude Agent -> Codex features.multi_agent", () => {
    expect(CLAUDE_TOOL_TO_CODEX_KEY.Agent).toEqual({
      section: "features",
      key: "multi_agent",
    });
  });

  test("Claude ViewImage -> Codex tools.view_image", () => {
    expect(CLAUDE_TOOL_TO_CODEX_KEY.ViewImage).toEqual({
      section: "tools",
      key: "view_image",
    });
  });

  test("Claude WebSearch -> Codex config.web_search", () => {
    expect(CLAUDE_TOOL_TO_CODEX_KEY.WebSearch).toEqual({
      section: "config",
      key: "web_search",
    });
  });
});
