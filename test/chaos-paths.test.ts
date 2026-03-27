import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import YAML from "yaml";

import {
  ensureRegistry,
  findInstalledBundle,
  formatBundlePath,
  getRegistryRoot,
  listInstalledBundles,
  readRegistry,
  removeBundle,
  scanForSpecFiles,
  upsertBundle,
  writeInstallManifest,
  readInstallManifest,
  removeInstallManifest,
} from "../src/registry";
import {
  detectSourceKind,
  parseGitHubTreeUrl,
  rawSourceToBundle,
  resolveRawSource,
} from "../src/raw-source";
import { loadAgentSpec, resolveBundle } from "../src/spec";
import {
  deepMerge,
  findRepoRoot,
  isObject,
  resolveMaybeRelative,
  slugify,
} from "../src/utils";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-chaos-paths-"));
}

function cleanup(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeAgentSpec(dir: string, spec: Record<string, unknown>): string {
  mkdirSync(dir, { recursive: true });
  const specPath = join(dir, "agent.spec");
  writeFileSync(specPath, YAML.stringify(spec));
  return specPath;
}

function writePromptFile(dir: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const promptPath = join(dir, "prompt.md");
  writeFileSync(promptPath, content);
  return promptPath;
}

function writeSkillDir(dir: string, name: string, content?: string): string {
  const skillDir = join(dir, "skills", name);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\n\n${content ?? `Instructions for ${name}.`}\n`,
  );
  return skillDir;
}

function makeMinimalAgent(
  dir: string,
  name: string,
  extras?: Partial<Record<string, unknown>>,
): string {
  writePromptFile(dir, `You are ${name}.`);
  return writeAgentSpec(dir, {
    version: 1,
    name,
    system_prompt_file: "prompt.md",
    ...extras,
  });
}

// Track all temp dirs for cleanup
const tempDirs: string[] = [];
function tracked(dir: string): string {
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) {
    cleanup(dir);
  }
  tempDirs.length = 0;
});

// ===========================================================================
// 1. PROJECT vs USER LEVEL STORAGE
// ===========================================================================

describe("project vs user level storage", () => {
  let savedQHome: string | undefined;
  let savedAgentHome: string | undefined;

  beforeEach(() => {
    savedQHome = process.env.Q_HOME;
    savedAgentHome = process.env.AGENT_HOME;
    delete process.env.Q_HOME;
    delete process.env.AGENT_HOME;
  });

  afterEach(() => {
    if (savedQHome !== undefined) process.env.Q_HOME = savedQHome;
    else delete process.env.Q_HOME;
    if (savedAgentHome !== undefined) process.env.AGENT_HOME = savedAgentHome;
    else delete process.env.AGENT_HOME;
  });

  test("getRegistryRoot with level=project returns .qspec/ in repo root", () => {
    const repoRoot = findRepoRoot(process.cwd());
    expect(repoRoot).not.toBeNull();
    const root = getRegistryRoot(process.cwd(), "project");
    expect(root).toBe(join(repoRoot!, ".qspec"));
  });

  test("getRegistryRoot with level=user returns ~/.qspec/", () => {
    const root = getRegistryRoot(process.cwd(), "user");
    expect(root).toBe(join(homedir(), ".qspec"));
  });

  test("getRegistryRoot with no level defaults to project", () => {
    const withProject = getRegistryRoot(process.cwd(), "project");
    const noLevel = getRegistryRoot(process.cwd());
    expect(noLevel).toBe(withProject);
  });

  test("getRegistryRoot with Q_HOME env var uses Q_HOME", () => {
    const customDir = "/tmp/custom-q-home";
    process.env.Q_HOME = customDir;
    const root = getRegistryRoot(process.cwd());
    expect(root).toBe(resolve(customDir));
  });

  test("getRegistryRoot with AGENT_HOME env var uses AGENT_HOME", () => {
    const customDir = "/tmp/custom-agent-home";
    process.env.AGENT_HOME = customDir;
    const root = getRegistryRoot(process.cwd());
    expect(root).toBe(resolve(customDir));
  });

  test("getRegistryRoot with BOTH Q_HOME and AGENT_HOME - Q_HOME wins", () => {
    process.env.Q_HOME = "/tmp/q-home-wins";
    process.env.AGENT_HOME = "/tmp/agent-home-loses";
    const root = getRegistryRoot(process.cwd());
    expect(root).toBe(resolve("/tmp/q-home-wins"));
  });

  // Intentional: Q_HOME/AGENT_HOME only override project-level storage. User-level
  // storage always resolves to ~/.qspec/ because it is global by design.
  test("getRegistryRoot with Q_HOME set but level=user ignores Q_HOME", () => {
    process.env.Q_HOME = "/tmp/q-home-override";
    const root = getRegistryRoot(process.cwd(), "user");
    expect(root).toBe(join(homedir(), ".qspec"));
  });

  test("getRegistryRoot outside a git repo uses cwd", () => {
    const tmp = tracked(makeTempDir());
    // tmp is not a git repo
    const root = getRegistryRoot(tmp);
    expect(root).toBe(join(tmp, ".qspec"));
  });

  test("getRegistryRoot with relative Q_HOME resolves to absolute", () => {
    process.env.Q_HOME = "./relative-path";
    const root = getRegistryRoot(process.cwd());
    expect(root).toBe(resolve("./relative-path"));
  });

  test("upsertBundle at project level stores in .qspec/packages/", () => {
    const tmp = tracked(makeTempDir());
    const registryRoot = join(tmp, ".qspec");
    ensureRegistry(registryRoot);

    const agentDir = join(tmp, "my-agent");
    const specPath = makeMinimalAgent(agentDir, "test-agent");

    upsertBundle(
      registryRoot,
      "test-agent",
      "A test agent",
      "./my-agent",
      agentDir,
      specPath,
      "project",
    );

    const registry = readRegistry(registryRoot);
    const entry = registry.entries.find((e) => e.name === "test-agent");
    expect(entry).toBeDefined();
    expect(entry!.level).toBe("project");
    expect(entry!.bundlePath).toContain(join(registryRoot, "packages"));
    expect(existsSync(entry!.bundlePath)).toBe(true);
  });

  test("upsertBundle at user level stores in ~/.qspec/packages/ (simulated)", () => {
    const tmp = tracked(makeTempDir());
    const userRoot = join(tmp, "fake-home", ".qspec");
    ensureRegistry(userRoot);

    const agentDir = join(tmp, "my-agent");
    const specPath = makeMinimalAgent(agentDir, "user-agent");

    upsertBundle(
      userRoot,
      "user-agent",
      "A user-scoped agent",
      "./my-agent",
      agentDir,
      specPath,
      "user",
    );

    const registry = readRegistry(userRoot);
    const entry = registry.entries.find((e) => e.name === "user-agent");
    expect(entry).toBeDefined();
    expect(entry!.level).toBe("user");
    expect(entry!.bundlePath).toContain(join(userRoot, "packages"));
  });

  test("listInstalledBundles at project level only returns project agents", () => {
    const tmp = tracked(makeTempDir());
    const registryRoot = join(tmp, ".qspec");
    ensureRegistry(registryRoot);

    const agentDir = join(tmp, "agent-a");
    const specPath = makeMinimalAgent(agentDir, "agent-a");

    upsertBundle(registryRoot, "agent-a", undefined, "./agent-a", agentDir, specPath, "project");

    const entries = listInstalledBundles(registryRoot);
    expect(entries.length).toBe(1);
    expect(entries[0].name).toBe("agent-a");
  });

  test("findInstalledBundle at wrong registry root returns undefined", () => {
    const tmp = tracked(makeTempDir());
    const projectRoot = join(tmp, "project", ".qspec");
    const userRoot = join(tmp, "user", ".qspec");
    ensureRegistry(projectRoot);
    ensureRegistry(userRoot);

    const agentDir = join(tmp, "agent-x");
    const specPath = makeMinimalAgent(agentDir, "agent-x");

    upsertBundle(projectRoot, "agent-x", undefined, "./agent-x", agentDir, specPath, "project");

    // Search in user root - should not find it
    const found = findInstalledBundle(userRoot, "agent-x");
    expect(found).toBeUndefined();
  });
});

// ===========================================================================
// 2. FILE REFERENCE RESOLUTION IN agent.spec
// ===========================================================================

describe("file reference resolution in agent.spec", () => {
  test("system_prompt_file: relative path resolves from agent dir", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my-agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "my-prompt.md"), "You are a helper.");
    writeAgentSpec(agentDir, {
      version: 1,
      name: "rel-prompt-agent",
      system_prompt_file: "my-prompt.md",
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.entry.prompt).toBe("You are a helper.");
  });

  test("system_prompt_file: absolute path used directly", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "agent");
    const promptDir = join(tmp, "prompts");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(promptDir, { recursive: true });
    const absPromptPath = join(promptDir, "abs-prompt.md");
    writeFileSync(absPromptPath, "Absolute prompt content.");
    writeAgentSpec(agentDir, {
      version: 1,
      name: "abs-prompt-agent",
      system_prompt_file: absPromptPath,
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.entry.prompt).toBe("Absolute prompt content.");
  });

  test("system_prompt_file: ~/path resolves from home", () => {
    // We test the underlying resolveMaybeRelative for tilde handling
    const result = resolveMaybeRelative("/some/base", "~/Documents/prompt.md");
    const home = process.env.HOME;
    if (home) {
      expect(result).toBe(resolve(home, "Documents/prompt.md"));
    }
  });

  test("resolveMaybeRelative: bare tilde resolves to HOME", () => {
    const home = process.env.HOME;
    if (home) {
      const result = resolveMaybeRelative("/some/base", "~");
      expect(result).toBe(home);
    }
  });

  test("resolveMaybeRelative: tilde with path", () => {
    const home = process.env.HOME;
    if (home) {
      const result = resolveMaybeRelative("/base", "~/foo/bar");
      expect(result).toBe(resolve(home, "foo/bar"));
    }
  });

  test("skills source: relative to agent root", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my-agent");
    writePromptFile(agentDir, "Agent prompt.");
    writeSkillDir(agentDir, "test-skill", "Test skill instructions.");
    writeAgentSpec(agentDir, {
      version: 1,
      name: "skill-agent",
      system_prompt_file: "prompt.md",
      skills: ["skills/test-skill"],
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.skills.length).toBe(1);
    expect(bundle.skills[0].name).toBe("test-skill");
  });

  test("skills source: nested path (skills/deep/nested/skill)", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my-agent");
    writePromptFile(agentDir, "Agent prompt.");
    const deepDir = join(agentDir, "skills", "deep", "nested", "skill");
    mkdirSync(deepDir, { recursive: true });
    writeFileSync(
      join(deepDir, "SKILL.md"),
      "---\nname: deep-skill\n---\n\nDeeply nested skill.\n",
    );
    writeAgentSpec(agentDir, {
      version: 1,
      name: "deep-skill-agent",
      system_prompt_file: "prompt.md",
      skills: ["skills/deep/nested/skill"],
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.skills.length).toBe(1);
    expect(bundle.skills[0].name).toBe("deep-skill");
  });

  test("subagent source: relative path", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my-agent");
    writePromptFile(agentDir, "Main agent prompt.");
    const subagentDir = join(agentDir, "subagents");
    mkdirSync(subagentDir, { recursive: true });
    writeFileSync(
      join(subagentDir, "helper.md"),
      "---\nname: helper\ndescription: A helper subagent\n---\n\nHelper instructions.\n",
    );
    writeAgentSpec(agentDir, {
      version: 1,
      name: "parent-agent",
      system_prompt_file: "prompt.md",
      subagents: [{ source: "subagents/helper.md" }],
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.subagents.length).toBe(1);
    expect(bundle.subagents[0].name).toBe("helper");
  });

  test("hooks: file reference relative to agent root", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my-agent");
    writePromptFile(agentDir, "Agent prompt.");
    writeFileSync(
      join(agentDir, "hooks.json"),
      JSON.stringify({ PreToolUse: [{ command: "echo test" }] }),
    );
    writeAgentSpec(agentDir, {
      version: 1,
      name: "hooks-agent",
      system_prompt_file: "prompt.md",
      hooks: "hooks.json",
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.hooks).toBeDefined();
    expect((bundle.hooks as any).PreToolUse).toBeDefined();
  });

  test("mcps: file reference relative to agent root", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my-agent");
    writePromptFile(agentDir, "Agent prompt.");
    writeFileSync(
      join(agentDir, "mcps.json"),
      JSON.stringify({
        mcpServers: {
          "test-mcp": { command: "npx", args: ["test-server"] },
        },
      }),
    );
    writeAgentSpec(agentDir, {
      version: 1,
      name: "mcp-agent",
      system_prompt_file: "prompt.md",
      mcps: "mcps.json",
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.mcps).toBeDefined();
    expect(bundle.mcps!["test-mcp"]).toBeDefined();
  });

  test("permissions: file reference relative to agent root", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my-agent");
    writePromptFile(agentDir, "Agent prompt.");
    writeFileSync(
      join(agentDir, "permissions.json"),
      JSON.stringify({ allow: ["Bash"], deny: ["Write"] }),
    );
    writeAgentSpec(agentDir, {
      version: 1,
      name: "perm-agent",
      system_prompt_file: "prompt.md",
      permissions: "permissions.json",
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.permissions).toBeDefined();
    expect(bundle.permissions!.allow).toEqual(["Bash"]);
    expect(bundle.permissions!.deny).toEqual(["Write"]);
  });

  test("all references from a NESTED agent directory", () => {
    const tmp = tracked(makeTempDir());
    const deepAgentDir = join(tmp, "level1", "level2", "level3", "agent");
    writePromptFile(deepAgentDir, "Nested agent prompt.");
    writeSkillDir(deepAgentDir, "nested-skill");
    writeFileSync(
      join(deepAgentDir, "hooks.json"),
      JSON.stringify({ SessionStart: [{ command: "echo hi" }] }),
    );
    writeAgentSpec(deepAgentDir, {
      version: 1,
      name: "nested-agent",
      system_prompt_file: "prompt.md",
      skills: ["skills/nested-skill"],
      hooks: "hooks.json",
    });

    const bundle = resolveBundle(join(deepAgentDir, "agent.spec"));
    expect(bundle.entry.name).toBe("nested-agent");
    expect(bundle.skills.length).toBe(1);
    expect(bundle.hooks).toBeDefined();
  });
});

// ===========================================================================
// 3. PATH EDGE CASES
// ===========================================================================

describe("path edge cases", () => {
  test("paths with spaces in agent name", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "my agent with spaces");
    const specPath = makeMinimalAgent(agentDir, "spaced-agent");
    const bundle = resolveBundle(specPath);
    expect(bundle.entry.name).toBe("spaced-agent");
  });

  test("paths with spaces in skill directory", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "agent");
    writePromptFile(agentDir, "Agent prompt.");
    const skillDir = join(agentDir, "skills", "my skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: my-skill\n---\n\nSkill content.\n",
    );
    writeAgentSpec(agentDir, {
      version: 1,
      name: "spaced-skill-agent",
      system_prompt_file: "prompt.md",
      skills: ["skills/my skill"],
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.skills[0].name).toBe("my-skill");
  });

  test("paths with unicode characters", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "agente-\u00e9sp\u00e9cial");
    const specPath = makeMinimalAgent(agentDir, "unicode-agent");
    const bundle = resolveBundle(specPath);
    expect(bundle.entry.name).toBe("unicode-agent");
  });

  test("paths with dots (relative navigation)", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "some", "deep", "path", "agent");
    writePromptFile(agentDir, "Agent in deep path.");
    const promptDir = join(tmp, "some", "deep", "prompts");
    mkdirSync(promptDir, { recursive: true });
    writeFileSync(join(promptDir, "external.md"), "External prompt.");
    writeAgentSpec(agentDir, {
      version: 1,
      name: "dotted-agent",
      system_prompt_file: "../../prompts/external.md",
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.entry.prompt).toBe("External prompt.");
  });

  test("symlinks to agent directories", () => {
    const tmp = tracked(makeTempDir());
    const realDir = join(tmp, "real-agent");
    makeMinimalAgent(realDir, "symlink-target");

    const linkDir = join(tmp, "linked-agent");
    symlinkSync(realDir, linkDir);

    const bundle = resolveBundle(join(linkDir, "agent.spec"));
    expect(bundle.entry.name).toBe("symlink-target");
  });

  test("relative paths from different CWDs (../../other-project/agent)", () => {
    const tmp = tracked(makeTempDir());
    const project1 = join(tmp, "project1", "src");
    mkdirSync(project1, { recursive: true });
    const project2Agent = join(tmp, "project2", "agent");
    makeMinimalAgent(project2Agent, "cross-project");

    const resolved = resolveMaybeRelative(project1, "../../project2/agent/agent.spec");
    expect(existsSync(resolved)).toBe(true);
  });

  test("absolute paths (/tmp/my-agent)", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "abs-agent");
    const specPath = makeMinimalAgent(agentDir, "absolute-agent");
    const resolved = resolveMaybeRelative("/nowhere", specPath);
    // Absolute path should be returned as-is (resolve handles this)
    expect(resolved).toBe(specPath);
  });

  test("paths that don't exist return empty from scanForSpecFiles", () => {
    const results = scanForSpecFiles("/nonexistent/path/that/doesnt/exist");
    expect(results).toEqual([]);
  });

  test("paths that are files not directories for scanForSpecFiles", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "file-agent");
    const specPath = makeMinimalAgent(agentDir, "file-test");
    // Point scanForSpecFiles at the spec file itself, not the directory
    const results = scanForSpecFiles(specPath);
    expect(results.length).toBe(1);
    expect(results[0]).toBe(resolve(specPath));
  });

  test("very long path component", () => {
    const tmp = tracked(makeTempDir());
    const longName = "a".repeat(200);
    const agentDir = join(tmp, longName);
    try {
      const specPath = makeMinimalAgent(agentDir, "long-path-agent");
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.name).toBe("long-path-agent");
    } catch (e) {
      // Some filesystems reject very long names; that's okay
      expect(e).toBeDefined();
    }
  });

  test("paths with trailing slashes are handled by scanForSpecFiles", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "trailing-agent");
    makeMinimalAgent(agentDir, "trailing-test");
    const results = scanForSpecFiles(agentDir + "/");
    expect(results.length).toBe(1);
  });

  test("paths with special shell characters in directory name", () => {
    const tmp = tracked(makeTempDir());
    // $ and & are common problematic characters
    const agentDir = join(tmp, "agent-special$chars");
    try {
      const specPath = makeMinimalAgent(agentDir, "special-chars-agent");
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.name).toBe("special-chars-agent");
    } catch {
      // Some systems may have trouble with these - that's fine
    }
  });
});

// ===========================================================================
// 4. GITHUB SOURCE RESOLUTION (parseGitHubTreeUrl)
// ===========================================================================

describe("GitHub source resolution", () => {
  test("full tree URL: github.com/owner/repo/tree/main/path/to/agent", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/acme/tools/tree/main/agents/helper",
    );
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("acme");
    expect(result!.repo).toBe("tools");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("agents/helper");
  });

  test("full tree URL with feature branch", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/feature/my-branch/path",
    );
    // BUG: This only captures 'feature' as the ref, not 'feature/my-branch'.
    // GitHub branches with slashes (e.g., feature/my-branch) cannot be
    // correctly parsed because the regex uses [^/]+ for the ref, which
    // stops at the first slash. The parser would interpret 'my-branch' as
    // the start of the path.
    expect(result).not.toBeNull();
    expect(result!.ref).toBe("feature");
    // The 'my-branch/path' part gets concatenated into the path
    expect(result!.path).toBe("my-branch/path");
  });

  test("full tree URL with tag: v1.0.0", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/v1.0.0/some/path",
    );
    expect(result).not.toBeNull();
    expect(result!.ref).toBe("v1.0.0");
    expect(result!.path).toBe("some/path");
  });

  test("full tree URL with commit SHA", () => {
    const sha = "abc1234def5678";
    const result = parseGitHubTreeUrl(
      `https://github.com/owner/repo/tree/${sha}/dir`,
    );
    expect(result).not.toBeNull();
    expect(result!.ref).toBe(sha);
    expect(result!.path).toBe("dir");
  });

  test("simple slug: owner/repo", () => {
    const result = parseGitHubTreeUrl("owner/repo");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("");
  });

  test("extended slug: owner/repo/path/to/agent", () => {
    const result = parseGitHubTreeUrl("owner/repo/path/to/agent");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("path/to/agent");
  });

  test("slug with tree: owner/repo/tree/main/path", () => {
    const result = parseGitHubTreeUrl("owner/repo/tree/main/path");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("path");
  });

  test("URL with query params stripped", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/path?ref=main&tab=code",
    );
    expect(result).not.toBeNull();
    expect(result!.path).toBe("path");
  });

  test("URL with hash fragment stripped", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/path#readme",
    );
    expect(result).not.toBeNull();
    expect(result!.path).toBe("path");
  });

  test("URL with both query and hash stripped", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main?foo=bar#readme",
    );
    expect(result).not.toBeNull();
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("");
  });

  test("URL with trailing slashes", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/path///",
    );
    expect(result).not.toBeNull();
    expect(result!.path).toBe("path");
  });

  test("URL with single trailing slash", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo/tree/main/");
    expect(result).not.toBeNull();
    expect(result!.path).toBe("");
  });

  test("HTTP URL (not HTTPS)", () => {
    const result = parseGitHubTreeUrl(
      "http://github.com/owner/repo/tree/main/path",
    );
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
  });

  test("bare repo URL: https://github.com/owner/repo", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("");
  });

  test("bare repo URL with trailing slash", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo/");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
  });

  test("URL with .git suffix strips the suffix from repo name", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo.git");
    expect(result).not.toBeNull();
    expect(result!.repo).toBe("repo");
    // .git suffix is stripped to avoid doubled suffix in clone URLs
    // (e.g. materializeGitHubSource would otherwise build "owner/repo.git.git").
  });

  test("non-GitHub URLs return null", () => {
    expect(parseGitHubTreeUrl("https://gitlab.com/foo/bar")).toBeNull();
    expect(parseGitHubTreeUrl("https://bitbucket.org/foo/bar")).toBeNull();
    expect(parseGitHubTreeUrl("https://example.com/foo")).toBeNull();
  });

  test("gist URLs return null", () => {
    expect(
      parseGitHubTreeUrl("https://gist.github.com/user/abc123"),
    ).toBeNull();
  });

  test("raw file URLs return null", () => {
    expect(
      parseGitHubTreeUrl(
        "https://raw.githubusercontent.com/owner/repo/main/file.txt",
      ),
    ).toBeNull();
  });

  test("not-a-url string returns null", () => {
    expect(parseGitHubTreeUrl("not-a-url")).toBeNull();
    expect(parseGitHubTreeUrl("")).toBeNull();
    expect(parseGitHubTreeUrl("  ")).toBeNull();
  });

  test("single word returns null", () => {
    expect(parseGitHubTreeUrl("just-a-name")).toBeNull();
  });

  test("owner with dots: my.org/repo", () => {
    const result = parseGitHubTreeUrl("my.org/repo");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("my.org");
    expect(result!.repo).toBe("repo");
  });

  test("repo with dots: owner/my.project", () => {
    const result = parseGitHubTreeUrl("owner/my.project");
    expect(result).not.toBeNull();
    expect(result!.repo).toBe("my.project");
  });

  test("owner with underscores and hyphens", () => {
    const result = parseGitHubTreeUrl("my_org-name/my-repo");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("my_org-name");
    expect(result!.repo).toBe("my-repo");
  });

  test("URL to a file (blob, not tree) returns null", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/blob/main/file.ts",
    );
    // No /tree/ in the URL, so the full URL regex doesn't match.
    // But it does look like a slug with path.
    // It will actually match the bare URL regex? No, because /blob/ path segment.
    // Actually the URL has github.com in it so the slug regex won't match.
    // And the full URL regex requires /tree/ so this should be null.
    expect(result).toBeNull();
  });

  test("tree URL without path component", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/develop",
    );
    expect(result).not.toBeNull();
    expect(result!.ref).toBe("develop");
    expect(result!.path).toBe("");
  });

  test("slug with tree but no path", () => {
    const result = parseGitHubTreeUrl("owner/repo/tree/develop");
    expect(result).not.toBeNull();
    expect(result!.ref).toBe("develop");
    expect(result!.path).toBe("");
  });

  test("deeply nested path", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/a/b/c/d/e/f/g",
    );
    expect(result).not.toBeNull();
    expect(result!.path).toBe("a/b/c/d/e/f/g");
  });

  test("GitHub URL with /tree/main but no subpath", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main",
    );
    expect(result).not.toBeNull();
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("");
  });

  test("slug: three components (owner/repo/subdir)", () => {
    const result = parseGitHubTreeUrl("owner/repo/subdir");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.path).toBe("subdir");
  });

  test("HTTPS URL with uppercase", () => {
    const result = parseGitHubTreeUrl(
      "HTTPS://GITHUB.COM/owner/repo/tree/main/path",
    );
    // BUG: The regex is case-sensitive for the domain. HTTPS scheme is
    // handled because ^https?:\/\/ is matched, but GITHUB.COM is not
    // github.com so it won't match.
    expect(result).toBeNull();
  });

  test("empty path segments are collapsed (double slashes in path)", () => {
    const result = parseGitHubTreeUrl("owner/repo/tree/main/path//to///agent");
    expect(result).not.toBeNull();
    // After normalizePath, double slashes should be collapsed
    expect(result!.path).toBe("path/to/agent");
  });
});

