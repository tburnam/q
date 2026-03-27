import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import YAML from "yaml";
import { parseMarkdownDocument } from "./frontmatter";
import { normalizeMcpMap } from "./spec";
import type {
  AgentSpec,
  JsonishValue,
  McpMap,
  McpServerSpec,
  ResolvedAgent,
  ResolvedBundle,
  ResolvedSkill,
} from "./types";
import { deepMerge, isObject, slugify } from "./utils";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type RawSourceKind =
  | "claude-plugin"
  | "codex-skill"
  | "skill-dir"
  | "mcp-config"
  | "unknown";

export interface RawSkillSource {
  name: string;
  description?: string;
  sourceDir: string;
  skillMdPath: string;
}

export interface RawAgentSource {
  name: string;
  description?: string;
  sourcePath: string;
  format: "claude-agent" | "codex-agent";
}

export interface RawSource {
  kind: RawSourceKind;
  path: string;
  name: string;
  description?: string;
  skills: RawSkillSource[];
  agents: RawAgentSource[];
  hooks?: JsonishValue;
  mcps?: McpMap;
}

// ---------------------------------------------------------------------------
// GitHub URL parsing
// ---------------------------------------------------------------------------

export interface GitHubTreeRef {
  owner: string;
  repo: string;
  ref: string;
  path: string;
}

/**
 * Parse a GitHub tree URL or extended slug into structured parts.
 *
 * Supported formats:
 *   https://github.com/owner/repo/tree/ref/path/to/dir
 *   owner/repo                         (simple slug — ref defaults to "main")
 *   owner/repo/path/to/thing           (extended slug — ref defaults to "main")
 */
export function parseGitHubTreeUrl(url: string): GitHubTreeRef | null {
  // Strip query params, fragments, and trailing slashes before matching
  const cleaned = url.replace(/[?#].*$/, "").replace(/\/+$/, "");

  // Full URL: https://github.com/owner/repo/tree/ref/optional/path
  //
  // Known limitation: branches containing slashes (e.g. "feature/my-branch")
  // are fundamentally ambiguous in URL form without an API call. The regex
  // captures only the first path segment after /tree/ as the ref, so
  // "tree/feature/my-branch/src" parses as ref="feature", path="my-branch/src".
  // This is the best heuristic we can do without hitting the GitHub API.
  const fullUrlRe =
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)(?:\/(.+))?$/;
  const fullMatch = cleaned.match(fullUrlRe);
  if (fullMatch) {
    return {
      owner: fullMatch[1],
      repo: fullMatch[2].replace(/\.git$/, ""),
      ref: fullMatch[3],
      path: normalizePath(fullMatch[4] ?? ""),
    };
  }

  // Bare repo URL: https://github.com/owner/repo (no /tree/)
  const bareUrlRe = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/;
  const bareMatch = cleaned.match(bareUrlRe);
  if (bareMatch) {
    return {
      owner: bareMatch[1],
      repo: bareMatch[2].replace(/\.git$/, ""),
      ref: "main",
      path: "",
    };
  }

  // Slug with tree/ref: owner/repo/tree/ref/optional/path
  const treeSlugRe =
    /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tree\/([^/]+)(?:\/(.+))?$/;
  const treeMatch = cleaned.match(treeSlugRe);
  if (treeMatch) {
    return {
      owner: treeMatch[1],
      repo: treeMatch[2].replace(/\.git$/, ""),
      ref: treeMatch[3],
      path: normalizePath(treeMatch[4] ?? ""),
    };
  }

  // Slug: owner/repo or owner/repo/path/to/thing
  const slugRe = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(.+))?$/;
  const slugMatch = cleaned.match(slugRe);
  if (slugMatch) {
    return {
      owner: slugMatch[1],
      repo: slugMatch[2].replace(/\.git$/, ""),
      ref: "main",
      path: normalizePath(slugMatch[3] ?? ""),
    };
  }

  return null;
}

/** Strip leading/trailing slashes and collapse double slashes in a parsed path. */
function normalizePath(raw: string): string {
  return raw.replace(/\/+$/, "").replace(/^\/+/, "").replace(/\/\/+/g, "/");
}

/**
 * Clone/download a specific path from a GitHub repo into a temp directory.
 * Uses sparse checkout when a sub-path is specified.
 */
