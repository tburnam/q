import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import YAML from "yaml";
import { parseMarkdownDocument } from "./frontmatter";
import type {
  AgentSpec,
  JsonishRef,
  JsonishValue,
  McpMap,
  PermissionSpec,
  ResolvedAgent,
  ResolvedBundle,
  ResolvedSkill,
  SkillInvocationSpec,
  SkillSpec,
  SubagentSpec,
} from "./types";
import {
  assertObject,
  assertString,
  deepMerge,
  isObject,
  resolveMaybeRelative,
  slugify,
  toArray,
} from "./utils";

export function loadAgentSpec(specPath: string): AgentSpec {
  const contents = readFileSync(specPath, "utf8");
  const parsed = YAML.parse(contents);
  const spec = assertObject(parsed, "agent.spec") as unknown as AgentSpec;

  if (typeof spec.version !== "number") {
    throw new Error(`Missing numeric version in ${specPath}`);
  }
  assertString(spec.name, "agent name");

  return spec;
}

export function resolveBundle(specPath: string): ResolvedBundle {
  const spec = loadAgentSpec(specPath);
  const specDir = dirname(specPath);

  const permissions = loadPermissionRef(spec.permissions, specDir);
  const hooks = loadJsonishRef(spec.hooks, specDir);
  const mcps = loadMcpRef(spec.mcps, specDir);

  const skills = (spec.skills ?? []).map((entry, index) =>
    resolveSkillEntry(entry, specDir, spec.name, index),
  );

  const skillNames = skills.map((skill) => skill.name);

  const subagents = (spec.subagents ?? []).map((entry, index) =>
    resolveSubagentEntry(entry, specDir, skillNames, index),
  );

  const entry = resolveEntryAgent(spec, specDir, skillNames, permissions, hooks, mcps);

  return {
    specPath,
    specDir,
    spec,
    entry,
    skills,
    subagents,
    hooks,
    permissions,
    mcps,
    scripts: spec.scripts ?? [],
  };
}

function resolveEntryAgent(
  spec: AgentSpec,
  specDir: string,
  skillNames: string[],
  permissions?: PermissionSpec,
  hooks?: JsonishValue,
  mcps?: McpMap,
): ResolvedAgent {
  const prompt = loadPrompt(spec.system_prompt, spec.system_prompt_file, specDir);
  if (!prompt) {
    throw new Error(`Missing system_prompt or system_prompt_file in ${join(specDir, "agent.spec")}`);
  }

  return {
    name: spec.name,
    description: spec.description ?? `${spec.name} agent bundle`,
    prompt,
    model: spec.model,
    effort: spec.effort,
    skills: skillNames,
    permissions,
    hooks,
    mcps,
    claude: isObject(spec.claude) ? spec.claude : {},
    codex: isObject(spec.codex) ? spec.codex : {},
  };
}

function resolveSkillEntry(
  entry: string | SkillSpec,
  specDir: string,
  bundleName: string,
  index: number,
): ResolvedSkill {
  const normalized: SkillSpec =
    typeof entry === "string" ? { source: entry } : entry;

  const source = normalized.source ?? normalized.path;
  if (source) {
    const sourcePath = resolveMaybeRelative(specDir, source);
    if (!existsSync(sourcePath)) {
      throw new Error(`Skill source does not exist: ${sourcePath}`);
    }

    if (
      normalized.format === "claude-command" ||
      extname(sourcePath).toLowerCase() === ".md"
    ) {
      return resolveClaudeCommandSkill(normalized, sourcePath, index);
    }

    return resolveSkillDirectory(normalized, sourcePath, index);
  }

  const prompt = loadPrompt(
    normalized.system_prompt,
    normalized.system_prompt_file,
    specDir,
  );
  if (!prompt) {
    throw new Error(`Skill ${normalized.name ?? index + 1} needs source or system_prompt`);
  }

  const name = normalized.name ?? `${bundleName}-skill-${index + 1}`;

  return {
    id: slugify(name),
    name,
    description: normalized.description,
    prompt,
    invocation: normalized.invocation ?? {},
    sourceKind: "inline",
    claude: isObject(normalized.claude) ? normalized.claude : {},
    codex: isObject(normalized.codex) ? normalized.codex : {},
  };
}

