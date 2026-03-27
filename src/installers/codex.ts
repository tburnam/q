import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import YAML from "yaml";
import { renderMarkdownDocument } from "../frontmatter";
import { removeInstallManifest, writeInstallManifest } from "../registry";
import { buildAgentAvailabilityAppendix } from "../spec";
import {
  extractCodexHooks,
  extractCodexNotifyCommand,
  rewriteRuntimeTokensInJsonish,
} from "../runtime-hooks";
import type {
  JsonishValue,
  McpMap,
  PermissionSpec,
  ResolvedAgent,
  ResolvedBundle,
  ResolvedSkill,
} from "../types";
import { PERMISSION_MODE_TO_APPROVAL_POLICY } from "../field-map";
import { deepMerge, findRepoRoot, isObject, slugify } from "../utils";
import type {
  CodexInstallOptions,
  ConfigPatch,
  InstallManifest,
  InstallResult,
} from "./types";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function installToCodex(
  bundle: ResolvedBundle,
  options: CodexInstallOptions = {},
): InstallResult {
  const codexHome = options.projectDir
    ? join(options.projectDir, ".codex")
    : resolveCodexHome(options.codexHome);
  const name = slugify(options.name ?? bundle.entry.name);
  const summary: string[] = [];
  const files: string[] = [];
  const directories: string[] = [];
  const configPatches: ConfigPatch[] = [];

  const runtimeContext = {
    bundleRoot: bundle.specDir,
    codexHome,
  };

  // 1. Install skills
  const skillPaths = new Map<string, string>();
  for (const skill of bundle.skills) {
    const skillRoot = join(codexHome, "skills", skill.id);
    if (!options.dryRun) {
      installSkill(skill, skillRoot);
    }
    directories.push(skillRoot);
    files.push(join(skillRoot, "SKILL.md"));
    const metadata = buildCodexSkillMetadata(skill);
    if (metadata) {
      files.push(join(skillRoot, "agents", "openai.yaml"));
    }
    skillPaths.set(skill.name, skillRoot);
    summary.push(`Installed skill: ${skill.name} -> ${skillRoot}`);
  }

  // 2. Install subagents
  const subagentInfos: SubagentInfo[] = [];
  if (bundle.subagents.length > 0) {
    const agentsRoot = join(codexHome, "agents");
    if (!options.dryRun) {
      mkdirSync(agentsRoot, { recursive: true });
    }
    directories.push(agentsRoot);

    for (const agent of bundle.subagents) {
      const agentPath = join(agentsRoot, `${agent.name}.toml`);
      const config = buildAgentCodexConfig(agent, bundle, skillPaths, false, codexHome);
      if (!options.dryRun) {
        writeCodexConfig(agentPath, config);
      }
      files.push(agentPath);
      subagentInfos.push({
        name: agent.name,
        path: agentPath,
        description: agent.description,
        nicknameCandidates: normalizeNicknameCandidates(agent.codex.nickname_candidates),
      });
      summary.push(`Installed subagent: ${agent.name} -> ${agentPath}`);
    }
  }

  // 3. Build the entry config and merge into existing config.toml
  const nativeHooks = extractCodexHooks(
    bundle.hooks,
    runtimeContext,
    bundle.entry.codex.hooks as JsonishValue | undefined,
  );
  const entryConfig = buildEntryCodexConfig(
    bundle,
    skillPaths,
    subagentInfos,
    codexHome,
    nativeHooks != null,
  );

  const configPath = join(codexHome, "config.toml");
  if (!options.dryRun) {
    mergeTomlConfig(configPath, entryConfig, name);
  }
  files.push(configPath);
  configPatches.push({
    file: configPath,
    keys: Object.keys(entryConfig),
  });
  summary.push(`Merged config.toml at ${configPath}`);

  // 4. Merge hooks.json if present
  if (nativeHooks) {
    const hooksPath = join(codexHome, "hooks.json");
    if (!options.dryRun) {
      mergeJsonFile(hooksPath, nativeHooks);
    }
    files.push(hooksPath);
    summary.push(`Merged hooks.json at ${hooksPath}`);
  }

  // 5. Write manifest
  const manifest: InstallManifest = {
    harness: "codex",
    name,
    source: bundle.specPath,
    installedAt: new Date().toISOString(),
    files,
    directories,
    configPatches,
  };

  if (!options.dryRun) {
    writeManifest(codexHome, name, manifest);

    // Persist to .qspec/manifests/ for unified tracking
    const qspecRoot = options.projectDir
      ? join(findRepoRoot(options.projectDir) ?? options.projectDir, ".qspec")
      : join(homedir(), ".qspec");
    writeInstallManifest(qspecRoot, name, manifest);
  }
  summary.push(`Saved manifest: ${manifestPath(codexHome, name)}`);

  return { manifest, summary };
}

