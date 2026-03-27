export type Harness = "claude" | "codex";

export type StorageLevel = "project" | "user";
export type StorageMode = "q" | "native";

export interface AgentSpec {
  version: number;
  name: string;
  description?: string;
  model?: string;
  effort?: string;
  system_prompt?: string;
  system_prompt_file?: string;
  skills?: Array<string | SkillSpec>;
  hooks?: JsonishRef;
  permissions?: JsonishRef;
  mcps?: JsonishRef;
  scripts?: string[];
  subagents?: Array<string | SubagentSpec>;
  claude?: Record<string, unknown>;
  codex?: Record<string, unknown>;
}

export interface SkillSpec {
  name?: string;
  description?: string;
  source?: string;
  path?: string;
  format?: "skill" | "claude-command";
  system_prompt?: string;
  system_prompt_file?: string;
  invocation?: SkillInvocationSpec;
  claude?: Record<string, unknown>;
  codex?: Record<string, unknown>;
}

export interface SkillInvocationSpec {
  implicit?: boolean;
  user_invocable?: boolean;
}

export interface SubagentSpec {
  name?: string;
  description?: string;
  source?: string;
  path?: string;
  format?: "claude-agent" | "codex-agent" | "inline";
  model?: string;
  effort?: string;
  system_prompt?: string;
  system_prompt_file?: string;
  skills?: string[];
  hooks?: JsonishRef;
  permissions?: JsonishRef;
  mcps?: JsonishRef;
  claude?: Record<string, unknown>;
  codex?: Record<string, unknown>;
}

export type JsonishValue =
  | null
  | boolean
  | number
  | string
  | JsonishValue[]
  | { [key: string]: JsonishValue };

export type JsonishRef = string | JsonishValue;

export interface PermissionSpec {
  allow?: string[];
  deny?: string[];
  claude?: Record<string, unknown>;
  codex?: Record<string, unknown>;
  [key: string]: JsonishValue | undefined;
}

export interface McpServerSpec {
  type?: string;
  transport?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  env_vars?: string[];
  headers?: Record<string, string>;
  http_headers?: Record<string, string>;
  env_http_headers?: Record<string, string>;
  cwd?: string;
  url?: string;
  enabled?: boolean;
  enabled_tools?: string[];
  disabled_tools?: string[];
  required?: boolean;
  scopes?: string[];
  bearer_token_env_var?: string;
  oauth_resource?: string;
  startup_timeout_ms?: number;
  startup_timeout_sec?: number;
  tool_timeout_sec?: number;
  [key: string]: JsonishValue | undefined;
}

export type McpMap = Record<string, McpServerSpec>;

export interface ResolvedSkill {
  id: string;
  name: string;
  description?: string;
  prompt: string;
  invocation: SkillInvocationSpec;
  sourceKind: "skill" | "claude-command" | "inline";
  sourcePath?: string;
  sourceDir?: string;
  claude: Record<string, unknown>;
  codex: Record<string, unknown>;
}

export interface ResolvedAgent {
  name: string;
  description: string;
  prompt: string;
  model?: string;
  effort?: string;
  skills: string[];
  permissions?: PermissionSpec;
  hooks?: JsonishValue;
  mcps?: McpMap;
  claude: Record<string, unknown>;
  codex: Record<string, unknown>;
}

export interface ResolvedBundle {
  specPath: string;
  specDir: string;
  spec: AgentSpec;
  entry: ResolvedAgent;
  skills: ResolvedSkill[];
  subagents: ResolvedAgent[];
  hooks?: JsonishValue;
  permissions?: PermissionSpec;
  mcps?: McpMap;
  scripts: string[];
}

export interface RegistryEntry {
  name: string;
  description?: string;
  source: string;
  addedAt: string;
  bundlePath: string;
  specPath: string;
  level?: StorageLevel;
  storageMode?: StorageMode;
}

export interface RegistryFile {
  version: number;
  entries: RegistryEntry[];
}
