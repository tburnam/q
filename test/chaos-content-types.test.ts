/**
 * CHAOS CONTENT-TYPE ISOLATION TESTS
 *
 * Tests every content type (skills, subagents, MCPs, permissions, hooks) in
 * isolation and in combination, verifying correct installation to both Claude
 * and Codex harnesses.
 */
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
import { join, resolve } from "node:path";
import YAML from "yaml";
import { parseMarkdownDocument, renderMarkdownDocument } from "../src/frontmatter";
import { installToClaude } from "../src/installers/claude";
import { installToCodex } from "../src/installers/codex";
import { resolveBundle } from "../src/spec";
import {
  extractClaudeHooks,
  extractCodexHooks,
  extractCodexNotifyCommand,
} from "../src/runtime-hooks";
import type { ResolvedBundle } from "../src/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "chaos-content-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Write an agent.spec YAML file and return its path. */
function writeSpec(dir: string, spec: Record<string, unknown>): string {
  mkdirSync(dir, { recursive: true });
  const specPath = join(dir, "agent.spec");
  writeFileSync(specPath, YAML.stringify(spec));
  return specPath;
}

/** Write a prompt file and return its path. */
function writePrompt(dir: string, filename: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const promptPath = join(dir, filename);
  writeFileSync(promptPath, content);
  return promptPath;
}

/** Write a SKILL.md file within a skill directory. */
function writeSkillMd(
  baseDir: string,
  skillName: string,
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const skillDir = join(baseDir, "skills", skillName);
  mkdirSync(skillDir, { recursive: true });
  const skillMd = join(skillDir, "SKILL.md");
  writeFileSync(skillMd, renderMarkdownDocument(frontmatter, body));
  return skillDir;
}

/** Write a command .md file (claude-command format). */
function writeCommandMd(
  baseDir: string,
  commandName: string,
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const commandsDir = join(baseDir, "commands");
  mkdirSync(commandsDir, { recursive: true });
  const cmdPath = join(commandsDir, `${commandName}.md`);
  writeFileSync(cmdPath, renderMarkdownDocument(frontmatter, body));
  return cmdPath;
}

/** Write a subagent .md file (claude-agent format). */
function writeAgentMd(
  baseDir: string,
  agentName: string,
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const agentsDir = join(baseDir, "agents");
  mkdirSync(agentsDir, { recursive: true });
  const agentPath = join(agentsDir, `${agentName}.md`);
  writeFileSync(agentPath, renderMarkdownDocument(frontmatter, body));
  return agentPath;
}

/** Write a subagent .toml file (codex-agent format). */
function writeAgentToml(
  baseDir: string,
  agentName: string,
  config: Record<string, unknown>,
): string {
  const agentsDir = join(baseDir, "agents");
  mkdirSync(agentsDir, { recursive: true });
  const agentPath = join(agentsDir, `${agentName}.toml`);
  // Simple TOML serializer for flat configs
  const lines: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === "string") {
      lines.push(`${key} = ${JSON.stringify(value)}`);
    } else if (typeof value === "number" || typeof value === "boolean") {
      lines.push(`${key} = ${value}`);
    }
  }
  writeFileSync(agentPath, lines.join("\n") + "\n");
  return agentPath;
}

/** Write a JSON file. */
function writeJson(dir: string, filename: string, data: unknown): string {
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, filename);
  writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n");
  return filePath;
}

/** Build a minimal valid agent spec and return {specPath, specDir}. */
function buildMinimalAgent(
  specDir: string,
  overrides: Record<string, unknown> = {},
): { specPath: string; specDir: string } {
  writePrompt(specDir, "prompt.md", "You are a helpful agent.");
  const spec = {
    version: 1,
    name: "test-agent",
    system_prompt_file: "prompt.md",
    ...overrides,
  };
  const specPath = writeSpec(specDir, spec);
  return { specPath, specDir };
}

/** Install a bundle to Claude and return result + paths. */
function claudeInstall(bundle: ResolvedBundle, projectDir: string) {
  return installToClaude(bundle, {
    claudeHome: projectDir,
    projectDir,
  });
}

/** Install a bundle to Codex and return result. */
function codexInstall(bundle: ResolvedBundle, codexHome: string) {
  return installToCodex(bundle, { codexHome });
}

/** Read and parse an installed SKILL.md */
function readInstalledSkillMd(path: string) {
  return parseMarkdownDocument(readFileSync(path, "utf8"));
}

/** Read installed agent .md */
function readInstalledAgentMd(path: string) {
  return parseMarkdownDocument(readFileSync(path, "utf8"));
}

// ---------------------------------------------------------------------------
// SKILLS IN ISOLATION
// ---------------------------------------------------------------------------