function resolveSkillDirectory(
  spec: SkillSpec,
  sourcePath: string,
  index: number,
): ResolvedSkill {
  const skillDir = extname(sourcePath) ? dirname(sourcePath) : sourcePath;
  const skillFile = extname(sourcePath) ? sourcePath : join(sourcePath, "SKILL.md");

  if (!existsSync(skillFile)) {
    throw new Error(`Skill directory is missing SKILL.md: ${skillDir}`);
  }

  const doc = parseMarkdownDocument(readFileSync(skillFile, "utf8"));
  const frontmatter = doc.frontmatter;
  const name =
    spec.name ??
    (typeof frontmatter.name === "string" ? frontmatter.name : basename(skillDir));

  return {
    id: slugify(name),
    name,
    description:
      spec.description ??
      (typeof frontmatter.description === "string"
        ? frontmatter.description
        : undefined),
    prompt: doc.body,
    invocation: {
      implicit:
        spec.invocation?.implicit ??
        (frontmatter["disable-model-invocation"] === true ? false : undefined),
      user_invocable:
        spec.invocation?.user_invocable ??
        (typeof frontmatter["user-invocable"] === "boolean"
          ? (frontmatter["user-invocable"] as boolean)
          : undefined),
    },
    sourceKind: "skill",
    sourcePath: skillFile,
    sourceDir: skillDir,
    claude: deepMerge(
      extractKnownSkillClaudeFields(frontmatter),
      spec.claude ?? {},
    ),
    codex: isObject(spec.codex) ? spec.codex : {},
  };
}

function resolveClaudeCommandSkill(
  spec: SkillSpec,
  sourcePath: string,
  index: number,
): ResolvedSkill {
  const doc = parseMarkdownDocument(readFileSync(sourcePath, "utf8"));
  const frontmatter = doc.frontmatter;
  const baseName = basename(sourcePath, extname(sourcePath));
  const name = spec.name ?? baseName;

  return {
    id: slugify(name),
    name,
    description:
      spec.description ??
      (typeof frontmatter.description === "string"
        ? frontmatter.description
        : undefined),
    prompt: doc.body,
    invocation: {
      implicit: spec.invocation?.implicit ?? false,
      user_invocable: spec.invocation?.user_invocable ?? true,
    },
    sourceKind: "claude-command",
    sourcePath,
    sourceDir: dirname(sourcePath),
    claude: deepMerge(
      {
        "allowed-tools": frontmatter["allowed-tools"],
        model: frontmatter.model,
      },
      spec.claude ?? {},
    ),
    codex: isObject(spec.codex) ? spec.codex : {},
  };
}

function resolveSubagentEntry(
  entry: string | SubagentSpec,
  specDir: string,
  bundleSkills: string[],
  index: number,
): ResolvedAgent {
  const normalized: SubagentSpec =
    typeof entry === "string" ? { source: entry } : entry;

  const source = normalized.source ?? normalized.path;
  if (source) {
    const sourcePath = resolveMaybeRelative(specDir, source);
    if (!existsSync(sourcePath)) {
      throw new Error(`Subagent source does not exist: ${sourcePath}`);
    }

    if (
      normalized.format === "codex-agent" ||
      extname(sourcePath).toLowerCase() === ".toml"
    ) {
      return resolveCodexAgentSource(normalized, sourcePath, bundleSkills);
    }

    return resolveClaudeAgentSource(normalized, sourcePath, bundleSkills);
  }

  const name = normalized.name ?? `subagent-${index + 1}`;
  const prompt = loadPrompt(
    normalized.system_prompt,
    normalized.system_prompt_file,
    specDir,
  );
  if (!prompt) {
    throw new Error(`Subagent ${name} needs source or system_prompt`);
  }

  return {
    name,
    description: normalized.description ?? name,
    prompt,
    model: normalized.model,
    effort: normalized.effort,
    skills: resolveSelectedSkills(normalized.skills, bundleSkills, name),
    permissions: loadPermissionRef(normalized.permissions, specDir),
    hooks: loadJsonishRef(normalized.hooks, specDir),
    mcps: loadMcpRef(normalized.mcps, specDir),
    claude: isObject(normalized.claude) ? normalized.claude : {},
    codex: isObject(normalized.codex) ? normalized.codex : {},
  };
}