export function uninstallFromCodex(
  manifestOrPath: InstallManifest | string,
  codexHomeOverride?: string,
): string[] {
  let manifest: InstallManifest;
  if (typeof manifestOrPath === "string") {
    try {
      manifest = JSON.parse(readFileSync(manifestOrPath, "utf8")) as InstallManifest;
    } catch (e) {
      throw new Error(
        `Corrupted install manifest at ${manifestOrPath}.\n` +
        `Delete it manually and remove the plugin directory to clean up.`
      );
    }
  } else {
    manifest = manifestOrPath;
  }

  const summary: string[] = [];

  // Remove individual files (skip config.toml — handled via patch removal)
  for (const file of manifest.files) {
    if (file.endsWith("config.toml")) {
      continue;
    }
    if (existsSync(file)) {
      rmSync(file, { force: true });
      summary.push(`Removed file: ${file}`);
    }
  }

  // Remove directories (in reverse order so children go first)
  for (const dir of [...manifest.directories].reverse()) {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
      summary.push(`Removed directory: ${dir}`);
    }
  }

  // Remove config patches by re-reading and stripping agent marker sections
  for (const patch of manifest.configPatches) {
    if (existsSync(patch.file)) {
      removeAgentSection(patch.file, manifest.name);
      summary.push(`Cleaned config patches from: ${patch.file}`);
    }
  }

  // Remove manifest file — derive codexHome from the manifest path if provided
  // as a string, otherwise use the override or default
  const manifestFilePath = typeof manifestOrPath === "string" ? manifestOrPath : null;
  const codexHome = codexHomeOverride
    ?? (manifestFilePath ? join(manifestFilePath, "..", "..") : resolveCodexHome());
  const mPath = manifestPath(codexHome, manifest.name);
  if (existsSync(mPath)) {
    rmSync(mPath, { force: true });
    summary.push(`Removed manifest: ${mPath}`);
  }

  // Clean up the unified .qspec/manifests/ copy
  const parent = dirname(codexHome);
  const qspecRoot = codexHome === join(homedir(), ".codex")
    ? join(homedir(), ".qspec")
    : join(findRepoRoot(parent) ?? parent, ".qspec");
  removeInstallManifest(qspecRoot, manifest.name);

  return summary;
}

// ---------------------------------------------------------------------------
// Codex home resolution
// ---------------------------------------------------------------------------

function resolveCodexHome(override?: string): string {
  if (override) {
    return override;
  }
  if (process.env.CODEX_HOME) {
    return process.env.CODEX_HOME;
  }
  const home = process.env.HOME;
  if (!home) {
    return join(tmpdir(), ".codex");
  }
  return join(home, ".codex");
}

// ---------------------------------------------------------------------------
// Manifest persistence
// ---------------------------------------------------------------------------

function manifestDir(codexHome: string): string {
  return join(codexHome, ".qspec-manifests");
}

function manifestPath(codexHome: string, name: string): string {
  return join(manifestDir(codexHome), `${name}.json`);
}

function writeManifest(
  codexHome: string,
  name: string,
  manifest: InstallManifest,
): void {
  const dir = manifestDir(codexHome);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    manifestPath(codexHome, name),
    JSON.stringify(manifest, null, 2) + "\n",
  );
}

// ---------------------------------------------------------------------------
// Skill installation
// ---------------------------------------------------------------------------

function installSkill(skill: ResolvedSkill, skillRoot: string): void {
  if (skill.sourceKind === "skill" && skill.sourceDir) {
    cpSync(skill.sourceDir, skillRoot, { recursive: true });
  } else {
    mkdirSync(skillRoot, { recursive: true });
    writeFileSync(
      join(skillRoot, "SKILL.md"),
      renderMarkdownDocument(
        {
          name: skill.name,
          description: skill.description ?? `${skill.name} skill`,
        },
        skill.prompt,
      ),
    );
  }

  const metadata = buildCodexSkillMetadata(skill);
  if (metadata) {
    mkdirSync(join(skillRoot, "agents"), { recursive: true });
    writeFileSync(
      join(skillRoot, "agents", "openai.yaml"),
      YAML.stringify(metadata),
    );
  }
}