describe("SKILLS IN ISOLATION", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("agent with ONE skill (directory source) installs to Claude", () => {
    writeSkillMd(tmp, "my-skill", { name: "my-skill", description: "A skill" }, "Do the thing.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/my-skill" }],
    });
    const bundle = resolveBundle(specPath);
    const result = claudeInstall(bundle, claudeDir);

    const skillMd = join(claudeDir, ".claude", "plugins", "test-agent", "skills", "my-skill", "SKILL.md");
    expect(existsSync(skillMd)).toBe(true);
    const doc = readInstalledSkillMd(skillMd);
    expect(doc.frontmatter.name).toBe("my-skill");
    expect(doc.body).toContain("Do the thing.");
    expect(result.summary.some((l) => l.includes("Installed skill: my-skill"))).toBe(true);
  });

  test("agent with ONE skill (directory source) installs to Codex", () => {
    writeSkillMd(tmp, "my-skill", { name: "my-skill", description: "A skill" }, "Do the thing.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/my-skill" }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const skillMd = join(codexDir, "skills", "my-skill", "SKILL.md");
    expect(existsSync(skillMd)).toBe(true);
    expect(result.summary.some((l) => l.includes("Installed skill: my-skill"))).toBe(true);
  });

  test("agent with ONE skill (markdown command) installs to Claude", () => {
    writeCommandMd(tmp, "do-deploy", { description: "Deploy helper" }, "Run the deploy.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ name: "do-deploy", source: "commands/do-deploy.md" }],
    });
    const bundle = resolveBundle(specPath);
    const result = claudeInstall(bundle, claudeDir);

    // Should install as a skill AND as a command (user_invocable by default for .md commands)
    const skillMd = join(claudeDir, ".claude", "plugins", "test-agent", "skills", "do-deploy", "SKILL.md");
    expect(existsSync(skillMd)).toBe(true);

    const cmdMd = join(claudeDir, ".claude", "plugins", "test-agent", "commands", "do-deploy.md");
    expect(existsSync(cmdMd)).toBe(true);
    expect(result.summary.some((l) => l.includes("Installed command: /do-deploy"))).toBe(true);
  });

  test("agent with ONE skill (markdown command) installs to Codex", () => {
    writeCommandMd(tmp, "do-deploy", { description: "Deploy helper" }, "Run the deploy.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ name: "do-deploy", source: "commands/do-deploy.md" }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const skillMd = join(codexDir, "skills", "do-deploy", "SKILL.md");
    expect(existsSync(skillMd)).toBe(true);
  });

  test("agent with ONE skill (inline prompt) installs to Claude", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ name: "inline-skill", system_prompt: "Do inline things." }],
    });
    const bundle = resolveBundle(specPath);
    const result = claudeInstall(bundle, claudeDir);

    const skillMd = join(claudeDir, ".claude", "plugins", "test-agent", "skills", "inline-skill", "SKILL.md");
    expect(existsSync(skillMd)).toBe(true);
    const doc = readInstalledSkillMd(skillMd);
    expect(doc.body).toContain("Do inline things.");
  });

  test("agent with ONE skill (inline prompt) installs to Codex", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ name: "inline-skill", system_prompt: "Do inline things." }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const skillMd = join(codexDir, "skills", "inline-skill", "SKILL.md");
    expect(existsSync(skillMd)).toBe(true);
  });

  test("skill with frontmatter (name, description) propagated correctly", () => {
    writeSkillMd(
      tmp,
      "fancy",
      { name: "fancy", description: "A fancy skill with extra data" },
      "Fancy body.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/fancy" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].name).toBe("fancy");
    expect(bundle.skills[0].description).toBe("A fancy skill with extra data");

    const result = claudeInstall(bundle, claudeDir);
    const skillMd = join(claudeDir, ".claude", "plugins", "test-agent", "skills", "fancy", "SKILL.md");
    const doc = readInstalledSkillMd(skillMd);
    expect(doc.frontmatter.name).toBe("fancy");
    expect(doc.frontmatter.description).toBe("A fancy skill with extra data");
  });

  test("user-invocable skill installs as command in Claude", () => {
    writeSkillMd(
      tmp,
      "user-cmd",
      { name: "user-cmd", description: "Invoke me", "user-invocable": true },
      "I am a user command.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/user-cmd", invocation: { user_invocable: true } }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].invocation.user_invocable).toBe(true);

    const result = claudeInstall(bundle, claudeDir);
    const cmdMd = join(claudeDir, ".claude", "plugins", "test-agent", "commands", "user-cmd.md");
    expect(existsSync(cmdMd)).toBe(true);
  });

  test("implicit skill (not user-invocable) is NOT installed as command", () => {
    writeSkillMd(
      tmp,
      "background",
      { name: "background", description: "background skill" },
      "Background only.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/background" }],
    });
    const bundle = resolveBundle(specPath);
    // user_invocable is undefined by default for directory skills
    expect(bundle.skills[0].invocation.user_invocable).toBeUndefined();

    const result = claudeInstall(bundle, claudeDir);
    const cmdMd = join(claudeDir, ".claude", "plugins", "test-agent", "commands", "background.md");
    expect(existsSync(cmdMd)).toBe(false);
  });

  test("skill with allowed-tools in frontmatter propagated to Claude", () => {
    writeSkillMd(
      tmp,
      "tooled",
      { name: "tooled", description: "Has tools", "allowed-tools": ["Read", "Bash"] },
      "Use these tools.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/tooled" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].claude["allowed-tools"]).toEqual(["Read", "Bash"]);

    const result = claudeInstall(bundle, claudeDir);
    const skillMd = join(claudeDir, ".claude", "plugins", "test-agent", "skills", "tooled", "SKILL.md");
    const doc = readInstalledSkillMd(skillMd);
    expect(doc.frontmatter["allowed-tools"]).toEqual(["Read", "Bash"]);
  });

  test("skill with model override in frontmatter", () => {
    writeSkillMd(
      tmp,
      "modeled",
      { name: "modeled", description: "model skill", model: "opus" },
      "Use opus.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/modeled" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].claude.model).toBe("opus");
  });

  test("skill with context file references in frontmatter", () => {
    writeSkillMd(
      tmp,
      "contextual",
      {
        name: "contextual",
        description: "context skill",
        context: ["file1.md", "file2.md"],
      },
      "Context body.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/contextual" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].claude.context).toEqual(["file1.md", "file2.md"]);
  });

  test("1 skill installs correctly", () => {
    writeSkillMd(tmp, "s1", { name: "s1" }, "Skill 1");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/s1" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(1);
    claudeInstall(bundle, claudeDir);
  });

  test("5 skills install correctly", () => {
    const skills: Record<string, unknown>[] = [];
    for (let i = 1; i <= 5; i++) {
      writeSkillMd(tmp, `s${i}`, { name: `s${i}` }, `Skill ${i}`);
      skills.push({ source: `skills/s${i}` });
    }
    const { specPath } = buildMinimalAgent(tmp, { skills });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(5);

    const result = claudeInstall(bundle, claudeDir);
    for (let i = 1; i <= 5; i++) {
      const skillMd = join(claudeDir, ".claude", "plugins", "test-agent", "skills", `s${i}`, "SKILL.md");
      expect(existsSync(skillMd)).toBe(true);
    }
  });

  test("10 skills install correctly to Codex", () => {
    const skills: Record<string, unknown>[] = [];
    for (let i = 1; i <= 10; i++) {
      writeSkillMd(tmp, `s${i}`, { name: `s${i}` }, `Skill ${i}`);
      skills.push({ source: `skills/s${i}` });
    }
    const { specPath } = buildMinimalAgent(tmp, { skills });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(10);

    const result = codexInstall(bundle, codexDir);
    for (let i = 1; i <= 10; i++) {
      const skillMd = join(codexDir, "skills", `s${i}`, "SKILL.md");
      expect(existsSync(skillMd)).toBe(true);
    }
  });

  test("20 skills install correctly", () => {
    const skills: Record<string, unknown>[] = [];
    for (let i = 1; i <= 20; i++) {
      writeSkillMd(tmp, `s${i}`, { name: `s${i}` }, `Skill ${i}`);
      skills.push({ source: `skills/s${i}` });
    }
    const { specPath } = buildMinimalAgent(tmp, { skills });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(20);

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("skill with empty SKILL.md body (just frontmatter)", () => {
    const skillDir = join(tmp, "skills", "empty-body");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: empty-body\ndescription: empty\n---\n\n",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/empty-body" }],
    });
    const bundle = resolveBundle(specPath);
    // Body should be empty string (trimmed)
    expect(bundle.skills[0].prompt).toBe("");
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("skill with no frontmatter (just markdown body)", () => {
    const skillDir = join(tmp, "skills", "no-front");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "# Just a heading\n\nSome body.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/no-front" }],
    });
    const bundle = resolveBundle(specPath);
    // Name should fall back to the directory name
    expect(bundle.skills[0].name).toBe("no-front");
    expect(bundle.skills[0].prompt).toContain("Just a heading");
    claudeInstall(bundle, claudeDir);
  });

  test("skill with disable-model-invocation in frontmatter", () => {
    writeSkillMd(
      tmp,
      "no-implicit",
      { name: "no-implicit", "disable-model-invocation": true },
      "Only user can invoke.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/no-implicit" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].invocation.implicit).toBe(false);

    // When installed to Claude, frontmatter should reflect disable-model-invocation
    const result = claudeInstall(bundle, claudeDir);
    const skillMd = join(claudeDir, ".claude", "plugins", "test-agent", "skills", "no-implicit", "SKILL.md");
    const doc = readInstalledSkillMd(skillMd);
    expect(doc.frontmatter["disable-model-invocation"]).toBe(true);
  });

  test("skill name override from spec takes precedence over SKILL.md frontmatter", () => {
    writeSkillMd(tmp, "original", { name: "original" }, "Body.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ name: "renamed", source: "skills/original" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].name).toBe("renamed");
  });

  test("skill description override from spec takes precedence", () => {
    writeSkillMd(
      tmp,
      "desc-test",
      { name: "desc-test", description: "Original desc" },
      "Body.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/desc-test", description: "Overridden desc" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].description).toBe("Overridden desc");
  });

  test("inline skill without name gets auto-generated name", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      name: "my-bundle",
      skills: [{ system_prompt: "Inline one." }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].name).toBe("my-bundle-skill-1");
  });

  test("inline skill with custom claude overrides", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{
        name: "claude-special",
        system_prompt: "Special.",
        claude: { "allowed-tools": ["Read"], model: "haiku" },
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills[0].claude["allowed-tools"]).toEqual(["Read"]);
    expect(bundle.skills[0].claude.model).toBe("haiku");
  });

  test("codex skill metadata generated for directory skills", () => {
    writeSkillMd(tmp, "codex-meta", { name: "codex-meta", description: "Desc" }, "Body.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/codex-meta" }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);
    // Should have openai.yaml generated
    const openaiYaml = join(codexDir, "skills", "codex-meta", "agents", "openai.yaml");
    expect(existsSync(openaiYaml)).toBe(true);
    const meta = YAML.parse(readFileSync(openaiYaml, "utf8"));
    expect(meta.interface.display_name).toBe("codex-meta");
  });
});

// ---------------------------------------------------------------------------
// SUBAGENTS IN ISOLATION
// ---------------------------------------------------------------------------

describe("SUBAGENTS IN ISOLATION", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("agent with ONE subagent (.md Claude format) installs to Claude", () => {
    writeAgentMd(tmp, "helper", { description: "Helper agent" }, "You help with tasks.");
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/helper.md" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents.length).toBe(1);
    expect(bundle.subagents[0].name).toBe("helper");

    const result = claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "helper.md");
    expect(existsSync(agentMd)).toBe(true);
  });

  test("agent with ONE subagent (.md Claude format) installs to Codex", () => {
    writeAgentMd(tmp, "helper", { description: "Helper agent" }, "You help with tasks.");
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/helper.md" }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const agentToml = join(codexDir, "agents", "helper.toml");
    expect(existsSync(agentToml)).toBe(true);
    const contents = readFileSync(agentToml, "utf8");
    expect(contents).toContain("developer_instructions");
  });

  test("agent with ONE subagent (.toml Codex format) installs to Claude", () => {
    writeAgentToml(tmp, "codex-helper", {
      name: "codex-helper",
      description: "A Codex-native agent",
      instructions: "Help from Codex.",
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/codex-helper.toml" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents.length).toBe(1);
    expect(bundle.subagents[0].name).toBe("codex-helper");

    const result = claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "codex-helper.md");
    expect(existsSync(agentMd)).toBe(true);
  });

  test("agent with ONE subagent (.toml Codex format) installs to Codex", () => {
    writeAgentToml(tmp, "codex-helper", {
      name: "codex-helper",
      description: "A Codex-native agent",
      instructions: "Help from Codex.",
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/codex-helper.toml" }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const agentToml = join(codexDir, "agents", "codex-helper.toml");
    expect(existsSync(agentToml)).toBe(true);
  });

  test("agent with ONE subagent (inline definition) installs to Claude", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        name: "inline-agent",
        description: "An inline subagent",
        system_prompt: "I am inline.",
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].name).toBe("inline-agent");
    expect(bundle.subagents[0].prompt).toBe("I am inline.");

    const result = claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "inline-agent.md");
    expect(existsSync(agentMd)).toBe(true);
  });

  test("agent with ONE subagent (inline definition) installs to Codex", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        name: "inline-agent",
        description: "An inline subagent",
        system_prompt: "I am inline.",
      }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const agentToml = join(codexDir, "agents", "inline-agent.toml");
    expect(existsSync(agentToml)).toBe(true);
  });

  test("subagent with model override", () => {
    writeAgentMd(
      tmp,
      "modeled-agent",
      { description: "Modeled", model: "sonnet" },
      "I use sonnet.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/modeled-agent.md" }],
    });
    const bundle = resolveBundle(specPath);

    // Claude agent install
    const result = claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "modeled-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.model).toBe("sonnet");
  });

  test("subagent with its own skills reference - skills propagated", () => {
    writeSkillMd(tmp, "shared-skill", { name: "shared-skill" }, "Shared skill body.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/shared-skill" }],
      subagents: [{
        name: "skilled-agent",
        description: "Has skills",
        system_prompt: "I have skills.",
        skills: ["shared-skill"],
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].skills).toEqual(["shared-skill"]);

    claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "skilled-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.skills).toEqual(["shared-skill"]);
  });

  test("subagent referencing non-existent skill throws error", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        name: "bad-agent",
        description: "bad",
        system_prompt: "I reference nothing.",
        skills: ["nonexistent-skill"],
      }],
    });
    expect(() => resolveBundle(specPath)).toThrow("unknown skill");
  });

  test("5 subagents install correctly", () => {
    const subagents: Record<string, unknown>[] = [];
    for (let i = 1; i <= 5; i++) {
      writeAgentMd(tmp, `agent-${i}`, { description: `Agent ${i}` }, `Agent ${i} prompt.`);
      subagents.push({ source: `agents/agent-${i}.md` });
    }
    const { specPath } = buildMinimalAgent(tmp, { subagents });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents.length).toBe(5);

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    for (let i = 1; i <= 5; i++) {
      expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "agents", `agent-${i}.md`))).toBe(true);
      expect(existsSync(join(codexDir, "agents", `agent-${i}.toml`))).toBe(true);
    }
  });

  test("10 subagents install correctly", () => {
    const subagents: Record<string, unknown>[] = [];
    for (let i = 1; i <= 10; i++) {
      writeAgentMd(tmp, `agent-${i}`, { description: `Agent ${i}` }, `Agent ${i} prompt.`);
      subagents.push({ source: `agents/agent-${i}.md` });
    }
    const { specPath } = buildMinimalAgent(tmp, { subagents });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents.length).toBe(10);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("subagent without name gets auto-generated name", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        description: "Unnamed",
        system_prompt: "I have no name.",
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].name).toBe("subagent-1");
  });

  test("subagent inherits all bundle skills when skills not specified", () => {
    writeSkillMd(tmp, "s1", { name: "s1" }, "Skill 1");
    writeSkillMd(tmp, "s2", { name: "s2" }, "Skill 2");
    // FIXED: resolveClaudeAgentSource now defaults to all bundle skills when frontmatter.skills
    // is not specified, matching the behavior of .toml and inline subagent resolution paths.
    writeAgentMd(tmp, "inheritor", { description: "Inherits all" }, "I get all skills.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/s1" }, { source: "skills/s2" }],
      subagents: [{ source: "agents/inheritor.md" }],
    });
    const bundle = resolveBundle(specPath);
    // FIXED: .md subagent without frontmatter.skills now defaults to all bundle skills,
    // matching the behavior of .toml and inline subagent paths.
    expect(bundle.subagents[0].skills).toEqual(["s1", "s2"]);
  });

  test("subagent can restrict to subset of bundle skills", () => {
    writeSkillMd(tmp, "s1", { name: "s1" }, "Skill 1");
    writeSkillMd(tmp, "s2", { name: "s2" }, "Skill 2");
    writeSkillMd(tmp, "s3", { name: "s3" }, "Skill 3");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [
        { source: "skills/s1" },
        { source: "skills/s2" },
        { source: "skills/s3" },
      ],
      subagents: [{
        name: "picky-agent",
        description: "Only wants s1 and s3",
        system_prompt: "I am picky.",
        skills: ["s1", "s3"],
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].skills).toEqual(["s1", "s3"]);
  });

  test("codex subagent enables multi_agent feature", () => {
    writeAgentMd(tmp, "sub1", { description: "Sub" }, "Sub prompt.");
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/sub1.md" }],
    });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.multi_agent = true");
  });

  test("subagent with spec model override takes precedence", () => {
    writeAgentMd(
      tmp,
      "model-sub",
      { description: "Model test", model: "sonnet" },
      "Sonnet prompt.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        source: "agents/model-sub.md",
        model: "opus",
      }],
    });
    const bundle = resolveBundle(specPath);
    // spec-level model should win
    expect(bundle.subagents[0].model).toBe("opus");
  });
});

