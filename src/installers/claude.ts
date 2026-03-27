import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { renderMarkdownDocument } from "../frontmatter";
import { removeInstallManifest, writeInstallManifest } from "../registry";
import { extractClaudeHooks, rewriteRuntimeTokens } from "../runtime-hooks";
import { buildAgentAvailabilityAppendix } from "../spec";
import type {
  JsonishValue,
  McpMap,
  ResolvedAgent,
  ResolvedBundle,
  ResolvedSkill,
} from "../types";
import { findRepoRoot, isObject, slugify, toArray } from "../utils";
import type { ClaudeInstallOptions, InstallManifest, InstallResult } from "./types";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function installToClaude(
  bundle: ResolvedBundle,
  options: ClaudeInstallOptions = {},
): InstallResult {
  const name = slugify(options.name ?? bundle.entry.name);
  const claudeHome = options.claudeHome ?? join(homedir(), ".claude");
  const pluginRoot = options.projectDir
    ? join(options.projectDir, ".claude", "plugins", name)
    : join(claudeHome, "plugins", name);

  const files: string[] = [];
  const directories: string[] = [];
  const summary: string[] = [];

  if (options.dryRun) {
    summary.push(`[dry-run] Would install plugin "${name}" to ${pluginRoot}`);
    return {
      manifest: buildManifest(name, bundle.specPath, files, directories),
      summary,
    };
  }

  // -- plugin.json ----------------------------------------------------------
  mkdirSync(join(pluginRoot, ".claude-plugin"), { recursive: true });
  directories.push(pluginRoot);

  const pluginJson = join(pluginRoot, ".claude-plugin", "plugin.json");
  writeFileSync(
    pluginJson,
    JSON.stringify(
      {
        name,
        version: "1.0.0",
        description: bundle.entry.description,
      },
      null,
      2,
    ) + "\n",
  );
  files.push(pluginJson);
  summary.push(`Created plugin manifest: ${pluginJson}`);

  // -- skills ---------------------------------------------------------------
  for (const skill of bundle.skills) {
    const skillFiles = writeSkill(skill, pluginRoot);
    files.push(...skillFiles);
    summary.push(`Installed skill: ${skill.name}`);
  }

  // -- commands (user-invocable skills) -------------------------------------
  // Only emit a command for skills explicitly marked user_invocable or
  // originating from a commands/ directory (sourceKind "claude-command").
  // Skills where user_invocable is undefined are NOT slash commands.
  for (const skill of bundle.skills) {
    const isCommand =
      skill.invocation.user_invocable === true ||
      skill.sourceKind === "claude-command";
    if (!isCommand) {
      continue;
    }
    const cmdFiles = writeCommand(skill, pluginRoot);
    files.push(...cmdFiles);
    summary.push(`Installed command: /${skill.name}`);
  }

  // -- subagents ------------------------------------------------------------
  const runtimeContext = { bundleRoot: bundle.specDir, claudePluginRoot: pluginRoot };

  for (const subagent of bundle.subagents) {
    const agentFile = writeAgent(subagent, bundle, false, pluginRoot, runtimeContext);
    files.push(agentFile);
    summary.push(`Installed agent: ${subagent.name}`);
  }

  // entry agent
  {
    const agentFile = writeAgent(bundle.entry, bundle, true, pluginRoot, runtimeContext);
    files.push(agentFile);
    summary.push(`Installed entry agent: ${bundle.entry.name}`);
  }

  // -- hooks ----------------------------------------------------------------
  const hooks = extractClaudeHooks(
    bundle.hooks,
    runtimeContext,
    bundle.entry.claude.hooks as JsonishValue | undefined,
  );
  if (hooks) {
    const hooksDir = join(pluginRoot, "hooks");
    mkdirSync(hooksDir, { recursive: true });
    const hooksFile = join(hooksDir, "hooks.json");
    writeFileSync(hooksFile, JSON.stringify(hooks, null, 2) + "\n");
    files.push(hooksFile);
    summary.push("Installed hooks");
  }

  // -- supporting files (scripts, modules referenced by hooks, etc.) --------
  const supportingFiles = copySupportingFiles(bundle.specDir, pluginRoot);
  files.push(...supportingFiles);
  if (supportingFiles.length > 0) {
    summary.push(`Copied ${supportingFiles.length} supporting file(s)`);
  }

  // -- manifest -------------------------------------------------------------
  const manifestBase = options.projectDir
    ? join(options.projectDir, ".claude")
    : claudeHome;
  const nativeManifestDir = join(manifestBase, ".qspec-manifests");
  mkdirSync(nativeManifestDir, { recursive: true });
  const manifestPath = join(nativeManifestDir, `${name}.json`);
  files.push(manifestPath);
  const manifest = buildManifest(name, bundle.specPath, files, directories);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  summary.push(`Wrote install manifest: ${manifestPath}`);

  // Persist to .qspec/manifests/ for unified tracking
  const qspecRoot = options.projectDir
    ? join(findRepoRoot(options.projectDir) ?? options.projectDir, ".qspec")
    : join(homedir(), ".qspec");
  writeInstallManifest(qspecRoot, name, manifest);

  return { manifest, summary };
}

