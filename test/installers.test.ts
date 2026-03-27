import { describe, expect, test } from "bun:test";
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
import { parseMarkdownDocument } from "../src/frontmatter";
import { installToClaude, uninstallFromClaude } from "../src/installers/claude";
import { installToCodex, uninstallFromCodex } from "../src/installers/codex";
import { resolveBundle } from "../src/spec";
import { rawSourceToBundle, resolveRawSource } from "../src/raw-source";

const repoRoot = process.cwd();

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-installer-test-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

const swBundle = () =>
  resolveBundle(resolve(repoRoot, "examples/agents/software-engineer/agent.spec"));

const webBundle = () =>
  resolveBundle(resolve(repoRoot, "examples/agents/web-engineer/agent.spec"));

// ---------------------------------------------------------------------------
// Claude install: skills
// ---------------------------------------------------------------------------

describe("Claude install: skills", () => {
  test("writes skills with correct SKILL.md frontmatter", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const skillMdPath = join(
        tmp, ".claude", "plugins", "software-engineer",
        "skills", "implementation-playbook", "SKILL.md",
      );
      expect(existsSync(skillMdPath)).toBe(true);

      const doc = parseMarkdownDocument(readFileSync(skillMdPath, "utf8"));
      expect(doc.frontmatter.name).toBe("implementation-playbook");
      expect(doc.body.length).toBeGreaterThan(0);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("writes all skills in the bundle", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const skillCount = bundle.skills.length;
      const installedSkillLines = result.summary.filter(l => l.startsWith("Installed skill:"));
      expect(installedSkillLines.length).toBe(skillCount);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Claude install: plugin.json
// ---------------------------------------------------------------------------

describe("Claude install: plugin.json", () => {
  test("creates .claude-plugin/plugin.json", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const pluginJsonPath = join(
        tmp, ".claude", "plugins", "software-engineer",
        ".claude-plugin", "plugin.json",
      );
      expect(existsSync(pluginJsonPath)).toBe(true);

      const json = JSON.parse(readFileSync(pluginJsonPath, "utf8"));
      expect(json.name).toBe("software-engineer");
      expect(json.version).toBe("1.0.0");
      expect(typeof json.description).toBe("string");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Claude install: commands
// ---------------------------------------------------------------------------

describe("Claude install: commands", () => {
  test("writes commands for user-invocable skills", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const commandsDir = join(
        tmp, ".claude", "plugins", "software-engineer", "commands",
      );
      // ship-release should be a command
      const shipCmd = join(commandsDir, "ship-release.md");
      expect(existsSync(shipCmd)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Claude install: subagents
// ---------------------------------------------------------------------------

describe("Claude install: subagents", () => {
  test("writes subagents as .md files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const agentsDir = join(
        tmp, ".claude", "plugins", "software-engineer", "agents",
      );
      expect(existsSync(agentsDir)).toBe(true);

      const agentFiles = readdirSync(agentsDir).filter(f => f.endsWith(".md"));
      // Should have subagents + entry agent
      expect(agentFiles.length).toBe(bundle.subagents.length + 1);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("entry agent md includes skills and availability appendix", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const entryFile = join(
        tmp, ".claude", "plugins", "software-engineer",
        "agents", "software-engineer.md",
      );
      expect(existsSync(entryFile)).toBe(true);

      const doc = parseMarkdownDocument(readFileSync(entryFile, "utf8"));
      expect(doc.frontmatter.skills).toBeDefined();
      expect(doc.body).toContain("Entry agent: software-engineer");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Claude install: manifest
// ---------------------------------------------------------------------------

describe("Claude install: manifest", () => {
  test("writes install manifest to .qspec-manifests/", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      expect(result.manifest.harness).toBe("claude");
      expect(result.manifest.name).toBe("software-engineer");
      expect(result.manifest.files.length).toBeGreaterThan(0);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Claude uninstall
// ---------------------------------------------------------------------------

describe("Claude uninstall", () => {
  test("removes all installed files and manifest", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      const pluginDir = join(tmp, "plugins", "software-engineer");
      expect(existsSync(pluginDir)).toBe(true);

      uninstallFromClaude(manifestPath);

      expect(existsSync(pluginDir)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("throws for non-existent manifest", () => {
    expect(() =>
      uninstallFromClaude("/nonexistent/path/manifest.json"),
    ).toThrow("Manifest not found");
  });
});

// ---------------------------------------------------------------------------
// Claude install: dry run
// ---------------------------------------------------------------------------

describe("Claude install: dry run", () => {
  test("dry run does not create files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, {
        claudeHome: tmp,
        projectDir: tmp,
        dryRun: true,
      });
      expect(result.summary[0]).toContain("[dry-run]");
      // No plugin directory should be created
      expect(existsSync(join(tmp, ".claude", "plugins", "software-engineer"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Claude install: name override
// ---------------------------------------------------------------------------

describe("Claude install: name override", () => {
  test("uses overridden name for plugin directory", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, {
        claudeHome: tmp,
        name: "my-custom-name",
      });
      expect(result.manifest.name).toBe("my-custom-name");
      const pluginDir = join(tmp, "plugins", "my-custom-name");
      expect(existsSync(pluginDir)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Codex install: skills
// ---------------------------------------------------------------------------

describe("Codex install: skills", () => {
  test("installs skills with SKILL.md", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const skillsDir = join(tmp, "skills");
      expect(existsSync(skillsDir)).toBe(true);

      const skillDirs = readdirSync(skillsDir);
      expect(skillDirs.length).toBeGreaterThan(0);

      const firstSkill = skillDirs[0];
      expect(existsSync(join(skillsDir, firstSkill, "SKILL.md"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("generates openai.yaml metadata", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const skillsDir = join(tmp, "skills");
      const skillDirs = readdirSync(skillsDir);
      const hasYaml = skillDirs.some(dir =>
        existsSync(join(skillsDir, dir, "agents", "openai.yaml")),
      );
      expect(hasYaml).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Codex install: subagents
// ---------------------------------------------------------------------------

describe("Codex install: subagents", () => {
  test("installs subagents as .toml files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const agentsDir = join(tmp, "agents");
      expect(existsSync(agentsDir)).toBe(true);

      const tomlFiles = readdirSync(agentsDir).filter(f => f.endsWith(".toml"));
      expect(tomlFiles.length).toBeGreaterThan(0);

      const firstToml = readFileSync(join(agentsDir, tomlFiles[0]), "utf8");
      expect(firstToml).toContain("developer_instructions");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Codex install: config.toml
// ---------------------------------------------------------------------------

describe("Codex install: config.toml", () => {
  test("creates config.toml", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const configPath = join(tmp, "config.toml");
      expect(existsSync(configPath)).toBe(true);

      const content = readFileSync(configPath, "utf8");
      expect(content).toContain("instructions");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("config.toml has agent section markers", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).toContain("# --- q-install: software-engineer (start) ---");
      expect(content).toContain("# --- q-install: software-engineer (end) ---");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Codex install: manifest
// ---------------------------------------------------------------------------

describe("Codex install: manifest", () => {
  test("writes install manifest", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.harness).toBe("codex");
      expect(result.manifest.name).toBe("software-engineer");
      expect(result.manifest.files.length).toBeGreaterThan(0);
      expect(result.manifest.configPatches.length).toBeGreaterThan(0);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Codex uninstall
// ---------------------------------------------------------------------------

describe("Codex uninstall", () => {
  test("removes installed files and directories", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      const installedDirs = result.manifest.directories.filter(d => d.includes("skills/"));
      for (const dir of installedDirs) {
        expect(existsSync(dir)).toBe(true);
      }

      uninstallFromCodex(manifestPath);

      for (const dir of installedDirs) {
        expect(existsSync(dir)).toBe(false);
      }
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) {
        process.env.CODEX_HOME = savedCodexHome;
      } else {
        delete process.env.CODEX_HOME;
      }
      cleanupDir(tmp);
    }
  });

  test("removes agent section from config.toml", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const configPath = join(tmp, "config.toml");
      let content = readFileSync(configPath, "utf8");
      expect(content).toContain("q-install: software-engineer");

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      content = readFileSync(configPath, "utf8");
      expect(content).not.toContain("q-install: software-engineer");
    } finally {
      if (savedCodexHome !== undefined) {
        process.env.CODEX_HOME = savedCodexHome;
      } else {
        delete process.env.CODEX_HOME;
      }
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-install: Claude plugin -> Codex
// ---------------------------------------------------------------------------

describe("cross-install: Claude plugin -> Codex", () => {
  test("Claude plugin installs into Codex as skills", () => {
    const tmp = makeTempDir();
    try {
      const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
      const raw = resolveRawSource(pluginPath);
      const bundle = rawSourceToBundle(raw);

      const result = installToCodex(bundle, { codexHome: tmp });
      expect(result.manifest.harness).toBe("codex");

      const skillsDir = join(tmp, "skills");
      expect(existsSync(skillsDir)).toBe(true);
      expect(readdirSync(skillsDir).length).toBeGreaterThanOrEqual(1);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-install: Codex skill -> Claude
// ---------------------------------------------------------------------------

describe("cross-install: Codex skill -> Claude", () => {
  test("Codex skill installs into Claude as plugin", () => {
    const tmp = makeTempDir();
    const codexSkillDir = makeTempDir();
    try {
      mkdirSync(join(codexSkillDir, "agents"), { recursive: true });
      writeFileSync(
        join(codexSkillDir, "SKILL.md"),
        "---\nname: test-codex-skill\ndescription: A test\n---\n\nInstructions.",
      );
      writeFileSync(
        join(codexSkillDir, "agents", "openai.yaml"),
        YAML.stringify({
          interface: {
            display_name: "test-codex-skill",
            short_description: "A test",
          },
        }),
      );

      const raw = resolveRawSource(codexSkillDir);
      const bundle = rawSourceToBundle(raw);
      const result = installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      expect(result.manifest.harness).toBe("claude");

      const pluginJsonPath = join(
        tmp, ".claude", "plugins", "test-codex-skill",
        ".claude-plugin", "plugin.json",
      );
      expect(existsSync(pluginJsonPath)).toBe(true);
    } finally {
      cleanupDir(tmp);
      cleanupDir(codexSkillDir);
    }
  });
});

// ---------------------------------------------------------------------------
// Install then uninstall cycle
// ---------------------------------------------------------------------------

describe("install/uninstall cycle", () => {
  test("Claude: install then uninstall leaves no artifacts in plugin dir", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      const pluginDir = join(tmp, "plugins", "software-engineer");
      expect(existsSync(pluginDir)).toBe(true);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromClaude(manifestPath);

      expect(existsSync(pluginDir)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install same agent twice is idempotent", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });
      const result2 = installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      // Second install should succeed without errors
      expect(result2.manifest.name).toBe("software-engineer");
      expect(result2.manifest.files.length).toBeGreaterThan(0);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Web engineer bundle (different hooks/MCPs)
// ---------------------------------------------------------------------------

describe("web-engineer bundle installation", () => {
  test("Claude install includes hooks", () => {
    const tmp = makeTempDir();
    try {
      const bundle = webBundle();
      const result = installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });
      expect(result.summary.some(l => l.includes("hooks"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex install has config patches", () => {
    const tmp = makeTempDir();
    try {
      const bundle = webBundle();
      const result = installToCodex(bundle, { codexHome: tmp });
      expect(result.manifest.configPatches.length).toBeGreaterThan(0);
    } finally {
      cleanupDir(tmp);
    }
  });
});
