import { describe, expect, test } from "bun:test";
import {
  existsSync,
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
import {
  detectSourceKind,
  parseGitHubTreeUrl,
  rawSourceToBundle,
  resolveRawSource,
} from "../src/raw-source";
import {
  extractClaudeHooks,
  extractCodexHooks,
  extractCodexNotifyCommand,
  extractLifecycleHooks,
} from "../src/runtime-hooks";
import { buildAgentAvailabilityAppendix, resolveBundle } from "../src/spec";

const repoRoot = process.cwd();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-test-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Original tests
// ---------------------------------------------------------------------------

describe("public release surface", () => {
  test("resolves example bundles with the expected shared metadata", () => {
    const bundle = resolveBundle(
      resolve(repoRoot, "examples/agents/software-engineer/agent.spec"),
    );
    const releaseManager = bundle.subagents.find(
      (agent) => agent.name === "release-manager",
    );

    expect(bundle.entry.name).toBe("software-engineer");
    expect(bundle.skills.map((skill) => skill.name)).toEqual([
      "implementation-playbook",
      "test-discipline",
      "ship-release",
    ]);
    expect(releaseManager?.skills).toEqual([
      "implementation-playbook",
      "test-discipline",
    ]);
  });

  test("builds the active-agent appendix with subagent-specific skills", () => {
    const bundle = resolveBundle(
      resolve(repoRoot, "examples/agents/software-engineer/agent.spec"),
    );
    const releaseManager = bundle.subagents.find(
      (agent) => agent.name === "release-manager",
    );

    expect(releaseManager).toBeDefined();

    const appendix = buildAgentAvailabilityAppendix(
      bundle,
      releaseManager!,
      false,
    );

    expect(appendix).toContain("Entry agent: software-engineer");
    expect(appendix).toContain("Active agent: release-manager");
    expect(appendix).toContain(
      "Skills available: implementation-playbook, test-discipline",
    );
    expect(appendix).toContain("Subagents available: None");
  });

  test("extracts Claude and Codex hooks from the shared hook document", () => {
    const hooks = JSON.parse(
      readFileSync(
        resolve(repoRoot, "examples/agents/software-engineer/hooks.json"),
        "utf8",
      ),
    );

    const claudeHooks = extractClaudeHooks(hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/plugin",
    }) as Record<string, unknown>;
    const codexHooks = extractCodexHooks(hooks, {
      bundleRoot: "/bundle",
      codexHome: "/codex-home",
    }) as Record<string, unknown>;

    expect(JSON.stringify(claudeHooks)).toContain("/bundle/scripts/session_start.py");
    expect(JSON.stringify(claudeHooks)).toContain("/bundle/scripts/post_edit.py");
    expect(JSON.stringify(codexHooks)).toContain(
      "/bundle/scripts/codex_user_prompt_submit.py",
    );
    expect(JSON.stringify(codexHooks)).not.toContain("post_edit.py");
  });

  test("rewrites lifecycle hooks and Codex notify commands with bundle paths", () => {
    const hooks = JSON.parse(
      readFileSync(
        resolve(repoRoot, "examples/agents/web-engineer/hooks.json"),
        "utf8",
      ),
    );

    const lifecycleHooks = extractLifecycleHooks(hooks, "after_run", {
      bundleRoot: "/bundle",
    });
    const notify = extractCodexNotifyCommand(hooks, {
      bundleRoot: "/bundle",
      codexHome: "/codex-home",
    });

    expect(lifecycleHooks).toEqual([
      {
        argv: undefined,
        shell: "python3 /bundle/scripts/ui_guard.py",
        cwd: undefined,
        env: undefined,
      },
    ]);
    expect(notify).toEqual(["python3", "/bundle/scripts/codex_notify.py"]);
  });
});

// ---------------------------------------------------------------------------
// Raw source detection
// ---------------------------------------------------------------------------