function buildCodexSkillMetadata(
  skill: ResolvedSkill,
): Record<string, unknown> | undefined {
  const metadata = isObject(skill.codex.metadata) ? skill.codex.metadata : {};
  const policy = isObject(metadata.policy) ? { ...metadata.policy } : {};
  const interfaceConfig = isObject(metadata.interface)
    ? { ...metadata.interface }
    : {};

  if (skill.sourceKind === "skill" && skill.invocation.implicit === false) {
    policy.allow_implicit_invocation = false;
  }
  if (interfaceConfig.display_name == null) {
    interfaceConfig.display_name = skill.name;
  }
  if (interfaceConfig.short_description == null && skill.description) {
    interfaceConfig.short_description = skill.description.slice(0, 64);
  }
  if (interfaceConfig.default_prompt == null) {
    interfaceConfig.default_prompt = `Use $${skill.name} when this skill is relevant.`;
  }

  const output: Record<string, unknown> = {};
  if (Object.keys(metadata).length > 0) {
    Object.assign(output, metadata);
  }
  if (Object.keys(interfaceConfig).length > 0) {
    output.interface = interfaceConfig;
  }
  if (Object.keys(policy).length > 0) {
    output.policy = policy;
  }

  return Object.keys(output).length > 0 ? output : undefined;
}

// ---------------------------------------------------------------------------
// Config building (mirrors runner logic)
// ---------------------------------------------------------------------------

interface SubagentInfo {
  name: string;
  path: string;
  description: string;
  nicknameCandidates?: string[];
}

function buildEntryCodexConfig(
  bundle: ResolvedBundle,
  skills: Map<string, string>,
  subagents: SubagentInfo[],
  codexHome: string,
  hasNativeHooks: boolean,
): Record<string, unknown> {
  const config = buildAgentCodexConfig(
    bundle.entry,
    bundle,
    skills,
    true,
    codexHome,
  );

  if (subagents.length > 0) {
    config.features = deepMerge(
      isObject(config.features) ? config.features : {},
      { multi_agent: true },
    );
  }
  if (hasNativeHooks) {
    config.features = deepMerge(
      isObject(config.features) ? config.features : {},
      { codex_hooks: true },
    );
  }

  return config;
}

function buildAgentCodexConfig(
  agent: ResolvedAgent,
  bundle: ResolvedBundle,
  skills: Map<string, string>,
  isEntry: boolean,
  codexHome: string,
): Record<string, unknown> {
  const userCodex = sanitizeAgentCodexConfig(agent.codex);

  let config: Record<string, unknown> = {};
  const prompt = `${agent.prompt.trim()}\n\n${buildAgentAvailabilityAppendix(bundle, agent, isEntry)}`;

  if (isEntry) {
    config.instructions = prompt;
  } else {
    config.name = agent.name;
    config.description = agent.description;
    config.developer_instructions = prompt;
  }

  const model = resolveCodexModel(agent);
  if (model) {
    config.model = model;
  }

  const effort = resolveCodexEffort(agent.effort);
  if (effort) {
    config.model_reasoning_effort = effort;
  }

  const skillConfig = buildCodexSkillConfig(bundle, agent, skills);
  if (skillConfig) {
    config.skills = skillConfig;
  }

  const mcps = buildCodexMcpConfig(
    agent.mcps ?? (isEntry ? bundle.mcps : undefined),
  );
  if (mcps) {
    config.mcp_servers = mcps;
  }

  const projectedPermissions = buildProjectedCodexPermissions(
    agent.permissions,
    isEntry && bundle.subagents.length > 0,
    agent,
  );
  config = deepMerge(config, projectedPermissions);

  if (isObject(agent.permissions?.codex)) {
    config = deepMerge(config, agent.permissions?.codex ?? {});
  }

  if (isEntry) {
    const notify = extractCodexNotifyCommand(
      agent.hooks ?? bundle.hooks,
      { bundleRoot: bundle.specDir, codexHome },
    );
    if (notify) {
      config.notify = notify;
    }
  }

  config = deepMerge(config, userCodex);

  return rewriteRuntimeTokensInJsonish(config as JsonishValue, {
    bundleRoot: bundle.specDir,
    codexHome,
  }) as Record<string, unknown>;
}

