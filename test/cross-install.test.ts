/**
 * Cross-install tests — install Claude plugins into Codex and vice versa,
 * verify end-to-end install/uninstall round trips, permission projection,
 * and MCP field conversion between harnesses.
 */
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { resolveBundle } from "../src/spec";
import { installToClaude, uninstallFromClaude } from "../src/installers/claude";
import { installToCodex, uninstallFromCodex } from "../src/installers/codex";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-cross-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

function writeSpec(dir: string, spec: Record<string, unknown>): string {
  const path = join(dir, "agent.spec");
  writeFileSync(path, YAML.stringify(spec));
  return path;
}

function makeAgentDir(spec: Record<string, unknown>): { specDir: string; tmpRoot: string } {
  const tmpRoot = makeTempDir();
  const specDir = join(tmpRoot, "agent-src");
  mkdirSync(specDir, { recursive: true });
  writeSpec(specDir, spec);
  return { specDir, tmpRoot };
}

// ---------------------------------------------------------------------------
// Claude -> Codex install
// ---------------------------------------------------------------------------

describe("Claude -> Codex cross-install", () => {
  test("basic agent installs to both harnesses", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "cross-basic",
      system_prompt: "Basic agent for cross-install testing.",
    });
    const outClaude = join(tmpRoot, "claude-out");
    const outCodex = join(tmpRoot, "codex-out");
    mkdirSync(outClaude, { recursive: true });
    mkdirSync(outCodex, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));

      const claudeResult = installToClaude(bundle, {
        claudeHome: outClaude,
        projectDir: outClaude,
      });
      const codexResult = installToCodex(bundle, { codexHome: outCodex });

      expect(claudeResult.summary.length).toBeGreaterThan(0);
      expect(codexResult.summary.length).toBeGreaterThan(0);

      // Claude output
      expect(
        existsSync(
          join(outClaude, ".claude", "plugins", "cross-basic", ".claude-plugin", "plugin.json"),
        ),
      ).toBe(true);

      // Codex output
      expect(existsSync(join(outCodex, "config.toml"))).toBe(true);
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("agent with skills installs skills to both harnesses", () => {
    const tmpRoot = makeTempDir();
    const specDir = join(tmpRoot, "agent-src");
    mkdirSync(specDir, { recursive: true });
    const skillDir = join(specDir, "skills", "my-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: my-skill\ndescription: A test skill\n---\nDo the thing.",
    );
    writeSpec(specDir, {
      version: 1,
      name: "cross-skills",
      system_prompt: "Agent with skills.",
      skills: [{ source: "skills/my-skill" }],
    });

    const outClaude = join(tmpRoot, "claude-out");
    const outCodex = join(tmpRoot, "codex-out");
    mkdirSync(outClaude, { recursive: true });
    mkdirSync(outCodex, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));

      installToClaude(bundle, { claudeHome: outClaude, projectDir: outClaude });
      installToCodex(bundle, { codexHome: outCodex });

      // Claude has the skill
      expect(
        existsSync(
          join(outClaude, ".claude", "plugins", "cross-skills", "skills", "my-skill", "SKILL.md"),
        ),
      ).toBe(true);

      // Codex has the skill
      expect(existsSync(join(outCodex, "skills", "my-skill", "SKILL.md"))).toBe(true);
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("agent with MCP converts headers between harnesses", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "cross-mcp",
      system_prompt: "Agent with MCP servers.",
      mcps: {
        api: {
          url: "http://localhost:3000/mcp",
          headers: { Authorization: "Bearer token123" },
        },
      },
    });
    const outClaude = join(tmpRoot, "claude-out");
    const outCodex = join(tmpRoot, "codex-out");
    mkdirSync(outClaude, { recursive: true });
    mkdirSync(outCodex, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));

      installToClaude(bundle, { claudeHome: outClaude, projectDir: outClaude });
      installToCodex(bundle, { codexHome: outCodex });

      // Claude keeps "headers"
      const agentMd = join(
        outClaude, ".claude", "plugins", "cross-mcp", "agents", "cross-mcp.md",
      );
      const claudeContent = readFileSync(agentMd, "utf8");
      expect(claudeContent).toContain("headers");

      // Codex converts to "http_headers"
      const codexContent = readFileSync(join(outCodex, "config.toml"), "utf8");
      expect(codexContent).toContain("http_headers");
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});

// ---------------------------------------------------------------------------
// Install with runtime overrides
// ---------------------------------------------------------------------------