describe("raw source detection", () => {
  test("detects Claude plugin format", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
    expect(detectSourceKind(pluginPath)).toBe("claude-plugin");
  });

  test("detects raw SKILL.md directory", () => {
    const skillPath = resolve(
      repoRoot,
      "examples/plugins/frontend-design/skills/frontend-design",
    );
    expect(detectSourceKind(skillPath)).toBe("skill-dir");
  });

  test("detects Codex skill with openai.yaml", () => {
    // Create a temp directory with the Codex skill structure
    const tmp = makeTempDir();
    try {
      const agentsDir = join(tmp, "agents");
      const { mkdirSync } = require("node:fs");
      mkdirSync(agentsDir, { recursive: true });
      writeFileSync(join(tmp, "SKILL.md"), "---\nname: test-skill\n---\n\nTest skill content.\n");
      writeFileSync(
        join(agentsDir, "openai.yaml"),
        YAML.stringify({ interface: { display_name: "test-skill" } }),
      );
      expect(detectSourceKind(tmp)).toBe("codex-skill");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns unknown for unrecognized format", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(join(tmp, "random.txt"), "nothing special");
      expect(detectSourceKind(tmp)).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves Claude plugin into RawSource with skills and agents", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
    const raw = resolveRawSource(pluginPath);
    expect(raw.kind).toBe("claude-plugin");
    expect(raw.name).toBe("frontend-design");
    expect(raw.skills.length).toBeGreaterThanOrEqual(1);
    expect(raw.skills.some((s) => s.name === "frontend-design")).toBe(true);
  });

  test("resolves raw SKILL.md directory into RawSource", () => {
    const skillPath = resolve(
      repoRoot,
      "examples/plugins/frontend-design/skills/frontend-design",
    );
    const raw = resolveRawSource(skillPath);
    expect(raw.kind).toBe("skill-dir");
    expect(raw.skills.length).toBe(1);
    expect(raw.skills[0].name).toBe("frontend-design");
  });
});

// ---------------------------------------------------------------------------
// Claude native install
// ---------------------------------------------------------------------------