export function uninstallFromClaude(manifestPath: string): void {
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest not found: ${manifestPath}`);
  }

  let manifest: InstallManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as InstallManifest;
  } catch (e) {
    throw new Error(
      `Corrupted install manifest at ${manifestPath}.\n` +
      `Delete it manually and remove the plugin directory to clean up.`
    );
  }

  for (const dir of manifest.directories) {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  rmSync(manifestPath, { force: true });

  // Clean up the unified .qspec/manifests/ copy
  const base = dirname(dirname(manifestPath)); // <claudeHome> or <projectDir>/.claude
  const parent = dirname(base);
  const qspecRoot = base === join(homedir(), ".claude")
    ? join(homedir(), ".qspec")
    : join(findRepoRoot(parent) ?? parent, ".qspec");
  removeInstallManifest(qspecRoot, manifest.name);
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

function writeSkill(skill: ResolvedSkill, pluginRoot: string): string[] {
  const skillRoot = join(pluginRoot, "skills", skill.name);
  const written: string[] = [];

  // If the skill has its own source directory, copy it wholesale
  if (skill.sourceKind === "skill" && skill.sourceDir) {
    cpSync(skill.sourceDir, skillRoot, { recursive: true });
    // Ensure SKILL.md exists even after copy (source dir should have it)
    const skillMd = join(skillRoot, "SKILL.md");
    if (!existsSync(skillMd)) {
      writeFileSync(skillMd, renderMarkdownDocument(buildSkillFrontmatter(skill), skill.prompt));
    }
    written.push(skillMd);
    return written;
  }

  mkdirSync(skillRoot, { recursive: true });

  const skillMd = join(skillRoot, "SKILL.md");
  writeFileSync(skillMd, renderMarkdownDocument(buildSkillFrontmatter(skill), skill.prompt));
  written.push(skillMd);

  return written;
}

function buildSkillFrontmatter(skill: ResolvedSkill): Record<string, unknown> {
  const frontmatter: Record<string, unknown> = {
    name: skill.name,
    description: skill.description ?? `${skill.name} skill`,
  };

  const allowedTools = skill.claude["allowed-tools"];
  if (allowedTools != null) {
    frontmatter["allowed-tools"] = normalizeClaudeToolList(allowedTools);
  }

  if (skill.invocation.implicit === false) {
    frontmatter["disable-model-invocation"] = true;
  }
  if (skill.invocation.user_invocable === false) {
    frontmatter["user-invocable"] = false;
  }

  return frontmatter;
}

// ---------------------------------------------------------------------------
// Commands (user-invocable slash commands)
// ---------------------------------------------------------------------------

function writeCommand(skill: ResolvedSkill, pluginRoot: string): string[] {
  const commandsDir = join(pluginRoot, "commands");
  mkdirSync(commandsDir, { recursive: true });

  const frontmatter: Record<string, unknown> = {
    name: skill.name,
    description: skill.description ?? `${skill.name} command`,
  };

  const allowedTools = skill.claude["allowed-tools"];
  if (allowedTools != null) {
    frontmatter["allowed-tools"] = normalizeClaudeToolList(allowedTools);
  }

  const cmdFile = join(commandsDir, `${skill.name}.md`);
  writeFileSync(cmdFile, renderMarkdownDocument(frontmatter, skill.prompt));
  return [cmdFile];
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function writeAgent(
  agent: ResolvedAgent,
  bundle: ResolvedBundle,
  isEntry: boolean,
  pluginRoot: string,
  runtimeContext: { bundleRoot: string; claudePluginRoot: string },
): string {
  const agentsDir = join(pluginRoot, "agents");
  mkdirSync(agentsDir, { recursive: true });

  const prompt = `${agent.prompt.trim()}\n\n${buildAgentAvailabilityAppendix(bundle, agent, isEntry)}`;
  const claude = { ...agent.claude };
  const frontmatter: Record<string, unknown> = {};

  // -- skills ---------------------------------------------------------------
  const skills = agent.skills.length > 0
    ? agent.skills
    : isEntry
      ? bundle.skills.map((s) => s.name)
      : [];
  if (skills.length > 0) {
    frontmatter.skills = skills;
  }

  // -- model ----------------------------------------------------------------
  if (agent.model && looksLikeClaudeModel(agent.model)) {
    frontmatter.model = agent.model;
  } else if (typeof claude.model === "string") {
    frontmatter.model = claude.model;
  }

  // -- effort ---------------------------------------------------------------
  if (agent.effort) {
    frontmatter.effort = toClaudeEffort(agent.effort);
  } else if (typeof claude.effort === "string") {
    frontmatter.effort = claude.effort;
  }

  // -- permissionMode -------------------------------------------------------
  const permissionMode =
    (agent.permissions?.claude as Record<string, unknown> | undefined)?.permissionMode ??
    claude.permissionMode;
  if (typeof permissionMode === "string") {
    frontmatter.permissionMode = permissionMode;
  }

  // -- mcpServers -----------------------------------------------------------
  const mcpServers = buildClaudeMcpServers(
    agent.mcps ?? (isEntry ? bundle.mcps : undefined),
    bundle.specDir,
  );
  if (mcpServers) {
    frontmatter.mcpServers = mcpServers;
  } else if (claude.mcpServers != null) {
    frontmatter.mcpServers = claude.mcpServers;
  }

  // -- hooks ----------------------------------------------------------------
  const hooks = extractClaudeHooks(
    agent.hooks ?? (isEntry ? bundle.hooks : undefined),
    runtimeContext,
    claude.hooks as JsonishValue | undefined,
  );
  if (hooks) {
    frontmatter.hooks = hooks;
  }

  // -- passthrough keys -----------------------------------------------------
  const passthroughKeys = [
    "tools",
    "disallowedTools",
    "maxTurns",
    "memory",
    "background",
    "isolation",
    "color",
  ];
  for (const key of passthroughKeys) {
    if (claude[key] != null) {
      frontmatter[key] =
        key === "tools" || key === "disallowedTools"
          ? normalizeClaudeToolList(claude[key])
          : claude[key];
    }
  }

  const agentFile = join(agentsDir, `${slugify(agent.name)}.md`);
  writeFileSync(agentFile, renderMarkdownDocument(frontmatter, prompt));
  return agentFile;
}

// ---------------------------------------------------------------------------
// MCP servers (mirrors runner logic)
// ---------------------------------------------------------------------------

function buildClaudeMcpServers(
  mcps: McpMap | undefined,
  bundleRoot: string,
): unknown[] | undefined {
  if (!mcps || Object.keys(mcps).length === 0) {
    return undefined;
  }

  return Object.entries(mcps).map(([name, config]) => {
    if (Object.keys(config).length === 0) {
      return name;
    }
    const transport =
      typeof config.transport === "string"
        ? config.transport
        : typeof config.type === "string"
          ? config.type
          : undefined;
    const payload: Record<string, unknown> = {};
    if (transport) {
      payload.type = transport;
    }
    for (const [key, value] of Object.entries(config)) {
      if (key === "transport" || key === "type") {
        continue;
      }
      if (key === "http_headers") {
        payload.headers = value;
        continue;
      }
      if ((key === "command" || key === "cwd") && typeof value === "string") {
        payload[key] = rewriteRuntimeTokens(value, { bundleRoot });
        continue;
      }
      payload[key] = value;
    }
    return { [name]: payload };
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalizeClaudeToolList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : toArray(value);
}

function looksLikeClaudeModel(value: string): boolean {
  return value === "sonnet" || value === "opus" || value === "haiku" || value.startsWith("claude-");
}

function toClaudeEffort(value: string): string {
  return value === "xhigh" ? "max" : value;
}

function buildManifest(
  name: string,
  source: string,
  files: string[],
  directories: string[],
): InstallManifest {
  return {
    harness: "claude",
    name,
    source,
    installedAt: new Date().toISOString(),
    files,
    directories,
    configPatches: [],
  };
}

// ---------------------------------------------------------------------------
// Supporting files: copy scripts/modules that hooks or plugins depend on.
//
// Standard plugin directories (skills, commands, agents, .claude-plugin) are
// handled individually above.  Everything else in the source root — hook
// scripts, Python packages, config files, etc. — is copied here so that
// ${CLAUDE_PLUGIN_ROOT} references resolve correctly at runtime.
// ---------------------------------------------------------------------------

/** Directories that are already managed by dedicated install steps. */
const MANAGED_DIRS = new Set([
  "skills",
  "commands",
  "agents",
  ".claude-plugin",
  ".git",
  "node_modules",
]);

/** Files at the source root that should be skipped. */
const MANAGED_ROOT_FILES = new Set([
  "README.md",
  "readme.md",
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
  "agent.spec",
]);

function copySupportingFiles(
  sourceDir: string,
  pluginRoot: string,
): string[] {
  if (!existsSync(sourceDir) || !isDirectory(sourceDir)) {
    return [];
  }

  const copied: string[] = [];

  let entries: string[];
  try {
    entries = readdirSync(sourceDir);
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (MANAGED_DIRS.has(entry)) {
      continue;
    }
    if (MANAGED_ROOT_FILES.has(entry)) {
      continue;
    }

    const srcPath = join(sourceDir, entry);
    const destPath = join(pluginRoot, entry);

    // Skip if we already wrote to this destination (e.g. hooks/hooks.json)
    // cpSync would overwrite it — so for the hooks directory we want to
    // copy siblings (scripts) without clobbering the generated hooks.json.
    if (entry === "hooks") {
      const hookFiles = copySupportingHookFiles(srcPath, destPath);
      copied.push(...hookFiles);
      continue;
    }

    try {
      if (isDirectory(srcPath)) {
        cpSync(srcPath, destPath, { recursive: true });
        copied.push(...collectFiles(destPath));
      } else {
        mkdirSync(pluginRoot, { recursive: true });
        cpSync(srcPath, destPath);
        copied.push(destPath);
      }
    } catch {
      // best-effort: skip files we can't copy
    }
  }

  return copied;
}

/**
 * Copy hook script files (e.g. *.py) from source hooks/ to dest hooks/,
 * without overwriting the generated hooks.json.
 */
function copySupportingHookFiles(
  srcHooksDir: string,
  destHooksDir: string,
): string[] {
  if (!existsSync(srcHooksDir) || !isDirectory(srcHooksDir)) {
    return [];
  }

  const copied: string[] = [];

  try {
    const entries = readdirSync(srcHooksDir);
    for (const entry of entries) {
      if (entry === "hooks.json") {
        continue; // already generated
      }
      const srcPath = join(srcHooksDir, entry);
      const destPath = join(destHooksDir, entry);
      try {
        if (isDirectory(srcPath)) {
          cpSync(srcPath, destPath, { recursive: true });
          copied.push(...collectFiles(destPath));
        } else {
          mkdirSync(destHooksDir, { recursive: true });
          cpSync(srcPath, destPath);
          copied.push(destPath);
        }
      } catch {
        // best-effort
      }
    }
  } catch {
    // skip
  }

  return copied;
}

function collectFiles(dir: string): string[] {
  const results: string[] = [];
  try {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      try {
        if (statSync(full).isDirectory()) {
          results.push(...collectFiles(full));
        } else {
          results.push(full);
        }
      } catch {
        // skip
      }
    }
  } catch {
    // skip
  }
  return results;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