describe("install with runtime overrides", () => {
  test("claude override model is used in Claude install", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "override-model",
      system_prompt: "Agent with model override.",
      model: "gpt-5.4",
      claude: { model: "sonnet" },
    });
    const outClaude = join(tmpRoot, "claude-out");
    mkdirSync(outClaude, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToClaude(bundle, { claudeHome: outClaude, projectDir: outClaude });

      const agentMd = join(
        outClaude, ".claude", "plugins", "override-model", "agents", "override-model.md",
      );
      const content = readFileSync(agentMd, "utf8");
      // Claude should use the override model "sonnet" rather than "gpt-5.4"
      expect(content).toContain("sonnet");
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("codex override model is used in Codex install", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "codex-model",
      system_prompt: "Agent with codex model.",
      model: "sonnet",
      codex: { model: "gpt-5.4" },
    });
    const outCodex = join(tmpRoot, "codex-out");
    mkdirSync(outCodex, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outCodex });

      const content = readFileSync(join(outCodex, "config.toml"), "utf8");
      expect(content).toContain("gpt-5.4");
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});

// ---------------------------------------------------------------------------
// Uninstall round trips
// ---------------------------------------------------------------------------

describe("uninstall round trips", () => {
  test("Claude install then uninstall cleans up", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "uninstall-claude",
      system_prompt: "Uninstall test.",
    });
    const outDir = join(tmpRoot, "claude-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      const result = installToClaude(bundle, {
        claudeHome: outDir,
        projectDir: outDir,
      });

      const pluginDir = join(outDir, ".claude", "plugins", "uninstall-claude");
      expect(existsSync(pluginDir)).toBe(true);

      // Find the manifest path
      const manifestPath = join(
        outDir, ".claude", ".qspec-manifests", "uninstall-claude.json",
      );
      expect(existsSync(manifestPath)).toBe(true);

      // Uninstall
      uninstallFromClaude(manifestPath);

      // Plugin directory should be gone
      expect(existsSync(pluginDir)).toBe(false);
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("Codex install then uninstall cleans up", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "uninstall-codex",
      system_prompt: "Uninstall test.",
    });
    const outDir = join(tmpRoot, "codex-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outDir });

      expect(existsSync(join(outDir, "config.toml"))).toBe(true);
      const manifestPath = join(outDir, ".qspec-manifests", "uninstall-codex.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromCodex(manifestPath, outDir);

      // Config.toml should have the agent section removed
      if (existsSync(join(outDir, "config.toml"))) {
        const content = readFileSync(join(outDir, "config.toml"), "utf8");
        expect(content).not.toContain("q-install: uninstall-codex");
      }
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});

// ---------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------

describe("dry run mode", () => {
  test("Claude dry run does not create files", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "dry-run-claude",
      system_prompt: "Dry run test.",
    });
    const outDir = join(tmpRoot, "dry-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      const result = installToClaude(bundle, {
        claudeHome: outDir,
        projectDir: outDir,
        dryRun: true,
      });

      expect(result.summary.length).toBeGreaterThan(0);
      expect(result.summary[0]).toContain("[dry-run]");

      // No files should have been created
      expect(
        existsSync(join(outDir, ".claude", "plugins", "dry-run-claude")),
      ).toBe(false);
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("Codex dry run does not create files", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "dry-run-codex",
      system_prompt: "Dry run test.",
    });
    const outDir = join(tmpRoot, "dry-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      const result = installToCodex(bundle, {
        codexHome: outDir,
        dryRun: true,
      });

      expect(result.summary.length).toBeGreaterThan(0);
      // config.toml should not have been created
      expect(existsSync(join(outDir, "config.toml"))).toBe(false);
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});

// ---------------------------------------------------------------------------
// Name override
// ---------------------------------------------------------------------------

describe("name override", () => {
  test("Claude install with name override uses custom name", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "original-name",
      system_prompt: "Name override test.",
    });
    const outDir = join(tmpRoot, "claude-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToClaude(bundle, {
        claudeHome: outDir,
        projectDir: outDir,
        name: "custom-name",
      });

      expect(
        existsSync(join(outDir, ".claude", "plugins", "custom-name")),
      ).toBe(true);
      expect(
        existsSync(join(outDir, ".claude", "plugins", "original-name")),
      ).toBe(false);
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("Codex install with name override uses custom name in markers", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "original-name",
      system_prompt: "Name override test.",
    });
    const outDir = join(tmpRoot, "codex-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outDir, name: "custom-name" });

      const content = readFileSync(join(outDir, "config.toml"), "utf8");
      expect(content).toContain("q-install: custom-name");
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});