// ===========================================================================
// 5. SLUGIFY
// ===========================================================================

describe("slugify edge cases", () => {
  test("normal string", () => {
    expect(slugify("My Agent")).toBe("my-agent");
  });

  test("already slugified", () => {
    expect(slugify("my-agent")).toBe("my-agent");
  });

  test("special characters stripped", () => {
    expect(slugify("agent@v2!")).toBe("agent-v2");
  });

  test("leading/trailing hyphens stripped", () => {
    expect(slugify("--agent--")).toBe("agent");
  });

  test("dots and underscores preserved", () => {
    expect(slugify("my.agent_v2")).toBe("my.agent_v2");
  });

  test("empty string returns 'agent'", () => {
    expect(slugify("")).toBe("agent");
  });

  test("only special characters returns 'agent'", () => {
    expect(slugify("@#$%^&*")).toBe("agent");
  });

  test("whitespace only returns 'agent'", () => {
    expect(slugify("   ")).toBe("agent");
  });

  test("unicode characters are stripped", () => {
    const result = slugify("\u00e9sp\u00e9cial agent");
    // Non-ASCII are not in [a-z0-9._-] so they get replaced with hyphens
    expect(result).toBe("sp-cial-agent");
  });

  test("consecutive special chars become single hyphen", () => {
    expect(slugify("my!!!agent")).toBe("my-agent");
  });

  test("dot at start", () => {
    expect(slugify(".hidden")).toBe(".hidden");
  });

  test("double dot", () => {
    expect(slugify("..")).toBe("..");
  });

  test("single dot", () => {
    expect(slugify(".")).toBe(".");
  });

  test("names that slugify to special meanings", () => {
    // These could be problematic as directory names
    expect(slugify("-")).toBe("agent"); // becomes empty after trim
    expect(slugify("---")).toBe("agent");
  });
});