// ---------------------------------------------------------------------------
// MCPs IN ISOLATION
// ---------------------------------------------------------------------------

describe("MCPs IN ISOLATION", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("agent with ONE MCP (stdio type) installs to Claude", () => {
    writeJson(tmp, "mcps.json", {
      github: {
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps).toBeDefined();
    expect(bundle.mcps!.github).toBeDefined();

    const result = claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.mcpServers).toBeDefined();
    const mcps = doc.frontmatter.mcpServers as unknown[];
    expect(mcps.length).toBe(1);
  });

  test("agent with ONE MCP (stdio type) installs to Codex", () => {
    writeJson(tmp, "mcps.json", {
      github: {
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("mcp_servers");
    expect(configToml).toContain("github");
  });

  test("agent with ONE MCP (HTTP/SSE type) installs to Claude", () => {
    writeJson(tmp, "mcps.json", {
      devDocs: {
        transport: "streamable_http",
        url: "https://example.com/mcp",
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    const result = claudeInstall(bundle, claudeDir);

    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    const mcps = doc.frontmatter.mcpServers as unknown[];
    expect(mcps.length).toBe(1);
  });

  test("agent with ONE MCP (HTTP/SSE type) installs to Codex", () => {
    writeJson(tmp, "mcps.json", {
      devDocs: {
        transport: "streamable_http",
        url: "https://example.com/mcp",
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    const result = codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("devDocs");
    expect(configToml).toContain("https://example.com/mcp");
  });

  test("MCP with headers -> Claude format (headers), Codex format (http_headers)", () => {
    writeJson(tmp, "mcps.json", {
      authServer: {
        transport: "streamable_http",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer token123" },
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);

    // Claude install: should keep "headers"
    claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    const mcps = doc.frontmatter.mcpServers as Record<string, unknown>[];
    const authEntry = mcps.find((m) => typeof m === "object" && "authServer" in m) as Record<string, unknown> | undefined;
    expect(authEntry).toBeDefined();
    const authConfig = authEntry!.authServer as Record<string, unknown>;
    expect(authConfig.headers).toBeDefined();

    // Codex install: should convert to "http_headers"
    codexInstall(bundle, codexDir);
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("http_headers");
  });

  test("MCP with env vars", () => {
    writeJson(tmp, "mcps.json", {
      envServer: {
        transport: "stdio",
        command: "npx",
        args: ["-y", "some-server"],
        env: { API_KEY: "secret123", DB_URL: "postgresql://localhost" },
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.envServer.env).toEqual({
      API_KEY: "secret123",
      DB_URL: "postgresql://localhost",
    });

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("MCP with args", () => {
    writeJson(tmp, "mcps.json", {
      argServer: {
        transport: "stdio",
        command: "node",
        args: ["--experimental-fetch", "server.js", "--port", "3000"],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.argServer.args).toEqual([
      "--experimental-fetch",
      "server.js",
      "--port",
      "3000",
    ]);
  });

  test("multiple MCPs (3) install correctly", () => {
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
      server2: { transport: "stdio", command: "cmd2" },
      server3: { transport: "streamable_http", url: "https://example.com" },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(Object.keys(bundle.mcps!).length).toBe(3);

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect((doc.frontmatter.mcpServers as unknown[]).length).toBe(3);
  });

  test("5 MCPs install correctly to Codex", () => {
    const mcps: Record<string, unknown> = {};
    for (let i = 1; i <= 5; i++) {
      mcps[`server${i}`] = { transport: "stdio", command: `cmd${i}` };
    }
    writeJson(tmp, "mcps.json", mcps);
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(Object.keys(bundle.mcps!).length).toBe(5);

    codexInstall(bundle, codexDir);
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    for (let i = 1; i <= 5; i++) {
      expect(configToml).toContain(`server${i}`);
    }
  });

  test("MCP defined inline in agent.spec", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      mcps: {
        inlineServer: {
          transport: "stdio",
          command: "node",
          args: ["server.js"],
        },
      },
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.inlineServer).toBeDefined();
    expect(bundle.mcps!.inlineServer.command).toBe("node");

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("MCP defined in external mcps.json file", () => {
    writeJson(tmp, "mcps.json", {
      externalServer: { transport: "stdio", command: "ext-cmd" },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.externalServer.command).toBe("ext-cmd");
  });

  test("MCP with all possible fields populated", () => {
    writeJson(tmp, "mcps.json", {
      fullServer: {
        type: "stdio",
        transport: "stdio",
        command: "node",
        args: ["-e", "console.log('hi')"],
        env: { KEY: "val" },
        headers: { Auth: "Bearer x" },
        http_headers: { "X-Custom": "y" },
        cwd: "/tmp",
        url: "https://example.com",
        enabled: true,
        enabled_tools: ["tool1"],
        disabled_tools: ["tool2"],
        required: true,
        startup_timeout_ms: 5000,
        startup_timeout_sec: 5,
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.fullServer).toBeDefined();
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("MCP with only required fields (just command)", () => {
    writeJson(tmp, "mcps.json", {
      minimalServer: { command: "min-cmd" },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.minimalServer.command).toBe("min-cmd");
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("MCP with http_headers converts to headers for Claude", () => {
    writeJson(tmp, "mcps.json", {
      httpHeaderServer: {
        transport: "streamable_http",
        url: "https://example.com",
        http_headers: { "X-API-Key": "key123" },
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);

    claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    const mcps = doc.frontmatter.mcpServers as Record<string, unknown>[];
    const entry = mcps.find((m) => typeof m === "object" && "httpHeaderServer" in m) as Record<string, unknown> | undefined;
    if (entry) {
      const config = entry.httpHeaderServer as Record<string, unknown>;
      // buildClaudeMcpServers converts http_headers -> headers for Claude install.
      expect(config.headers).toBeDefined();
      expect(config.http_headers).toBeUndefined();
    }
  });

  test("MCP with nested mcpServers wrapper format", () => {
    writeJson(tmp, "mcps.json", {
      mcpServers: {
        wrappedServer: { transport: "stdio", command: "wrapped-cmd" },
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.wrappedServer).toBeDefined();
    expect(bundle.mcps!.wrappedServer.command).toBe("wrapped-cmd");
  });

  test("MCP with nested mcp_servers wrapper format", () => {
    writeJson(tmp, "mcps.json", {
      mcp_servers: {
        snakeServer: { transport: "stdio", command: "snake-cmd" },
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps!.snakeServer).toBeDefined();
  });

  test("empty MCP config handled gracefully", () => {
    writeJson(tmp, "mcps.json", {
      emptyServer: {},
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    // Empty config should still resolve
    expect(bundle.mcps!.emptyServer).toBeDefined();
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });
});

// ---------------------------------------------------------------------------
// PERMISSIONS IN ISOLATION
// ---------------------------------------------------------------------------

describe("PERMISSIONS IN ISOLATION", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("agent with allow list only installs to Claude", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Grep", "Glob"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.permissions!.allow).toEqual(["Read", "Grep", "Glob"]);
    claudeInstall(bundle, claudeDir);
  });

  test("agent with allow list only installs to Codex", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Grep", "Glob", "Bash"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    // Since Agent is not in allow list, multi_agent should be false
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.multi_agent = false");
  });

  test("agent with deny list only installs to Claude", () => {
    writeJson(tmp, "permissions.json", {
      deny: ["Bash(rm -rf *)"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.permissions!.deny).toEqual(["Bash(rm -rf *)"]);
    claudeInstall(bundle, claudeDir);
  });

  test("agent with deny list only installs to Codex", () => {
    writeJson(tmp, "permissions.json", {
      deny: ["Bash"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.shell_tool = false");
  });

  test("agent with both allow and deny installs to Claude", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Grep", "Bash"],
      deny: ["Bash(rm -rf *)"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.permissions!.allow).toEqual(["Read", "Grep", "Bash"]);
    expect(bundle.permissions!.deny).toEqual(["Bash(rm -rf *)"]);
    claudeInstall(bundle, claudeDir);
  });

  test("agent with both allow and deny installs to Codex", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Bash"],
      deny: ["Agent"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    // Agent is denied -> multi_agent should be false
    expect(configToml).toContain("features.multi_agent = false");
  });

  test("permissions with harness overrides (claude:{permissionMode})", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Read"],
      claude: { permissionMode: "acceptEdits" },
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);

    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.permissionMode).toBe("acceptEdits");
  });

  test("permissions with harness overrides (codex:{approval_policy})", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Read"],
      codex: { approval_policy: "full-auto" },
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain('approval_policy = "full-auto"');
  });

  test("permissions defined inline in agent.spec", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      permissions: {
        allow: ["Read", "Grep"],
        deny: ["Bash"],
      },
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.permissions!.allow).toEqual(["Read", "Grep"]);
    expect(bundle.permissions!.deny).toEqual(["Bash"]);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("Bash permission maps to shell_tool in Codex", () => {
    writeJson(tmp, "permissions.json", { deny: ["Bash"] });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.shell_tool = false");
  });

  test("Agent permission maps to multi_agent in Codex", () => {
    writeJson(tmp, "permissions.json", { deny: ["Agent"] });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.multi_agent = false");
  });

  test("WebSearch in allow list maps to web_search live in Codex", () => {
    writeJson(tmp, "permissions.json", { allow: ["WebSearch", "Bash", "Agent"] });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain('web_search = "live"');
  });

  test("WebSearch in deny list maps to web_search disabled in Codex", () => {
    writeJson(tmp, "permissions.json", { deny: ["WebSearch"] });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain('web_search = "disabled"');
  });

  test("empty permissions object produces no restrictions", () => {
    writeJson(tmp, "permissions.json", {});
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.permissions).toBeDefined();
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("allow with tool qualifiers like Bash(git:*) strips qualifiers for Codex", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Bash(git:*)", "Agent"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    // Bash(git:*) should be treated as Bash for codex feature mapping
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    // Bash is allowed, so shell_tool should not be false
    expect(configToml).not.toContain("features.shell_tool = false");
  });

  test("tool in both allow and deny: allow wins", () => {
    writeJson(tmp, "permissions.json", {
      allow: ["Bash"],
      deny: ["Bash"],
    });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    // Allow should win - shell_tool should NOT be false
    expect(configToml).not.toContain("features.shell_tool = false");
  });

  test("ViewImage in deny list maps to view_image false in Codex", () => {
    writeJson(tmp, "permissions.json", { deny: ["ViewImage"] });
    const { specPath } = buildMinimalAgent(tmp, { permissions: "permissions.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("tools.view_image = false");
  });
});

// ---------------------------------------------------------------------------
// HOOKS IN ISOLATION
// ---------------------------------------------------------------------------

describe("HOOKS IN ISOLATION", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("agent with ONLY lifecycle hooks (before_run, after_run)", () => {
    writeJson(tmp, "hooks.json", {
      before_run: [{ command: "echo before" }],
      after_run: [{ command: "echo after" }],
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);
    expect(bundle.hooks).toBeDefined();

    // Lifecycle hooks are handled at runtime, not in installed hooks
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("agent with ONLY event hooks (PreToolUse, SessionStart) to Claude", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          matcher: "Bash",
          hooks: [{ type: "command", command: "echo check bash" }],
        }],
        SessionStart: [{
          hooks: [{ type: "command", command: "echo session start" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const result = claudeInstall(bundle, claudeDir);
    // Hooks should be installed
    expect(result.summary.some((l) => l.includes("hooks"))).toBe(true);
  });

  test("agent with ONLY codex notify hook", () => {
    writeJson(tmp, "hooks.json", {
      codex: {
        notify: "echo done",
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const notify = extractCodexNotifyCommand(bundle.hooks, {
      bundleRoot: tmp,
      codexHome: codexDir,
    });
    expect(notify).toBeDefined();
    expect(notify!.length).toBeGreaterThan(0);
  });

  test("agent with shared + claude-specific hooks", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{
          hooks: [{ type: "command", command: "echo shared start" }],
        }],
      },
      claude: {
        hooks: {
          PostToolUse: [{
            matcher: "Edit",
            hooks: [{ type: "command", command: "echo claude post-edit" }],
          }],
        },
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const claudeHooks = extractClaudeHooks(bundle.hooks, {
      bundleRoot: tmp,
      claudePluginRoot: claudeDir,
    }) as Record<string, unknown>;
    expect(claudeHooks).toBeDefined();
    const hookMap = claudeHooks.hooks as Record<string, unknown>;
    expect(hookMap.SessionStart).toBeDefined();
    expect(hookMap.PostToolUse).toBeDefined();
  });

  test("agent with shared + codex-specific hooks", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{
          hooks: [{ type: "command", command: "echo shared start" }],
        }],
      },
      codex: {
        hooks: {
          UserPromptSubmit: [{
            hooks: [{ type: "command", command: "echo codex submit" }],
          }],
        },
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const codexHooks = extractCodexHooks(bundle.hooks, {
      bundleRoot: tmp,
      codexHome: codexDir,
    }) as Record<string, unknown>;
    expect(codexHooks).toBeDefined();
    const hookMap = codexHooks.hooks as Record<string, unknown>;
    expect(hookMap.SessionStart).toBeDefined();
    expect(hookMap.UserPromptSubmit).toBeDefined();
  });

  test("agent with all 5 shared hook events", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo 1" }] }],
        PreToolUse: [{ hooks: [{ type: "command", command: "echo 2" }] }],
        PostToolUse: [{ hooks: [{ type: "command", command: "echo 3" }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo 4" }] }],
        Stop: [{ hooks: [{ type: "command", command: "echo 5" }] }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const claudeHooks = extractClaudeHooks(bundle.hooks, {
      bundleRoot: tmp,
      claudePluginRoot: claudeDir,
    }) as Record<string, unknown>;
    const codexHooks = extractCodexHooks(bundle.hooks, {
      bundleRoot: tmp,
      codexHome: codexDir,
    }) as Record<string, unknown>;

    // Both harnesses should get all 5 shared events
    const claudeMap = claudeHooks.hooks as Record<string, unknown>;
    const codexMap = codexHooks.hooks as Record<string, unknown>;
    for (const event of ["SessionStart", "PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop"]) {
      expect(claudeMap[event]).toBeDefined();
      expect(codexMap[event]).toBeDefined();
    }
  });

  test("agent with Claude-only events filtered from Codex", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo shared" }] }],
        PostToolUseFailure: [{ hooks: [{ type: "command", command: "echo claude-only" }] }],
        Notification: [{ hooks: [{ type: "command", command: "echo notify" }] }],
        SubagentStart: [{ hooks: [{ type: "command", command: "echo subagent" }] }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const claudeHooks = extractClaudeHooks(bundle.hooks, {
      bundleRoot: tmp,
      claudePluginRoot: claudeDir,
    }) as Record<string, unknown>;
    const codexHooks = extractCodexHooks(bundle.hooks, {
      bundleRoot: tmp,
      codexHome: codexDir,
    }) as Record<string, unknown>;

    // Claude should have all events
    const claudeMap = claudeHooks.hooks as Record<string, unknown>;
    expect(claudeMap.SessionStart).toBeDefined();
    expect(claudeMap.PostToolUseFailure).toBeDefined();
    expect(claudeMap.Notification).toBeDefined();
    expect(claudeMap.SubagentStart).toBeDefined();

    // Codex should only have SessionStart (shared), not Claude-only events
    const codexMap = codexHooks.hooks as Record<string, unknown>;
    expect(codexMap.SessionStart).toBeDefined();
    expect(codexMap.PostToolUseFailure).toBeUndefined();
    expect(codexMap.Notification).toBeUndefined();
    expect(codexMap.SubagentStart).toBeUndefined();
  });

  test("hook with runtime token ${Q_BUNDLE_ROOT}", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{
          hooks: [{
            type: "command",
            command: "python3 ${Q_BUNDLE_ROOT}/scripts/start.py",
          }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const claudeHooks = extractClaudeHooks(bundle.hooks, {
      bundleRoot: "/my/bundle",
      claudePluginRoot: "/my/plugin",
    });
    const hookStr = JSON.stringify(claudeHooks);
    expect(hookStr).toContain("/my/bundle/scripts/start.py");
    expect(hookStr).not.toContain("${Q_BUNDLE_ROOT}");
  });

  test("hook with all token types", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{
            type: "command",
            command: "${AGENT_BUNDLE_ROOT}/a ${CLAUDE_PLUGIN_ROOT}/b ${Q_BUNDLE_ROOT}/c",
          }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const claudeHooks = extractClaudeHooks(bundle.hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/plugin",
    });
    const hookStr = JSON.stringify(claudeHooks);
    expect(hookStr).toContain("/bundle/a");
    expect(hookStr).toContain("/plugin/b");
    expect(hookStr).toContain("/bundle/c");
    expect(hookStr).not.toContain("${");
  });

  test("codex hooks installed to hooks.json file in Codex", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: "command", command: "echo check" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const hooksJsonPath = join(codexDir, "hooks.json");
    expect(existsSync(hooksJsonPath)).toBe(true);
    const hooks = JSON.parse(readFileSync(hooksJsonPath, "utf8"));
    expect(hooks.hooks.PreToolUse).toBeDefined();
  });

  test("codex notify from shared level", () => {
    writeJson(tmp, "hooks.json", {
      notify: { command: "echo done", args: ["--flag"] },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const notify = extractCodexNotifyCommand(bundle.hooks, {
      bundleRoot: tmp,
      codexHome: codexDir,
    });
    expect(notify).toBeDefined();
  });

  test("codex notify from codex-specific level overrides shared", () => {
    writeJson(tmp, "hooks.json", {
      notify: "echo shared-notify",
      codex: {
        notify: "echo codex-notify",
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const notify = extractCodexNotifyCommand(bundle.hooks, {
      bundleRoot: tmp,
      codexHome: codexDir,
    });
    expect(notify).toBeDefined();
    expect(notify!.join(" ")).toContain("codex-notify");
  });

  test("hooks installed into Claude plugin hooks/ directory", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          matcher: "Bash",
          hooks: [{ type: "command", command: "echo guard" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);
    const result = claudeInstall(bundle, claudeDir);

    const hooksJson = join(claudeDir, ".claude", "plugins", "test-agent", "hooks", "hooks.json");
    expect(existsSync(hooksJson)).toBe(true);
  });

  test("codex notify with argv array format", () => {
    writeJson(tmp, "hooks.json", {
      codex: {
        notify: ["python3", "${Q_BUNDLE_ROOT}/scripts/notify.py"],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);

    const notify = extractCodexNotifyCommand(bundle.hooks, {
      bundleRoot: "/bundle",
      codexHome: codexDir,
    });
    expect(notify).toEqual(["python3", "/bundle/scripts/notify.py"]);
  });

  test("codex hooks enable codex_hooks feature", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: "command", command: "echo check" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.codex_hooks = true");
  });
});

// ---------------------------------------------------------------------------
// COMBINATION TESTS: PAIRS
// ---------------------------------------------------------------------------

describe("COMBINATIONS: Pairs", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("Skills + Subagents (no MCPs, no hooks, no permissions)", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeAgentMd(tmp, "sub1", { description: "Sub agent" }, "Sub prompt.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      subagents: [{ source: "agents/sub1.md" }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(1);
    expect(bundle.subagents.length).toBe(1);

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    // Claude: skill + agent both installed
    expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "skills", "sk1", "SKILL.md"))).toBe(true);
    expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "agents", "sub1.md"))).toBe(true);

    // Codex: skill + agent both installed
    expect(existsSync(join(codexDir, "skills", "sk1", "SKILL.md"))).toBe(true);
    expect(existsSync(join(codexDir, "agents", "sub1.toml"))).toBe(true);
  });

  test("Skills + MCPs (no subagents, no hooks, no permissions)", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      mcps: "mcps.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "skills", "sk1", "SKILL.md"))).toBe(true);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.mcpServers).toBeDefined();
  });

  test("Skills + Hooks (no subagents, no MCPs, no permissions)", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: "command", command: "echo check" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      hooks: "hooks.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "skills", "sk1", "SKILL.md"))).toBe(true);
    expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "hooks", "hooks.json"))).toBe(true);
  });

  test("Skills + Permissions (no subagents, no MCPs, no hooks)", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Bash"],
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      permissions: "permissions.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("Subagents + MCPs", () => {
    writeAgentMd(tmp, "sub1", { description: "Sub agent" }, "Sub prompt.");
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/sub1.md" }],
      mcps: "mcps.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("Subagents + Hooks", () => {
    writeAgentMd(tmp, "sub1", { description: "Sub agent" }, "Sub prompt.");
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{
          hooks: [{ type: "command", command: "echo start" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/sub1.md" }],
      hooks: "hooks.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("Subagents + Permissions", () => {
    writeAgentMd(tmp, "sub1", { description: "Sub agent" }, "Sub prompt.");
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Agent"],
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/sub1.md" }],
      permissions: "permissions.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    // With Agent allowed and subagents present, multi_agent should be true
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.multi_agent = true");
  });

  test("MCPs + Hooks", () => {
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
    });
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: "command", command: "echo check" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      mcps: "mcps.json",
      hooks: "hooks.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("MCPs + Permissions", () => {
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
    });
    writeJson(tmp, "permissions.json", { allow: ["Read"] });
    const { specPath } = buildMinimalAgent(tmp, {
      mcps: "mcps.json",
      permissions: "permissions.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("Hooks + Permissions", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: "command", command: "echo check" }],
        }],
      },
    });
    writeJson(tmp, "permissions.json", { allow: ["Read", "Bash"] });
    const { specPath } = buildMinimalAgent(tmp, {
      hooks: "hooks.json",
      permissions: "permissions.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });
});

// ---------------------------------------------------------------------------
// COMBINATION TESTS: TRIPLES AND BEYOND
// ---------------------------------------------------------------------------

describe("COMBINATIONS: Triples and beyond", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("Skills + Subagents + MCPs", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeAgentMd(tmp, "sub1", { description: "Sub agent" }, "Sub prompt.");
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      subagents: [{ source: "agents/sub1.md" }],
      mcps: "mcps.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    // Verify all three content types installed
    expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "skills", "sk1", "SKILL.md"))).toBe(true);
    expect(existsSync(join(claudeDir, ".claude", "plugins", "test-agent", "agents", "sub1.md"))).toBe(true);
    const doc = readInstalledAgentMd(join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md"));
    expect(doc.frontmatter.mcpServers).toBeDefined();
  });

  test("Skills + Subagents + Hooks", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeAgentMd(tmp, "sub1", { description: "Sub agent" }, "Sub prompt.");
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{
          hooks: [{ type: "command", command: "echo start" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      subagents: [{ source: "agents/sub1.md" }],
      hooks: "hooks.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("Skills + Subagents + Permissions", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeAgentMd(tmp, "sub1", { description: "Sub agent" }, "Sub prompt.");
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Agent"],
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      subagents: [{ source: "agents/sub1.md" }],
      permissions: "permissions.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("Skills + MCPs + Hooks", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
    });
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: "command", command: "echo check" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      mcps: "mcps.json",
      hooks: "hooks.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("All five: Skills + Subagents + MCPs + Hooks + Permissions", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1", description: "Skill 1" }, "Skill body.");
    writeSkillMd(tmp, "sk2", { name: "sk2", description: "Skill 2" }, "Skill 2 body.");
    writeAgentMd(tmp, "sub1", { description: "Sub agent 1" }, "Sub 1 prompt.");
    writeAgentMd(tmp, "sub2", { description: "Sub agent 2" }, "Sub 2 prompt.");
    writeJson(tmp, "mcps.json", {
      server1: { transport: "stdio", command: "cmd1" },
      server2: { transport: "streamable_http", url: "https://example.com/mcp" },
    });
    writeJson(tmp, "hooks.json", {
      before_run: [{ command: "echo before" }],
      hooks: {
        SessionStart: [{
          hooks: [{ type: "command", command: "echo start" }],
        }],
        PreToolUse: [{
          matcher: "Bash",
          hooks: [{ type: "command", command: "echo guard" }],
        }],
      },
      claude: {
        hooks: {
          PostToolUse: [{
            matcher: "Edit",
            hooks: [{ type: "command", command: "echo post-edit" }],
          }],
        },
      },
      codex: {
        hooks: {
          UserPromptSubmit: [{
            hooks: [{ type: "command", command: "echo submit" }],
          }],
        },
        notify: "echo done",
      },
    });
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Grep", "Glob", "Bash", "Agent", "Edit", "Write"],
      deny: ["Bash(rm -rf *)"],
      claude: { permissionMode: "acceptEdits" },
      codex: { approval_policy: "on-request", sandbox_mode: "workspace-write" },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }, { source: "skills/sk2" }],
      subagents: [
        { source: "agents/sub1.md" },
        {
          name: "sub2",
          description: "Sub 2",
          system_prompt: "I am sub2.",
          skills: ["sk1"],
        },
      ],
      mcps: "mcps.json",
      hooks: "hooks.json",
      permissions: "permissions.json",
    });
    const bundle = resolveBundle(specPath);

    // Verify the bundle structure
    expect(bundle.skills.length).toBe(2);
    expect(bundle.subagents.length).toBe(2);
    expect(Object.keys(bundle.mcps!).length).toBe(2);
    expect(bundle.hooks).toBeDefined();
    expect(bundle.permissions).toBeDefined();
    expect(bundle.permissions!.allow!.length).toBe(7);

    // Claude install
    const claudeResult = claudeInstall(bundle, claudeDir);
    const pluginBase = join(claudeDir, ".claude", "plugins", "test-agent");
    expect(existsSync(join(pluginBase, "skills", "sk1", "SKILL.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "skills", "sk2", "SKILL.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "agents", "sub1.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "agents", "sub2.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "agents", "test-agent.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "hooks", "hooks.json"))).toBe(true);

    const entryDoc = readInstalledAgentMd(join(pluginBase, "agents", "test-agent.md"));
    expect(entryDoc.frontmatter.mcpServers).toBeDefined();
    expect(entryDoc.frontmatter.permissionMode).toBe("acceptEdits");
    expect(entryDoc.frontmatter.skills).toBeDefined();

    // Codex install
    const codexResult = codexInstall(bundle, codexDir);
    expect(existsSync(join(codexDir, "skills", "sk1", "SKILL.md"))).toBe(true);
    expect(existsSync(join(codexDir, "skills", "sk2", "SKILL.md"))).toBe(true);
    expect(existsSync(join(codexDir, "agents", "sub1.toml"))).toBe(true);
    expect(existsSync(join(codexDir, "config.toml"))).toBe(true);
    expect(existsSync(join(codexDir, "hooks.json"))).toBe(true);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("mcp_servers");
    expect(configToml).toContain("features.multi_agent = true");
    expect(configToml).toContain("features.codex_hooks = true");
    expect(configToml).toContain('approval_policy = "on-request"');
  });

  test("MINIMAL: just name and system_prompt (no skills, no nothing)", () => {
    const { specPath } = buildMinimalAgent(tmp);
    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(0);
    expect(bundle.subagents.length).toBe(0);
    expect(bundle.hooks).toBeUndefined();
    expect(bundle.permissions).toBeUndefined();
    expect(bundle.mcps).toBeUndefined();

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);

    // Claude should still have entry agent
    const entryMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    expect(existsSync(entryMd)).toBe(true);

    // Codex should still have config.toml with instructions
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("instructions");
  });

  test("MAXIMAL: every field populated, multiple of each", () => {
    // Skills: 3 different kinds
    writeSkillMd(tmp, "dir-skill", { name: "dir-skill", description: "Dir skill", "allowed-tools": ["Read"] }, "Dir skill body.");
    writeCommandMd(tmp, "cmd-skill", { description: "Cmd skill", "allowed-tools": ["Bash"] }, "Cmd skill body.");
    const skills = [
      { source: "skills/dir-skill" },
      { name: "cmd-skill", source: "commands/cmd-skill.md" },
      { name: "inline-skill", system_prompt: "Inline skill.", description: "Inline desc" },
    ];

    // Subagents: 3 different kinds
    writeAgentMd(tmp, "claude-sub", { description: "Claude format sub", model: "sonnet" }, "Claude sub prompt.");
    writeAgentToml(tmp, "codex-sub", {
      name: "codex-sub",
      description: "Codex format sub",
      instructions: "Codex sub prompt.",
      model: "gpt-5.4",
    });
    const subagents = [
      { source: "agents/claude-sub.md" },
      { source: "agents/codex-sub.toml" },
      {
        name: "inline-sub",
        description: "Inline subagent",
        system_prompt: "Inline sub prompt.",
        skills: ["dir-skill"],
      },
    ];

    // MCPs
    writeJson(tmp, "mcps.json", {
      stdioServer: { transport: "stdio", command: "cmd", args: ["--flag"] },
      httpServer: { transport: "streamable_http", url: "https://example.com/mcp", headers: { Auth: "token" } },
    });

    // Hooks
    writeJson(tmp, "hooks.json", {
      before_run: [{ command: "echo before" }],
      after_run: [{ command: "echo after" }],
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo shared-start" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo guard" }] }],
      },
      claude: {
        hooks: {
          PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "echo claude-post" }] }],
        },
      },
      codex: {
        notify: "echo codex-done",
        hooks: {
          UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo codex-submit" }] }],
        },
      },
    });

    // Permissions
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Grep", "Glob", "Bash", "Agent", "Edit", "Write", "WebSearch"],
      deny: ["Bash(rm -rf *)"],
      claude: { permissionMode: "acceptEdits" },
      codex: { approval_policy: "on-request" },
    });

    const { specPath } = buildMinimalAgent(tmp, {
      name: "maximal-agent",
      description: "An agent with everything",
      effort: "high",
      skills,
      subagents,
      mcps: "mcps.json",
      hooks: "hooks.json",
      permissions: "permissions.json",
      claude: {
        model: "opus",
        tools: ["Read", "Bash", "Edit", "Agent"],
        maxTurns: 50,
      },
      codex: {
        model: "gpt-5.4",
        sandbox_mode: "workspace-write",
      },
    });

    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(3);
    expect(bundle.subagents.length).toBe(3);
    expect(Object.keys(bundle.mcps!).length).toBe(2);

    // Claude install
    const claudeResult = claudeInstall(bundle, claudeDir);
    const pluginBase = join(claudeDir, ".claude", "plugins", "maximal-agent");
    expect(existsSync(join(pluginBase, ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(pluginBase, "skills", "dir-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "skills", "cmd-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "skills", "inline-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "commands", "cmd-skill.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "agents", "claude-sub.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "agents", "codex-sub.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "agents", "inline-sub.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "agents", "maximal-agent.md"))).toBe(true);
    expect(existsSync(join(pluginBase, "hooks", "hooks.json"))).toBe(true);

    const entryDoc = readInstalledAgentMd(join(pluginBase, "agents", "maximal-agent.md"));
    expect(entryDoc.frontmatter.model).toBe("opus");
    expect(entryDoc.frontmatter.permissionMode).toBe("acceptEdits");
    expect(entryDoc.frontmatter.mcpServers).toBeDefined();
    expect(entryDoc.frontmatter.skills).toBeDefined();
    expect(entryDoc.frontmatter.maxTurns).toBe(50);

    // Codex install
    const codexResult = codexInstall(bundle, codexDir);
    expect(existsSync(join(codexDir, "skills", "dir-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(codexDir, "skills", "cmd-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(codexDir, "skills", "inline-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(codexDir, "agents", "claude-sub.toml"))).toBe(true);
    expect(existsSync(join(codexDir, "agents", "codex-sub.toml"))).toBe(true);
    expect(existsSync(join(codexDir, "config.toml"))).toBe(true);
    expect(existsSync(join(codexDir, "hooks.json"))).toBe(true);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("features.multi_agent = true");
    expect(configToml).toContain("features.codex_hooks = true");
    expect(configToml).toContain('model = "gpt-5.4"');
  });
});

// ---------------------------------------------------------------------------
// CONTENT TYPE INTERACTIONS
// ---------------------------------------------------------------------------

describe("CONTENT TYPE INTERACTIONS", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("subagent that references parent agent skills", () => {
    writeSkillMd(tmp, "parent-skill", { name: "parent-skill" }, "Parent skill.");
    writeSkillMd(tmp, "other-skill", { name: "other-skill" }, "Other skill.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/parent-skill" }, { source: "skills/other-skill" }],
      subagents: [{
        name: "child-agent",
        description: "Child",
        system_prompt: "I use parent skills.",
        skills: ["parent-skill"],
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].skills).toEqual(["parent-skill"]);

    // Claude: child agent should list only parent-skill
    claudeInstall(bundle, claudeDir);
    const childMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "child-agent.md");
    const doc = readInstalledAgentMd(childMd);
    expect(doc.frontmatter.skills).toEqual(["parent-skill"]);
  });

  test("subagent with its own MCPs -> propagated to subagent", () => {
    writeAgentMd(tmp, "mcp-sub", { description: "MCP sub" }, "I have MCPs.");
    // mcps path is resolved relative to the subagent source file's directory
    // since the source is agents/mcp-sub.md, mcps path resolves relative to agents/
    writeJson(join(tmp, "agents"), "sub-mcps.json", {
      subServer: { transport: "stdio", command: "sub-cmd" },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        source: "agents/mcp-sub.md",
        mcps: "sub-mcps.json",
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].mcps).toBeDefined();
    expect(bundle.subagents[0].mcps!.subServer).toBeDefined();

    // Claude: subagent md should have mcpServers
    claudeInstall(bundle, claudeDir);
    const subMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "mcp-sub.md");
    const doc = readInstalledAgentMd(subMd);
    expect(doc.frontmatter.mcpServers).toBeDefined();

    // Codex: subagent toml should have mcp_servers
    codexInstall(bundle, codexDir);
    const subToml = readFileSync(join(codexDir, "agents", "mcp-sub.toml"), "utf8");
    expect(subToml).toContain("mcp_servers");
  });

  test("hooks that reference skill names in matchers", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill.");
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          matcher: "sk1",
          hooks: [{ type: "command", command: "echo skill-match" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      hooks: "hooks.json",
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);

    const hooksJson = join(claudeDir, ".claude", "plugins", "test-agent", "hooks", "hooks.json");
    expect(existsSync(hooksJson)).toBe(true);
    const hooks = JSON.parse(readFileSync(hooksJson, "utf8"));
    expect(JSON.stringify(hooks)).toContain("sk1");
  });

  test("permissions with MCP tool names like mcp__server__tool", () => {
    writeJson(tmp, "mcps.json", {
      myServer: { transport: "stdio", command: "cmd" },
    });
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "mcp__myServer__getThing"],
    });
    const { specPath } = buildMinimalAgent(tmp, {
      mcps: "mcps.json",
      permissions: "permissions.json",
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.permissions!.allow).toContain("mcp__myServer__getThing");
    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("subagent with own permissions", () => {
    writeAgentMd(tmp, "restricted-sub", { description: "Restricted" }, "Restricted sub.");
    // permissions path resolves relative to subagent source dir (agents/)
    writeJson(join(tmp, "agents"), "sub-perms.json", {
      allow: ["Read", "Grep"],
      deny: ["Bash"],
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        source: "agents/restricted-sub.md",
        permissions: "sub-perms.json",
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].permissions).toBeDefined();
    expect(bundle.subagents[0].permissions!.allow).toEqual(["Read", "Grep"]);
    expect(bundle.subagents[0].permissions!.deny).toEqual(["Bash"]);

    claudeInstall(bundle, claudeDir);
    codexInstall(bundle, codexDir);
  });

  test("subagent with own hooks", () => {
    writeAgentMd(tmp, "hooked-sub", { description: "Hooked" }, "Hooked sub.");
    // hooks path resolves relative to subagent source dir (agents/)
    writeJson(join(tmp, "agents"), "sub-hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: "command", command: "echo sub-hook" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        source: "agents/hooked-sub.md",
        hooks: "sub-hooks.json",
      }],
    });
    const bundle = resolveBundle(specPath);
    expect(bundle.subagents[0].hooks).toBeDefined();

    claudeInstall(bundle, claudeDir);
    const subMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "hooked-sub.md");
    const doc = readInstalledAgentMd(subMd);
    expect(doc.frontmatter.hooks).toBeDefined();
  });

  test("entry agent MCPs propagated to all entry-level outputs", () => {
    writeJson(tmp, "mcps.json", {
      globalServer: { transport: "stdio", command: "global-cmd" },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);

    claudeInstall(bundle, claudeDir);
    const entryMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(entryMd);
    expect(doc.frontmatter.mcpServers).toBeDefined();

    codexInstall(bundle, codexDir);
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("globalServer");
  });

  test("subagent does NOT inherit entry-level MCPs unless it is entry", () => {
    writeAgentMd(tmp, "non-mcp-sub", { description: "No MCPs" }, "No MCPs for me.");
    writeJson(tmp, "mcps.json", {
      entryServer: { transport: "stdio", command: "entry-cmd" },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      mcps: "mcps.json",
      subagents: [{ source: "agents/non-mcp-sub.md" }],
    });
    const bundle = resolveBundle(specPath);

    claudeInstall(bundle, claudeDir);
    const subMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "non-mcp-sub.md");
    const doc = readInstalledAgentMd(subMd);
    // Subagent should NOT have entry-level MCPs
    expect(doc.frontmatter.mcpServers).toBeUndefined();
  });

  test("entry hooks propagated only to entry agent in Claude", () => {
    writeAgentMd(tmp, "sub-no-hooks", { description: "No hooks" }, "No hooks for me.");
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{
          hooks: [{ type: "command", command: "echo entry-hook" }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, {
      hooks: "hooks.json",
      subagents: [{ source: "agents/sub-no-hooks.md" }],
    });
    const bundle = resolveBundle(specPath);

    claudeInstall(bundle, claudeDir);

    // Entry agent should have hooks
    const entryMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const entryDoc = readInstalledAgentMd(entryMd);
    expect(entryDoc.frontmatter.hooks).toBeDefined();

    // Subagent should NOT have entry-level hooks
    const subMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "sub-no-hooks.md");
    const subDoc = readInstalledAgentMd(subMd);
    expect(subDoc.frontmatter.hooks).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// EDGE CASES AND ERROR HANDLING
// ---------------------------------------------------------------------------

describe("EDGE CASES", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("agent without system_prompt or system_prompt_file throws", () => {
    const specPath = writeSpec(tmp, {
      version: 1,
      name: "no-prompt",
    });
    expect(() => resolveBundle(specPath)).toThrow("Missing system_prompt");
  });

  test("agent without name throws", () => {
    writePrompt(tmp, "prompt.md", "Prompt.");
    const specPath = writeSpec(tmp, {
      version: 1,
      system_prompt_file: "prompt.md",
    });
    expect(() => resolveBundle(specPath)).toThrow("must be a non-empty string");
  });

  test("agent without version throws", () => {
    writePrompt(tmp, "prompt.md", "Prompt.");
    const specPath = writeSpec(tmp, {
      name: "no-version",
      system_prompt_file: "prompt.md",
    });
    expect(() => resolveBundle(specPath)).toThrow("Missing numeric version");
  });

  test("skill referencing non-existent source throws", () => {
    const specPath = writeSpec(tmp, {
      version: 1,
      name: "bad-skill-ref",
      system_prompt: "Prompt.",
      skills: [{ source: "skills/nonexistent" }],
    });
    expect(() => resolveBundle(specPath)).toThrow("does not exist");
  });

  test("subagent referencing non-existent source throws", () => {
    const specPath = writeSpec(tmp, {
      version: 1,
      name: "bad-sub-ref",
      system_prompt: "Prompt.",
      subagents: [{ source: "agents/nonexistent.md" }],
    });
    expect(() => resolveBundle(specPath)).toThrow("does not exist");
  });

  test("skill directory without SKILL.md throws", () => {
    const skillDir = join(tmp, "skills", "missing-skillmd");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "readme.txt"), "Not a SKILL.md");
    const specPath = writeSpec(tmp, {
      version: 1,
      name: "missing-skillmd",
      system_prompt: "Prompt.",
      skills: [{ source: "skills/missing-skillmd" }],
    });
    expect(() => resolveBundle(specPath)).toThrow("missing SKILL.md");
  });

  test("inline skill without system_prompt throws", () => {
    const specPath = writeSpec(tmp, {
      version: 1,
      name: "bad-inline",
      system_prompt: "Prompt.",
      skills: [{ name: "no-prompt-skill" }],
    });
    expect(() => resolveBundle(specPath)).toThrow("needs source or system_prompt");
  });

  test("inline subagent without system_prompt throws", () => {
    const specPath = writeSpec(tmp, {
      version: 1,
      name: "bad-inline-sub",
      system_prompt: "Prompt.",
      subagents: [{ name: "no-prompt-sub" }],
    });
    expect(() => resolveBundle(specPath)).toThrow("needs source or system_prompt");
  });

  test("effort 'max' converts to 'xhigh' for Codex", () => {
    const { specPath } = buildMinimalAgent(tmp, { effort: "max" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain('model_reasoning_effort = "xhigh"');
  });

  test("effort 'xhigh' converts to 'max' for Claude", () => {
    const { specPath } = buildMinimalAgent(tmp, { effort: "xhigh" });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);

    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.effort).toBe("max");
  });

  test("claude model is used for Claude install but skipped for Codex", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      claude: { model: "opus" },
      codex: { model: "gpt-5.4" },
    });
    const bundle = resolveBundle(specPath);

    claudeInstall(bundle, claudeDir);
    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.model).toBe("opus");

    codexInstall(bundle, codexDir);
    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain('model = "gpt-5.4"');
    expect(configToml).not.toContain("opus");
  });

  test("codex model-like string (gpt-*) used as subagent model propagated correctly", () => {
    writeAgentMd(
      tmp,
      "gpt-sub",
      { description: "GPT sub", model: "gpt-5.4" },
      "GPT sub prompt.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{ source: "agents/gpt-sub.md" }],
    });
    const bundle = resolveBundle(specPath);
    // gpt-* model from claude agent md frontmatter should be picked up
    expect(bundle.subagents[0].model).toBe("gpt-5.4");
  });

  test("dry run produces no files", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill body.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
    });
    const bundle = resolveBundle(specPath);

    const result = installToClaude(bundle, { dryRun: true });
    expect(result.summary[0]).toContain("[dry-run]");
    // No plugin directory should be created
    expect(existsSync(join(claudeDir, ".claude", "plugins"))).toBe(false);
  });

  test("install with custom name override", () => {
    const { specPath } = buildMinimalAgent(tmp);
    const bundle = resolveBundle(specPath);

    const result = claudeInstall(bundle, claudeDir);
    // Default name should be slugified agent name
    expect(result.manifest.name).toBe("test-agent");

    const customResult = installToClaude(bundle, {
      claudeHome: claudeDir,
      name: "custom-name",
    });
    expect(customResult.manifest.name).toBe("custom-name");
    const pluginJson = join(claudeDir, "plugins", "custom-name", ".claude-plugin", "plugin.json");
    expect(existsSync(pluginJson)).toBe(true);
  });

  test("codex config.toml has agent section markers for clean uninstall", () => {
    const { specPath } = buildMinimalAgent(tmp, { name: "marker-test" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("# --- q-install: marker-test (start) ---");
    expect(configToml).toContain("# --- q-install: marker-test (end) ---");
  });

  test("reinstall replaces prior agent section in config.toml", () => {
    const { specPath } = buildMinimalAgent(tmp);
    const bundle = resolveBundle(specPath);

    codexInstall(bundle, codexDir);
    const config1 = readFileSync(join(codexDir, "config.toml"), "utf8");
    const startCount1 = (config1.match(/q-install: test-agent \(start\)/g) || []).length;
    expect(startCount1).toBe(1);

    // Install again
    codexInstall(bundle, codexDir);
    const config2 = readFileSync(join(codexDir, "config.toml"), "utf8");
    const startCount2 = (config2.match(/q-install: test-agent \(start\)/g) || []).length;
    expect(startCount2).toBe(1);
  });

  test("codex subagent with inline sub has developer_instructions", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      subagents: [{
        name: "dev-instr-sub",
        description: "Has dev instructions",
        system_prompt: "Dev instructions content.",
      }],
    });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const subToml = readFileSync(join(codexDir, "agents", "dev-instr-sub.toml"), "utf8");
    expect(subToml).toContain("developer_instructions");
    expect(subToml).toContain("Dev instructions content.");
  });

  test("claude passthrough keys (tools, disallowedTools, maxTurns, memory, background, isolation, color)", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      claude: {
        tools: ["Read", "Bash"],
        disallowedTools: ["Write"],
        maxTurns: 25,
        memory: true,
        background: true,
        isolation: "worktree",
        color: "blue",
      },
    });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);

    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    expect(doc.frontmatter.tools).toEqual(["Read", "Bash"]);
    expect(doc.frontmatter.disallowedTools).toEqual(["Write"]);
    expect(doc.frontmatter.maxTurns).toBe(25);
    expect(doc.frontmatter.memory).toBe(true);
    expect(doc.frontmatter.background).toBe(true);
    expect(doc.frontmatter.isolation).toBe("worktree");
    expect(doc.frontmatter.color).toBe("blue");
  });

  test("entry agent availability appendix includes correct info", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill.");
    writeAgentMd(tmp, "sub1", { description: "Sub 1" }, "Sub prompt.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      subagents: [{ source: "agents/sub1.md" }],
    });
    const bundle = resolveBundle(specPath);

    claudeInstall(bundle, claudeDir);
    const entryMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(entryMd);
    expect(doc.body).toContain("Entry agent: test-agent");
    expect(doc.body).toContain("Active agent: test-agent");
    expect(doc.body).toContain("Skills available: sk1");
    expect(doc.body).toContain("Subagents available: sub1");
  });

  test("subagent availability appendix shows None for subagents", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill.");
    writeAgentMd(tmp, "sub1", { description: "Sub 1" }, "Sub prompt.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }],
      subagents: [{ source: "agents/sub1.md" }],
    });
    const bundle = resolveBundle(specPath);

    claudeInstall(bundle, claudeDir);
    const subMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "sub1.md");
    const doc = readInstalledAgentMd(subMd);
    expect(doc.body).toContain("Subagents available: None");
  });
});

