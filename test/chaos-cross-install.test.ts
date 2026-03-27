import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { parseMarkdownDocument, renderMarkdownDocument } from "../src/frontmatter";
import { installToClaude, uninstallFromClaude } from "../src/installers/claude";
import {
  installToCodex,
  uninstallFromCodex,
  flattenTomlEntries,
} from "../src/installers/codex";
import {
  detectSourceKind,
  rawSourceToBundle,
  resolveRawSource,
} from "../src/raw-source";
import {
  EFFORT_CLAUDE_TO_CODEX,
  EFFORT_CODEX_TO_CLAUDE,
  PERMISSION_MODE_TO_APPROVAL_POLICY,
  APPROVAL_POLICY_TO_PERMISSION_MODE,
  MCP_FIELD_CLAUDE_TO_CODEX,
  MCP_FIELD_CODEX_TO_CLAUDE,
  startupTimeoutMsToSec,
  startupTimeoutSecToMs,
  ALL_CLAUDE_HOOK_EVENTS,
  ALL_CODEX_HOOK_EVENTS,
  CODEX_FEATURE_TO_CLAUDE_TOOL,
  CLAUDE_TOOL_TO_CODEX_KEY,
} from "../src/field-map";
import type {
  ResolvedBundle,
  ResolvedSkill,
  ResolvedAgent,
  McpMap,
  PermissionSpec,
  JsonishValue,
} from "../src/types";
import type { InstallManifest } from "../src/installers/types";
import { slugify } from "../src/utils";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "chaos-cross-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeSkill(overrides: Partial<ResolvedSkill> = {}): ResolvedSkill {
  return {
    id: overrides.id ?? slugify(overrides.name ?? "test-skill"),
    name: overrides.name ?? "test-skill",
    description: overrides.description ?? "A test skill",
    prompt: overrides.prompt ?? "You are a test skill.",
    invocation: overrides.invocation ?? {},
    sourceKind: overrides.sourceKind ?? "inline",
    sourcePath: overrides.sourcePath,
    sourceDir: overrides.sourceDir,
    claude: overrides.claude ?? {},
    codex: overrides.codex ?? {},
  };
}

function makeAgent(overrides: Partial<ResolvedAgent> = {}): ResolvedAgent {
  return {
    name: overrides.name ?? "test-agent",
    description: overrides.description ?? "A test agent",
    prompt: overrides.prompt ?? "You are a test agent.",
    model: overrides.model,
    effort: overrides.effort,
    skills: overrides.skills ?? [],
    permissions: overrides.permissions,
    hooks: overrides.hooks,
    mcps: overrides.mcps,
    claude: overrides.claude ?? {},
    codex: overrides.codex ?? {},
  };
}

function makeBundle(overrides: Partial<ResolvedBundle> = {}): ResolvedBundle {
  const specDir = overrides.specDir ?? makeTempDir();
  const entry = overrides.entry ?? makeAgent({ skills: (overrides.skills ?? []).map(s => s.name) });
  return {
    specPath: overrides.specPath ?? join(specDir, "agent.spec"),
    specDir,
    spec: overrides.spec ?? {
      version: 1,
      name: entry.name,
      description: entry.description,
    },
    entry,
    skills: overrides.skills ?? [],
    subagents: overrides.subagents ?? [],
    hooks: overrides.hooks,
    permissions: overrides.permissions,
    mcps: overrides.mcps,
    scripts: overrides.scripts ?? [],
  };
}

/** Read the TOML-like config.toml output and return key-value pairs */
function parseTomlFlat(path: string): Record<string, string> {
  const content = readFileSync(path, "utf8");
  const result: Record<string, string> = {};
  for (const line of content.split("\n")) {
    if (line.startsWith("#") || line.trim() === "") continue;
    const eq = line.indexOf(" = ");
    if (eq === -1) continue;
    result[line.slice(0, eq).trim()] = line.slice(eq + 3).trim();
  }
  return result;
}

/** Create a claude plugin directory on disk for raw-source testing */
function writeClaudePluginDir(
  root: string,
  opts: {
    name?: string;
    description?: string;
    skills?: Array<{ name: string; prompt: string; userInvocable?: boolean }>;
    agents?: Array<{ name: string; prompt: string; frontmatter?: Record<string, unknown> }>;
    hooks?: JsonishValue;
  },
): string {
  const pluginDir = join(root, "plugin");
  mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(pluginDir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: opts.name ?? "test-plugin", description: opts.description ?? "Test" }),
  );

  for (const skill of opts.skills ?? []) {
    const skillDir = join(pluginDir, "skills", skill.name);
    mkdirSync(skillDir, { recursive: true });
    const fm: Record<string, unknown> = { name: skill.name, description: `${skill.name} skill` };
    if (skill.userInvocable !== undefined) {
      fm["user-invocable"] = skill.userInvocable;
    }
    writeFileSync(join(skillDir, "SKILL.md"), renderMarkdownDocument(fm, skill.prompt));
  }

  for (const agent of opts.agents ?? []) {
    const agentsDir = join(pluginDir, "agents");
    mkdirSync(agentsDir, { recursive: true });
    const fm = agent.frontmatter ?? { name: agent.name };
    writeFileSync(join(agentsDir, `${agent.name}.md`), renderMarkdownDocument(fm, agent.prompt));
  }

  if (opts.hooks) {
    const hooksDir = join(pluginDir, "hooks");
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(join(hooksDir, "hooks.json"), JSON.stringify(opts.hooks));
  }

  return pluginDir;
}

/** Create a codex skill directory on disk for raw-source testing */
function writeCodexSkillDir(
  root: string,
  opts: {
    name?: string;
    prompt?: string;
    metadata?: Record<string, unknown>;
  },
): string {
  const skillDir = join(root, "codex-skill");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, "SKILL.md"),
    renderMarkdownDocument({ name: opts.name ?? "codex-test", description: "A codex skill" }, opts.prompt ?? "Do codex things."),
  );
  const meta = opts.metadata ?? { interface: { display_name: opts.name ?? "codex-test" } };
  mkdirSync(join(skillDir, "agents"), { recursive: true });
  writeFileSync(join(skillDir, "agents", "openai.yaml"), YAML.stringify(meta));
  return skillDir;
}

// ---------------------------------------------------------------------------
// TESTS
// ---------------------------------------------------------------------------