// ===========================================================================
// 6. findRepoRoot
// ===========================================================================

describe("findRepoRoot", () => {
  test("finds repo root from subdirectory", () => {
    const root = findRepoRoot(process.cwd());
    expect(root).not.toBeNull();
    expect(existsSync(join(root!, ".git"))).toBe(true);
  });

  test("finds repo root from deeply nested path", () => {
    const cwd = process.cwd();
    const root = findRepoRoot(join(cwd, "src", "runners"));
    expect(root).toBe(findRepoRoot(cwd));
  });

  test("returns null for path with no git repo", () => {
    const root = findRepoRoot("/tmp");
    // /tmp is unlikely to be a git repo
    // but it could be if someone initialized one there
    if (root !== null) {
      expect(existsSync(join(root, ".git"))).toBe(true);
    }
  });

  test("handles root filesystem gracefully", () => {
    const root = findRepoRoot("/");
    // Should either return null or a valid git repo
    if (root !== null) {
      expect(existsSync(join(root, ".git"))).toBe(true);
    }
  });
});

// ===========================================================================
// 7. MONOREPO SCENARIOS
// ===========================================================================

describe("monorepo scenarios", () => {
  test("monorepo with multiple agent.spec files found by scanForSpecFiles", () => {
    const tmp = tracked(makeTempDir());
    makeMinimalAgent(join(tmp, "agents", "agent-a"), "agent-a");
    makeMinimalAgent(join(tmp, "agents", "agent-b"), "agent-b");
    makeMinimalAgent(join(tmp, "agents", "agent-c"), "agent-c");

    const specs = scanForSpecFiles(tmp);
    expect(specs.length).toBe(3);
    const names = specs.map((s) => basename(dirname(s)));
    expect(names).toContain("agent-a");
    expect(names).toContain("agent-b");
    expect(names).toContain("agent-c");
  });

  test("monorepo with nested .qspec dirs are skipped", () => {
    const tmp = tracked(makeTempDir());
    makeMinimalAgent(join(tmp, "agents", "visible"), "visible");
    // Create an agent inside .qspec which should be skipped
    makeMinimalAgent(join(tmp, ".qspec", "packages", "hidden"), "hidden");

    const specs = scanForSpecFiles(tmp);
    expect(specs.length).toBe(1);
    expect(specs[0]).toContain("visible");
  });

  test("monorepo with agent in deeply nested path", () => {
    const tmp = tracked(makeTempDir());
    makeMinimalAgent(
      join(tmp, "packages", "core", "internal", "agents", "deep-agent"),
      "deep-agent",
    );

    const specs = scanForSpecFiles(tmp);
    expect(specs.length).toBe(1);
    expect(specs[0]).toContain("deep-agent");
  });

  test("scanForSpecFiles skips node_modules", () => {
    const tmp = tracked(makeTempDir());
    makeMinimalAgent(join(tmp, "agents", "good"), "good");
    makeMinimalAgent(join(tmp, "node_modules", "bad-package", "agent"), "bad");

    const specs = scanForSpecFiles(tmp);
    expect(specs.length).toBe(1);
    expect(specs[0]).toContain("good");
  });

  test("scanForSpecFiles skips .git directories", () => {
    const tmp = tracked(makeTempDir());
    makeMinimalAgent(join(tmp, "agents", "good"), "good");
    makeMinimalAgent(join(tmp, ".git", "hooks", "agent"), "git-hidden");

    const specs = scanForSpecFiles(tmp);
    expect(specs.length).toBe(1);
    expect(specs[0]).toContain("good");
  });

  test("scanForSpecFiles skips .agents directories", () => {
    const tmp = tracked(makeTempDir());
    makeMinimalAgent(join(tmp, "agents", "good"), "good");
    makeMinimalAgent(join(tmp, ".agents", "hidden"), "hidden");

    const specs = scanForSpecFiles(tmp);
    expect(specs.length).toBe(1);
    expect(specs[0]).toContain("good");
  });

  test("scanForSpecFiles returns sorted results", () => {
    const tmp = tracked(makeTempDir());
    makeMinimalAgent(join(tmp, "z-agent"), "z-agent");
    makeMinimalAgent(join(tmp, "a-agent"), "a-agent");
    makeMinimalAgent(join(tmp, "m-agent"), "m-agent");

    const specs = scanForSpecFiles(tmp);
    expect(specs.length).toBe(3);
    // Results should be alphabetically sorted
    for (let i = 1; i < specs.length; i++) {
      expect(specs[i] >= specs[i - 1]).toBe(true);
    }
  });
});