function resolveClaudeAgentSource(
  spec: SubagentSpec,
  sourcePath: string,
  bundleSkills: string[],
): ResolvedAgent {
  const doc = parseMarkdownDocument(readFileSync(sourcePath, "utf8"));
  const frontmatter = doc.frontmatter;
  const name =
    spec.name ??
    (typeof frontmatter.name === "string"
      ? frontmatter.name
      : basename(sourcePath, extname(sourcePath)));

  const claudeFrontmatter = extractKnownClaudeAgentFields(frontmatter);
  const mergedClaude = deepMerge(
    claudeFrontmatter,
    isObject(spec.claude) ? spec.claude : {},
  );

  const codexOverrides = isObject(spec.codex) ? spec.codex : {};
  const model =
    spec.model ??
    (typeof mergedClaude.model === "string" && mergedClaude.model.startsWith("gpt-")
      ? mergedClaude.model
      : undefined);
  const effort =
    spec.effort ??
    (typeof mergedClaude.effort === "string" ? mergedClaude.effort : undefined);

  return {
    name,
    description:
      spec.description ??
      (typeof frontmatter.description === "string"
        ? frontmatter.description
        : name),
    prompt:
      loadPrompt(spec.system_prompt, spec.system_prompt_file, dirname(sourcePath)) ??
      doc.body,
    model,
    effort,
    skills: resolveSelectedSkills(
      spec.skills ??
        (frontmatter.skills != null
          ? toArray(frontmatter.skills).filter((skill) => bundleSkills.includes(skill))
          : undefined),
      bundleSkills,
      name,
    ),
    permissions: loadPermissionRef(spec.permissions, dirname(sourcePath)),
    hooks: loadJsonishRef(spec.hooks, dirname(sourcePath)),
    mcps:
      loadMcpRef(spec.mcps, dirname(sourcePath)) ??
      normalizeClaudeMcpServers(frontmatter.mcpServers),
    claude: mergedClaude,
    codex: codexOverrides,
  };
}

function resolveCodexAgentSource(
  spec: SubagentSpec,
  sourcePath: string,
  bundleSkills: string[],
): ResolvedAgent {
  const parsed = Bun.TOML.parse(readFileSync(sourcePath, "utf8"));
  const frontmatter = assertObject(parsed, "codex subagent");
  const name =
    spec.name ??
    (typeof frontmatter.name === "string"
      ? frontmatter.name
      : basename(sourcePath, extname(sourcePath)));

  const codexSource = { ...frontmatter };
  delete codexSource.name;
  delete codexSource.description;
  delete codexSource.developer_instructions;
  delete codexSource.instructions;

  const codex = deepMerge(codexSource, isObject(spec.codex) ? spec.codex : {});
  const prompt =
    loadPrompt(spec.system_prompt, spec.system_prompt_file, dirname(sourcePath)) ??
    (typeof frontmatter.instructions === "string"
      ? frontmatter.instructions
      : undefined) ??
    (typeof frontmatter.developer_instructions === "string"
      ? frontmatter.developer_instructions
      : "");

  return {
    name,
    description:
      spec.description ??
      (typeof frontmatter.description === "string"
        ? frontmatter.description
        : name),
    prompt,
    model:
      spec.model ??
      (typeof frontmatter.model === "string" ? frontmatter.model : undefined),
    effort:
      spec.effort ??
      (typeof frontmatter.model_reasoning_effort === "string"
        ? frontmatter.model_reasoning_effort
        : undefined),
    skills: resolveSelectedSkills(spec.skills ?? bundleSkills, bundleSkills, name),
    permissions: loadPermissionRef(spec.permissions, dirname(sourcePath)),
    hooks: loadJsonishRef(spec.hooks, dirname(sourcePath)),
    mcps: loadMcpRef(spec.mcps, dirname(sourcePath)),
    claude: isObject(spec.claude) ? spec.claude : {},
    codex,
  };
}