describe("chaos-cross-install", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tempDir);
  });

  // =========================================================================
  // Claude -> Codex Cross-Install
  // =========================================================================
  describe("Claude -> Codex cross-install", () => {

    test("skills become SKILL.md + openai.yaml in Codex", () => {
      const skill = makeSkill({ name: "analyzer", description: "Analyzes code", prompt: "Analyze the code." });
      const entry = makeAgent({ name: "my-agent", skills: ["analyzer"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-home");
      const result = installToCodex(bundle, { codexHome });

      const skillMdPath = join(codexHome, "skills", "analyzer", "SKILL.md");
      const openaiYamlPath = join(codexHome, "skills", "analyzer", "agents", "openai.yaml");

      expect(existsSync(skillMdPath)).toBe(true);
      expect(existsSync(openaiYamlPath)).toBe(true);

      const skillDoc = parseMarkdownDocument(readFileSync(skillMdPath, "utf8"));
      expect(skillDoc.frontmatter.name).toBe("analyzer");
      expect(skillDoc.body).toContain("Analyze the code.");

      const yamlContent = YAML.parse(readFileSync(openaiYamlPath, "utf8"));
      expect(yamlContent.interface.display_name).toBe("analyzer");
    });

    test("user-invocable skills (commands) are installed to Codex", () => {
      const skill = makeSkill({
        name: "deploy",
        sourceKind: "claude-command",
        prompt: "Deploy the app.",
        invocation: { implicit: false, user_invocable: true },
      });
      const entry = makeAgent({ name: "cmd-agent", skills: ["deploy"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const skillMdPath = join(codexHome, "skills", "deploy", "SKILL.md");
      expect(existsSync(skillMdPath)).toBe(true);
    });

    test("claude subagents (.md) become codex subagents (.toml)", () => {
      const subagent = makeAgent({
        name: "reviewer",
        description: "Reviews code",
        prompt: "Review pull requests.",
      });
      const entry = makeAgent({ name: "lead", skills: [] });
      const bundle = makeBundle({ specDir: tempDir, entry, subagents: [subagent] });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const tomlPath = join(codexHome, "agents", "reviewer.toml");
      expect(existsSync(tomlPath)).toBe(true);

      const tomlContent = readFileSync(tomlPath, "utf8");
      expect(tomlContent).toContain("reviewer");
      expect(tomlContent).toContain("Review pull requests.");
    });

    test("MCP headers -> http_headers conversion (Claude to Codex)", () => {
      const mcps: McpMap = {
        "my-server": {
          command: "npx",
          args: ["my-server"],
          headers: { Authorization: "Bearer tok123" },
        },
      };
      const entry = makeAgent({ name: "mcp-agent", mcps });
      const bundle = makeBundle({ specDir: tempDir, entry, mcps });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const configPath = join(codexHome, "config.toml");
      expect(existsSync(configPath)).toBe(true);
      const toml = readFileSync(configPath, "utf8");
      // Codex uses http_headers, not headers
      expect(toml).toContain("http_headers");
    });

    test("hooks are filtered to 5 Codex events", () => {
      const hooks: JsonishValue = {
        SessionStart: [{ command: "echo session-start" }],
        PreToolUse: [{ command: "echo pre-tool" }],
        PostToolUse: [{ command: "echo post-tool" }],
        UserPromptSubmit: [{ command: "echo user-prompt" }],
        Stop: [{ command: "echo stop" }],
        // These Claude-only events should be filtered out:
        SessionEnd: [{ command: "echo session-end" }],
        Notification: [{ command: "echo notification" }],
        SubagentStart: [{ command: "echo subagent-start" }],
      };
      const entry = makeAgent({ name: "hook-agent", hooks });
      const bundle = makeBundle({ specDir: tempDir, entry, hooks });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const hooksPath = join(codexHome, "hooks.json");
      if (existsSync(hooksPath)) {
        const hooksJson = JSON.parse(readFileSync(hooksPath, "utf8"));
        const hookEvents = hooksJson.hooks ? Object.keys(hooksJson.hooks) : [];
        // Codex only supports 5 events
        for (const event of hookEvents) {
          expect(ALL_CODEX_HOOK_EVENTS).toContain(event);
        }
        // Claude-only events must NOT be present
        expect(hookEvents).not.toContain("SessionEnd");
        expect(hookEvents).not.toContain("Notification");
        expect(hookEvents).not.toContain("SubagentStart");
      }
    });

    test("permissions allow/deny -> Codex features/tools mapping", () => {
      const perms: PermissionSpec = {
        allow: ["WebSearch"],
        deny: ["Bash", "ViewImage"],
      };
      const entry = makeAgent({ name: "perm-agent", permissions: perms });
      const bundle = makeBundle({ specDir: tempDir, entry, permissions: perms });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // Bash denied -> shell_tool = false
      expect(toml).toContain("features.shell_tool = false");
      // ViewImage denied -> view_image = false
      expect(toml).toContain("tools.view_image = false");
      // WebSearch allowed -> web_search = "live"
      expect(toml).toContain('web_search = "live"');
    });

    test("combined: skills + subagents + MCPs + permissions + hooks", () => {
      const skill = makeSkill({ name: "lint", prompt: "Lint code." });
      const subagent = makeAgent({ name: "fixer", prompt: "Fix code." });
      const mcps: McpMap = {
        github: { command: "npx", args: ["github-mcp"], headers: { "X-Token": "abc" } },
      };
      const perms: PermissionSpec = { allow: ["Bash"], deny: ["Agent"] };
      const hooks: JsonishValue = {
        PreToolUse: [{ command: "echo pre" }],
      };
      const entry = makeAgent({
        name: "full-agent",
        skills: ["lint"],
        permissions: perms,
        hooks,
        mcps,
      });
      const bundle = makeBundle({
        specDir: tempDir,
        entry,
        skills: [skill],
        subagents: [subagent],
        hooks,
        permissions: perms,
        mcps,
      });

      const codexHome = join(tempDir, "codex-home");
      const result = installToCodex(bundle, { codexHome });

      expect(result.manifest.harness).toBe("codex");
      expect(existsSync(join(codexHome, "skills", "lint", "SKILL.md"))).toBe(true);
      expect(existsSync(join(codexHome, "agents", "fixer.toml"))).toBe(true);
      expect(existsSync(join(codexHome, "config.toml"))).toBe(true);
    });

    test("model 'sonnet' is treated as Claude model, not passed to Codex", () => {
      const entry = makeAgent({ name: "model-agent", model: "sonnet" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // sonnet is a Claude-only model alias
      expect(toml).not.toContain('model = "sonnet"');
    });

    test("effort 'max' -> Codex 'xhigh'", () => {
      const entry = makeAgent({ name: "effort-agent", effort: "max" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain('"xhigh"');
    });

    test("effort 'low' passes through to Codex unchanged", () => {
      const entry = makeAgent({ name: "low-agent", effort: "low" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain('"low"');
    });

    test("effort 'medium' passes through to Codex unchanged", () => {
      const entry = makeAgent({ name: "med-agent", effort: "medium" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain('"medium"');
    });

    test("effort 'high' passes through to Codex unchanged", () => {
      const entry = makeAgent({ name: "hi-agent", effort: "high" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain('"high"');
    });

    test("non-Claude model is passed through to Codex", () => {
      const entry = makeAgent({ name: "gpt-agent", model: "gpt-5.4" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain('"gpt-5.4"');
    });
  });

  // =========================================================================
  // Codex -> Claude Cross-Install
  // =========================================================================
  describe("Codex -> Claude cross-install", () => {

    test("codex skill (SKILL.md + openai.yaml) installs into Claude plugin", () => {
      const codexSkillDir = writeCodexSkillDir(tempDir, {
        name: "code-review",
        prompt: "Review code for bugs.",
      });

      const raw = resolveRawSource(codexSkillDir);
      expect(raw.kind).toBe("codex-skill");

      const bundle = rawSourceToBundle(raw);
      const claudeHome = join(tempDir, "claude-home");
      const result = installToClaude(bundle, { claudeHome });

      expect(result.manifest.harness).toBe("claude");
      // Check skill was installed
      const pluginRoot = join(claudeHome, "plugins", slugify(bundle.entry.name));
      const skillMd = join(pluginRoot, "skills", "code-review", "SKILL.md");
      expect(existsSync(skillMd)).toBe(true);
    });

    test("codex config with MCPs -> Claude (http_headers -> headers)", () => {
      const mcps: McpMap = {
        "my-mcp": {
          command: "npx",
          args: ["my-mcp-server"],
          http_headers: { "X-API-Key": "secret123" },
        },
      };
      const entry = makeAgent({ name: "mcp-codex", mcps });
      const bundle = makeBundle({ specDir: tempDir, entry, mcps });

      const claudeHome = join(tempDir, "claude-home");
      const projectDir = join(tempDir, "project");
      mkdirSync(join(projectDir, ".git"), { recursive: true });
      installToClaude(bundle, { projectDir });

      const pluginRoot = join(projectDir, ".claude", "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      if (existsSync(agentMd)) {
        const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
        const mcpServers = doc.frontmatter.mcpServers as unknown[];
        if (mcpServers) {
          // Claude uses "headers" not "http_headers"
          const serialized = JSON.stringify(mcpServers);
          expect(serialized).toContain("headers");
          // The key should be "headers" in Claude, not "http_headers"
          expect(serialized).not.toContain("http_headers");
        }
      }
    });

    test("codex effort 'xhigh' -> Claude effort 'max'", () => {
      const entry = makeAgent({ name: "xhigh-agent", effort: "xhigh" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-home");
      installToClaude(bundle, { claudeHome });

      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      expect(existsSync(agentMd)).toBe(true);

      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      // BUG: installToClaude uses toClaudeEffort which maps xhigh->max.
      // However, the effort comes from agent.effort, and the installer code
      // for Claude checks if (agent.effort) then frontmatter.effort = toClaudeEffort(agent.effort).
      // toClaudeEffort maps "xhigh" -> "max". Let's verify.
      expect(doc.frontmatter.effort).toBe("max");
    });

    test("codex model 'gpt-5.4' kept as-is when installing to Claude", () => {
      // GPT model should not be written to Claude agent frontmatter since
      // looksLikeClaudeModel returns false for gpt-5.4
      const entry = makeAgent({ name: "gpt-cross", model: "gpt-5.4" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-home");
      installToClaude(bundle, { claudeHome });

      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      expect(existsSync(agentMd)).toBe(true);

      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      // Non-Claude model should NOT appear in Claude frontmatter
      // (looksLikeClaudeModel returns false for "gpt-5.4")
      expect(doc.frontmatter.model).toBeUndefined();
    });

    test("codex approval_policy -> Claude permissionMode via harness override", () => {
      const entry = makeAgent({
        name: "policy-agent",
        permissions: {
          claude: { permissionMode: "acceptEdits" },
        },
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-home");
      installToClaude(bundle, { claudeHome });

      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      expect(doc.frontmatter.permissionMode).toBe("acceptEdits");
    });

    test("combined codex -> claude install with multiple features", () => {
      const skill = makeSkill({ name: "format", prompt: "Format code." });
      const subagent = makeAgent({ name: "helper", prompt: "Help." });
      const mcps: McpMap = {
        linear: { command: "npx", args: ["linear-mcp"] },
      };
      const entry = makeAgent({
        name: "full-codex",
        skills: ["format"],
        mcps,
        effort: "xhigh",
      });
      const bundle = makeBundle({
        specDir: tempDir,
        entry,
        skills: [skill],
        subagents: [subagent],
        mcps,
      });

      const claudeHome = join(tempDir, "claude-home");
      const result = installToClaude(bundle, { claudeHome });

      expect(result.manifest.harness).toBe("claude");
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      expect(existsSync(join(pluginRoot, "skills", "format", "SKILL.md"))).toBe(true);
      expect(existsSync(join(pluginRoot, "agents", "helper.md"))).toBe(true);
      expect(existsSync(join(pluginRoot, "agents", slugify(entry.name) + ".md"))).toBe(true);
    });
  });

  // =========================================================================
  // Bidirectional Round-Trip
  // =========================================================================
  describe("bidirectional round-trip", () => {

    test("install Claude->Codex, uninstall from Codex only (Claude remains)", () => {
      const skill = makeSkill({ name: "test-rt", prompt: "Round trip." });
      const entry = makeAgent({ name: "rt-agent", skills: ["test-rt"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      // Install to both
      const claudeHome = join(tempDir, "claude-home");
      const codexHome = join(tempDir, "codex-home");
      const claudeResult = installToClaude(bundle, { claudeHome });
      const codexResult = installToCodex(bundle, { codexHome });

      // Verify both exist
      const claudePluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      expect(existsSync(claudePluginRoot)).toBe(true);
      expect(existsSync(join(codexHome, "config.toml"))).toBe(true);

      // Uninstall from Codex only
      uninstallFromCodex(codexResult.manifest, codexHome);

      // Claude should still be there
      expect(existsSync(claudePluginRoot)).toBe(true);
      // Codex skills should be removed
      expect(existsSync(join(codexHome, "skills", "test-rt"))).toBe(false);
    });

    test("install Codex->Claude, uninstall from Claude only (Codex remains)", () => {
      const skill = makeSkill({ name: "test-rt2", prompt: "Round trip 2." });
      const entry = makeAgent({ name: "rt-agent-2", skills: ["test-rt2"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-home");
      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });
      const claudeResult = installToClaude(bundle, { claudeHome });

      // Verify both exist
      expect(existsSync(join(codexHome, "config.toml"))).toBe(true);
      const claudePluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      expect(existsSync(claudePluginRoot)).toBe(true);

      // Uninstall from Claude
      const manifestPath = join(claudeHome, ".qspec-manifests", `${slugify(entry.name)}.json`);
      uninstallFromClaude(manifestPath);

      // Claude should be gone
      expect(existsSync(claudePluginRoot)).toBe(false);
      // Codex should remain
      expect(existsSync(join(codexHome, "config.toml"))).toBe(true);
    });

    test("install to both, uninstall from both", () => {
      const skill = makeSkill({ name: "dual", prompt: "Dual install." });
      const entry = makeAgent({ name: "dual-agent", skills: ["dual"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-home");
      const codexHome = join(tempDir, "codex-home");
      const claudeResult = installToClaude(bundle, { claudeHome });
      const codexResult = installToCodex(bundle, { codexHome });

      // Uninstall both
      const manifestPath = join(claudeHome, ".qspec-manifests", `${slugify(entry.name)}.json`);
      uninstallFromClaude(manifestPath);
      uninstallFromCodex(codexResult.manifest, codexHome);

      const claudePluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      expect(existsSync(claudePluginRoot)).toBe(false);
      expect(existsSync(join(codexHome, "skills", "dual"))).toBe(false);
    });

    test("install Claude->Codex->back to Claude (round-trip fidelity)", () => {
      const skill = makeSkill({
        name: "round-tripper",
        description: "A round-tripping skill",
        prompt: "Round trip fidelity test.",
      });
      const entry = makeAgent({
        name: "fidelity-agent",
        skills: ["round-tripper"],
        effort: "high",
      });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      // Step 1: Install to Claude
      const claudeHome1 = join(tempDir, "claude-home-1");
      installToClaude(bundle, { claudeHome: claudeHome1 });

      // Step 2: Install to Codex
      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      // Step 3: Install back to Claude (different location)
      const claudeHome2 = join(tempDir, "claude-home-2");
      installToClaude(bundle, { claudeHome: claudeHome2 });

      // Verify skill exists in both Claude homes
      const pluginRoot1 = join(claudeHome1, "plugins", slugify(entry.name));
      const pluginRoot2 = join(claudeHome2, "plugins", slugify(entry.name));
      expect(existsSync(join(pluginRoot1, "skills", "round-tripper", "SKILL.md"))).toBe(true);
      expect(existsSync(join(pluginRoot2, "skills", "round-tripper", "SKILL.md"))).toBe(true);

      // Verify skill content matches
      const skill1 = readFileSync(join(pluginRoot1, "skills", "round-tripper", "SKILL.md"), "utf8");
      const skill2 = readFileSync(join(pluginRoot2, "skills", "round-tripper", "SKILL.md"), "utf8");
      expect(skill1).toBe(skill2);
    });
  });

  // =========================================================================
  // Field Mapping Under Cross-Install
  // =========================================================================
  describe("field mapping under cross-install", () => {

    describe("permission mode <-> approval policy", () => {
      const pairs = [
        ["plan", "suggest"],
        ["default", "on-request"],
        ["acceptEdits", "auto-edit"],
        ["bypassPermissions", "full-auto"],
      ] as const;

      for (const [claudeMode, codexPolicy] of pairs) {
        test(`Claude '${claudeMode}' -> Codex '${codexPolicy}'`, () => {
          expect(PERMISSION_MODE_TO_APPROVAL_POLICY[claudeMode]).toBe(codexPolicy);

          // FIXED: The installer's buildProjectedCodexPermissions now maps
          // permissionMode -> approval_policy, matching the runner.
          const entry = makeAgent({
            name: `perm-${claudeMode}`,
            permissions: { claude: { permissionMode: claudeMode } },
            claude: { permissionMode: claudeMode },
          });
          const bundle = makeBundle({ specDir: tempDir, entry });

          const codexHome = join(tempDir, `codex-${claudeMode}`);
          installToCodex(bundle, { codexHome });

          const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
          expect(toml).toContain(`"${codexPolicy}"`);
        });

        test(`Codex '${codexPolicy}' -> Claude '${claudeMode}'`, () => {
          expect(APPROVAL_POLICY_TO_PERMISSION_MODE[codexPolicy]).toBe(claudeMode);
        });
      }
    });

    describe("effort level mapping", () => {
      const pairs = [
        ["low", "low"],
        ["medium", "medium"],
        ["high", "high"],
        ["max", "xhigh"],
      ] as const;

      for (const [claudeEffort, codexEffort] of pairs) {
        test(`effort: Claude '${claudeEffort}' -> Codex '${codexEffort}'`, () => {
          expect(EFFORT_CLAUDE_TO_CODEX[claudeEffort]).toBe(codexEffort);
        });

        test(`effort: Codex '${codexEffort}' -> Claude '${claudeEffort}'`, () => {
          expect(EFFORT_CODEX_TO_CLAUDE[codexEffort]).toBe(claudeEffort);
        });
      }
    });

    describe("MCP headers <-> http_headers conversion", () => {
      test("Claude headers -> Codex http_headers in field map", () => {
        expect(MCP_FIELD_CLAUDE_TO_CODEX.headers).toBe("http_headers");
      });

      test("Codex http_headers -> Claude headers in field map", () => {
        expect(MCP_FIELD_CODEX_TO_CLAUDE.http_headers).toBe("headers");
      });

      test("MCP with headers installs correctly cross-harness", () => {
        const mcps: McpMap = {
          api: {
            command: "npx",
            args: ["api-mcp"],
            headers: { Authorization: "Bearer tok" },
            http_headers: { "X-Custom": "val" },
          },
        };
        const entry = makeAgent({ name: "mcp-headers", mcps });
        const bundle = makeBundle({ specDir: tempDir, entry, mcps });

        // To Codex: headers -> http_headers
        const codexHome = join(tempDir, "codex-mcp");
        installToCodex(bundle, { codexHome });
        const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
        expect(toml).toContain("http_headers");
      });
    });

    describe("MCP timeout ms <-> sec conversion", () => {
      test("ms -> sec rounds up", () => {
        expect(startupTimeoutMsToSec(1500)).toBe(2);
        expect(startupTimeoutMsToSec(1000)).toBe(1);
        expect(startupTimeoutMsToSec(500)).toBe(1);
        expect(startupTimeoutMsToSec(0)).toBe(0);
      });

      test("sec -> ms is exact", () => {
        expect(startupTimeoutSecToMs(5)).toBe(5000);
        expect(startupTimeoutSecToMs(0)).toBe(0);
        expect(startupTimeoutSecToMs(1)).toBe(1000);
      });
    });

    describe("tool name mappings", () => {
      test("Bash <-> shell_tool", () => {
        expect(CODEX_FEATURE_TO_CLAUDE_TOOL.shell_tool).toBe("Bash");
        expect(CLAUDE_TOOL_TO_CODEX_KEY.Bash).toEqual({ section: "features", key: "shell_tool" });
      });

      test("Agent <-> multi_agent", () => {
        expect(CODEX_FEATURE_TO_CLAUDE_TOOL.multi_agent).toBe("Agent");
        expect(CLAUDE_TOOL_TO_CODEX_KEY.Agent).toEqual({ section: "features", key: "multi_agent" });
      });

      test("ViewImage <-> view_image", () => {
        expect(CODEX_FEATURE_TO_CLAUDE_TOOL.view_image).toBe("ViewImage");
        expect(CLAUDE_TOOL_TO_CODEX_KEY.ViewImage).toEqual({ section: "tools", key: "view_image" });
      });

      test("WebSearch <-> web_search", () => {
        expect(CODEX_FEATURE_TO_CLAUDE_TOOL.web_search).toBe("WebSearch");
        expect(CLAUDE_TOOL_TO_CODEX_KEY.WebSearch).toEqual({ section: "config", key: "web_search" });
      });
    });
  });

  // =========================================================================
  // Harness Override Behavior Under Cross-Install
  // =========================================================================
  describe("harness override behavior", () => {

    test("agent with claude:{} overrides installed into Claude -> overrides applied", () => {
      const entry = makeAgent({
        name: "claude-override",
        claude: {
          maxTurns: 50,
          memory: true,
          color: "blue",
        },
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-home");
      installToClaude(bundle, { claudeHome });

      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      expect(doc.frontmatter.maxTurns).toBe(50);
      expect(doc.frontmatter.memory).toBe(true);
      expect(doc.frontmatter.color).toBe("blue");
    });

    test("agent with claude:{} overrides installed into Codex -> claude overrides ignored", () => {
      const entry = makeAgent({
        name: "claude-to-codex",
        claude: {
          maxTurns: 50,
          memory: true,
          color: "blue",
        },
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // Claude-specific fields should not leak into Codex config
      expect(toml).not.toContain("maxTurns");
      expect(toml).not.toContain("memory");
      expect(toml).not.toContain("color");
    });

    test("agent with codex:{} overrides installed into Claude -> codex overrides ignored", () => {
      const entry = makeAgent({
        name: "codex-to-claude",
        codex: {
          model_reasoning_effort: "xhigh",
          approval_policy: "full-auto",
          sandbox_mode: "off",
        },
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-home");
      installToClaude(bundle, { claudeHome });

      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      // Codex-specific fields should not appear in Claude frontmatter
      expect(doc.frontmatter.model_reasoning_effort).toBeUndefined();
      expect(doc.frontmatter.approval_policy).toBeUndefined();
      expect(doc.frontmatter.sandbox_mode).toBeUndefined();
    });

    test("agent with BOTH claude:{} and codex:{} -> each harness gets its own", () => {
      const entry = makeAgent({
        name: "dual-override",
        claude: {
          maxTurns: 100,
          color: "green",
        },
        codex: {
          model: "gpt-5.4",
          approval_policy: "auto-edit",
        },
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      // Install to Claude
      const claudeHome = join(tempDir, "claude-home");
      installToClaude(bundle, { claudeHome });
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      expect(doc.frontmatter.maxTurns).toBe(100);
      expect(doc.frontmatter.color).toBe("green");
      expect(doc.frontmatter.approval_policy).toBeUndefined();

      // Install to Codex
      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain('"gpt-5.4"');
      expect(toml).toContain('"auto-edit"');
      expect(toml).not.toContain("maxTurns");
      expect(toml).not.toContain("color");
    });
  });

  // =========================================================================
  // Edge Cases
  // =========================================================================
  describe("edge cases", () => {

    test("cross-install agent with no skills, no subagents (minimal)", () => {
      const entry = makeAgent({ name: "bare-bones", prompt: "Just a prompt." });
      const bundle = makeBundle({ specDir: tempDir, entry });

      // To Claude
      const claudeHome = join(tempDir, "claude-home");
      const claudeResult = installToClaude(bundle, { claudeHome });
      expect(claudeResult.manifest.harness).toBe("claude");

      // To Codex
      const codexHome = join(tempDir, "codex-home");
      const codexResult = installToCodex(bundle, { codexHome });
      expect(codexResult.manifest.harness).toBe("codex");

      // Both should succeed
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      expect(existsSync(pluginRoot)).toBe(true);
      expect(existsSync(join(codexHome, "config.toml"))).toBe(true);
    });

    test("cross-install agent with 20+ skills (stress)", () => {
      const skills: ResolvedSkill[] = [];
      for (let i = 0; i < 25; i++) {
        skills.push(makeSkill({
          name: `skill-${i}`,
          prompt: `Skill ${i} prompt.`,
        }));
      }
      const entry = makeAgent({
        name: "stress-agent",
        skills: skills.map(s => s.name),
      });
      const bundle = makeBundle({ specDir: tempDir, entry, skills });

      // To Claude
      const claudeHome = join(tempDir, "claude-home");
      const claudeResult = installToClaude(bundle, { claudeHome });
      expect(claudeResult.manifest.files.length).toBeGreaterThan(25);

      // To Codex
      const codexHome = join(tempDir, "codex-home");
      const codexResult = installToCodex(bundle, { codexHome });
      expect(codexResult.manifest.files.length).toBeGreaterThan(25);

      // Verify all skills exist
      for (const skill of skills) {
        const claudeSkill = join(claudeHome, "plugins", slugify(entry.name), "skills", skill.name, "SKILL.md");
        const codexSkill = join(codexHome, "skills", skill.id, "SKILL.md");
        expect(existsSync(claudeSkill)).toBe(true);
        expect(existsSync(codexSkill)).toBe(true);
      }
    });

    test("cross-install when target harness directory doesn't exist yet", () => {
      const entry = makeAgent({ name: "fresh-agent" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "nonexistent", "deeply", "nested", "claude");
      const codexHome = join(tempDir, "nonexistent", "deeply", "nested", "codex");

      // Should create directories as needed
      const claudeResult = installToClaude(bundle, { claudeHome });
      const codexResult = installToCodex(bundle, { codexHome });

      expect(claudeResult.manifest.harness).toBe("claude");
      expect(codexResult.manifest.harness).toBe("codex");
    });

    test("cross-install same agent twice (idempotent)", () => {
      const skill = makeSkill({ name: "idem", prompt: "Idempotent." });
      const entry = makeAgent({ name: "idem-agent", skills: ["idem"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-home");

      // First install
      const result1 = installToCodex(bundle, { codexHome });
      const configContent1 = readFileSync(join(codexHome, "config.toml"), "utf8");

      // Second install - should overwrite cleanly
      const result2 = installToCodex(bundle, { codexHome });
      const configContent2 = readFileSync(join(codexHome, "config.toml"), "utf8");

      // The config should not have duplicate sections
      const startMarker = `# --- q-install: ${entry.name} (start) ---`;
      const count = (configContent2.match(new RegExp(startMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), "g")) || []).length;
      expect(count).toBe(1);
    });

    test("cross-install same agent twice to Claude (idempotent overwrite)", () => {
      const skill = makeSkill({ name: "idem-c", prompt: "Idempotent Claude." });
      const entry = makeAgent({ name: "idem-claude", skills: ["idem-c"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-home");

      installToClaude(bundle, { claudeHome });
      const result2 = installToClaude(bundle, { claudeHome });

      // Should succeed without errors
      expect(result2.manifest.harness).toBe("claude");
    });

    test("agent with conflicting name already exists in target", () => {
      // Install agent A
      const entryA = makeAgent({ name: "conflict", prompt: "Agent A." });
      const bundleA = makeBundle({ specDir: tempDir, entry: entryA });

      const codexHome = join(tempDir, "codex-home");
      installToCodex(bundleA, { codexHome });

      // Install agent B with same name
      const specDir2 = makeTempDir();
      const entryB = makeAgent({ name: "conflict", prompt: "Agent B." });
      const bundleB = makeBundle({ specDir: specDir2, entry: entryB });
      installToCodex(bundleB, { codexHome });

      // The second install should replace the first
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("Agent B.");

      cleanupDir(specDir2);
    });
  });

  // =========================================================================
  // Raw Source Detection and Cross-Install
  // =========================================================================
  describe("raw source detection for cross-install", () => {

    test("Claude plugin directory is detected as claude-plugin", () => {
      const pluginDir = writeClaudePluginDir(tempDir, {
        name: "my-plugin",
        skills: [{ name: "test-sk", prompt: "Test skill." }],
      });
      expect(detectSourceKind(pluginDir)).toBe("claude-plugin");
    });

    test("Codex skill directory is detected as codex-skill", () => {
      const skillDir = writeCodexSkillDir(tempDir, {
        name: "my-codex-skill",
        prompt: "Codex skill.",
      });
      expect(detectSourceKind(skillDir)).toBe("codex-skill");
    });

    test("claude-plugin -> resolveRawSource -> rawSourceToBundle -> installToCodex", () => {
      const pluginDir = writeClaudePluginDir(tempDir, {
        name: "cross-plugin",
        skills: [
          { name: "alpha", prompt: "Alpha skill." },
          { name: "beta", prompt: "Beta skill." },
        ],
        agents: [
          { name: "worker", prompt: "Worker agent.", frontmatter: { name: "worker" } },
        ],
      });

      const raw = resolveRawSource(pluginDir);
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.skills.length).toBe(2);

      const bundle = rawSourceToBundle(raw);
      const codexHome = join(tempDir, "codex-cross");
      const result = installToCodex(bundle, { codexHome });

      expect(result.manifest.harness).toBe("codex");
      expect(existsSync(join(codexHome, "skills", "alpha", "SKILL.md"))).toBe(true);
      expect(existsSync(join(codexHome, "skills", "beta", "SKILL.md"))).toBe(true);
    });

    test("codex-skill -> resolveRawSource -> rawSourceToBundle -> installToClaude", () => {
      const skillDir = writeCodexSkillDir(tempDir, {
        name: "cross-codex",
        prompt: "Cross install from codex.",
      });

      const raw = resolveRawSource(skillDir);
      expect(raw.kind).toBe("codex-skill");

      const bundle = rawSourceToBundle(raw);
      const claudeHome = join(tempDir, "claude-cross");
      const result = installToClaude(bundle, { claudeHome });

      expect(result.manifest.harness).toBe("claude");
    });

    test("claude plugin with commands (user-invocable) cross-installs to Codex", () => {
      const pluginDir = writeClaudePluginDir(tempDir, {
        name: "cmd-plugin",
        skills: [
          { name: "deploy", prompt: "Deploy command.", userInvocable: true },
        ],
      });

      const raw = resolveRawSource(pluginDir);
      const bundle = rawSourceToBundle(raw);
      const codexHome = join(tempDir, "codex-cmd");
      const result = installToCodex(bundle, { codexHome });

      expect(result.manifest.harness).toBe("codex");
    });

    test("claude plugin with hooks cross-installs to Codex (filtered events)", () => {
      const pluginDir = writeClaudePluginDir(tempDir, {
        name: "hook-plugin",
        skills: [{ name: "hook-skill", prompt: "Hook skill." }],
        hooks: {
          hooks: {
            PreToolUse: [{ command: "echo pre-tool" }],
            PostToolUse: [{ command: "echo post-tool" }],
            // Claude-only:
            SessionEnd: [{ command: "echo end" }],
          },
        },
      });

      const raw = resolveRawSource(pluginDir);
      const bundle = rawSourceToBundle(raw);
      const codexHome = join(tempDir, "codex-hooks");
      installToCodex(bundle, { codexHome });

      if (existsSync(join(codexHome, "hooks.json"))) {
        const hooksJson = JSON.parse(readFileSync(join(codexHome, "hooks.json"), "utf8"));
        if (hooksJson.hooks) {
          expect(hooksJson.hooks.SessionEnd).toBeUndefined();
        }
      }
    });
  });

  // =========================================================================
  // MCP Cross-Install Deep Tests
  // =========================================================================
  describe("MCP cross-install deep tests", () => {

    test("MCP with both headers and http_headers", () => {
      const mcps: McpMap = {
        dual: {
          command: "npx",
          args: ["dual-mcp"],
          headers: { "Auth": "Bearer a" },
          http_headers: { "X-Custom": "b" },
        },
      };
      const entry = makeAgent({ name: "dual-mcp", mcps });
      const bundle = makeBundle({ specDir: tempDir, entry, mcps });

      // To Codex
      const codexHome = join(tempDir, "codex-dual-mcp");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // Both should end up as http_headers in Codex
      expect(toml).toContain("http_headers");

      // To Claude
      const claudeHome = join(tempDir, "claude-dual-mcp");
      installToClaude(bundle, { claudeHome });
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      if (existsSync(agentMd)) {
        const content = readFileSync(agentMd, "utf8");
        // Claude should use "headers"
        expect(content).toContain("headers");
      }
    });

    test("MCP with empty config", () => {
      const mcps: McpMap = {
        "empty-mcp": {} as any,
      };
      const entry = makeAgent({ name: "empty-mcp-agent", mcps });
      const bundle = makeBundle({ specDir: tempDir, entry, mcps });

      const codexHome = join(tempDir, "codex-empty-mcp");
      const result = installToCodex(bundle, { codexHome });
      expect(result.manifest.harness).toBe("codex");
    });

    test("MCP with transport field", () => {
      const mcps: McpMap = {
        sse: {
          transport: "sse",
          url: "http://localhost:8080/mcp",
        },
      };
      const entry = makeAgent({ name: "sse-agent", mcps });
      const bundle = makeBundle({ specDir: tempDir, entry, mcps });

      // Codex: transport should be dropped
      const codexHome = join(tempDir, "codex-sse");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).not.toContain("transport");
      expect(toml).toContain("http://localhost:8080/mcp");

      // Claude: transport -> type
      const claudeHome = join(tempDir, "claude-sse");
      installToClaude(bundle, { claudeHome });
    });

    test("multiple MCPs cross-install", () => {
      const mcps: McpMap = {
        github: { command: "npx", args: ["github-mcp"] },
        linear: { command: "npx", args: ["linear-mcp"], headers: { "X-Token": "tok" } },
        slack: { url: "http://slack-mcp:8080" },
      };
      const entry = makeAgent({ name: "multi-mcp", mcps });
      const bundle = makeBundle({ specDir: tempDir, entry, mcps });

      const codexHome = join(tempDir, "codex-multi");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("github");
      expect(toml).toContain("linear");
      expect(toml).toContain("slack");
    });
  });

  // =========================================================================
  // Hook Cross-Install Deep Tests
  // =========================================================================
  describe("hook cross-install deep tests", () => {

    test("all 5 codex events pass through from shared hooks", () => {
      const hooks: JsonishValue = {
        SessionStart: [{ command: "echo start" }],
        PreToolUse: [{ command: "echo pre" }],
        PostToolUse: [{ command: "echo post" }],
        UserPromptSubmit: [{ command: "echo submit" }],
        Stop: [{ command: "echo stop" }],
      };
      const entry = makeAgent({ name: "all5-hook", hooks });
      const bundle = makeBundle({ specDir: tempDir, entry, hooks });

      const codexHome = join(tempDir, "codex-all5");
      installToCodex(bundle, { codexHome });

      expect(existsSync(join(codexHome, "hooks.json"))).toBe(true);
      const hooksJson = JSON.parse(readFileSync(join(codexHome, "hooks.json"), "utf8"));
      expect(Object.keys(hooksJson.hooks ?? {})).toEqual(
        expect.arrayContaining(["SessionStart", "PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop"]),
      );
    });

    test("claude-only events are dropped for codex, kept for claude", () => {
      const hooks: JsonishValue = {
        SessionStart: [{ command: "echo start" }],
        SessionEnd: [{ command: "echo end" }],
        Notification: [{ command: "echo notif" }],
        SubagentStart: [{ command: "echo sub-start" }],
        SubagentStop: [{ command: "echo sub-stop" }],
        TaskCreated: [{ command: "echo task" }],
      };
      const entry = makeAgent({ name: "filter-hook", hooks });
      const bundle = makeBundle({ specDir: tempDir, entry, hooks });

      // Install to Claude - all events should be present
      const claudeHome = join(tempDir, "claude-hooks");
      installToClaude(bundle, { claudeHome });
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const hooksDir = join(pluginRoot, "hooks");
      if (existsSync(join(hooksDir, "hooks.json"))) {
        const claudeHooks = JSON.parse(readFileSync(join(hooksDir, "hooks.json"), "utf8"));
        const events = Object.keys(claudeHooks.hooks ?? {});
        expect(events).toContain("SessionStart");
        expect(events).toContain("SessionEnd");
        expect(events).toContain("Notification");
      }

      // Install to Codex - claude-only events should be dropped
      const codexHome = join(tempDir, "codex-hooks");
      installToCodex(bundle, { codexHome });
      if (existsSync(join(codexHome, "hooks.json"))) {
        const codexHooks = JSON.parse(readFileSync(join(codexHome, "hooks.json"), "utf8"));
        const events = Object.keys(codexHooks.hooks ?? {});
        expect(events).not.toContain("SessionEnd");
        expect(events).not.toContain("Notification");
        expect(events).not.toContain("SubagentStart");
        expect(events).not.toContain("SubagentStop");
        expect(events).not.toContain("TaskCreated");
      }
    });

    test("hooks in nested claude:{} section install to Claude only", () => {
      const hooks: JsonishValue = {
        claude: {
          PreToolUse: [{ command: "echo claude-only-pre" }],
        },
        codex: {
          PreToolUse: [{ command: "echo codex-only-pre" }],
        },
      };
      const entry = makeAgent({ name: "nested-hooks", hooks });
      const bundle = makeBundle({ specDir: tempDir, entry, hooks });

      const claudeHome = join(tempDir, "claude-nested");
      installToClaude(bundle, { claudeHome });
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const hooksPath = join(pluginRoot, "hooks", "hooks.json");
      if (existsSync(hooksPath)) {
        const content = readFileSync(hooksPath, "utf8");
        expect(content).toContain("claude-only-pre");
      }

      const codexHome = join(tempDir, "codex-nested");
      installToCodex(bundle, { codexHome });
      if (existsSync(join(codexHome, "hooks.json"))) {
        const content = readFileSync(join(codexHome, "hooks.json"), "utf8");
        expect(content).toContain("codex-only-pre");
      }
    });
  });

  // =========================================================================
  // Permission Cross-Install Deep Tests
  // =========================================================================
  describe("permission cross-install deep tests", () => {

    test("allow-only list: unlisted tools are disabled in Codex", () => {
      const perms: PermissionSpec = {
        allow: ["Bash", "WebSearch"],
        // Agent, ViewImage not in allow list -> should be disabled
      };
      const entry = makeAgent({ name: "allow-only", permissions: perms });
      const bundle = makeBundle({ specDir: tempDir, entry, permissions: perms });

      const codexHome = join(tempDir, "codex-allow");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // Agent not in allow list -> multi_agent = false
      expect(toml).toContain("multi_agent = false");
      // ViewImage not in allow list -> view_image = false
      expect(toml).toContain("view_image = false");
      // Bash is allowed -> shell_tool should NOT be false
      expect(toml).not.toContain("shell_tool = false");
    });

    test("deny-only list: listed tools are disabled", () => {
      const perms: PermissionSpec = {
        deny: ["Bash"],
      };
      const entry = makeAgent({ name: "deny-only", permissions: perms });
      const bundle = makeBundle({ specDir: tempDir, entry, permissions: perms });

      const codexHome = join(tempDir, "codex-deny");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("shell_tool = false");
    });

    test("allow and deny with overlap: allow wins", () => {
      const perms: PermissionSpec = {
        allow: ["Bash"],
        deny: ["Bash"],
      };
      const entry = makeAgent({ name: "overlap", permissions: perms });
      const bundle = makeBundle({ specDir: tempDir, entry, permissions: perms });

      const codexHome = join(tempDir, "codex-overlap");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // Allow wins: Bash should NOT be disabled
      expect(toml).not.toContain("shell_tool = false");
    });

    test("permission with tool pattern (parenthesized filter)", () => {
      // Bash(npm*) should normalize to "Bash"
      const perms: PermissionSpec = {
        deny: ["Bash(npm*)"],
      };
      const entry = makeAgent({ name: "pattern-perm", permissions: perms });
      const bundle = makeBundle({ specDir: tempDir, entry, permissions: perms });

      const codexHome = join(tempDir, "codex-pattern");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // The normalizer strips the parenthetical, so "Bash" should be denied
      expect(toml).toContain("shell_tool = false");
    });

    test("permissionMode maps across harnesses during install", () => {
      const perms: PermissionSpec = {
        claude: { permissionMode: "bypassPermissions" },
      };
      const entry = makeAgent({
        name: "perm-mode-cross",
        permissions: perms,
        claude: { permissionMode: "bypassPermissions" },
      });
      const bundle = makeBundle({ specDir: tempDir, entry, permissions: perms });

      // To Codex
      // FIXED: Installer now maps permissionMode -> approval_policy
      const codexHome = join(tempDir, "codex-perm-mode");
      installToCodex(bundle, { codexHome });
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain('"full-auto"');

      // To Claude
      const claudeHome = join(tempDir, "claude-perm-mode");
      installToClaude(bundle, { claudeHome });
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      const agentMd = join(pluginRoot, "agents", slugify(entry.name) + ".md");
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      expect(doc.frontmatter.permissionMode).toBe("bypassPermissions");
    });
  });

  // =========================================================================
  // Subagent Cross-Install
  // =========================================================================
  describe("subagent cross-install", () => {

    test("multiple subagents install to both harnesses", () => {
      const sub1 = makeAgent({ name: "researcher", prompt: "Research." });
      const sub2 = makeAgent({ name: "writer", prompt: "Write." });
      const sub3 = makeAgent({ name: "editor", prompt: "Edit." });
      const entry = makeAgent({ name: "team-lead" });
      const bundle = makeBundle({
        specDir: tempDir,
        entry,
        subagents: [sub1, sub2, sub3],
      });

      // Claude
      const claudeHome = join(tempDir, "claude-subagents");
      installToClaude(bundle, { claudeHome });
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      expect(existsSync(join(pluginRoot, "agents", "researcher.md"))).toBe(true);
      expect(existsSync(join(pluginRoot, "agents", "writer.md"))).toBe(true);
      expect(existsSync(join(pluginRoot, "agents", "editor.md"))).toBe(true);

      // Codex
      const codexHome = join(tempDir, "codex-subagents");
      installToCodex(bundle, { codexHome });
      expect(existsSync(join(codexHome, "agents", "researcher.toml"))).toBe(true);
      expect(existsSync(join(codexHome, "agents", "writer.toml"))).toBe(true);
      expect(existsSync(join(codexHome, "agents", "editor.toml"))).toBe(true);
    });

    test("subagent with skills subset installs correctly to both", () => {
      const skill1 = makeSkill({ name: "sk-a", prompt: "Skill A." });
      const skill2 = makeSkill({ name: "sk-b", prompt: "Skill B." });
      const sub = makeAgent({ name: "selective", skills: ["sk-a"] });
      const entry = makeAgent({ name: "parent", skills: ["sk-a", "sk-b"] });
      const bundle = makeBundle({
        specDir: tempDir,
        entry,
        skills: [skill1, skill2],
        subagents: [sub],
      });

      // Claude
      const claudeHome = join(tempDir, "claude-sub-skills");
      installToClaude(bundle, { claudeHome });

      // Codex
      const codexHome = join(tempDir, "codex-sub-skills");
      installToCodex(bundle, { codexHome });

      const subToml = readFileSync(join(codexHome, "agents", "selective.toml"), "utf8");
      // sk-a should be enabled, sk-b disabled
      expect(subToml).toContain("enabled = true");
      expect(subToml).toContain("enabled = false");
    });

    test("subagent with its own model", () => {
      const sub = makeAgent({
        name: "fast-sub",
        model: "gpt-5.4",
        codex: { model: "gpt-5.4" },
      });
      const entry = makeAgent({ name: "parent-model" });
      const bundle = makeBundle({ specDir: tempDir, entry, subagents: [sub] });

      const codexHome = join(tempDir, "codex-sub-model");
      installToCodex(bundle, { codexHome });
      const subToml = readFileSync(join(codexHome, "agents", "fast-sub.toml"), "utf8");
      expect(subToml).toContain('"gpt-5.4"');
    });

    test("subagent with codex nickname candidates", () => {
      const sub = makeAgent({
        name: "reviewer",
        codex: { nickname_candidates: ["rev", "review", "r"] },
      });
      const entry = makeAgent({ name: "parent-nick" });
      const bundle = makeBundle({ specDir: tempDir, entry, subagents: [sub] });

      const codexHome = join(tempDir, "codex-nick");
      installToCodex(bundle, { codexHome });
      // nickname_candidates should be cleaned from the codex config (sanitized)
      const subToml = readFileSync(join(codexHome, "agents", "reviewer.toml"), "utf8");
      expect(subToml).not.toContain("nickname_candidates");
    });
  });

  // =========================================================================
  // Manifest Integrity
  // =========================================================================
  describe("manifest integrity under cross-install", () => {

    test("claude manifest lists all created files", () => {
      const skill = makeSkill({ name: "man-skill", prompt: "Manifest skill." });
      const entry = makeAgent({ name: "man-agent", skills: ["man-skill"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-man");
      const result = installToClaude(bundle, { claudeHome });

      for (const file of result.manifest.files) {
        expect(existsSync(file)).toBe(true);
      }
    });

    test("codex manifest lists all created files", () => {
      const skill = makeSkill({ name: "man-skill2", prompt: "Manifest skill 2." });
      const entry = makeAgent({ name: "man-agent2", skills: ["man-skill2"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-man");
      const result = installToCodex(bundle, { codexHome });

      for (const file of result.manifest.files) {
        // config.toml exists
        expect(existsSync(file)).toBe(true);
      }
    });

    test("manifest harness field is correct for each target", () => {
      const entry = makeAgent({ name: "harness-check" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-harness");
      const codexHome = join(tempDir, "codex-harness");
      const cResult = installToClaude(bundle, { claudeHome });
      const xResult = installToCodex(bundle, { codexHome });

      expect(cResult.manifest.harness).toBe("claude");
      expect(xResult.manifest.harness).toBe("codex");
    });

    test("uninstall from one harness doesn't affect other's manifest", () => {
      const entry = makeAgent({ name: "iso-manifest" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-iso");
      const codexHome = join(tempDir, "codex-iso");
      installToClaude(bundle, { claudeHome });
      const codexResult = installToCodex(bundle, { codexHome });

      // Uninstall codex
      uninstallFromCodex(codexResult.manifest, codexHome);

      // Claude manifest should still be valid
      const claudeManifest = join(claudeHome, ".qspec-manifests", `${slugify(entry.name)}.json`);
      expect(existsSync(claudeManifest)).toBe(true);
      const parsed = JSON.parse(readFileSync(claudeManifest, "utf8")) as InstallManifest;
      expect(parsed.harness).toBe("claude");
    });
  });

  // =========================================================================
  // TOML Serialization Edge Cases
  // =========================================================================
  describe("TOML serialization edge cases", () => {

    test("flattenTomlEntries handles deeply nested objects", () => {
      const entries = flattenTomlEntries({
        a: { b: { c: { d: "deep" } } },
      });
      expect(entries).toEqual([["a.b.c.d", '"deep"']]);
    });

    test("flattenTomlEntries handles arrays", () => {
      const entries = flattenTomlEntries({
        tags: ["foo", "bar"],
      });
      expect(entries).toEqual([["tags", '["foo", "bar"]']]);
    });

    test("flattenTomlEntries handles booleans and numbers", () => {
      const entries = flattenTomlEntries({
        enabled: true,
        count: 42,
      });
      expect(entries).toContainEqual(["enabled", "true"]);
      expect(entries).toContainEqual(["count", "42"]);
    });

    test("flattenTomlEntries handles keys with special characters", () => {
      const entries = flattenTomlEntries({
        "my server": { url: "http://example.com" },
      });
      // Keys with spaces should be quoted
      expect(entries[0][0]).toContain('"my server"');
    });

    test("flattenTomlEntries handles null/undefined values", () => {
      const entries = flattenTomlEntries({
        present: "yes",
        absent: null,
      });
      // null values should be omitted
      expect(entries.length).toBe(1);
      expect(entries[0]).toEqual(["present", '"yes"']);
    });
  });

  // =========================================================================
  // Skill Content Fidelity
  // =========================================================================
  describe("skill content fidelity", () => {

    test("skill prompt survives Claude -> Codex", () => {
      const prompt = "You must analyze code carefully.\n\nFollow these rules:\n1. Check imports\n2. Check exports\n3. Run tests";
      const skill = makeSkill({ name: "fidelity-sk", prompt });
      const entry = makeAgent({ name: "fidelity-agent", skills: ["fidelity-sk"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-fidelity");
      installToCodex(bundle, { codexHome });

      const skillMd = readFileSync(join(codexHome, "skills", "fidelity-sk", "SKILL.md"), "utf8");
      const doc = parseMarkdownDocument(skillMd);
      expect(doc.body).toContain("Check imports");
      expect(doc.body).toContain("Check exports");
      expect(doc.body).toContain("Run tests");
    });

    test("skill prompt survives Codex -> Claude", () => {
      const prompt = "Complex skill with markdown:\n\n## Section 1\n- bullet\n- bullet\n\n```js\nconsole.log('hello');\n```";
      const skill = makeSkill({ name: "markdown-sk", prompt });
      const entry = makeAgent({ name: "md-agent", skills: ["markdown-sk"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-fidelity");
      installToClaude(bundle, { claudeHome });

      const skillMd = readFileSync(
        join(claudeHome, "plugins", slugify(entry.name), "skills", "markdown-sk", "SKILL.md"),
        "utf8",
      );
      const doc = parseMarkdownDocument(skillMd);
      expect(doc.body).toContain("## Section 1");
      expect(doc.body).toContain("console.log");
    });

    test("skill with allowed-tools survives cross-install to Claude", () => {
      const skill = makeSkill({
        name: "tool-skill",
        prompt: "Use bash.",
        claude: { "allowed-tools": ["Bash", "Read", "Write"] },
      });
      const entry = makeAgent({ name: "tool-agent", skills: ["tool-skill"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-tools");
      installToClaude(bundle, { claudeHome });

      const skillMd = readFileSync(
        join(claudeHome, "plugins", slugify(entry.name), "skills", "tool-skill", "SKILL.md"),
        "utf8",
      );
      const doc = parseMarkdownDocument(skillMd);
      expect(doc.frontmatter["allowed-tools"]).toEqual(["Bash", "Read", "Write"]);
    });

    test("skill description is preserved across harnesses", () => {
      const skill = makeSkill({
        name: "desc-skill",
        description: "A very specific description that must not change",
        prompt: "Do things.",
      });
      const entry = makeAgent({ name: "desc-agent", skills: ["desc-skill"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      // Claude
      const claudeHome = join(tempDir, "claude-desc");
      installToClaude(bundle, { claudeHome });
      const claudeSkill = readFileSync(
        join(claudeHome, "plugins", slugify(entry.name), "skills", "desc-skill", "SKILL.md"),
        "utf8",
      );
      const claudeDoc = parseMarkdownDocument(claudeSkill);
      expect(claudeDoc.frontmatter.description).toBe("A very specific description that must not change");

      // Codex
      const codexHome = join(tempDir, "codex-desc");
      installToCodex(bundle, { codexHome });
      const codexSkill = readFileSync(join(codexHome, "skills", "desc-skill", "SKILL.md"), "utf8");
      const codexDoc = parseMarkdownDocument(codexSkill);
      expect(codexDoc.frontmatter.description).toBe("A very specific description that must not change");
    });
  });

  // =========================================================================
  // Agent Prompt Fidelity
  // =========================================================================
  describe("agent prompt fidelity", () => {

    test("agent prompt includes availability appendix", () => {
      const skill = makeSkill({ name: "avail-sk", prompt: "Skill." });
      const sub = makeAgent({ name: "avail-sub", prompt: "Sub." });
      const entry = makeAgent({ name: "avail-entry", skills: ["avail-sk"] });
      const bundle = makeBundle({
        specDir: tempDir,
        entry,
        skills: [skill],
        subagents: [sub],
      });

      const claudeHome = join(tempDir, "claude-avail");
      installToClaude(bundle, { claudeHome });

      const agentMd = readFileSync(
        join(claudeHome, "plugins", slugify(entry.name), "agents", slugify(entry.name) + ".md"),
        "utf8",
      );
      const doc = parseMarkdownDocument(agentMd);
      expect(doc.body).toContain("Runtime bundle metadata:");
      expect(doc.body).toContain("Skills available: avail-sk");
      expect(doc.body).toContain("Subagents available: avail-sub");
    });

    test("subagent prompt includes correct skill subset in appendix", () => {
      const skill1 = makeSkill({ name: "sk1", prompt: "1." });
      const skill2 = makeSkill({ name: "sk2", prompt: "2." });
      const sub = makeAgent({ name: "sub-selective", skills: ["sk1"] });
      const entry = makeAgent({ name: "entry-sel", skills: ["sk1", "sk2"] });
      const bundle = makeBundle({
        specDir: tempDir,
        entry,
        skills: [skill1, skill2],
        subagents: [sub],
      });

      const claudeHome = join(tempDir, "claude-sub-prompt");
      installToClaude(bundle, { claudeHome });

      const subMd = readFileSync(
        join(claudeHome, "plugins", slugify(entry.name), "agents", "sub-selective.md"),
        "utf8",
      );
      expect(subMd).toContain("Skills available: sk1");
      expect(subMd).not.toContain("Skills available: sk1, sk2");
    });
  });

  // =========================================================================
  // Dry Run Cross-Install
  // =========================================================================
  describe("dry run", () => {

    test("Claude dry run does not create files", () => {
      const entry = makeAgent({ name: "dry-claude" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-dry");
      const result = installToClaude(bundle, { claudeHome, dryRun: true });

      expect(result.summary[0]).toContain("[dry-run]");
      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      expect(existsSync(pluginRoot)).toBe(false);
    });

    test("Codex dry run does not create files", () => {
      const entry = makeAgent({ name: "dry-codex" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-dry");
      const result = installToCodex(bundle, { codexHome, dryRun: true });

      expect(existsSync(join(codexHome, "config.toml"))).toBe(false);
    });
  });

  // =========================================================================
  // Cross-Install with projectDir
  // =========================================================================
  describe("cross-install with projectDir", () => {

    test("Claude install with projectDir uses project-scoped paths", () => {
      const entry = makeAgent({ name: "project-claude" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const projectDir = join(tempDir, "my-project");
      mkdirSync(join(projectDir, ".git"), { recursive: true });
      const result = installToClaude(bundle, { projectDir });

      const pluginRoot = join(projectDir, ".claude", "plugins", slugify(entry.name));
      expect(existsSync(pluginRoot)).toBe(true);
    });

    test("Codex install with projectDir uses project-scoped paths", () => {
      const entry = makeAgent({ name: "project-codex" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const projectDir = join(tempDir, "my-codex-project");
      mkdirSync(projectDir, { recursive: true });
      const result = installToCodex(bundle, { projectDir });

      const configPath = join(projectDir, ".codex", "config.toml");
      expect(existsSync(configPath)).toBe(true);
    });
  });

  // =========================================================================
  // Field Map Completeness
  // =========================================================================
  describe("field map completeness", () => {

    test("all Claude hook events are listed", () => {
      expect(ALL_CLAUDE_HOOK_EVENTS.length).toBe(25);
    });

    test("all Codex hook events are listed", () => {
      expect(ALL_CODEX_HOOK_EVENTS.length).toBe(5);
    });

    test("all Codex events are a subset of Claude events", () => {
      for (const event of ALL_CODEX_HOOK_EVENTS) {
        expect(ALL_CLAUDE_HOOK_EVENTS).toContain(event);
      }
    });

    test("effort maps are symmetric", () => {
      for (const [cKey, xVal] of Object.entries(EFFORT_CLAUDE_TO_CODEX)) {
        expect(EFFORT_CODEX_TO_CLAUDE[xVal]).toBe(cKey);
      }
      for (const [xKey, cVal] of Object.entries(EFFORT_CODEX_TO_CLAUDE)) {
        expect(EFFORT_CLAUDE_TO_CODEX[cVal]).toBe(xKey);
      }
    });

    test("permission mode maps are symmetric", () => {
      for (const [cKey, xVal] of Object.entries(PERMISSION_MODE_TO_APPROVAL_POLICY)) {
        expect(APPROVAL_POLICY_TO_PERMISSION_MODE[xVal]).toBe(cKey);
      }
      for (const [xKey, cVal] of Object.entries(APPROVAL_POLICY_TO_PERMISSION_MODE)) {
        expect(PERMISSION_MODE_TO_APPROVAL_POLICY[cVal]).toBe(xKey);
      }
    });

    test("tool name maps are symmetric", () => {
      for (const [codexKey, claudeTool] of Object.entries(CODEX_FEATURE_TO_CLAUDE_TOOL)) {
        const reverse = CLAUDE_TOOL_TO_CODEX_KEY[claudeTool];
        expect(reverse).toBeDefined();
        expect(reverse.key).toBe(codexKey);
      }
    });
  });

  // =========================================================================
  // Codex config.toml Section Management
  // =========================================================================
  describe("codex config.toml section management", () => {

    test("installing two different agents creates two sections", () => {
      const entry1 = makeAgent({ name: "agent-a", prompt: "A." });
      const bundle1 = makeBundle({ specDir: tempDir, entry: entry1 });

      const specDir2 = makeTempDir();
      const entry2 = makeAgent({ name: "agent-b", prompt: "B." });
      const bundle2 = makeBundle({ specDir: specDir2, entry: entry2 });

      const codexHome = join(tempDir, "codex-two");
      installToCodex(bundle1, { codexHome });
      installToCodex(bundle2, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("# --- q-install: agent-a (start) ---");
      expect(toml).toContain("# --- q-install: agent-a (end) ---");
      expect(toml).toContain("# --- q-install: agent-b (start) ---");
      expect(toml).toContain("# --- q-install: agent-b (end) ---");

      cleanupDir(specDir2);
    });

    test("uninstalling one agent leaves the other intact", () => {
      const entry1 = makeAgent({ name: "keep-me", prompt: "Keep." });
      const bundle1 = makeBundle({ specDir: tempDir, entry: entry1 });

      const specDir2 = makeTempDir();
      const entry2 = makeAgent({ name: "remove-me", prompt: "Remove." });
      const bundle2 = makeBundle({ specDir: specDir2, entry: entry2 });

      const codexHome = join(tempDir, "codex-partial");
      installToCodex(bundle1, { codexHome });
      const result2 = installToCodex(bundle2, { codexHome });

      // Remove agent-b
      uninstallFromCodex(result2.manifest, codexHome);

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("# --- q-install: keep-me (start) ---");
      expect(toml).not.toContain("# --- q-install: remove-me (start) ---");
      expect(toml).toContain("Keep.");

      cleanupDir(specDir2);
    });
  });

  // =========================================================================
  // Claude Plugin Structure
  // =========================================================================
  describe("claude plugin structure", () => {

    test("plugin.json is created with correct metadata", () => {
      const entry = makeAgent({
        name: "struct-agent",
        description: "Structural test agent",
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-struct");
      installToClaude(bundle, { claudeHome });

      const pluginJson = join(
        claudeHome, "plugins", slugify(entry.name),
        ".claude-plugin", "plugin.json",
      );
      expect(existsSync(pluginJson)).toBe(true);
      const parsed = JSON.parse(readFileSync(pluginJson, "utf8"));
      expect(parsed.name).toBe(slugify(entry.name));
      expect(parsed.version).toBe("1.0.0");
    });

    test("skills directory contains subdirectories per skill", () => {
      const skill1 = makeSkill({ name: "sk-x", prompt: "X." });
      const skill2 = makeSkill({ name: "sk-y", prompt: "Y." });
      const entry = makeAgent({ name: "multi-sk", skills: ["sk-x", "sk-y"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill1, skill2] });

      const claudeHome = join(tempDir, "claude-multi-sk");
      installToClaude(bundle, { claudeHome });

      const skillsDir = join(claudeHome, "plugins", slugify(entry.name), "skills");
      expect(existsSync(join(skillsDir, "sk-x", "SKILL.md"))).toBe(true);
      expect(existsSync(join(skillsDir, "sk-y", "SKILL.md"))).toBe(true);
    });

    test("agents directory contains entry + subagents", () => {
      const sub = makeAgent({ name: "sub-struct", prompt: "Sub." });
      const entry = makeAgent({ name: "entry-struct" });
      const bundle = makeBundle({ specDir: tempDir, entry, subagents: [sub] });

      const claudeHome = join(tempDir, "claude-agents-dir");
      installToClaude(bundle, { claudeHome });

      const agentsDir = join(claudeHome, "plugins", slugify(entry.name), "agents");
      expect(existsSync(join(agentsDir, slugify(entry.name) + ".md"))).toBe(true);
      expect(existsSync(join(agentsDir, "sub-struct.md"))).toBe(true);
    });
  });

  // =========================================================================
  // Codex Structure
  // =========================================================================
  describe("codex structure", () => {

    test("skills directory uses skill.id for path", () => {
      const skill = makeSkill({ name: "My Cool Skill", prompt: "Cool." });
      const entry = makeAgent({ name: "id-test", skills: ["My Cool Skill"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-id");
      installToCodex(bundle, { codexHome });

      const expectedId = slugify("My Cool Skill");
      expect(existsSync(join(codexHome, "skills", expectedId, "SKILL.md"))).toBe(true);
    });

    test("config.toml references correct skill paths", () => {
      const skill = makeSkill({ name: "path-skill", prompt: "Path." });
      const entry = makeAgent({ name: "path-agent", skills: ["path-skill"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-path");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      const expectedPath = join(codexHome, "skills", "path-skill", "SKILL.md");
      expect(toml).toContain(expectedPath);
    });

    test("multi_agent feature is set when subagents exist", () => {
      const sub = makeAgent({ name: "codex-sub" });
      const entry = makeAgent({ name: "codex-parent" });
      const bundle = makeBundle({ specDir: tempDir, entry, subagents: [sub] });

      const codexHome = join(tempDir, "codex-multi-agent");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("multi_agent = true");
    });
  });

  // =========================================================================
  // Skill Invocation Modes
  // =========================================================================
  describe("skill invocation modes", () => {

    test("implicit=false is preserved in Claude install", () => {
      const skill = makeSkill({
        name: "no-implicit",
        prompt: "Not implicit.",
        invocation: { implicit: false },
        sourceKind: "skill",
      });
      const entry = makeAgent({ name: "inv-agent", skills: ["no-implicit"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-inv");
      installToClaude(bundle, { claudeHome });

      const skillMd = readFileSync(
        join(claudeHome, "plugins", slugify(entry.name), "skills", "no-implicit", "SKILL.md"),
        "utf8",
      );
      const doc = parseMarkdownDocument(skillMd);
      expect(doc.frontmatter["disable-model-invocation"]).toBe(true);
    });

    test("implicit=false creates policy in Codex openai.yaml", () => {
      const skill = makeSkill({
        name: "no-implicit-codex",
        prompt: "Not implicit in codex.",
        invocation: { implicit: false },
        sourceKind: "skill",
      });
      const entry = makeAgent({ name: "inv-codex", skills: ["no-implicit-codex"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-inv");
      installToCodex(bundle, { codexHome });

      const yamlPath = join(codexHome, "skills", "no-implicit-codex", "agents", "openai.yaml");
      expect(existsSync(yamlPath)).toBe(true);
      const meta = YAML.parse(readFileSync(yamlPath, "utf8"));
      expect(meta.policy?.allow_implicit_invocation).toBe(false);
    });

    test("user_invocable=false is preserved in Claude install", () => {
      const skill = makeSkill({
        name: "no-user",
        prompt: "Not user invocable.",
        invocation: { user_invocable: false },
      });
      const entry = makeAgent({ name: "inv-user", skills: ["no-user"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-no-user");
      installToClaude(bundle, { claudeHome });

      const skillMd = readFileSync(
        join(claudeHome, "plugins", slugify(entry.name), "skills", "no-user", "SKILL.md"),
        "utf8",
      );
      const doc = parseMarkdownDocument(skillMd);
      expect(doc.frontmatter["user-invocable"]).toBe(false);
    });

    test("claude-command sourceKind generates both skill and command in Claude", () => {
      const skill = makeSkill({
        name: "cmd-skill",
        prompt: "A command.",
        sourceKind: "claude-command",
        invocation: { implicit: false, user_invocable: true },
      });
      const entry = makeAgent({ name: "cmd-entry", skills: ["cmd-skill"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const claudeHome = join(tempDir, "claude-cmd");
      installToClaude(bundle, { claudeHome });

      const pluginRoot = join(claudeHome, "plugins", slugify(entry.name));
      // Both skill and command should exist
      expect(existsSync(join(pluginRoot, "skills", "cmd-skill", "SKILL.md"))).toBe(true);
      expect(existsSync(join(pluginRoot, "commands", "cmd-skill.md"))).toBe(true);
    });
  });

  // =========================================================================
  // Claude Hook Events Completeness
  // =========================================================================
  describe("claude hook events completeness", () => {

    test("all 25 Claude hook events are recognized", () => {
      const expectedEvents = [
        "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse",
        "PermissionRequest", "PostToolUse", "PostToolUseFailure", "Notification",
        "SubagentStart", "SubagentStop", "TaskCreated", "TaskCompleted",
        "Stop", "StopFailure", "TeammateIdle", "InstructionsLoaded",
        "ConfigChange", "CwdChanged", "FileChanged", "WorktreeCreate",
        "WorktreeRemove", "PreCompact", "PostCompact", "Elicitation",
        "ElicitationResult",
      ];
      expect([...ALL_CLAUDE_HOOK_EVENTS]).toEqual(expectedEvents);
    });

    test("all 5 Codex hook events are recognized", () => {
      const expectedEvents = [
        "SessionStart", "PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop",
      ];
      expect([...ALL_CODEX_HOOK_EVENTS]).toEqual(expectedEvents);
    });
  });

  // =========================================================================
  // Runtime Token Rewriting in Cross-Install
  // =========================================================================
  describe("runtime token rewriting", () => {

    test("${Q_BUNDLE_ROOT} is rewritten in Codex config", () => {
      const entry = makeAgent({
        name: "token-agent",
        codex: {
          some_path: "${Q_BUNDLE_ROOT}/scripts/run.sh",
        },
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-token");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // The token should be replaced with the actual specDir path
      expect(toml).toContain(tempDir);
      expect(toml).not.toContain("${Q_BUNDLE_ROOT}");
    });

    test("${CODEX_HOME} is rewritten in Codex config", () => {
      const entry = makeAgent({
        name: "home-token",
        codex: {
          cache_dir: "${CODEX_HOME}/cache",
        },
      });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-home-token");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain(codexHome);
      expect(toml).not.toContain("${CODEX_HOME}");
    });
  });

  // =========================================================================
  // MCP Startup Timeout Cross-Install (Runner-Level)
  // =========================================================================
  describe("MCP timeout cross-install", () => {

    test("startup_timeout_ms->sec conversion in Codex install", () => {
      const mcps: McpMap = {
        slow: {
          command: "npx",
          args: ["slow-server"],
          startup_timeout_ms: 30000,
        },
      };
      const entry = makeAgent({ name: "timeout-agent", mcps });
      const bundle = makeBundle({ specDir: tempDir, entry, mcps });

      const codexHome = join(tempDir, "codex-timeout");
      installToCodex(bundle, { codexHome });

      // The installer should pass ms through as-is (runner does the conversion)
      // but let's verify the value is in the config
      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      // startup_timeout_ms should be passed through to Codex
      expect(toml).toContain("30000");
    });
  });

  // =========================================================================
  // Cross-Install with Custom Name Override
  // =========================================================================
  describe("custom name override", () => {

    test("Claude install with name override uses custom name", () => {
      const entry = makeAgent({ name: "original-name" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const claudeHome = join(tempDir, "claude-name");
      const result = installToClaude(bundle, { claudeHome, name: "custom-name" });

      expect(result.manifest.name).toBe("custom-name");
      const pluginRoot = join(claudeHome, "plugins", "custom-name");
      expect(existsSync(pluginRoot)).toBe(true);
    });

    test("Codex install with name override uses custom name", () => {
      const entry = makeAgent({ name: "original-codex" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-name");
      const result = installToCodex(bundle, { codexHome, name: "custom-codex" });

      expect(result.manifest.name).toBe("custom-codex");
    });
  });

  // =========================================================================
  // Codex Hooks Feature Flag
  // =========================================================================
  describe("codex hooks feature flag", () => {

    test("codex_hooks feature is enabled when hooks are present", () => {
      const hooks: JsonishValue = {
        PreToolUse: [{ command: "echo pre" }],
      };
      const entry = makeAgent({ name: "flag-hooks", hooks });
      const bundle = makeBundle({ specDir: tempDir, entry, hooks });

      const codexHome = join(tempDir, "codex-flag");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("codex_hooks = true");
    });

    test("codex_hooks feature is NOT set when no hooks", () => {
      const entry = makeAgent({ name: "no-hooks" });
      const bundle = makeBundle({ specDir: tempDir, entry });

      const codexHome = join(tempDir, "codex-no-flag");
      installToCodex(bundle, { codexHome });

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).not.toContain("codex_hooks");
    });
  });

  // =========================================================================
  // Codex Skill Metadata (openai.yaml)
  // =========================================================================
  describe("codex skill metadata (openai.yaml)", () => {

    test("openai.yaml gets default_prompt", () => {
      const skill = makeSkill({ name: "meta-skill", prompt: "Meta." });
      const entry = makeAgent({ name: "meta-agent", skills: ["meta-skill"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-meta");
      installToCodex(bundle, { codexHome });

      const yamlPath = join(codexHome, "skills", "meta-skill", "agents", "openai.yaml");
      expect(existsSync(yamlPath)).toBe(true);
      const meta = YAML.parse(readFileSync(yamlPath, "utf8"));
      expect(meta.interface.default_prompt).toContain("meta-skill");
    });

    test("openai.yaml preserves explicit codex metadata", () => {
      const skill = makeSkill({
        name: "custom-meta",
        prompt: "Custom.",
        codex: {
          metadata: {
            interface: { display_name: "Custom Display" },
            policy: { max_tokens: 4096 },
          },
        },
      });
      const entry = makeAgent({ name: "custom-agent", skills: ["custom-meta"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-custom");
      installToCodex(bundle, { codexHome });

      const yamlPath = join(codexHome, "skills", "custom-meta", "agents", "openai.yaml");
      const meta = YAML.parse(readFileSync(yamlPath, "utf8"));
      expect(meta.interface.display_name).toBe("Custom Display");
      expect(meta.policy.max_tokens).toBe(4096);
    });

    test("short_description truncated to 64 chars", () => {
      const longDesc = "A".repeat(100);
      const skill = makeSkill({
        name: "long-desc",
        description: longDesc,
        prompt: "Long.",
      });
      const entry = makeAgent({ name: "long-agent", skills: ["long-desc"] });
      const bundle = makeBundle({ specDir: tempDir, entry, skills: [skill] });

      const codexHome = join(tempDir, "codex-long");
      installToCodex(bundle, { codexHome });

      const yamlPath = join(codexHome, "skills", "long-desc", "agents", "openai.yaml");
      const meta = YAML.parse(readFileSync(yamlPath, "utf8"));
      expect(meta.interface.short_description.length).toBe(64);
    });
  });

  // =========================================================================
  // Multiple Codex Installs to Same Home (Accumulation)
  // =========================================================================
  describe("codex accumulation", () => {

    test("installing 3 agents shares same config.toml without corruption", () => {
      const codexHome = join(tempDir, "codex-accum");
      const dirs: string[] = [];

      for (let i = 0; i < 3; i++) {
        const dir = makeTempDir();
        dirs.push(dir);
        const entry = makeAgent({ name: `agent-${i}`, prompt: `Agent ${i}.` });
        const bundle = makeBundle({ specDir: dir, entry });
        installToCodex(bundle, { codexHome });
      }

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      for (let i = 0; i < 3; i++) {
        expect(toml).toContain(`# --- q-install: agent-${i} (start) ---`);
        expect(toml).toContain(`# --- q-install: agent-${i} (end) ---`);
        expect(toml).toContain(`Agent ${i}.`);
      }

      for (const dir of dirs) cleanupDir(dir);
    });

    test("removing middle agent preserves first and last", () => {
      const codexHome = join(tempDir, "codex-middle");
      const dirs: string[] = [];
      const results: Array<{ manifest: InstallManifest }> = [];

      for (let i = 0; i < 3; i++) {
        const dir = makeTempDir();
        dirs.push(dir);
        const entry = makeAgent({ name: `mid-${i}`, prompt: `Mid ${i}.` });
        const bundle = makeBundle({ specDir: dir, entry });
        results.push(installToCodex(bundle, { codexHome }));
      }

      // Remove middle
      uninstallFromCodex(results[1].manifest, codexHome);

      const toml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(toml).toContain("# --- q-install: mid-0 (start) ---");
      expect(toml).not.toContain("# --- q-install: mid-1 (start) ---");
      expect(toml).toContain("# --- q-install: mid-2 (start) ---");

      for (const dir of dirs) cleanupDir(dir);
    });
  });

  // =========================================================================
  // Cross-Install Stress: Many Skills
  // =========================================================================
  describe("stress tests", () => {

    test("30 skills install to Claude without errors", () => {
      const skills: ResolvedSkill[] = [];
      for (let i = 0; i < 30; i++) {
        skills.push(makeSkill({ name: `stress-sk-${i}`, prompt: `Stress ${i}.` }));
      }
      const entry = makeAgent({ name: "stress-30", skills: skills.map(s => s.name) });
      const bundle = makeBundle({ specDir: tempDir, entry, skills });

      const claudeHome = join(tempDir, "claude-stress-30");
      const result = installToClaude(bundle, { claudeHome });
      expect(result.manifest.files.length).toBeGreaterThan(30);
    });

    test("30 skills install to Codex without errors", () => {
      const skills: ResolvedSkill[] = [];
      for (let i = 0; i < 30; i++) {
        skills.push(makeSkill({ name: `stress-codex-${i}`, prompt: `Stress ${i}.` }));
      }
      const entry = makeAgent({ name: "stress-codex-30", skills: skills.map(s => s.name) });
      const bundle = makeBundle({ specDir: tempDir, entry, skills });

      const codexHome = join(tempDir, "codex-stress-30");
      const result = installToCodex(bundle, { codexHome });
      expect(result.manifest.files.length).toBeGreaterThan(30);
    });

    test("5 subagents install to both harnesses", () => {
      const subs: ResolvedAgent[] = [];
      for (let i = 0; i < 5; i++) {
        subs.push(makeAgent({ name: `sub-stress-${i}`, prompt: `Sub ${i}.` }));
      }
      const entry = makeAgent({ name: "stress-subs" });
      const bundle = makeBundle({ specDir: tempDir, entry, subagents: subs });

      const claudeHome = join(tempDir, "claude-stress-subs");
      const codexHome = join(tempDir, "codex-stress-subs");
      installToClaude(bundle, { claudeHome });
      installToCodex(bundle, { codexHome });

      for (let i = 0; i < 5; i++) {
        expect(existsSync(join(claudeHome, "plugins", slugify(entry.name), "agents", `sub-stress-${i}.md`))).toBe(true);
        expect(existsSync(join(codexHome, "agents", `sub-stress-${i}.toml`))).toBe(true);
      }
    });
  });
});