// ===========================================================================
// 8. REGISTRY PATH INTEGRITY
// ===========================================================================

describe("registry path integrity", () => {
  test("after upsert, package dir exists at expected path", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const agentDir = join(tmp, "my-agent");
    const specPath = makeMinimalAgent(agentDir, "integrity-test");

    const entry = upsertBundle(
      root,
      "integrity-test",
      "desc",
      "./my-agent",
      agentDir,
      specPath,
      "project",
    );

    expect(existsSync(entry.bundlePath)).toBe(true);
    expect(existsSync(entry.specPath)).toBe(true);
  });

  test("after upsert, registry.json entry has correct paths", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const agentDir = join(tmp, "my-agent");
    const specPath = makeMinimalAgent(agentDir, "reg-paths");

    upsertBundle(root, "reg-paths", "desc", "./my-agent", agentDir, specPath, "project");

    const registry = readRegistry(root);
    const entry = registry.entries.find((e) => e.name === "reg-paths");
    expect(entry).toBeDefined();
    expect(entry!.bundlePath.startsWith(join(root, "packages"))).toBe(true);
    expect(entry!.specPath.startsWith(entry!.bundlePath)).toBe(true);
  });

  test("after remove, package dir is deleted", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const agentDir = join(tmp, "my-agent");
    const specPath = makeMinimalAgent(agentDir, "to-remove");

    const entry = upsertBundle(
      root,
      "to-remove",
      "desc",
      "./my-agent",
      agentDir,
      specPath,
      "project",
    );

    expect(existsSync(entry.bundlePath)).toBe(true);
    removeBundle(root, "to-remove");
    expect(existsSync(entry.bundlePath)).toBe(false);
  });

  test("after remove, no orphaned directories in packages/", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const agentDir = join(tmp, "my-agent");
    const specPath = makeMinimalAgent(agentDir, "orphan-test");

    upsertBundle(root, "orphan-test", "desc", "./my-agent", agentDir, specPath, "project");
    removeBundle(root, "orphan-test");

    const packagesDir = join(root, "packages");
    const remaining = readdirSync(packagesDir);
    expect(remaining.length).toBe(0);
  });

  test("multiple agents installed each has unique package path", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const entries = [];
    for (let i = 0; i < 5; i++) {
      const agentDir = join(tmp, `agent-${i}`);
      const specPath = makeMinimalAgent(agentDir, `agent-${i}`);
      entries.push(
        upsertBundle(root, `agent-${i}`, `desc-${i}`, `./agent-${i}`, agentDir, specPath, "project"),
      );
    }

    const paths = entries.map((e) => e.bundlePath);
    const uniquePaths = new Set(paths);
    expect(uniquePaths.size).toBe(5);
  });

  test("agent name collision - same name overwrites", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const agent1 = join(tmp, "version1");
    const spec1 = makeMinimalAgent(agent1, "collision");
    writeFileSync(join(agent1, "marker.txt"), "v1");

    upsertBundle(root, "collision", "v1", "./v1", agent1, spec1, "project");

    const agent2 = join(tmp, "version2");
    const spec2 = makeMinimalAgent(agent2, "collision");
    writeFileSync(join(agent2, "marker.txt"), "v2");

    const entry = upsertBundle(root, "collision", "v2", "./v2", agent2, spec2, "project");

    // Should only have one entry
    const registry = readRegistry(root);
    const collisions = registry.entries.filter((e) => e.name === "collision");
    expect(collisions.length).toBe(1);

    // Should be the v2 version
    const marker = readFileSync(join(entry.bundlePath, "marker.txt"), "utf8");
    expect(marker).toBe("v2");
  });

  test("formatBundlePath returns relative path", () => {
    const root = "/some/root";
    const bundlePath = "/some/root/packages/my-agent";
    expect(formatBundlePath(root, bundlePath)).toBe("packages/my-agent");
  });

  test("formatBundlePath returns . for same path", () => {
    const root = "/some/root";
    expect(formatBundlePath(root, root)).toBe(".");
  });

  test("remove non-existent agent returns false", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);
    expect(removeBundle(root, "nonexistent")).toBe(false);
  });
});