function sanitizeAgentCodexConfig(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const codex = { ...value };
  delete codex.name;
  delete codex.description;
  delete codex.nickname_candidates;
  delete codex.hooks;
  return codex;
}

function buildCodexSkillConfig(
  bundle: ResolvedBundle,
  agent: ResolvedAgent,
  skills: Map<string, string>,
): Record<string, unknown> | undefined {
  if (bundle.skills.length === 0) {
    return undefined;
  }

  return {
    bundled: { enabled: true },
    config: bundle.skills.map((skill) => ({
      path: join(
        skills.get(skill.name) ?? join("skills", skill.id),
        "SKILL.md",
      ),
      enabled: agent.skills.includes(skill.name),
    })),
  };
}

function buildCodexMcpConfig(
  mcps: McpMap | undefined,
): Record<string, unknown> | undefined {
  if (!mcps || Object.keys(mcps).length === 0) {
    return undefined;
  }

  const output: Record<string, unknown> = {};
  for (const [name, config] of Object.entries(mcps)) {
    const payload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(config)) {
      if (value == null || key === "transport" || key === "type") {
        continue;
      }
      const codexKey = key === "headers" ? "http_headers" : key;
      payload[codexKey] = value;
    }
    output[name] = payload;
  }

  return Object.keys(output).length > 0 ? output : undefined;
}

function buildProjectedCodexPermissions(
  permissions: PermissionSpec | undefined,
  hasSubagents: boolean,
  agent?: ResolvedAgent,
): Record<string, unknown> {
  if (!permissions) {
    return hasSubagents ? { features: { multi_agent: true } } : {};
  }

  const allow = new Set(normalizePermissionToolNames(permissions.allow));
  const deny = new Set(normalizePermissionToolNames(permissions.deny));
  const hasAllowList = allow.size > 0;
  const config: Record<string, unknown> = {};
  const features: Record<string, unknown> = {};
  const tools: Record<string, unknown> = {};

  // Map Claude permissionMode -> Codex approval_policy
  const permissionMode =
    (permissions.claude as Record<string, unknown> | undefined)?.permissionMode ??
    agent?.claude?.permissionMode;
  if (typeof permissionMode === "string") {
    const approvalPolicy = PERMISSION_MODE_TO_APPROVAL_POLICY[permissionMode];
    if (approvalPolicy) {
      config.approval_policy = approvalPolicy;
    }
  }

  if (isCodexToolExplicitlyDisabled("Bash", allow, deny, hasAllowList)) {
    features.shell_tool = false;
  }
  if (isCodexToolExplicitlyDisabled("Agent", allow, deny, hasAllowList)) {
    features.multi_agent = false;
  } else if (hasSubagents) {
    features.multi_agent = true;
  }
  if (isCodexToolExplicitlyDisabled("ViewImage", allow, deny, hasAllowList)) {
    tools.view_image = false;
  }
  if (isCodexToolExplicitlyDisabled("WebSearch", allow, deny, hasAllowList)) {
    config.web_search = "disabled";
  } else if (allow.has("WebSearch")) {
    config.web_search = "live";
  }

  if (Object.keys(features).length > 0) {
    config.features = features;
  }
  if (Object.keys(tools).length > 0) {
    config.tools = tools;
  }

  return config;
}

function normalizePermissionToolNames(values: string[] | undefined): string[] {
  return (values ?? []).map((value) => value.split("(", 1)[0]);
}

function isCodexToolExplicitlyDisabled(
  tool: string,
  allow: Set<string>,
  deny: Set<string>,
  hasAllowList: boolean,
): boolean {
  // If tool is in both allow and deny, allow wins (user explicitly allowed it)
  if (allow.has(tool) && deny.has(tool)) {
    return false;
  }
  if (deny.has(tool)) {
    return true;
  }
  return hasAllowList && !allow.has(tool);
}

function normalizeNicknameCandidates(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const output = value.filter(
    (entry): entry is string => typeof entry === "string",
  );
  return output.length > 0 ? output : undefined;
}

function resolveCodexModel(agent: ResolvedAgent): string | undefined {
  if (agent.model && !looksLikeClaudeModel(agent.model)) {
    return agent.model;
  }
  const explicit = agent.codex.model;
  return typeof explicit === "string" ? explicit : undefined;
}

function looksLikeClaudeModel(value: string): boolean {
  return (
    value === "sonnet" ||
    value === "opus" ||
    value === "haiku" ||
    value.startsWith("claude-")
  );
}

function resolveCodexEffort(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  if (value === "max") {
    return "xhigh";
  }
  return value;
}