export async function materializeGitHubSource(
  url: string,
  ref?: string,
): Promise<string> {
  const parsed = parseGitHubTreeUrl(url);
  if (!parsed) {
    throw new Error(`Cannot parse GitHub URL: ${url}`);
  }

  const effectiveRef = ref ?? parsed.ref;
  const repoUrl = `https://github.com/${parsed.owner}/${parsed.repo}.git`;
  const tempRoot = mkdtempSync(join(tmpdir(), "agent-raw-source-"));

  if (parsed.path) {
    // Sparse checkout: only fetch the sub-path
    const initProc = Bun.spawnSync({
      cmd: ["git", "init", tempRoot],
      stdout: "pipe",
      stderr: "pipe",
    });
    if (initProc.exitCode !== 0) {
      throw new Error(`git init failed:\n${textDecode(initProc.stderr)}`);
    }

    const remoteProc = Bun.spawnSync({
      cmd: ["git", "remote", "add", "origin", repoUrl],
      cwd: tempRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (remoteProc.exitCode !== 0) {
      throw new Error(`git remote add failed:\n${textDecode(remoteProc.stderr)}`);
    }

    const sparseProc = Bun.spawnSync({
      cmd: [
        "git",
        "sparse-checkout",
        "set",
        "--no-cone",
        `${parsed.path}/**`,
      ],
      cwd: tempRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (sparseProc.exitCode !== 0) {
      throw new Error(
        `git sparse-checkout failed:\n${textDecode(sparseProc.stderr)}`,
      );
    }

    const fetchProc = Bun.spawnSync({
      cmd: ["git", "fetch", "--depth", "1", "origin", effectiveRef],
      cwd: tempRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (fetchProc.exitCode !== 0) {
      throw new Error(`git fetch failed:\n${textDecode(fetchProc.stderr)}`);
    }

    const checkoutProc = Bun.spawnSync({
      cmd: ["git", "checkout", "FETCH_HEAD"],
      cwd: tempRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (checkoutProc.exitCode !== 0) {
      throw new Error(`git checkout failed:\n${textDecode(checkoutProc.stderr)}`);
    }

    // Return the sub-path within the cloned directory
    const subPath = join(tempRoot, parsed.path);
    if (!existsSync(subPath)) {
      throw new Error(`Path ${parsed.path} does not exist in ${parsed.owner}/${parsed.repo}@${effectiveRef}`);
    }
    return subPath;
  }

  // No sub-path: shallow clone the whole repo
  const cloneProc = Bun.spawnSync({
    cmd: ["git", "clone", "--depth", "1", "--branch", effectiveRef, repoUrl, tempRoot],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (cloneProc.exitCode !== 0) {
    throw new Error(`git clone failed:\n${textDecode(cloneProc.stderr)}`);
  }

  return tempRoot;
}

// ---------------------------------------------------------------------------
// Source detection
// ---------------------------------------------------------------------------

/**
 * Detect what kind of raw source lives at the given path.
 *
 * Priority: agent.spec (caller should check first) > claude-plugin > codex-skill > skill-dir > mcp-config > unknown
 */
export function detectSourceKind(path: string): RawSourceKind {
  // If the path is a file, detect based on the file itself
  try {
    if (existsSync(path) && statSync(path).isFile()) {
      // A bare SKILL.md file — treat the parent directory as a skill-dir
      if (basename(path) === "SKILL.md") {
        return "skill-dir";
      }
      // MCP config: path is a JSON file with command or url field
      if (isJsonMcpConfig(path)) {
        return "mcp-config";
      }
      return "unknown";
    }
  } catch {
    // stat failed — fall through to directory checks
  }

  // Claude Code plugin: has .claude-plugin/plugin.json
  if (existsSync(join(path, ".claude-plugin", "plugin.json"))) {
    return "claude-plugin";
  }

  // Codex skill: has agents/openai.yaml
  if (existsSync(join(path, "agents", "openai.yaml"))) {
    return "codex-skill";
  }

  // Single skill directory: has SKILL.md
  if (existsSync(join(path, "SKILL.md"))) {
    return "skill-dir";
  }

  // Claude-plugin-like directory: has skills/ with SKILL.md files but no plugin.json
  if (existsSync(join(path, "skills")) && hasSkillMdFiles(join(path, "skills"))) {
    return "claude-plugin";
  }

  // MCP config: path is a JSON file with command or url field
  if (isJsonMcpConfig(path)) {
    return "mcp-config";
  }

  return "unknown";
}

// ---------------------------------------------------------------------------
// Resolve a raw source into a RawSource descriptor
// ---------------------------------------------------------------------------

export function resolveRawSource(path: string, name?: string): RawSource {
  const kind = detectSourceKind(path);

  switch (kind) {
    case "claude-plugin":
      return resolveClaudePlugin(path, name);
    case "codex-skill":
      return resolveCodexSkill(path, name);
    case "skill-dir":
      return resolveSkillDir(path, name);
    case "mcp-config":
      return resolveMcpConfig(path, name);
    case "unknown":
      return {
        kind: "unknown",
        path,
        name: name ?? basename(path),
        skills: [],
        agents: [],
      };
  }
}

// ---------------------------------------------------------------------------
// Claude plugin resolver
// ---------------------------------------------------------------------------

function resolveClaudePlugin(rootPath: string, overrideName?: string): RawSource {
  const pluginJsonPath = join(rootPath, ".claude-plugin", "plugin.json");
  const pluginJson = existsSync(pluginJsonPath) ? parseJsonFile(pluginJsonPath) : {};

  const pluginName =
    overrideName ??
    (typeof pluginJson.name === "string" ? pluginJson.name : null) ??
    basename(rootPath);
  const pluginDescription =
    typeof pluginJson.description === "string" ? pluginJson.description : undefined;

  const skills: RawSkillSource[] = [];

  // Scan skills/**/SKILL.md
  const skillsDir = join(rootPath, "skills");
  if (existsSync(skillsDir)) {
    for (const entry of walkSkillDirs(skillsDir)) {
      skills.push(entry);
    }
  }

  // Scan commands/*.md as skills (Claude commands)
  const commandsDir = join(rootPath, "commands");
  if (existsSync(commandsDir)) {
    for (const file of listMdFiles(commandsDir)) {
      const name = basename(file, extname(file));
      const doc = parseMarkdownDocument(readFileSync(file, "utf8"));
      skills.push({
        name,
        description:
          typeof doc.frontmatter.description === "string"
            ? doc.frontmatter.description
            : undefined,
        sourceDir: dirname(file),
        skillMdPath: file,
      });
    }
  }

  // Scan agents/*.md
  const agents: RawAgentSource[] = [];
  const agentsDir = join(rootPath, "agents");
  if (existsSync(agentsDir)) {
    for (const file of listMdFiles(agentsDir)) {
      const name = basename(file, extname(file));
      const doc = parseMarkdownDocument(readFileSync(file, "utf8"));
      agents.push({
        name,
        description:
          typeof doc.frontmatter.description === "string"
            ? doc.frontmatter.description
            : undefined,
        sourcePath: file,
        format: "claude-agent",
      });
    }
  }

  // Read hooks
  let hooks: JsonishValue | undefined;
  const hooksPath = join(rootPath, "hooks", "hooks.json");
  if (existsSync(hooksPath)) {
    hooks = parseJsonFile(hooksPath) as JsonishValue;
  }

  return {
    kind: "claude-plugin",
    path: rootPath,
    name: pluginName,
    description: pluginDescription,
    skills,
    agents,
    hooks,
  };
}

// ---------------------------------------------------------------------------
// Codex skill resolver
// ---------------------------------------------------------------------------

function resolveCodexSkill(rootPath: string, overrideName?: string): RawSource {
  const skills: RawSkillSource[] = [];
  const agents: RawAgentSource[] = [];

  // Read SKILL.md if present
  const skillMdPath = join(rootPath, "SKILL.md");
  if (existsSync(skillMdPath)) {
    const doc = parseMarkdownDocument(readFileSync(skillMdPath, "utf8"));
    const name =
      typeof doc.frontmatter.name === "string"
        ? doc.frontmatter.name
        : basename(rootPath);
    skills.push({
      name,
      description:
        typeof doc.frontmatter.description === "string"
          ? doc.frontmatter.description
          : undefined,
      sourceDir: rootPath,
      skillMdPath,
    });
  }

  // Scan skills/**/SKILL.md
  const skillsDir = join(rootPath, "skills");
  if (existsSync(skillsDir)) {
    for (const entry of walkSkillDirs(skillsDir)) {
      skills.push(entry);
    }
  }

  // Read agents/openai.yaml for metadata
  const openaiYamlPath = join(rootPath, "agents", "openai.yaml");
  let codexMeta: Record<string, unknown> = {};
  if (existsSync(openaiYamlPath)) {
    codexMeta = YAML.parse(readFileSync(openaiYamlPath, "utf8")) ?? {};
    if (typeof codexMeta !== "object" || codexMeta === null) {
      codexMeta = {};
    }
    agents.push({
      name:
        typeof codexMeta.name === "string" ? codexMeta.name : basename(rootPath),
      description:
        typeof codexMeta.description === "string"
          ? codexMeta.description
          : undefined,
      sourcePath: openaiYamlPath,
      format: "codex-agent",
    });
  }

  const derivedName =
    overrideName ??
    (skills.length > 0 ? skills[0].name : null) ??
    (typeof codexMeta.name === "string" ? codexMeta.name : null) ??
    basename(rootPath);

  return {
    kind: "codex-skill",
    path: rootPath,
    name: derivedName,
    description:
      skills.length > 0 ? skills[0].description : undefined,
    skills,
    agents,
  };
}

// ---------------------------------------------------------------------------
// Single skill dir resolver
// ---------------------------------------------------------------------------

function resolveSkillDir(rootPath: string, overrideName?: string): RawSource {
  // If the path points directly at a SKILL.md file, use its parent as rootPath
  let effectiveRoot = rootPath;
  if (basename(rootPath) === "SKILL.md") {
    effectiveRoot = dirname(rootPath);
  }
  const skillMdPath = join(effectiveRoot, "SKILL.md");
  const doc = parseMarkdownDocument(readFileSync(skillMdPath, "utf8"));

  const name =
    overrideName ??
    (typeof doc.frontmatter.name === "string"
      ? doc.frontmatter.name
      : basename(effectiveRoot));
  const description =
    typeof doc.frontmatter.description === "string"
      ? doc.frontmatter.description
      : undefined;

  return {
    kind: "skill-dir",
    path: effectiveRoot,
    name,
    description,
    skills: [
      {
        name,
        description,
        sourceDir: effectiveRoot,
        skillMdPath,
      },
    ],
    agents: [],
  };
}

// ---------------------------------------------------------------------------
// MCP config resolver
// ---------------------------------------------------------------------------

function resolveMcpConfig(path: string, overrideName?: string): RawSource {
  const parsed = parseJsonFile(path);
  let mcps: McpMap;

  // If top-level has mcpServers or mcp_servers, normalize
  if (isObject(parsed.mcpServers) || isObject(parsed.mcp_servers)) {
    mcps = normalizeMcpMap(parsed);
  } else if (
    typeof parsed.command === "string" ||
    typeof parsed.url === "string"
  ) {
    // Single MCP server definition — wrap it
    const serverName = overrideName ?? basename(path, extname(path));
    mcps = { [serverName]: parsed as McpServerSpec };
  } else {
    // Try treating the whole object as a map of servers
    mcps = normalizeMcpMap(parsed);
  }

  const name = overrideName ?? basename(path, extname(path));

  return {
    kind: "mcp-config",
    path,
    name,
    skills: [],
    agents: [],
    mcps,
  };
}

// ---------------------------------------------------------------------------
// Convert RawSource -> ResolvedBundle
// ---------------------------------------------------------------------------

/**
 * Convert a RawSource into a ResolvedBundle that the installers can consume.
 *
 * Creates a synthetic AgentSpec and resolves each skill/agent from the
 * raw source's file-system pointers.
 */
export function rawSourceToBundle(source: RawSource): ResolvedBundle {
  // Resolve skills
  const skills: ResolvedSkill[] = source.skills.map((raw, index) =>
    resolveRawSkill(raw, index),
  );

  // Resolve subagents
  const subagents: ResolvedAgent[] = source.agents.map((raw) =>
    resolveRawAgent(raw),
  );

  const skillNames = skills.map((s) => s.name);

  // Ensure specDir is always a directory. For file-based sources (e.g.
  // mcp-config pointing at a JSON file) use the parent directory so that
  // runtime token rewriting (${Q_BUNDLE_ROOT}) resolves correctly.
  const sourceDir = isFilePath(source.path) ? dirname(source.path) : source.path;

  // Build a synthetic spec
  const spec: AgentSpec = {
    version: 1,
    name: source.name,
    description: source.description,
    system_prompt: buildSyntheticPrompt(source),
    skills: source.skills.map((s) => s.name),
  };

  // Build the entry agent
  const entry: ResolvedAgent = {
    name: source.name,
    description: source.description ?? `${source.name} agent bundle`,
    prompt: spec.system_prompt ?? "",
    skills: skillNames,
    permissions: undefined,
    hooks: source.hooks,
    mcps: source.mcps,
    claude: {},
    codex: {},
  };

  return {
    specPath: join(sourceDir, "agent.spec"),
    specDir: sourceDir,
    spec,
    entry,
    skills,
    subagents,
    hooks: source.hooks,
    permissions: undefined,
    mcps: source.mcps,
    scripts: [],
  };
}

// ---------------------------------------------------------------------------
// Internal: resolve a RawSkillSource into a ResolvedSkill
// ---------------------------------------------------------------------------

function resolveRawSkill(raw: RawSkillSource, index: number): ResolvedSkill {
  const doc = parseMarkdownDocument(readFileSync(raw.skillMdPath, "utf8"));
  const frontmatter = doc.frontmatter;

  const name =
    raw.name ??
    (typeof frontmatter.name === "string" ? frontmatter.name : null) ??
    basename(raw.sourceDir);

  const isCommand =
    !raw.skillMdPath.endsWith("SKILL.md") &&
    extname(raw.skillMdPath).toLowerCase() === ".md";

  return {
    id: slugify(name),
    name,
    description:
      raw.description ??
      (typeof frontmatter.description === "string"
        ? frontmatter.description
        : undefined),
    prompt: doc.body,
    invocation: {
      implicit: isCommand
        ? false
        : frontmatter["disable-model-invocation"] === true
          ? false
          : undefined,
      user_invocable: isCommand
        ? true
        : typeof frontmatter["user-invocable"] === "boolean"
          ? (frontmatter["user-invocable"] as boolean)
          : undefined,
    },
    sourceKind: isCommand ? "claude-command" : "skill",
    sourcePath: raw.skillMdPath,
    sourceDir: raw.sourceDir,
    claude: extractSkillClaudeFields(frontmatter),
    codex: {},
  };
}

function extractSkillClaudeFields(
  frontmatter: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const allowed = ["allowed-tools", "model", "context", "agent"];
  for (const key of allowed) {
    if (frontmatter[key] != null) {
      result[key] = frontmatter[key];
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Internal: resolve a RawAgentSource into a ResolvedAgent
// ---------------------------------------------------------------------------

function resolveRawAgent(raw: RawAgentSource): ResolvedAgent {
  if (raw.format === "codex-agent") {
    return resolveRawCodexAgent(raw);
  }
  return resolveRawClaudeAgent(raw);
}

function resolveRawClaudeAgent(raw: RawAgentSource): ResolvedAgent {
  const doc = parseMarkdownDocument(readFileSync(raw.sourcePath, "utf8"));
  const frontmatter = doc.frontmatter;

  const name =
    raw.name ??
    (typeof frontmatter.name === "string"
      ? frontmatter.name
      : basename(raw.sourcePath, extname(raw.sourcePath)));

  return {
    name,
    description:
      raw.description ??
      (typeof frontmatter.description === "string"
        ? frontmatter.description
        : name),
    prompt: doc.body,
    model:
      typeof frontmatter.model === "string" ? frontmatter.model : undefined,
    skills: [],
    claude: extractAgentClaudeFields(frontmatter),
    codex: {},
  };
}

function resolveRawCodexAgent(raw: RawAgentSource): ResolvedAgent {
  const contents = readFileSync(raw.sourcePath, "utf8");
  const parsed = YAML.parse(contents) ?? {};

  const name =
    raw.name ??
    (typeof parsed.name === "string" ? parsed.name : basename(raw.sourcePath, extname(raw.sourcePath)));

  return {
    name,
    description:
      raw.description ??
      (typeof parsed.description === "string" ? parsed.description : name),
    prompt:
      typeof parsed.instructions === "string"
        ? parsed.instructions
        : typeof parsed.developer_instructions === "string"
          ? parsed.developer_instructions
          : "",
    model: typeof parsed.model === "string" ? parsed.model : undefined,
    skills: [],
    claude: {},
    codex: parsed,
  };
}

function extractAgentClaudeFields(
  frontmatter: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const allowed = [
    "tools",
    "disallowedTools",
    "model",
    "permissionMode",
    "maxTurns",
    "skills",
    "mcpServers",
    "hooks",
    "memory",
    "effort",
    "background",
    "isolation",
    "color",
  ];
  for (const key of allowed) {
    if (frontmatter[key] != null) {
      result[key] = frontmatter[key];
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function buildSyntheticPrompt(source: RawSource): string {
  if (source.skills.length === 0 && source.agents.length === 0) {
    return `You are the ${source.name} agent.`;
  }

  const lines = [`You are the ${source.name} agent.`];
  if (source.description) {
    lines.push(source.description);
  }
  return lines.join("\n\n");
}

function isJsonMcpConfig(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return false;
  } catch {
    return false;
  }

  const ext = extname(path).toLowerCase();
  if (ext !== ".json") return false;

  try {
    const parsed = parseJsonFile(path);
    if (
      typeof parsed.command === "string" ||
      typeof parsed.url === "string" ||
      isObject(parsed.mcpServers) ||
      isObject(parsed.mcp_servers)
    ) {
      return true;
    }
    // Check if it's a map of server definitions (e.g. {"github": {"command": "npx", ...}})
    const values = Object.values(parsed);
    if (values.length > 0 && values.every((v) => isObject(v))) {
      return values.some((v) => {
        const obj = v as Record<string, unknown>;
        return (
          typeof obj.command === "string" ||
          typeof obj.url === "string" ||
          typeof obj.transport === "string"
        );
      });
    }
    return false;
  } catch {
    return false;
  }
}

function parseJsonFile(filePath: string): Record<string, unknown> {
  const contents = readFileSync(filePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new Error(`Invalid JSON in ${filePath}: ${detail}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object in ${filePath}, got ${Array.isArray(parsed) ? "an array" : typeof parsed}.`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Recursively walk a directory for subdirectories containing SKILL.md.
 * Handles nested skills (e.g. skills/foo/SKILL.md and skills/foo/bar/SKILL.md).
 */
function walkSkillDirs(baseDir: string): RawSkillSource[] {
  const results: RawSkillSource[] = [];

  function walk(dir: string): void {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }

    const skillMdPath = join(dir, "SKILL.md");
    if (existsSync(skillMdPath)) {
      const doc = parseMarkdownDocument(readFileSync(skillMdPath, "utf8"));
      const name =
        typeof doc.frontmatter.name === "string"
          ? doc.frontmatter.name
          : basename(dir);
      results.push({
        name,
        description:
          typeof doc.frontmatter.description === "string"
            ? doc.frontmatter.description
            : undefined,
        sourceDir: dir,
        skillMdPath,
      });
    }

    // Continue walking subdirectories for nested skills
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      try {
        if (statSync(fullPath).isDirectory()) {
          walk(fullPath);
        }
      } catch {
        // skip entries we can't stat
      }
    }
  }

  walk(baseDir);
  return results;
}

/**
 * Check whether a directory contains at least one SKILL.md file (recursively).
 */
function hasSkillMdFiles(dir: string): boolean {
  try {
    for (const entry of readdirSync(dir)) {
      const fullPath = join(dir, entry);
      try {
        const stat = statSync(fullPath);
        if (stat.isDirectory() && existsSync(join(fullPath, "SKILL.md"))) {
          return true;
        }
        if (stat.isDirectory() && hasSkillMdFiles(fullPath)) {
          return true;
        }
      } catch {
        // skip entries we can't stat
      }
    }
  } catch {
    // skip unreadable directories
  }
  return false;
}

/**
 * List .md files in a directory (non-recursive).
 */
function listMdFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => extname(f).toLowerCase() === ".md")
      .map((f) => join(dir, f));
  } catch {
    return [];
  }
}

function isFilePath(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    // If the path doesn't exist yet, fall back to extension heuristic
    return extname(path) !== "";
  }
}

function textDecode(buf: ArrayBuffer | Uint8Array): string {
  return new TextDecoder().decode(buf);
}