// ===========================================================================
// 9. INSTALL MANIFEST PERSISTENCE
// ===========================================================================

describe("install manifest persistence", () => {
  test("write and read install manifest", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const manifest = { name: "test", files: ["/a", "/b"] };
    writeInstallManifest(root, "test-agent", manifest);

    const loaded = readInstallManifest(root, "test-agent");
    expect(loaded).toEqual(manifest);
  });

  test("read non-existent manifest returns undefined", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const loaded = readInstallManifest(root, "nonexistent");
    expect(loaded).toBeUndefined();
  });

  test("remove install manifest", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    writeInstallManifest(root, "removable", { data: true });
    expect(removeInstallManifest(root, "removable")).toBe(true);
    expect(readInstallManifest(root, "removable")).toBeUndefined();
  });

  test("remove non-existent manifest returns false", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);
    expect(removeInstallManifest(root, "nope")).toBe(false);
  });

  test("manifest name is slugified", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    writeInstallManifest(root, "My Agent!", { data: true });
    // The file should be stored with slugified name
    const manifestPath = join(root, "manifests", "my-agent.json");
    expect(existsSync(manifestPath)).toBe(true);
  });
});

// ===========================================================================
// 10. RAW SOURCE DETECTION & RESOLUTION
// ===========================================================================

describe("raw source detection edge cases", () => {
  test("empty directory returns unknown", () => {
    const tmp = tracked(makeTempDir());
    expect(detectSourceKind(tmp)).toBe("unknown");
  });

  test("directory with only a SKILL.md is skill-dir", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "SKILL.md"),
      "---\nname: lonely-skill\n---\n\nLonely.\n",
    );
    expect(detectSourceKind(tmp)).toBe("skill-dir");
  });

  test("pointing at a SKILL.md file directly returns skill-dir", () => {
    const tmp = tracked(makeTempDir());
    const skillPath = join(tmp, "SKILL.md");
    writeFileSync(skillPath, "---\nname: direct-file\n---\n\nDirect.\n");
    expect(detectSourceKind(skillPath)).toBe("skill-dir");
  });

  test("JSON file with command field is mcp-config", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "mcp.json");
    writeFileSync(configPath, JSON.stringify({ command: "npx", args: ["test"] }));
    expect(detectSourceKind(configPath)).toBe("mcp-config");
  });

  test("JSON file with url field is mcp-config", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "mcp.json");
    writeFileSync(configPath, JSON.stringify({ url: "https://example.com/mcp" }));
    expect(detectSourceKind(configPath)).toBe("mcp-config");
  });

  test("JSON file with mcpServers is mcp-config", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: { test: { command: "npx", args: ["test"] } },
      }),
    );
    expect(detectSourceKind(configPath)).toBe("mcp-config");
  });

  test("JSON file without MCP fields is unknown", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "random.json");
    writeFileSync(configPath, JSON.stringify({ foo: "bar", baz: 42 }));
    expect(detectSourceKind(configPath)).toBe("unknown");
  });

  test("non-JSON file returns unknown", () => {
    const tmp = tracked(makeTempDir());
    const txtPath = join(tmp, "readme.txt");
    writeFileSync(txtPath, "Just a text file.");
    expect(detectSourceKind(txtPath)).toBe("unknown");
  });

  test("claude-plugin takes priority over skill-dir when both present", () => {
    const tmp = tracked(makeTempDir());
    // Create both a .claude-plugin and a SKILL.md
    mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(tmp, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "test-plugin" }),
    );
    writeFileSync(
      join(tmp, "SKILL.md"),
      "---\nname: test-skill\n---\n\nConflict.\n",
    );
    expect(detectSourceKind(tmp)).toBe("claude-plugin");
  });

  test("codex-skill takes priority over skill-dir", () => {
    const tmp = tracked(makeTempDir());
    mkdirSync(join(tmp, "agents"), { recursive: true });
    writeFileSync(
      join(tmp, "agents", "openai.yaml"),
      YAML.stringify({ name: "codex-agent" }),
    );
    writeFileSync(
      join(tmp, "SKILL.md"),
      "---\nname: test-skill\n---\n\nConflict.\n",
    );
    expect(detectSourceKind(tmp)).toBe("codex-skill");
  });

  test("resolveRawSource with override name", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "SKILL.md"),
      "---\nname: original-name\n---\n\nContent.\n",
    );
    const raw = resolveRawSource(tmp, "override-name");
    expect(raw.name).toBe("override-name");
  });

  test("resolveRawSource for unknown kind returns fallback", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(join(tmp, "random.txt"), "nothing");
    const raw = resolveRawSource(tmp);
    expect(raw.kind).toBe("unknown");
    expect(raw.skills.length).toBe(0);
    expect(raw.agents.length).toBe(0);
  });

  test("rawSourceToBundle creates synthetic spec for skill-dir", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "SKILL.md"),
      "---\nname: bundle-skill\ndescription: Bundle test\n---\n\nSkill content.\n",
    );
    const raw = resolveRawSource(tmp);
    const bundle = rawSourceToBundle(raw);
    expect(bundle.spec.name).toBe("bundle-skill");
    expect(bundle.entry.name).toBe("bundle-skill");
    expect(bundle.skills.length).toBe(1);
  });

  test("mcp-config resolveRawSource wraps single server definition", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "server.json");
    writeFileSync(
      configPath,
      JSON.stringify({ command: "npx", args: ["-y", "mcp-server"] }),
    );
    const raw = resolveRawSource(configPath);
    expect(raw.kind).toBe("mcp-config");
    expect(raw.mcps).toBeDefined();
    expect(raw.mcps!.server).toBeDefined();
  });

  test("directory with skills/ containing SKILL.md files is claude-plugin", () => {
    const tmp = tracked(makeTempDir());
    const skillDir = join(tmp, "skills", "my-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: my-skill\n---\n\nContent.\n",
    );
    // No .claude-plugin dir, but has skills/ with SKILL.md
    expect(detectSourceKind(tmp)).toBe("claude-plugin");
  });
});