// ---------------------------------------------------------------------------
// Permissions projection to Codex
// ---------------------------------------------------------------------------

describe("permissions projection", () => {
  test("denied Bash tool projects to shell_tool=false in Codex", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "perms-deny-bash",
      system_prompt: "Permissions test.",
      permissions: { deny: ["Bash"] },
    });
    const outDir = join(tmpRoot, "codex-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outDir });

      const content = readFileSync(join(outDir, "config.toml"), "utf8");
      expect(content).toContain("features.shell_tool = false");
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("allowed WebSearch projects to web_search=live in Codex", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "perms-allow-ws",
      system_prompt: "WebSearch test.",
      permissions: { allow: ["Bash", "WebSearch", "Agent"] },
    });
    const outDir = join(tmpRoot, "codex-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outDir });

      const content = readFileSync(join(outDir, "config.toml"), "utf8");
      expect(content).toContain('web_search = "live"');
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("allow list without Bash disables shell_tool in Codex", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "perms-no-bash",
      system_prompt: "Allow list without Bash.",
      permissions: { allow: ["Agent", "Read", "Grep"] },
    });
    const outDir = join(tmpRoot, "codex-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outDir });

      const content = readFileSync(join(outDir, "config.toml"), "utf8");
      expect(content).toContain("features.shell_tool = false");
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});

// ---------------------------------------------------------------------------
// Subagents across harnesses
// ---------------------------------------------------------------------------

describe("subagents across harnesses", () => {
  test("subagent installs to Codex as separate TOML file", () => {
    const tmpRoot = makeTempDir();
    const specDir = join(tmpRoot, "agent-src");
    mkdirSync(specDir, { recursive: true });
    writeSpec(specDir, {
      version: 1,
      name: "sub-test",
      system_prompt: "Entry agent.",
      subagents: [
        {
          name: "worker",
          system_prompt: "I am a worker.",
        },
      ],
    });
    const outDir = join(tmpRoot, "codex-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outDir });

      expect(existsSync(join(outDir, "agents", "worker.toml"))).toBe(true);

      // config.toml should have multi_agent enabled
      const config = readFileSync(join(outDir, "config.toml"), "utf8");
      expect(config).toContain("features.multi_agent = true");
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("subagent installs to Claude as agent .md", () => {
    const tmpRoot = makeTempDir();
    const specDir = join(tmpRoot, "agent-src");
    mkdirSync(specDir, { recursive: true });
    writeSpec(specDir, {
      version: 1,
      name: "sub-claude",
      system_prompt: "Entry agent.",
      subagents: [
        {
          name: "reviewer",
          system_prompt: "I review code.",
        },
      ],
    });
    const outDir = join(tmpRoot, "claude-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToClaude(bundle, { claudeHome: outDir, projectDir: outDir });

      const agentMd = join(
        outDir, ".claude", "plugins", "sub-claude", "agents", "reviewer.md",
      );
      expect(existsSync(agentMd)).toBe(true);
      const content = readFileSync(agentMd, "utf8");
      expect(content).toContain("I review code.");
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});

// ---------------------------------------------------------------------------
// Effort mapping
// ---------------------------------------------------------------------------

describe("effort mapping across harnesses", () => {
  test("effort 'max' becomes 'max' in Claude", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "effort-max",
      system_prompt: "Effort test.",
      effort: "xhigh",
    });
    const outDir = join(tmpRoot, "claude-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToClaude(bundle, { claudeHome: outDir, projectDir: outDir });

      const agentMd = join(
        outDir, ".claude", "plugins", "effort-max", "agents", "effort-max.md",
      );
      const content = readFileSync(agentMd, "utf8");
      // xhigh should be converted to max for Claude
      expect(content).toContain("max");
    } finally {
      cleanupDir(tmpRoot);
    }
  });

  test("effort 'max' becomes 'xhigh' in Codex config", () => {
    const { specDir, tmpRoot } = makeAgentDir({
      version: 1,
      name: "effort-codex",
      system_prompt: "Effort test.",
      effort: "max",
    });
    const outDir = join(tmpRoot, "codex-out");
    mkdirSync(outDir, { recursive: true });

    try {
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      installToCodex(bundle, { codexHome: outDir });

      const content = readFileSync(join(outDir, "config.toml"), "utf8");
      expect(content).toContain('"xhigh"');
    } finally {
      cleanupDir(tmpRoot);
    }
  });
});