describe("claude native install", () => {
  const swBundle = () =>
    resolveBundle(
      resolve(repoRoot, "examples/agents/software-engineer/agent.spec"),
    );

  test("installs skills with correct SKILL.md frontmatter", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, {
        claudeHome: tmp,
        projectDir: tmp,
      });

      const skillMdPath = join(
        tmp,
        ".claude",
        "plugins",
        "software-engineer",
        "skills",
        "implementation-playbook",
        "SKILL.md",
      );
      expect(existsSync(skillMdPath)).toBe(true);

      const doc = parseMarkdownDocument(readFileSync(skillMdPath, "utf8"));
      expect(doc.frontmatter.name).toBe("implementation-playbook");
      expect(doc.body.length).toBeGreaterThan(0);
      expect(result.summary.some((line) => line.includes("Installed skill"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("installs subagents with correct .md frontmatter", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, {
        claudeHome: tmp,
        projectDir: tmp,
      });

      const agentsDir = join(
        tmp,
        ".claude",
        "plugins",
        "software-engineer",
        "agents",
      );
      expect(existsSync(agentsDir)).toBe(true);

      const agentFiles = readdirSync(agentsDir).filter((f) =>
        f.endsWith(".md"),
      );
      expect(agentFiles.length).toBeGreaterThan(0);

      // Check that the entry agent md was written
      const entryFile = join(agentsDir, "software-engineer.md");
      expect(existsSync(entryFile)).toBe(true);

      const doc = parseMarkdownDocument(readFileSync(entryFile, "utf8"));
      expect(doc.frontmatter.skills).toBeDefined();
      expect(doc.body).toContain("Entry agent: software-engineer");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("creates .claude-plugin/plugin.json", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, {
        claudeHome: tmp,
        projectDir: tmp,
      });

      const pluginJsonPath = join(
        tmp,
        ".claude",
        "plugins",
        "software-engineer",
        ".claude-plugin",
        "plugin.json",
      );
      expect(existsSync(pluginJsonPath)).toBe(true);

      const pluginJson = JSON.parse(readFileSync(pluginJsonPath, "utf8"));
      expect(pluginJson.name).toBe("software-engineer");
      expect(pluginJson.version).toBe("1.0.0");
      expect(typeof pluginJson.description).toBe("string");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("writes install manifest", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      expect(result.manifest.harness).toBe("claude");
      expect(result.manifest.name).toBe("software-engineer");
      expect(result.manifest.files.length).toBeGreaterThan(0);

      const manifestPath = join(
        tmp,
        ".qspec-manifests",
        "software-engineer.json",
      );
      expect(existsSync(manifestPath)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall removes all installed files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      const manifestPath = join(
        tmp,
        ".qspec-manifests",
        "software-engineer.json",
      );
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
});

// ---------------------------------------------------------------------------
// Codex native install
// ---------------------------------------------------------------------------

describe("codex native install", () => {
  const swBundle = () =>
    resolveBundle(
      resolve(repoRoot, "examples/agents/software-engineer/agent.spec"),
    );

  test("installs skills to skills/ with SKILL.md", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      // Check that at least one skill directory was created with a SKILL.md
      const skillsDir = join(tmp, "skills");
      expect(existsSync(skillsDir)).toBe(true);

      const skillDirs = readdirSync(skillsDir);
      expect(skillDirs.length).toBeGreaterThan(0);

      const firstSkill = skillDirs[0];
      const skillMd = join(skillsDir, firstSkill, "SKILL.md");
      expect(existsSync(skillMd)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("generates openai.yaml metadata", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      // At least one skill should have an openai.yaml
      const skillsDir = join(tmp, "skills");
      const skillDirs = readdirSync(skillsDir);

      const hasOpenaiYaml = skillDirs.some((dir) =>
        existsSync(join(skillsDir, dir, "agents", "openai.yaml")),
      );
      expect(hasOpenaiYaml).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("installs subagents as .toml files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const agentsDir = join(tmp, "agents");
      expect(existsSync(agentsDir)).toBe(true);

      const tomlFiles = readdirSync(agentsDir).filter((f) =>
        f.endsWith(".toml"),
      );
      expect(tomlFiles.length).toBeGreaterThan(0);

      // Read one and verify it has a developer_instructions key
      const firstToml = readFileSync(
        join(agentsDir, tomlFiles[0]),
        "utf8",
      );
      expect(firstToml).toContain("developer_instructions");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("writes install manifest", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.harness).toBe("codex");
      expect(result.manifest.name).toBe("software-engineer");
      expect(result.manifest.files.length).toBeGreaterThan(0);
      expect(result.manifest.configPatches.length).toBeGreaterThan(0);

      const manifestPath = join(
        tmp,
        ".qspec-manifests",
        "software-engineer.json",
      );
      expect(existsSync(manifestPath)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall removes all installed files", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      // Set CODEX_HOME so the uninstaller can find the manifest
      process.env.CODEX_HOME = tmp;

      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      const mPath = join(
        tmp,
        ".qspec-manifests",
        "software-engineer.json",
      );
      expect(existsSync(mPath)).toBe(true);

      // Verify specific skill dirs exist before uninstall
      const installedDirs = result.manifest.directories.filter((d) =>
        d.includes("skills/"),
      );
      expect(installedDirs.length).toBeGreaterThan(0);
      for (const dir of installedDirs) {
        expect(existsSync(dir)).toBe(true);
      }

      uninstallFromCodex(mPath);

      // Individual skill directories should be removed
      for (const dir of installedDirs) {
        expect(existsSync(dir)).toBe(false);
      }
      // Manifest should be removed
      expect(existsSync(mPath)).toBe(false);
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
// Cross-harness install
// ---------------------------------------------------------------------------

describe("cross-harness install", () => {
  test("Claude plugin installs into Codex as skills", () => {
    const tmp = makeTempDir();
    try {
      const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
      const raw = resolveRawSource(pluginPath);
      const bundle = rawSourceToBundle(raw);

      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.harness).toBe("codex");
      expect(result.manifest.name).toBe("frontend-design");

      // The skill should be installed under skills/
      const skillsDir = join(tmp, "skills");
      expect(existsSync(skillsDir)).toBe(true);

      const skillDirs = readdirSync(skillsDir);
      expect(skillDirs.length).toBeGreaterThanOrEqual(1);

      // Check that SKILL.md exists in the installed skill
      const skillMd = join(skillsDir, skillDirs[0], "SKILL.md");
      expect(existsSync(skillMd)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex skill installs into Claude as plugin skill", () => {
    const tmp = makeTempDir();
    const codexSkillDir = makeTempDir();
    try {
      // Create a minimal Codex-style skill directory
      const { mkdirSync } = require("node:fs");
      mkdirSync(join(codexSkillDir, "agents"), { recursive: true });
      writeFileSync(
        join(codexSkillDir, "SKILL.md"),
        "---\nname: test-codex-skill\ndescription: A test Codex skill\n---\n\nTest skill instructions.\n",
      );
      writeFileSync(
        join(codexSkillDir, "agents", "openai.yaml"),
        YAML.stringify({
          interface: {
            display_name: "test-codex-skill",
            short_description: "A test Codex skill",
          },
        }),
      );

      const raw = resolveRawSource(codexSkillDir);
      expect(raw.kind).toBe("codex-skill");

      const bundle = rawSourceToBundle(raw);
      const result = installToClaude(bundle, {
        claudeHome: tmp,
        projectDir: tmp,
      });

      expect(result.manifest.harness).toBe("claude");

      // Check that the plugin was created with the skill
      const pluginJsonPath = join(
        tmp,
        ".claude",
        "plugins",
        "test-codex-skill",
        ".claude-plugin",
        "plugin.json",
      );
      expect(existsSync(pluginJsonPath)).toBe(true);

      const skillMd = join(
        tmp,
        ".claude",
        "plugins",
        "test-codex-skill",
        "skills",
        "test-codex-skill",
        "SKILL.md",
      );
      expect(existsSync(skillMd)).toBe(true);
    } finally {
      cleanupDir(tmp);
      cleanupDir(codexSkillDir);
    }
  });
});

// ---------------------------------------------------------------------------
// GitHub URL parsing
// ---------------------------------------------------------------------------

describe("github URL parsing", () => {
  test("parses tree URL with ref and path", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/anthropics/claude-code/tree/main/plugins/frontend-design/skills/frontend-design",
    );
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("anthropics");
    expect(result!.repo).toBe("claude-code");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe(
      "plugins/frontend-design/skills/frontend-design",
    );
  });

  test("parses owner/repo slug", () => {
    const result = parseGitHubTreeUrl("tburnam/agent");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("tburnam");
    expect(result!.repo).toBe("agent");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("");
  });

  test("parses extended owner/repo/path format", () => {
    const result = parseGitHubTreeUrl(
      "anthropics/claude-code/plugins/frontend-design",
    );
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("anthropics");
    expect(result!.repo).toBe("claude-code");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("plugins/frontend-design");
  });

  test("returns null for non-GitHub URLs", () => {
    expect(parseGitHubTreeUrl("https://gitlab.com/foo/bar")).toBeNull();
    expect(parseGitHubTreeUrl("not-a-url")).toBeNull();
  });

  test("parses bare slug with tree/ref/path", () => {
    const result = parseGitHubTreeUrl(
      "anthropics/claude-code/tree/main/plugins/frontend-design/skills/frontend-design",
    );
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "plugins/frontend-design/skills/frontend-design",
    });
  });

  test("parses tree URL without path", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/v2.0",
    );
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.ref).toBe("v2.0");
    expect(result!.path).toBe("");
  });
});