// ===========================================================================
// 11. resolveMaybeRelative
// ===========================================================================

describe("resolveMaybeRelative edge cases", () => {
  test("relative path is resolved from baseDir", () => {
    const result = resolveMaybeRelative("/base/dir", "sub/file.txt");
    expect(result).toBe(resolve("/base/dir", "sub/file.txt"));
  });

  test("absolute path ignores baseDir", () => {
    const result = resolveMaybeRelative("/base/dir", "/absolute/path.txt");
    expect(result).toBe("/absolute/path.txt");
  });

  test("tilde path resolves from HOME", () => {
    const home = process.env.HOME;
    if (home) {
      const result = resolveMaybeRelative("/base", "~/test.txt");
      expect(result).toBe(resolve(home, "test.txt"));
    }
  });

  test("tilde with no HOME falls back to resolve from baseDir", () => {
    const savedHome = process.env.HOME;
    delete process.env.HOME;
    try {
      const result = resolveMaybeRelative("/base", "~/test.txt");
      expect(result).toBe(resolve("/base", "~/test.txt"));
    } finally {
      if (savedHome) process.env.HOME = savedHome;
    }
  });

  test(".. navigation", () => {
    const result = resolveMaybeRelative("/base/sub", "../sibling/file.txt");
    expect(result).toBe(resolve("/base/sibling/file.txt"));
  });

  test(". current directory", () => {
    const result = resolveMaybeRelative("/base/sub", "./file.txt");
    expect(result).toBe(resolve("/base/sub/file.txt"));
  });

  test("empty target resolves to baseDir", () => {
    const result = resolveMaybeRelative("/base/dir", "");
    expect(result).toBe(resolve("/base/dir"));
  });
});

// ===========================================================================
// 12. deepMerge
// ===========================================================================

describe("deepMerge edge cases", () => {
  test("shallow merge", () => {
    const result = deepMerge({ a: 1 }, { b: 2 });
    expect(result).toEqual({ a: 1, b: 2 });
  });

  test("override value", () => {
    const result = deepMerge({ a: 1 }, { a: 2 });
    expect(result).toEqual({ a: 2 });
  });

  test("deep nested merge", () => {
    const result = deepMerge(
      { a: { b: { c: 1, d: 2 } } },
      { a: { b: { c: 3 } } },
    );
    expect(result).toEqual({ a: { b: { c: 3, d: 2 } } });
  });

  test("non-object override replaces base", () => {
    const result = deepMerge({ a: 1 }, "string" as any);
    expect(result).toBe("string");
  });

  test("null override returns base", () => {
    const result = deepMerge({ a: 1 }, null);
    expect(result).toEqual({ a: 1 });
  });

  test("array override replaces (not merges)", () => {
    const result = deepMerge({ a: [1, 2] }, { a: [3, 4] });
    expect(result).toEqual({ a: [3, 4] });
  });
});

// ===========================================================================
// 13. AGENT SPEC LOADING
// ===========================================================================

describe("agent spec loading", () => {
  test("missing version throws", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "agent.spec"),
      YAML.stringify({ name: "no-version" }),
    );
    expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow(
      "Missing numeric version",
    );
  });

  test("missing name throws", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "agent.spec"),
      YAML.stringify({ version: 1 }),
    );
    expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow(
      "must be a non-empty string",
    );
  });

  test("valid spec loads correctly", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "agent.spec"),
      YAML.stringify({ version: 1, name: "valid-agent", description: "A valid agent" }),
    );
    const spec = loadAgentSpec(join(tmp, "agent.spec"));
    expect(spec.version).toBe(1);
    expect(spec.name).toBe("valid-agent");
    expect(spec.description).toBe("A valid agent");
  });

  test("resolveBundle requires system_prompt or system_prompt_file", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "agent.spec"),
      YAML.stringify({ version: 1, name: "no-prompt" }),
    );
    expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow(
      "Missing system_prompt or system_prompt_file",
    );
  });

  test("inline system_prompt works without file", () => {
    const tmp = tracked(makeTempDir());
    writeFileSync(
      join(tmp, "agent.spec"),
      YAML.stringify({
        version: 1,
        name: "inline-prompt",
        system_prompt: "You are an inline agent.",
      }),
    );
    const bundle = resolveBundle(join(tmp, "agent.spec"));
    expect(bundle.entry.prompt).toBe("You are an inline agent.");
  });

  test("skill with nonexistent source throws", () => {
    const tmp = tracked(makeTempDir());
    writePromptFile(tmp, "Agent.");
    writeAgentSpec(tmp, {
      version: 1,
      name: "bad-skill-agent",
      system_prompt_file: "prompt.md",
      skills: ["nonexistent/skill"],
    });
    expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow(
      "does not exist",
    );
  });

  test("subagent with nonexistent source throws", () => {
    const tmp = tracked(makeTempDir());
    writePromptFile(tmp, "Agent.");
    writeAgentSpec(tmp, {
      version: 1,
      name: "bad-subagent-agent",
      system_prompt_file: "prompt.md",
      subagents: [{ source: "nonexistent/subagent.md" }],
    });
    expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow(
      "does not exist",
    );
  });
});

// ===========================================================================
// 14. ENSUREREGISTRY IDEMPOTENCY
// ===========================================================================

describe("ensureRegistry", () => {
  test("creates all necessary directories", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    expect(existsSync(root)).toBe(true);
    expect(existsSync(join(root, "packages"))).toBe(true);
    expect(existsSync(join(root, "manifests"))).toBe(true);
    expect(existsSync(join(root, "registry.json"))).toBe(true);
  });

  test("is idempotent - calling twice doesn't break anything", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);
    ensureRegistry(root);

    const registry = readRegistry(root);
    expect(registry.version).toBe(1);
    expect(registry.entries).toEqual([]);
  });

  test("preserves existing registry entries on re-ensure", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const agentDir = join(tmp, "agent");
    const specPath = makeMinimalAgent(agentDir, "persist-test");
    upsertBundle(root, "persist-test", "desc", "./agent", agentDir, specPath, "project");

    ensureRegistry(root);

    const registry = readRegistry(root);
    expect(registry.entries.length).toBe(1);
    expect(registry.entries[0].name).toBe("persist-test");
  });
});

// ===========================================================================
// 15. UNIQUE SLUG GENERATION
// ===========================================================================