// ---------------------------------------------------------------------------
// SCALE TESTS
// ---------------------------------------------------------------------------

describe("SCALE TESTS", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("20 skills + 10 subagents + 5 MCPs + hooks + permissions", () => {
    // Skills
    const skills: Record<string, unknown>[] = [];
    for (let i = 1; i <= 20; i++) {
      writeSkillMd(tmp, `s${i}`, { name: `s${i}`, description: `Skill ${i}` }, `Skill ${i} body.`);
      skills.push({ source: `skills/s${i}` });
    }

    // Subagents
    const subagents: Record<string, unknown>[] = [];
    for (let i = 1; i <= 10; i++) {
      writeAgentMd(tmp, `agent-${i}`, { description: `Agent ${i}` }, `Agent ${i} prompt.`);
      subagents.push({ source: `agents/agent-${i}.md` });
    }

    // MCPs
    const mcps: Record<string, unknown> = {};
    for (let i = 1; i <= 5; i++) {
      mcps[`server${i}`] = { transport: "stdio", command: `cmd${i}` };
    }
    writeJson(tmp, "mcps.json", mcps);

    // Hooks
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo start" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo guard" }] }],
      },
    });

    // Permissions
    writeJson(tmp, "permissions.json", {
      allow: ["Read", "Bash", "Agent"],
    });

    const { specPath } = buildMinimalAgent(tmp, {
      skills,
      subagents,
      mcps: "mcps.json",
      hooks: "hooks.json",
      permissions: "permissions.json",
    });

    const bundle = resolveBundle(specPath);
    expect(bundle.skills.length).toBe(20);
    expect(bundle.subagents.length).toBe(10);

    // Claude install
    const claudeResult = claudeInstall(bundle, claudeDir);
    const pluginBase = join(claudeDir, ".claude", "plugins", "test-agent");
    for (let i = 1; i <= 20; i++) {
      expect(existsSync(join(pluginBase, "skills", `s${i}`, "SKILL.md"))).toBe(true);
    }
    for (let i = 1; i <= 10; i++) {
      expect(existsSync(join(pluginBase, "agents", `agent-${i}.md`))).toBe(true);
    }

    // Codex install
    const codexResult = codexInstall(bundle, codexDir);
    for (let i = 1; i <= 20; i++) {
      expect(existsSync(join(codexDir, "skills", `s${i}`, "SKILL.md"))).toBe(true);
    }
    for (let i = 1; i <= 10; i++) {
      expect(existsSync(join(codexDir, "agents", `agent-${i}.toml`))).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// CODEX-SPECIFIC SKILL CONFIG
// ---------------------------------------------------------------------------

describe("CODEX SKILL CONFIG", () => {
  let tmp: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(codexDir);
  });

  test("skills config includes bundled enabled and path references", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill 1.");
    writeSkillMd(tmp, "sk2", { name: "sk2" }, "Skill 2.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }, { source: "skills/sk2" }],
    });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain("skills.bundled.enabled = true");
    expect(configToml).toContain("SKILL.md");
  });

  test("disabled skill for subagent is marked enabled=false", () => {
    writeSkillMd(tmp, "sk1", { name: "sk1" }, "Skill 1.");
    writeSkillMd(tmp, "sk2", { name: "sk2" }, "Skill 2.");
    writeAgentMd(tmp, "picky-sub", { description: "Picky" }, "Only sk1.");
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/sk1" }, { source: "skills/sk2" }],
      subagents: [{
        source: "agents/picky-sub.md",
        skills: ["sk1"],
      }],
    });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    // The subagent toml should reference skills with enabled flags
    const subToml = readFileSync(join(codexDir, "agents", "picky-sub.toml"), "utf8");
    // sk2 should be enabled=false for this subagent
    expect(subToml).toContain("enabled = false");
  });

  test("codex skill with implicit=false sets allow_implicit_invocation=false", () => {
    writeSkillMd(
      tmp,
      "no-implicit",
      { name: "no-implicit", "disable-model-invocation": true },
      "No implicit.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/no-implicit" }],
    });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const openaiYaml = join(codexDir, "skills", "no-implicit", "agents", "openai.yaml");
    expect(existsSync(openaiYaml)).toBe(true);
    const meta = YAML.parse(readFileSync(openaiYaml, "utf8"));
    expect(meta.policy.allow_implicit_invocation).toBe(false);
  });

  test("codex skill metadata has interface fields", () => {
    writeSkillMd(
      tmp,
      "rich-skill",
      { name: "rich-skill", description: "A rich skill" },
      "Rich skill body.",
    );
    const { specPath } = buildMinimalAgent(tmp, {
      skills: [{ source: "skills/rich-skill" }],
    });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const openaiYaml = join(codexDir, "skills", "rich-skill", "agents", "openai.yaml");
    const meta = YAML.parse(readFileSync(openaiYaml, "utf8"));
    expect(meta.interface.display_name).toBe("rich-skill");
    expect(meta.interface.short_description).toBe("A rich skill");
    expect(meta.interface.default_prompt).toContain("rich-skill");
  });
});

