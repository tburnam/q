import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { renderMarkdownDocument } from "../frontmatter";
import {
  EFFORT_CLAUDE_TO_CODEX,
  PERMISSION_MODE_TO_APPROVAL_POLICY,
  startupTimeoutMsToSec,
} from "../field-map";
import { buildAgentAvailabilityAppendix } from "../spec";
import {
  extractCodexHooks,
  extractCodexNotifyCommand,
  extractLifecycleHooks,
  rewriteRuntimeTokensInJsonish,
  runLifecycleHooks,
} from "../runtime-hooks";
import type {
  JsonishValue,
  McpMap,
  PermissionSpec,
  ResolvedAgent,
  ResolvedBundle,
} from "../types";
import { deepMerge, isObject } from "../utils";

export interface CodexRunOptions {
  prompt?: string;
  cwd: string;
  passthrough?: string[];
}

interface MaterializedCodexSubagent {
  name: string;
  path: string;
  description: string;
  nicknameCandidates?: string[];
}

export async function runCodex(
  bundle: ResolvedBundle,
  options: CodexRunOptions,
): Promise<number> {
  const tempRoot = mkdtempSync(join(tmpdir(), "agent-codex-home-"));
  const runtimeContext = {
    bundleRoot: bundle.specDir,
    codexHome: tempRoot,
  };

  try {
    seedCodexHome(tempRoot);

    const beforeHooks = extractLifecycleHooks(bundle.hooks, "before_run", runtimeContext);
    const afterHooks = extractLifecycleHooks(bundle.hooks, "after_run", runtimeContext);
    const preExit = runLifecycleHooks(beforeHooks, {
      ...runtimeContext,
      cwd: options.cwd,
      harness: "codex",
      agentName: bundle.entry.name,
    });
    if (preExit !== 0) {
      return preExit;
    }

    const skills = materializeCodexSkills(bundle, tempRoot);
    const subagents = materializeCodexSubagents(bundle, tempRoot, skills);
    const nativeHooks = extractCodexHooks(
      bundle.hooks,
      runtimeContext,
      bundle.entry.codex.hooks as JsonishValue | undefined,
    );
    const config = buildEntryCodexConfig(
      bundle,
      skills,
      subagents,
      tempRoot,
      nativeHooks != null,
    );
    writeCodexConfig(join(tempRoot, "config.toml"), config);
    if (nativeHooks) {
      writeJsonFile(join(tempRoot, "hooks.json"), nativeHooks);
    }

    const cmd = ["codex"];
    if (options.prompt) {
      cmd.push("exec", options.prompt, "--skip-git-repo-check");
    }
    cmd.push("-C", options.cwd);

    if (options.passthrough?.length) {
      cmd.push(...options.passthrough);
    }

    const env = {
      ...process.env,
      CODEX_HOME: tempRoot,
      Q_CODEX_HOME: tempRoot,
      AGENT_BUNDLE_ROOT: bundle.specDir,
      Q_BUNDLE_ROOT: bundle.specDir,
    };

    let exitCode: number;
    if (!options.prompt) {
      const proc = Bun.spawn({
        cmd,
        cwd: options.cwd,
        env,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      exitCode = await proc.exited;
    } else {
      const proc = Bun.spawnSync({
        cmd,
        cwd: options.cwd,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });

      if (proc.stdout.length > 0) {
        process.stdout.write(proc.stdout);
      }
      if (proc.stderr.length > 0) {
        process.stderr.write(proc.stderr);
      }

      exitCode = proc.exitCode;
    }

    const postExit = runLifecycleHooks(afterHooks, {
      ...runtimeContext,
      cwd: options.cwd,
      harness: "codex",
      agentName: bundle.entry.name,
      exitCode,
    });

    return exitCode === 0 && postExit !== 0 ? postExit : exitCode;
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function seedCodexHome(tempRoot: string): void {
  mkdirSync(tempRoot, { recursive: true });

  const sourceHome = resolveSourceCodexHome();
  const filesToCopy = ["auth.json", ".credentials.json"];
  for (const name of filesToCopy) {
    const source = join(sourceHome, name);
    if (!existsSync(source)) {
      continue;
    }
    cpSync(source, join(tempRoot, name));
  }

  const appsCache = join(sourceHome, "cache", "codex_apps_tools");
  if (existsSync(appsCache)) {
    mkdirSync(join(tempRoot, "cache"), { recursive: true });
    cpSync(appsCache, join(tempRoot, "cache", "codex_apps_tools"), {
      recursive: true,
    });
  }
}

function resolveSourceCodexHome(): string {
  if (process.env.CODEX_HOME) {
    return process.env.CODEX_HOME;
  }
  const home = process.env.HOME;
  if (!home) {
    return join(tmpdir(), ".codex");
  }
  return join(home, ".codex");
}

function materializeCodexSkills(
  bundle: ResolvedBundle,
  tempRoot: string,
): Map<string, string> {
  const results = new Map<string, string>();

  for (const skill of bundle.skills) {
    const skillRoot = join(tempRoot, "skills", skill.id);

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

    const openaiYaml = buildCodexSkillMetadata(skill);
    if (openaiYaml) {
      mkdirSync(join(skillRoot, "agents"), { recursive: true });
      writeFileSync(
        join(skillRoot, "agents", "openai.yaml"),
        YAML.stringify(openaiYaml),
      );
    }

    results.set(skill.name, skillRoot);
  }

  return results;
}

function buildCodexSkillMetadata(
  skill: ResolvedBundle["skills"][number],
): Record<string, unknown> | undefined {
  const metadata = isObject(skill.codex.metadata) ? skill.codex.metadata : {};
  const policy = isObject(metadata.policy) ? { ...metadata.policy } : {};
  const interfaceConfig = isObject(metadata.interface) ? { ...metadata.interface } : {};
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

function materializeCodexSubagents(
  bundle: ResolvedBundle,
  tempRoot: string,
  skills: Map<string, string>,
): MaterializedCodexSubagent[] {
  const results: MaterializedCodexSubagent[] = [];
  const agentsRoot = join(tempRoot, "agents");
  mkdirSync(agentsRoot, { recursive: true });

  for (const agent of bundle.subagents) {
    const agentPath = join(agentsRoot, `${agent.name}.toml`);
    const config = buildAgentCodexConfig(agent, bundle, skills, false, tempRoot);
    writeCodexConfig(agentPath, config);

    results.push({
      name: agent.name,
      path: agentPath,
      description: agent.description,
      nicknameCandidates: normalizeNicknameCandidates(agent.codex.nickname_candidates),
    });
  }

  return results;
}

function buildEntryCodexConfig(
  bundle: ResolvedBundle,
  skills: Map<string, string>,
  subagents: MaterializedCodexSubagent[],
  codexHome: string,
  hasNativeHooks: boolean,
): Record<string, unknown> {
  const config = buildAgentCodexConfig(bundle.entry, bundle, skills, true, codexHome);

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
  const hookSource = isEntry ? agent.hooks ?? bundle.hooks : undefined;
  const userCodex = sanitizeAgentCodexConfig(agent.codex);

  let config: Record<string, unknown> = {
  };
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

  const mcps = buildCodexMcpConfig(agent.mcps ?? (isEntry ? bundle.mcps : undefined));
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
    const notify = extractCodexNotifyCommand(hookSource, {
      bundleRoot: bundle.specDir,
      codexHome,
    });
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
    bundled: {
      enabled: true,
    },
    config: bundle.skills.map((skill) => ({
      path: join(skills.get(skill.name) ?? join("skills", skill.id), "SKILL.md"),
      enabled: agent.skills.includes(skill.name),
    })),
  };
}

function buildCodexMcpConfig(mcps: McpMap | undefined): Record<string, unknown> | undefined {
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
      if (key === "headers") {
        payload.http_headers = value;
        continue;
      }
      if (key === "startup_timeout_ms" && typeof value === "number") {
        payload.startup_timeout_sec = startupTimeoutMsToSec(value);
        continue;
      }
      payload[key] = value;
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
  const output = value.filter((entry): entry is string => typeof entry === "string");
  return output.length > 0 ? output : undefined;
}

function writeCodexConfig(path: string, config: Record<string, unknown>): void {
  const lines = flattenTomlEntries(config)
    .map(([key, value]) => `${key} = ${value}`)
    .join("\n");
  writeFileSync(path, `${lines}\n`);
}

function writeJsonFile(path: string, payload: JsonishValue): void {
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`);
}

function flattenTomlEntries(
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

function resolveCodexModel(agent: ResolvedAgent): string | undefined {
  if (agent.model && !looksLikeClaudeModel(agent.model)) {
    return agent.model;
  }
  const explicit = agent.codex.model;
  return typeof explicit === "string" ? explicit : undefined;
}

function looksLikeClaudeModel(value: string): boolean {
  return value === "sonnet" || value === "opus" || value === "haiku" || value.startsWith("claude-");
}

function resolveCodexEffort(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  return EFFORT_CLAUDE_TO_CODEX[value] ?? value;
}