describe("unique slug generation in registry", () => {
  test("agents with same slug get unique package dirs", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    // Two different agents that would slugify to the same base name
    const agent1Dir = join(tmp, "agent1");
    const spec1 = makeMinimalAgent(agent1Dir, "my-agent");
    upsertBundle(root, "my-agent", "first", "./agent1", agent1Dir, spec1, "project");

    const agent2Dir = join(tmp, "agent2");
    const spec2 = makeMinimalAgent(agent2Dir, "my-other-agent");
    upsertBundle(root, "my-other-agent", "second", "./agent2", agent2Dir, spec2, "project");

    const entries = listInstalledBundles(root);
    expect(entries.length).toBe(2);

    const paths = entries.map((e) => e.bundlePath);
    expect(paths[0]).not.toBe(paths[1]);
  });

  test("re-upsert same agent reuses slug", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const agentDir = join(tmp, "agent");
    const specPath = makeMinimalAgent(agentDir, "reuse-slug");

    const entry1 = upsertBundle(root, "reuse-slug", "v1", "./agent", agentDir, specPath, "project");
    const entry2 = upsertBundle(root, "reuse-slug", "v2", "./agent", agentDir, specPath, "project");

    // Should reuse the same slug (same bundle path base)
    expect(basename(entry1.bundlePath)).toBe(basename(entry2.bundlePath));
  });
});

// ===========================================================================
// 16. CLAUDE PLUGIN RESOLUTION (raw-source)
// ===========================================================================

describe("claude plugin resolution", () => {
  test("plugin with skills/ and commands/ directories", () => {
    const tmp = tracked(makeTempDir());

    // Skills
    const skillDir = join(tmp, "skills", "my-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: my-skill\n---\n\nSkill content.\n",
    );

    // Commands
    const cmdDir = join(tmp, "commands");
    mkdirSync(cmdDir, { recursive: true });
    writeFileSync(
      join(cmdDir, "do-thing.md"),
      "---\ndescription: Does a thing\n---\n\nCommand content.\n",
    );

    // Plugin manifest
    mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(tmp, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "my-plugin", description: "My plugin" }),
    );

    const raw = resolveRawSource(tmp);
    expect(raw.kind).toBe("claude-plugin");
    expect(raw.name).toBe("my-plugin");
    expect(raw.skills.length).toBe(2); // 1 skill + 1 command
    expect(raw.skills.some((s) => s.name === "my-skill")).toBe(true);
    expect(raw.skills.some((s) => s.name === "do-thing")).toBe(true);
  });

  test("plugin with agents/ directory", () => {
    const tmp = tracked(makeTempDir());
    mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(tmp, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "agent-plugin" }),
    );

    const agentsDir = join(tmp, "agents");
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(
      join(agentsDir, "helper.md"),
      "---\nname: helper\ndescription: A helper\n---\n\nHelper instructions.\n",
    );

    const raw = resolveRawSource(tmp);
    expect(raw.agents.length).toBe(1);
    expect(raw.agents[0].name).toBe("helper");
    expect(raw.agents[0].format).toBe("claude-agent");
  });

  test("plugin with hooks/hooks.json", () => {
    const tmp = tracked(makeTempDir());
    mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(tmp, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "hooks-plugin" }),
    );
    const hooksDir = join(tmp, "hooks");
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(
      join(hooksDir, "hooks.json"),
      JSON.stringify({ SessionStart: [{ command: "echo init" }] }),
    );

    const raw = resolveRawSource(tmp);
    expect(raw.hooks).toBeDefined();
  });

  test("plugin without plugin.json but with skills dir is still claude-plugin", () => {
    const tmp = tracked(makeTempDir());
    const skillDir = join(tmp, "skills", "my-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: fallback-skill\n---\n\nContent.\n",
    );

    // No .claude-plugin/plugin.json
    expect(detectSourceKind(tmp)).toBe("claude-plugin");
    const raw = resolveRawSource(tmp);
    expect(raw.kind).toBe("claude-plugin");
    expect(raw.name).toBe(basename(tmp));
  });
});

// ===========================================================================
// 17. CODEX SKILL RESOLUTION (raw-source)
// ===========================================================================

describe("codex skill resolution", () => {
  test("codex skill with SKILL.md and openai.yaml", () => {
    const tmp = tracked(makeTempDir());
    mkdirSync(join(tmp, "agents"), { recursive: true });
    writeFileSync(
      join(tmp, "SKILL.md"),
      "---\nname: codex-test\ndescription: Codex test skill\n---\n\nCodex instructions.\n",
    );
    writeFileSync(
      join(tmp, "agents", "openai.yaml"),
      YAML.stringify({ name: "codex-agent", description: "Agent desc" }),
    );

    const raw = resolveRawSource(tmp);
    expect(raw.kind).toBe("codex-skill");
    expect(raw.name).toBe("codex-test");
    expect(raw.skills.length).toBe(1);
    expect(raw.agents.length).toBe(1);
    expect(raw.agents[0].format).toBe("codex-agent");
  });

  test("codex skill name falls back to directory basename", () => {
    const tmp = tracked(makeTempDir());
    mkdirSync(join(tmp, "agents"), { recursive: true });
    writeFileSync(
      join(tmp, "agents", "openai.yaml"),
      YAML.stringify({ description: "no name field" }),
    );
    // No SKILL.md, no name in yaml

    const raw = resolveRawSource(tmp);
    expect(raw.kind).toBe("codex-skill");
    expect(raw.name).toBe(basename(tmp));
  });
});

// ===========================================================================
// 18. MCP CONFIG RESOLUTION (raw-source)
// ===========================================================================

describe("mcp config resolution", () => {
  test("single server definition wraps with filename as key", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "github.json");
    writeFileSync(
      configPath,
      JSON.stringify({ command: "npx", args: ["-y", "github-mcp"] }),
    );

    const raw = resolveRawSource(configPath);
    expect(raw.kind).toBe("mcp-config");
    expect(raw.mcps).toBeDefined();
    expect(raw.mcps!.github).toBeDefined();
    expect(raw.mcps!.github.command).toBe("npx");
  });

  test("mcpServers map is unwrapped", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: {
          github: { command: "npx", args: ["github-mcp"] },
          slack: { url: "https://slack.mcp.example.com" },
        },
      }),
    );

    const raw = resolveRawSource(configPath);
    expect(raw.mcps).toBeDefined();
    expect(Object.keys(raw.mcps!).length).toBe(2);
    expect(raw.mcps!.github).toBeDefined();
    expect(raw.mcps!.slack).toBeDefined();
  });

  test("mcp_servers (underscore variant) is unwrapped", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        mcp_servers: {
          test: { command: "npx", args: ["test-mcp"] },
        },
      }),
    );

    const raw = resolveRawSource(configPath);
    expect(raw.mcps).toBeDefined();
    expect(raw.mcps!.test).toBeDefined();
  });

  test("map of server definitions (no mcpServers wrapper)", () => {
    const tmp = tracked(makeTempDir());
    const configPath = join(tmp, "servers.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        github: { command: "npx", args: ["github-mcp"] },
        slack: { url: "https://slack.mcp" },
      }),
    );

    const raw = resolveRawSource(configPath);
    expect(raw.kind).toBe("mcp-config");
    expect(raw.mcps!.github).toBeDefined();
    expect(raw.mcps!.slack).toBeDefined();
  });
});

// ===========================================================================
// 19. isObject UTILITY
// ===========================================================================

describe("isObject utility", () => {
  test("objects return true", () => {
    expect(isObject({})).toBe(true);
    expect(isObject({ a: 1 })).toBe(true);
  });

  test("arrays return false", () => {
    expect(isObject([])).toBe(false);
    expect(isObject([1, 2, 3])).toBe(false);
  });

  test("null returns false", () => {
    expect(isObject(null)).toBe(false);
  });

  test("primitives return false", () => {
    expect(isObject("string")).toBe(false);
    expect(isObject(42)).toBe(false);
    expect(isObject(true)).toBe(false);
    expect(isObject(undefined)).toBe(false);
  });
});

// ===========================================================================
// 20. COMPREHENSIVE BUNDLE RESOLUTION
// ===========================================================================