// ---------------------------------------------------------------------------
// TOML serialization (shared with runner)
// ---------------------------------------------------------------------------

export function writeCodexConfig(
  path: string,
  config: Record<string, unknown>,
): void {
  const lines = flattenTomlEntries(config)
    .map(([key, value]) => `${key} = ${value}`)
    .join("\n");
  writeFileSync(path, `${lines}\n`);
}

export function flattenTomlEntries(
  value: unknown,
  prefix: string[] = [],
): Array<[string, string]> {
  if (value == null) {
    return [];
  }

  if (isObject(value)) {
    return Object.entries(value).flatMap(([key, child]) =>
      flattenTomlEntries(child, [...prefix, key]),
    );
  }

  if (prefix.length === 0) {
    return [];
  }

  return [[renderTomlPath(prefix), toTomlValue(value)]];
}

function renderTomlPath(path: string[]): string {
  return path.map(renderTomlKey).join(".");
}

function renderTomlKey(value: string): string {
  return /^[A-Za-z0-9_-]+$/.test(value) ? value : JSON.stringify(value);
}

function toTomlValue(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => toTomlValue(entry)).join(", ")}]`;
  }
  if (isObject(value)) {
    return `{ ${Object.entries(value)
      .map(([key, child]) => `${renderTomlKey(key)} = ${toTomlValue(child)}`)
      .join(", ")} }`;
  }
  return JSON.stringify(String(value));
}

// ---------------------------------------------------------------------------
// TOML merge: read existing config.toml, deep merge new entries, write back.
// Agent sections are delimited with marker comments for clean uninstall.
// ---------------------------------------------------------------------------

const AGENT_SECTION_START = (name: string) =>
  `# --- q-install: ${name} (start) ---`;
const AGENT_SECTION_END = (name: string) =>
  `# --- q-install: ${name} (end) ---`;

function mergeTomlConfig(
  configPath: string,
  newConfig: Record<string, unknown>,
  agentName: string,
): void {
  // First, strip any prior section for the same agent name
  if (existsSync(configPath)) {
    removeAgentSection(configPath, agentName);
  }

  // Serialize the new config as a delimited section
  const entries = flattenTomlEntries(newConfig)
    .map(([key, value]) => `${key} = ${value}`)
    .join("\n");

  const section = [
    "",
    AGENT_SECTION_START(agentName),
    entries,
    AGENT_SECTION_END(agentName),
    "",
  ].join("\n");

  if (existsSync(configPath)) {
    const existing = readFileSync(configPath, "utf8");
    writeFileSync(configPath, existing.trimEnd() + "\n" + section);
  } else {
    mkdirSync(join(configPath, ".."), { recursive: true });
    writeFileSync(configPath, section.trimStart());
  }
}

function removeAgentSection(configPath: string, agentName: string): void {
  if (!existsSync(configPath)) {
    return;
  }

  const contents = readFileSync(configPath, "utf8");
  const startMarker = AGENT_SECTION_START(agentName);
  const endMarker = AGENT_SECTION_END(agentName);

  const startIdx = contents.indexOf(startMarker);
  if (startIdx === -1) {
    return;
  }

  const endIdx = contents.indexOf(endMarker, startIdx);
  if (endIdx === -1) {
    console.warn(`q: warning: missing end marker for "${agentName}" in config.toml, removing from start marker to end`);
    const before = contents.slice(0, startIdx);
    const cleaned = before.trimEnd();
    writeFileSync(configPath, cleaned ? cleaned + "\n" : "");
    return;
  }

  const before = contents.slice(0, startIdx);
  const after = contents.slice(endIdx + endMarker.length);

  // Clean up extra blank lines at the seam
  const cleaned = (before.trimEnd() + "\n" + after.trimStart()).trim();
  writeFileSync(configPath, cleaned ? cleaned + "\n" : "");
}

// ---------------------------------------------------------------------------
// JSON merge for hooks.json
// ---------------------------------------------------------------------------

function mergeJsonFile(path: string, newPayload: JsonishValue): void {
  let existing: JsonishValue = null;
  if (existsSync(path)) {
    existing = JSON.parse(readFileSync(path, "utf8")) as JsonishValue;
  }

  const merged = isObject(existing) && isObject(newPayload)
    ? deepMerge(existing, newPayload)
    : newPayload;

  writeFileSync(path, JSON.stringify(merged, null, 2) + "\n");
}
