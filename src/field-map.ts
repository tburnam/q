/**
 * Canonical mapping tables between Claude and Codex config fields.
 *
 * These are the single source of truth for field transpilation between
 * harnesses. Both runners and installers should reference these maps
 * rather than embedding ad-hoc conversion logic.
 */

// ---------------------------------------------------------------------------
// Permission mode / approval policy
// ---------------------------------------------------------------------------

/** Claude permissionMode -> Codex approval_policy */
export const PERMISSION_MODE_TO_APPROVAL_POLICY: Record<string, string> = {
  plan: "suggest",
  default: "on-request",
  acceptEdits: "auto-edit",
  bypassPermissions: "full-auto",
};

/** Codex approval_policy -> Claude permissionMode */
export const APPROVAL_POLICY_TO_PERMISSION_MODE: Record<string, string> = {
  suggest: "plan",
  "on-request": "default",
  "auto-edit": "acceptEdits",
  "full-auto": "bypassPermissions",
};

// ---------------------------------------------------------------------------
// Effort / reasoning effort
// ---------------------------------------------------------------------------

/** Claude effort -> Codex model_reasoning_effort */
export const EFFORT_CLAUDE_TO_CODEX: Record<string, string> = {
  low: "low",
  medium: "medium",
  high: "high",
  max: "xhigh",
};

/** Codex model_reasoning_effort -> Claude effort */
export const EFFORT_CODEX_TO_CLAUDE: Record<string, string> = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "max",
};

// ---------------------------------------------------------------------------
// Sandbox mode
// ---------------------------------------------------------------------------

/** Codex sandbox_mode -> Claude permissionMode (best-effort) */
export const SANDBOX_MODE_TO_PERMISSION_MODE: Record<string, string> = {
  off: "bypassPermissions",
  "workspace-write": "acceptEdits",
  "workspace-read": "plan",
  full: "plan",
};

// ---------------------------------------------------------------------------
// MCP field normalization
// ---------------------------------------------------------------------------

/** Fields that differ in name between Claude and Codex MCP configs. */
export const MCP_FIELD_CLAUDE_TO_CODEX: Record<string, string> = {
  headers: "http_headers",
  type: "_skip",       // Claude uses type/transport; Codex does not
  transport: "_skip",  // Claude uses type/transport; Codex does not
};

export const MCP_FIELD_CODEX_TO_CLAUDE: Record<string, string> = {
  http_headers: "headers",
};

// ---------------------------------------------------------------------------
// MCP timeout conversion
// ---------------------------------------------------------------------------

export function startupTimeoutMsToSec(ms: number): number {
  return Math.ceil(ms / 1000);
}

export function startupTimeoutSecToMs(sec: number): number {
  return sec * 1000;
}

// ---------------------------------------------------------------------------
// Hook events
// ---------------------------------------------------------------------------

/** All hook events supported by Claude Code (25 total) */
export const ALL_CLAUDE_HOOK_EVENTS = [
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
] as const;

/** All hook events supported by Codex CLI (5 total) */
export const ALL_CODEX_HOOK_EVENTS = [
  "SessionStart",
  "PreToolUse",
  "PostToolUse",
  "UserPromptSubmit",
  "Stop",
] as const;

/** Events supported by both harnesses */
export const SHARED_HOOK_EVENTS = ALL_CODEX_HOOK_EVENTS;

/** Events only supported by Claude (20 total) */
export const CLAUDE_ONLY_HOOK_EVENTS = ALL_CLAUDE_HOOK_EVENTS.filter(
  (e) => !(ALL_CODEX_HOOK_EVENTS as readonly string[]).includes(e),
);

// ---------------------------------------------------------------------------
// Tool / feature name mapping
// ---------------------------------------------------------------------------

/**
 * Maps Codex feature/tool config keys to their Claude tool equivalents.
 * Used when projecting Codex config back to Claude's tools array.
 */
export const CODEX_FEATURE_TO_CLAUDE_TOOL: Record<string, string> = {
  shell_tool: "Bash",
  multi_agent: "Agent",
  view_image: "ViewImage",
  web_search: "WebSearch",
};

/**
 * Maps Claude tool names to Codex feature/tool/config keys.
 * Used when projecting Claude tool permissions to Codex config.
 */
export const CLAUDE_TOOL_TO_CODEX_KEY: Record<string, { section: "features" | "tools" | "config"; key: string }> = {
  Bash: { section: "features", key: "shell_tool" },
  Agent: { section: "features", key: "multi_agent" },
  ViewImage: { section: "tools", key: "view_image" },
  WebSearch: { section: "config", key: "web_search" },
};