// ---------------------------------------------------------------------------
// FRONTMATTER PARSING EDGE CASES
// ---------------------------------------------------------------------------

describe("FRONTMATTER EDGE CASES", () => {
  test("parseMarkdownDocument with BOM", () => {
    const doc = parseMarkdownDocument("\uFEFF---\nname: test\n---\n\nBody.");
    expect(doc.frontmatter.name).toBe("test");
    expect(doc.body).toBe("Body.");
  });

  test("parseMarkdownDocument with CRLF line endings", () => {
    const doc = parseMarkdownDocument("---\r\nname: test\r\n---\r\n\r\nBody.");
    expect(doc.frontmatter.name).toBe("test");
    expect(doc.body).toBe("Body.");
  });

  test("parseMarkdownDocument with no frontmatter delimiter end", () => {
    const doc = parseMarkdownDocument("---\nname: test\nno end delimiter");
    // Should treat as no frontmatter
    expect(doc.frontmatter).toEqual({});
    expect(doc.body).toContain("---");
  });

  test("parseMarkdownDocument with empty content", () => {
    const doc = parseMarkdownDocument("");
    expect(doc.frontmatter).toEqual({});
    expect(doc.body).toBe("");
  });

  test("renderMarkdownDocument round-trips through parse", () => {
    const original = { name: "test", description: "A test" };
    const body = "Test body content.";
    const rendered = renderMarkdownDocument(original, body);
    const parsed = parseMarkdownDocument(rendered);
    expect(parsed.frontmatter.name).toBe("test");
    expect(parsed.frontmatter.description).toBe("A test");
    expect(parsed.body).toBe("Test body content.");
  });

  test("skill with YAML list in allowed-tools frontmatter", () => {
    const skillDir = join(tmp, "skills", "yaml-list-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      '---\nname: yaml-list-skill\nallowed-tools:\n  - Read\n  - Bash\n  - "Edit"\n---\n\nBody.',
    );
    const tmp2 = makeTempDir();
    try {
      // Copy skill dir to test temp
      mkdirSync(join(tmp2, "skills", "yaml-list-skill"), { recursive: true });
      writeFileSync(
        join(tmp2, "skills", "yaml-list-skill", "SKILL.md"),
        '---\nname: yaml-list-skill\nallowed-tools:\n  - Read\n  - Bash\n  - "Edit"\n---\n\nBody.',
      );
      const { specPath } = buildMinimalAgent(tmp2, {
        skills: [{ source: "skills/yaml-list-skill" }],
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.skills[0].claude["allowed-tools"]).toEqual(["Read", "Bash", "Edit"]);
    } finally {
      cleanupDir(tmp2);
    }
  });

  let tmp: string;
  beforeEach(() => {
    tmp = makeTempDir();
  });
  afterEach(() => {
    cleanupDir(tmp);
  });
});

// ---------------------------------------------------------------------------
// RUNTIME TOKEN REWRITING
// ---------------------------------------------------------------------------

describe("RUNTIME TOKEN REWRITING", () => {
  let tmp: string;
  let claudeDir: string;
  let codexDir: string;

  beforeEach(() => {
    tmp = makeTempDir();
    claudeDir = makeTempDir();
    codexDir = makeTempDir();
  });

  afterEach(() => {
    cleanupDir(tmp);
    cleanupDir(claudeDir);
    cleanupDir(codexDir);
  });

  test("${AGENT_BUNDLE_ROOT} rewritten in MCP command for Claude", () => {
    writeJson(tmp, "mcps.json", {
      localServer: {
        transport: "stdio",
        command: "${AGENT_BUNDLE_ROOT}/bin/server",
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);

    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    const mcpStr = JSON.stringify(doc.frontmatter.mcpServers);
    expect(mcpStr).toContain(tmp); // Should be rewritten to actual bundle root
    expect(mcpStr).not.toContain("${AGENT_BUNDLE_ROOT}");
  });

  test("${Q_BUNDLE_ROOT} rewritten in Codex config", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        PreToolUse: [{
          hooks: [{
            type: "command",
            command: "${Q_BUNDLE_ROOT}/scripts/check.py",
          }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const hooksJson = JSON.parse(readFileSync(join(codexDir, "hooks.json"), "utf8"));
    const hookStr = JSON.stringify(hooksJson);
    expect(hookStr).toContain(tmp);
    expect(hookStr).not.toContain("${Q_BUNDLE_ROOT}");
  });

  test("${CODEX_HOME} rewritten in Codex config", () => {
    const { specPath } = buildMinimalAgent(tmp, {
      codex: {
        some_path: "${CODEX_HOME}/data/store",
      },
    });
    const bundle = resolveBundle(specPath);
    codexInstall(bundle, codexDir);

    const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
    expect(configToml).toContain(codexDir);
    expect(configToml).not.toContain("${CODEX_HOME}");
  });

  test("${CLAUDE_PLUGIN_ROOT} rewritten in Claude install", () => {
    writeJson(tmp, "hooks.json", {
      hooks: {
        SessionStart: [{
          hooks: [{
            type: "command",
            command: "${CLAUDE_PLUGIN_ROOT}/scripts/init.py",
          }],
        }],
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { hooks: "hooks.json" });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);

    const hooksJson = join(claudeDir, ".claude", "plugins", "test-agent", "hooks", "hooks.json");
    const hooks = JSON.parse(readFileSync(hooksJson, "utf8"));
    const hookStr = JSON.stringify(hooks);
    // Should be rewritten to the claude plugin root path
    expect(hookStr).not.toContain("${CLAUDE_PLUGIN_ROOT}");
    expect(hookStr).toContain("plugins/test-agent/scripts/init.py");
  });

  test("MCP cwd rewritten with runtime tokens", () => {
    writeJson(tmp, "mcps.json", {
      cwdServer: {
        transport: "stdio",
        command: "node",
        args: ["server.js"],
        cwd: "${Q_BUNDLE_ROOT}/mcp-workspace",
      },
    });
    const { specPath } = buildMinimalAgent(tmp, { mcps: "mcps.json" });
    const bundle = resolveBundle(specPath);
    claudeInstall(bundle, claudeDir);

    const agentMd = join(claudeDir, ".claude", "plugins", "test-agent", "agents", "test-agent.md");
    const doc = readInstalledAgentMd(agentMd);
    const mcpStr = JSON.stringify(doc.frontmatter.mcpServers);
    expect(mcpStr).not.toContain("${Q_BUNDLE_ROOT}");
    expect(mcpStr).toContain("mcp-workspace");
  });
});
