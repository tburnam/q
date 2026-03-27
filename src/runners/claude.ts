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
  EFFORT_CODEX_TO_CLAUDE,
  startupTimeoutSecToMs,
} from "../field-map";
import type { JsonishValue, McpMap, PermissionSpec, ResolvedBundle } from "../types";
import { buildAgentAvailabilityAppendix } from "../spec";
import {
  extractClaudeHooks,
  extractLifecycleHooks,
  rewriteRuntimeTokens,
  runLifecycleHooks,
} from "../runtime-hooks";
import { deepMerge, isObject, toArray } from "../utils";

export interface ClaudeRunOptions {
  prompt?: string;
  cwd: string;
  passthrough?: string[];
}

export async function runClaude(
  bundle: ResolvedBundle,
  options: ClaudeRunOptions,
): Promise<number> {
  const tempRoot = mkdtempSync(join(tmpdir(), "agent-claude-"));
  try {
    const pluginRoot = projectClaudePlugin(bundle, tempRoot);
    const settingsPath = writeClaudeSettings(bundle, tempRoot);
    const agentsJson = JSON.stringify(buildClaudeAgents(bundle, pluginRoot));
    const permissions = bundle.entry.permissions;
    const runtimeContext = {
      bundleRoot: bundle.specDir,
      claudePluginRoot: pluginRoot ?? bundle.specDir,
    };
    const beforeHooks = extractLifecycleHooks(bundle.hooks, "before_run", runtimeContext);
    const afterHooks = extractLifecycleHooks(bundle.hooks, "after_run", runtimeContext);

    const preExit = runLifecycleHooks(beforeHooks, {
      ...runtimeContext,
      cwd: options.cwd,
      harness: "claude",
      agentName: bundle.entry.name,
    });
    if (preExit !== 0) {
      return preExit;
    }

    const args = ["--agents", agentsJson, "--agent", bundle.entry.name];

    if (pluginRoot) {
      args.push("--plugin-dir", pluginRoot);
    }

    if (settingsPath) {
      args.push("--settings", settingsPath);
    }

    if (permissions?.allow?.length) {
      args.push("--allowedTools", permissions.allow.join(","));
    }

    if (permissions?.deny?.length) {
      args.push("--disallowedTools", permissions.deny.join(","));
    }

    if (options.prompt) {
      args.push("-p", options.prompt);
    }

    if (options.passthrough?.length) {
      args.push(...options.passthrough);
    }

    let exitCode: number;
    if (!options.prompt) {
      const proc = Bun.spawn({
        cmd: ["claude", ...args],
        cwd: options.cwd,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      exitCode = await proc.exited;
    } else {
      const proc = Bun.spawnSync({
        cmd: ["claude", ...args],
        cwd: options.cwd,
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
      harness: "claude",
      agentName: bundle.entry.name,
      exitCode,
    });

    return exitCode === 0 && postExit !== 0 ? postExit : exitCode;
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function projectClaudePlugin(bundle: ResolvedBundle, tempRoot: string): string | undefined {
  if (bundle.skills.length === 0) {
    return undefined;
  }

  const pluginRoot = join(tempRoot, slug(bundle.entry.name));
  cpSync(bundle.specDir, pluginRoot, { recursive: true });

  mkdirSync(join(pluginRoot, ".claude-plugin"), { recursive: true });
  if (!existsSync(join(pluginRoot, ".claude-plugin", "plugin.json"))) {
    writeFileSync(
      join(pluginRoot, ".claude-plugin", "plugin.json"),
      JSON.stringify(
        {
          name: slug(bundle.entry.name),
          version: "1.0.0",
          description: bundle.entry.description,
        },
        null,
        2,
      ) + "\n",
    );
  }

  for (const skill of bundle.skills) {
    const skillRoot = join(pluginRoot, "skills", skill.name);
    if (skill.sourceKind === "skill" && skill.sourceDir) {
      cpSync(skill.sourceDir, skillRoot, { recursive: true });
      continue;
    }

    mkdirSync(skillRoot, { recursive: true });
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

    writeFileSync(
      join(skillRoot, "SKILL.md"),
      renderMarkdownDocument(frontmatter, skill.prompt),
    );
  }

  return pluginRoot;
}

function writeClaudeSettings(bundle: ResolvedBundle, tempRoot: string): string | undefined {
  const rawSettings = bundle.entry.claude.settings;
  if (!isObject(rawSettings)) {
    return undefined;
  }

  const settingsPath = join(tempRoot, "settings.json");
  writeFileSync(settingsPath, JSON.stringify(rawSettings, null, 2) + "\n");
  return settingsPath;
}

function buildClaudeAgents(
  bundle: ResolvedBundle,
  pluginRoot: string | undefined,
): Record<string, unknown> {
  const agents: Record<string, unknown> = {};
  agents[bundle.entry.name] = buildClaudeAgent(bundle.entry, bundle, true, pluginRoot);

  for (const subagent of bundle.subagents) {
    agents[subagent.name] = buildClaudeAgent(subagent, bundle, false, pluginRoot);
  }

  return agents;
}

function buildClaudeAgent(
  agent: ResolvedBundle["entry"],
  bundle: ResolvedBundle,
  isEntry: boolean,
  pluginRoot: string | undefined,
): Record<string, unknown> {
  const prompt = `${agent.prompt.trim()}\n\n${buildAgentAvailabilityAppendix(bundle, agent, isEntry)}`;
  const claude = { ...agent.claude };
  const payload: Record<string, unknown> = {
    description: agent.description,
    prompt,
  };

  const skills = agent.skills.length > 0 ? agent.skills : isEntry ? bundle.skills.map((skill) => skill.name) : [];
  if (skills.length > 0) {
    payload.skills = skills;
  }

  if (agent.model && looksLikeClaudeModel(agent.model)) {
    payload.model = agent.model;
  } else if (typeof claude.model === "string") {
    payload.model = claude.model;
  }

  if (agent.effort) {
    payload.effort = toClaudeEffort(agent.effort);
  } else if (typeof claude.effort === "string") {
    payload.effort = claude.effort;
  }

  const permissionMode =
    (agent.permissions?.claude as Record<string, unknown> | undefined)?.permissionMode ??
    claude.permissionMode;
  if (typeof permissionMode === "string") {
    payload.permissionMode = permissionMode;
  }

  const mcpServers = buildClaudeMcpServers(
    agent.mcps ?? (isEntry ? bundle.mcps : undefined),
    bundle.specDir,
  );
  if (mcpServers) {
    payload.mcpServers = mcpServers;
  } else if (claude.mcpServers != null) {
    payload.mcpServers = claude.mcpServers;
  }

  const hooks = extractClaudeHooks(
    agent.hooks ?? (isEntry ? bundle.hooks : undefined),
    {
      bundleRoot: bundle.specDir,
      claudePluginRoot: pluginRoot ?? bundle.specDir,
    },
    claude.hooks as JsonishValue | undefined,
  );
  if (hooks) {
    payload.hooks = hooks;
  }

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
      payload[key] = key === "tools" || key === "disallowedTools"
        ? normalizeClaudeToolList(claude[key])
        : claude[key];
    }
  }

  return payload;
}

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
    const transport = typeof config.transport === "string"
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
      if (key === "startup_timeout_sec" && typeof value === "number") {
        payload.startup_timeout_ms = startupTimeoutSecToMs(value);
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

function normalizeClaudeToolList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : toArray(value);
}

function looksLikeClaudeModel(value: string): boolean {
  return value === "sonnet" || value === "opus" || value === "haiku" || value.startsWith("claude-");
}

function toClaudeEffort(value: string): string {
  return EFFORT_CODEX_TO_CLAUDE[value] ?? value;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
}