function resolveSelectedSkills(
  selected: string[] | undefined,
  bundleSkills: string[],
  agentName: string,
): string[] {
  if (!selected) {
    return bundleSkills;
  }

  const unknown = selected.filter((skill) => !bundleSkills.includes(skill));
  if (unknown.length > 0) {
    throw new Error(
      `Subagent ${agentName} references unknown skill(s): ${unknown.join(", ")}`,
    );
  }

  return selected;
}

function extractKnownClaudeAgentFields(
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

function extractKnownSkillClaudeFields(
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

function loadPrompt(
  inlinePrompt: string | undefined,
  promptFile: string | undefined,
  baseDir: string,
): string | undefined {
  if (inlinePrompt?.trim()) {
    return inlinePrompt.trim();
  }
  if (promptFile) {
    const path = resolveMaybeRelative(baseDir, promptFile);
    return readFileSync(path, "utf8").trim();
  }
  return undefined;
}

function loadJsonishRef(
  ref: JsonishRef | undefined,
  baseDir: string,
): JsonishValue | undefined {
  if (ref == null) {
    return undefined;
  }
  if (typeof ref !== "string") {
    return ref;
  }

  const path = resolveMaybeRelative(baseDir, ref);
  const contents = readFileSync(path, "utf8");
  return JSON.parse(contents) as JsonishValue;
}

function loadPermissionRef(
  ref: JsonishRef | undefined,
  baseDir: string,
): PermissionSpec | undefined {
  const resolved = loadJsonishRef(ref, baseDir);
  if (resolved == null) {
    return undefined;
  }
  return assertObject(resolved, "permissions") as PermissionSpec;
}

function loadMcpRef(ref: JsonishRef | undefined, baseDir: string): McpMap | undefined {
  const resolved = loadJsonishRef(ref, baseDir);
  if (resolved == null) {
    return undefined;
  }
  return normalizeMcpMap(resolved);
}

export function normalizeMcpMap(value: unknown): McpMap {
  const object = assertObject(value, "mcps");
  if (isObject(object.mcpServers)) {
    return normalizeMcpMap(object.mcpServers);
  }
  if (isObject(object.mcp_servers)) {
    return normalizeMcpMap(object.mcp_servers);
  }

  const map: McpMap = {};
  for (const [name, config] of Object.entries(object)) {
    map[name] = assertObject(config, `MCP server ${name}`) as McpMap[string];
  }
  return map;
}

function normalizeClaudeMcpServers(value: unknown): McpMap | undefined {
  if (value == null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }

  const map: McpMap = {};

  for (const entry of value) {
    if (typeof entry === "string") {
      map[entry] = {};
      continue;
    }
    if (!isObject(entry)) {
      continue;
    }
    for (const [name, config] of Object.entries(entry)) {
      if (isObject(config)) {
        map[name] = config as McpMap[string];
      }
    }
  }

  return Object.keys(map).length > 0 ? map : undefined;
}

export function buildAvailabilityAppendix(bundle: ResolvedBundle): string {
  return buildAgentAvailabilityAppendix(bundle, bundle.entry, true);
}

export function buildAgentAvailabilityAppendix(
  bundle: ResolvedBundle,
  agent: ResolvedAgent,
  isEntry: boolean,
): string {
  const skillLine =
    agent.skills.length === 0
      ? "None"
      : agent.skills.join(", ");
  const subagentLine =
    !isEntry || bundle.subagents.length === 0
      ? "None"
      : bundle.subagents.map((subagent) => subagent.name).join(", ");

  return [
    "Runtime bundle metadata:",
    `- Entry agent: ${bundle.entry.name}`,
    `- Active agent: ${agent.name}`,
    `- Skills available: ${skillLine}`,
    `- Subagents available: ${subagentLine}`,
  ].join("\n");
}