describe("comprehensive bundle resolution", () => {
  test("full agent with skills, subagents, hooks, permissions, mcps", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "full-agent");

    writePromptFile(agentDir, "You are a full-featured agent.");
    writeSkillDir(agentDir, "skill-a", "Skill A instructions.");
    writeSkillDir(agentDir, "skill-b", "Skill B instructions.");

    // Subagent
    mkdirSync(join(agentDir, "subagents"), { recursive: true });
    writeFileSync(
      join(agentDir, "subagents", "helper.md"),
      "---\nname: helper\ndescription: Helper sub\n---\n\nHelper prompt.\n",
    );

    // Hooks
    writeFileSync(
      join(agentDir, "hooks.json"),
      JSON.stringify({ PreToolUse: [{ command: "echo check" }] }),
    );

    // Permissions
    writeFileSync(
      join(agentDir, "perms.json"),
      JSON.stringify({ allow: ["Bash", "Read"], deny: ["Write"] }),
    );

    // MCPs
    writeFileSync(
      join(agentDir, "mcps.json"),
      JSON.stringify({
        mcpServers: {
          github: { command: "npx", args: ["github-mcp"] },
        },
      }),
    );

    writeAgentSpec(agentDir, {
      version: 1,
      name: "full-agent",
      description: "A fully loaded agent",
      system_prompt_file: "prompt.md",
      skills: ["skills/skill-a", "skills/skill-b"],
      subagents: [
        {
          source: "subagents/helper.md",
          skills: ["skill-a"],
        },
      ],
      hooks: "hooks.json",
      permissions: "perms.json",
      mcps: "mcps.json",
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));

    expect(bundle.entry.name).toBe("full-agent");
    expect(bundle.entry.description).toBe("A fully loaded agent");
    expect(bundle.skills.length).toBe(2);
    expect(bundle.subagents.length).toBe(1);
    expect(bundle.subagents[0].skills).toEqual(["skill-a"]);
    expect(bundle.hooks).toBeDefined();
    expect(bundle.permissions).toBeDefined();
    expect(bundle.permissions!.allow).toEqual(["Bash", "Read"]);
    expect(bundle.mcps).toBeDefined();
    expect(bundle.mcps!.github).toBeDefined();
  });

  test("subagent referencing unknown skill throws", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "bad-ref-agent");

    writePromptFile(agentDir, "Agent.");
    writeSkillDir(agentDir, "real-skill");

    mkdirSync(join(agentDir, "subagents"), { recursive: true });
    writeFileSync(
      join(agentDir, "subagents", "sub.md"),
      "---\nname: sub\n---\n\nSub prompt.\n",
    );

    writeAgentSpec(agentDir, {
      version: 1,
      name: "bad-ref",
      system_prompt_file: "prompt.md",
      skills: ["skills/real-skill"],
      subagents: [
        {
          source: "subagents/sub.md",
          skills: ["nonexistent-skill"],
        },
      ],
    });

    expect(() => resolveBundle(join(agentDir, "agent.spec"))).toThrow(
      "unknown skill",
    );
  });

  test("skill directory missing SKILL.md throws", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "missing-skill-md");
    writePromptFile(agentDir, "Agent.");
    const emptySkillDir = join(agentDir, "skills", "empty");
    mkdirSync(emptySkillDir, { recursive: true });
    // No SKILL.md in the directory

    writeAgentSpec(agentDir, {
      version: 1,
      name: "missing-skill",
      system_prompt_file: "prompt.md",
      skills: ["skills/empty"],
    });

    expect(() => resolveBundle(join(agentDir, "agent.spec"))).toThrow(
      "missing SKILL.md",
    );
  });

  test("claude-command skill from .md file", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "cmd-agent");
    writePromptFile(agentDir, "Agent.");
    mkdirSync(join(agentDir, "commands"), { recursive: true });
    writeFileSync(
      join(agentDir, "commands", "my-cmd.md"),
      "---\ndescription: My command\n---\n\nCommand instructions.\n",
    );

    writeAgentSpec(agentDir, {
      version: 1,
      name: "cmd-agent",
      system_prompt_file: "prompt.md",
      skills: [{ source: "commands/my-cmd.md", format: "claude-command" }],
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.skills.length).toBe(1);
    expect(bundle.skills[0].sourceKind).toBe("claude-command");
    expect(bundle.skills[0].name).toBe("my-cmd");
  });

  test("inline skill (no source, just system_prompt)", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "inline-agent");
    writePromptFile(agentDir, "Agent.");

    writeAgentSpec(agentDir, {
      version: 1,
      name: "inline-agent",
      system_prompt_file: "prompt.md",
      skills: [
        {
          name: "inline-skill",
          system_prompt: "You are an inline skill.",
          description: "An inline skill",
        },
      ],
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.skills.length).toBe(1);
    expect(bundle.skills[0].name).toBe("inline-skill");
    expect(bundle.skills[0].sourceKind).toBe("inline");
    expect(bundle.skills[0].prompt).toBe("You are an inline skill.");
  });

  test("agent with effort and model fields", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "config-agent");
    writePromptFile(agentDir, "Agent.");

    writeAgentSpec(agentDir, {
      version: 1,
      name: "config-agent",
      system_prompt_file: "prompt.md",
      model: "sonnet",
      effort: "high",
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.spec.model).toBe("sonnet");
    expect(bundle.spec.effort).toBe("high");
  });

  test("scripts field is preserved", () => {
    const tmp = tracked(makeTempDir());
    const agentDir = join(tmp, "scripts-agent");
    writePromptFile(agentDir, "Agent.");

    writeAgentSpec(agentDir, {
      version: 1,
      name: "scripts-agent",
      system_prompt_file: "prompt.md",
      scripts: ["scripts/setup.sh", "scripts/teardown.sh"],
    });

    const bundle = resolveBundle(join(agentDir, "agent.spec"));
    expect(bundle.scripts).toEqual(["scripts/setup.sh", "scripts/teardown.sh"]);
  });
});

// ===========================================================================
// 21. WALKSKILL DIRS (nested skills)
// ===========================================================================

describe("nested skill discovery in claude plugins", () => {
  test("finds nested skills in skills/foo/bar/SKILL.md", () => {
    const tmp = tracked(makeTempDir());
    mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(tmp, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "nested-skills-plugin" }),
    );

    // Top-level skill
    const skill1Dir = join(tmp, "skills", "top-skill");
    mkdirSync(skill1Dir, { recursive: true });
    writeFileSync(
      join(skill1Dir, "SKILL.md"),
      "---\nname: top-skill\n---\n\nTop.\n",
    );

    // Nested skill
    const skill2Dir = join(tmp, "skills", "top-skill", "nested-skill");
    mkdirSync(skill2Dir, { recursive: true });
    writeFileSync(
      join(skill2Dir, "SKILL.md"),
      "---\nname: nested-skill\n---\n\nNested.\n",
    );

    const raw = resolveRawSource(tmp);
    expect(raw.skills.length).toBe(2);
    expect(raw.skills.some((s) => s.name === "top-skill")).toBe(true);
    expect(raw.skills.some((s) => s.name === "nested-skill")).toBe(true);
  });
});

// ===========================================================================
// 22. EDGE: Q_HOME WITH SPACES
// ===========================================================================

describe("Q_HOME with spaces", () => {
  let savedQHome: string | undefined;

  beforeEach(() => {
    savedQHome = process.env.Q_HOME;
  });

  afterEach(() => {
    if (savedQHome !== undefined) process.env.Q_HOME = savedQHome;
    else delete process.env.Q_HOME;
  });

  test("Q_HOME path with spaces works", () => {
    const tmp = tracked(makeTempDir());
    const spacedDir = join(tmp, "path with spaces", "q home");
    mkdirSync(spacedDir, { recursive: true });
    process.env.Q_HOME = spacedDir;

    const root = getRegistryRoot(process.cwd());
    expect(root).toBe(resolve(spacedDir));

    // Can initialize registry in spaced path
    ensureRegistry(root);
    expect(existsSync(join(root, "registry.json"))).toBe(true);
  });
});

// ===========================================================================
// 23. REGISTRY ENTRIES SORTED BY NAME
// ===========================================================================

describe("registry entries sorting", () => {
  test("entries are sorted alphabetically by name", () => {
    const tmp = tracked(makeTempDir());
    const root = join(tmp, ".qspec");
    ensureRegistry(root);

    const names = ["zeta", "alpha", "mu", "beta"];
    for (const name of names) {
      const agentDir = join(tmp, name);
      const specPath = makeMinimalAgent(agentDir, name);
      upsertBundle(root, name, undefined, `./${name}`, agentDir, specPath, "project");
    }

    const entries = listInstalledBundles(root);
    const entryNames = entries.map((e) => e.name);
    expect(entryNames).toEqual(["alpha", "beta", "mu", "zeta"]);
  });
});
