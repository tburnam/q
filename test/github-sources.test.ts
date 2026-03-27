/**
 * GitHub URL parsing and source detection tests — comprehensive coverage
 * of parseGitHubTreeUrl, detectSourceKind, resolveRawSource, and
 * rawSourceToBundle for various source types.
 */
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseGitHubTreeUrl,
  detectSourceKind,
  resolveRawSource,
  rawSourceToBundle,
} from "../src/raw-source";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-github-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// parseGitHubTreeUrl — comprehensive URL patterns
// ---------------------------------------------------------------------------

describe("parseGitHubTreeUrl", () => {
  test("full URL with ref and path", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/anthropics/claude-code/tree/main/plugins/frontend-design",
    );
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "plugins/frontend-design",
    });
  });

  test("full URL with ref only (no path)", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/anthropics/claude-code/tree/main",
    );
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "",
    });
  });

  test("full URL with branch containing dashes", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/feature-branch-123/src/lib",
    );
    expect(result).toEqual({
      owner: "owner",
      repo: "repo",
      ref: "feature-branch-123",
      path: "src/lib",
    });
  });

  test("full URL with tag ref (v1.0.0)", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/v1.0.0/packages/core",
    );
    expect(result).toEqual({
      owner: "owner",
      repo: "repo",
      ref: "v1.0.0",
      path: "packages/core",
    });
  });

  test("full URL with commit SHA ref", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/abc123def/src",
    );
    expect(result).toEqual({
      owner: "owner",
      repo: "repo",
      ref: "abc123def",
      path: "src",
    });
  });

  test("bare repo URL (no tree)", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/anthropics/claude-code",
    );
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "",
    });
  });

  test("bare repo URL with trailing slash", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/anthropics/claude-code/",
    );
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "",
    });
  });

  test("simple slug: owner/repo", () => {
    const result = parseGitHubTreeUrl("anthropics/claude-code");
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "",
    });
  });

  test("extended slug: owner/repo/path/to/dir", () => {
    const result = parseGitHubTreeUrl("anthropics/claude-code/plugins/frontend-design");
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "plugins/frontend-design",
    });
  });

  test("slug with tree/ref: owner/repo/tree/ref/path", () => {
    const result = parseGitHubTreeUrl(
      "anthropics/claude-code/tree/develop/plugins/frontend-design",
    );
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "develop",
      path: "plugins/frontend-design",
    });
  });

  test("URL with query params stripped", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/src?tab=readme",
    );
    expect(result).toEqual({
      owner: "owner",
      repo: "repo",
      ref: "main",
      path: "src",
    });
  });

  test("URL with hash fragment stripped", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/src#heading",
    );
    expect(result).toEqual({
      owner: "owner",
      repo: "repo",
      ref: "main",
      path: "src",
    });
  });

  test("URL with trailing slashes stripped", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/src///",
    );
    expect(result!.path).toBe("src");
  });

  test("returns null for non-GitHub URL", () => {
    expect(parseGitHubTreeUrl("https://gitlab.com/owner/repo")).toBeNull();
  });

  test("returns null for plain file path", () => {
    expect(parseGitHubTreeUrl("/usr/local/bin")).toBeNull();
  });

  test("returns null for empty string", () => {
    expect(parseGitHubTreeUrl("")).toBeNull();
  });

  test("returns null for single word", () => {
    expect(parseGitHubTreeUrl("just-a-word")).toBeNull();
  });

  test("http URL works the same as https", () => {
    const result = parseGitHubTreeUrl(
      "http://github.com/owner/repo/tree/main/src",
    );
    expect(result).toEqual({
      owner: "owner",
      repo: "repo",
      ref: "main",
      path: "src",
    });
  });

  test("owner with dots is valid", () => {
    const result = parseGitHubTreeUrl("my.org/my.repo");
    expect(result).toEqual({
      owner: "my.org",
      repo: "my.repo",
      ref: "main",
      path: "",
    });
  });

  test("deeply nested path", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/a/b/c/d/e/f",
    );
    expect(result!.path).toBe("a/b/c/d/e/f");
  });

  test("path normalization removes double slashes", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/a//b///c",
    );
    expect(result!.path).toBe("a/b/c");
  });
});

// ---------------------------------------------------------------------------
// detectSourceKind
// ---------------------------------------------------------------------------

describe("detectSourceKind", () => {
  test("detects claude-plugin (has .claude-plugin/plugin.json)", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "test-plugin" }),
      );
      expect(detectSourceKind(tmp)).toBe("claude-plugin");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects codex-skill (has agents/openai.yaml)", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, "agents"), { recursive: true });
      writeFileSync(join(tmp, "agents", "openai.yaml"), "name: test");
      expect(detectSourceKind(tmp)).toBe("codex-skill");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects skill-dir (has SKILL.md)", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(join(tmp, "SKILL.md"), "---\nname: test\n---\nBody.");
      expect(detectSourceKind(tmp)).toBe("skill-dir");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects skill-dir when path is SKILL.md file directly", () => {
    const tmp = makeTempDir();
    try {
      const skillFile = join(tmp, "SKILL.md");
      writeFileSync(skillFile, "---\nname: test\n---\nBody.");
      expect(detectSourceKind(skillFile)).toBe("skill-dir");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects mcp-config (JSON with command field)", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "server.json");
      writeFileSync(mcpFile, JSON.stringify({ command: "npx", args: ["server"] }));
      expect(detectSourceKind(mcpFile)).toBe("mcp-config");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects mcp-config (JSON with url field)", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "server.json");
      writeFileSync(mcpFile, JSON.stringify({ url: "http://localhost:3000" }));
      expect(detectSourceKind(mcpFile)).toBe("mcp-config");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects mcp-config (JSON with mcpServers wrapper)", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "servers.json");
      writeFileSync(
        mcpFile,
        JSON.stringify({ mcpServers: { api: { command: "npx" } } }),
      );
      expect(detectSourceKind(mcpFile)).toBe("mcp-config");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects unknown for empty directory", () => {
    const tmp = makeTempDir();
    try {
      expect(detectSourceKind(tmp)).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects unknown for nonexistent path", () => {
    expect(detectSourceKind("/nonexistent/path")).toBe("unknown");
  });

  test("detects claude-plugin for dir with skills/*/SKILL.md but no plugin.json", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, "skills", "my-skill"), { recursive: true });
      writeFileSync(join(tmp, "skills", "my-skill", "SKILL.md"), "---\nname: test\n---\nBody.");
      expect(detectSourceKind(tmp)).toBe("claude-plugin");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("priority: claude-plugin > codex-skill when both present", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "test" }),
      );
      mkdirSync(join(tmp, "agents"), { recursive: true });
      writeFileSync(join(tmp, "agents", "openai.yaml"), "name: test");
      expect(detectSourceKind(tmp)).toBe("claude-plugin");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("non-JSON file returns unknown", () => {
    const tmp = makeTempDir();
    try {
      const txtFile = join(tmp, "readme.txt");
      writeFileSync(txtFile, "not json");
      expect(detectSourceKind(txtFile)).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("JSON file without MCP fields returns unknown", () => {
    const tmp = makeTempDir();
    try {
      const jsonFile = join(tmp, "data.json");
      writeFileSync(jsonFile, JSON.stringify({ key: "value", count: 42 }));
      expect(detectSourceKind(jsonFile)).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// resolveRawSource
// ---------------------------------------------------------------------------

describe("resolveRawSource", () => {
  test("resolves claude-plugin with plugin.json", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "my-plugin", description: "A plugin" }),
      );
      const raw = resolveRawSource(tmp);
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.name).toBe("my-plugin");
      expect(raw.description).toBe("A plugin");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves claude-plugin with skills", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "skill-plugin" }),
      );
      mkdirSync(join(tmp, "skills", "design"), { recursive: true });
      writeFileSync(
        join(tmp, "skills", "design", "SKILL.md"),
        "---\nname: design\ndescription: Design skill\n---\nDesign things.",
      );
      const raw = resolveRawSource(tmp);
      expect(raw.skills.length).toBe(1);
      expect(raw.skills[0].name).toBe("design");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves claude-plugin with commands", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "cmd-plugin" }),
      );
      mkdirSync(join(tmp, "commands"), { recursive: true });
      writeFileSync(
        join(tmp, "commands", "deploy.md"),
        "---\nname: deploy\ndescription: Deploy command\n---\nDeploy the app.",
      );
      const raw = resolveRawSource(tmp);
      // Commands are treated as skills
      expect(raw.skills.length).toBe(1);
      expect(raw.skills[0].name).toBe("deploy");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves claude-plugin with agents", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "agent-plugin" }),
      );
      mkdirSync(join(tmp, "agents"), { recursive: true });
      writeFileSync(
        join(tmp, "agents", "worker.md"),
        "---\nname: worker\ndescription: Worker agent\n---\nI work.",
      );
      const raw = resolveRawSource(tmp);
      expect(raw.agents.length).toBe(1);
      expect(raw.agents[0].name).toBe("worker");
      expect(raw.agents[0].format).toBe("claude-agent");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves codex-skill with openai.yaml", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, "agents"), { recursive: true });
      writeFileSync(
        join(tmp, "agents", "openai.yaml"),
        "name: codex-agent\ndescription: A codex agent",
      );
      writeFileSync(
        join(tmp, "SKILL.md"),
        "---\nname: codex-skill\n---\nDo codex things.",
      );
      const raw = resolveRawSource(tmp);
      expect(raw.kind).toBe("codex-skill");
      expect(raw.skills.length).toBe(1);
      expect(raw.agents.length).toBe(1);
      expect(raw.agents[0].format).toBe("codex-agent");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves skill-dir", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(
        join(tmp, "SKILL.md"),
        "---\nname: standalone-skill\ndescription: A standalone skill\n---\nDo things.",
      );
      const raw = resolveRawSource(tmp);
      expect(raw.kind).toBe("skill-dir");
      expect(raw.name).toBe("standalone-skill");
      expect(raw.skills.length).toBe(1);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves skill-dir from SKILL.md file path directly", () => {
    const tmp = makeTempDir();
    try {
      const skillFile = join(tmp, "SKILL.md");
      writeFileSync(skillFile, "---\nname: direct\n---\nBody.");
      const raw = resolveRawSource(skillFile);
      expect(raw.kind).toBe("skill-dir");
      expect(raw.name).toBe("direct");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves unknown source", () => {
    const tmp = makeTempDir();
    try {
      const raw = resolveRawSource(tmp);
      expect(raw.kind).toBe("unknown");
      expect(raw.skills).toEqual([]);
      expect(raw.agents).toEqual([]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("name override takes precedence", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(
        join(tmp, "SKILL.md"),
        "---\nname: original\n---\nBody.",
      );
      const raw = resolveRawSource(tmp, "overridden");
      expect(raw.name).toBe("overridden");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves hooks from claude-plugin hooks.json", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "hooked" }),
      );
      mkdirSync(join(tmp, "hooks"), { recursive: true });
      writeFileSync(
        join(tmp, "hooks", "hooks.json"),
        JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash" }] } }),
      );
      const raw = resolveRawSource(tmp);
      expect(raw.hooks).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// rawSourceToBundle
// ---------------------------------------------------------------------------

describe("rawSourceToBundle", () => {
  test("converts skill-dir raw source to bundle", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(
        join(tmp, "SKILL.md"),
        "---\nname: my-skill\ndescription: A skill\n---\nDo things.",
      );
      const raw = resolveRawSource(tmp);
      const bundle = rawSourceToBundle(raw);

      expect(bundle.entry.name).toBe("my-skill");
      expect(bundle.skills.length).toBe(1);
      expect(bundle.skills[0].name).toBe("my-skill");
      expect(bundle.specDir).toBe(tmp);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("converts mcp-config raw source to bundle", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "server.json");
      writeFileSync(
        mcpFile,
        JSON.stringify({ command: "npx", args: ["-y", "@mcp/github"] }),
      );
      const raw = resolveRawSource(mcpFile);
      const bundle = rawSourceToBundle(raw);

      expect(bundle.mcps).toBeDefined();
      expect(bundle.mcps!.server).toBeDefined();
      expect(bundle.entry.mcps).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("converts unknown raw source to bundle (synthetic)", () => {
    const tmp = makeTempDir();
    try {
      const raw = resolveRawSource(tmp);
      const bundle = rawSourceToBundle(raw);

      expect(bundle.entry.name).toBeDefined();
      expect(bundle.skills).toEqual([]);
      expect(bundle.subagents).toEqual([]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("bundle entry prompt contains agent name", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(
        join(tmp, "SKILL.md"),
        "---\nname: my-skill\n---\nBody.",
      );
      const raw = resolveRawSource(tmp);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.entry.prompt).toContain("my-skill");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("bundle specPath is synthetic agent.spec path", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(join(tmp, "SKILL.md"), "---\nname: test\n---\nBody.");
      const raw = resolveRawSource(tmp);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.specPath).toBe(join(tmp, "agent.spec"));
    } finally {
      cleanupDir(tmp);
    }
  });

  test("multi-server MCP file resolves all servers", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "config.json");
      writeFileSync(
        mcpFile,
        JSON.stringify({
          mcpServers: {
            github: { command: "npx", args: ["-y", "@mcp/github"] },
            linear: { command: "npx", args: ["-y", "@mcp/linear"] },
            api: { url: "http://localhost:3000" },
          },
        }),
      );
      const raw = resolveRawSource(mcpFile);
      const bundle = rawSourceToBundle(raw);
      expect(Object.keys(bundle.mcps!)).toEqual(["github", "linear", "api"]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Nested skill discovery
// ---------------------------------------------------------------------------

describe("nested skill discovery", () => {
  test("discovers nested skills in skills directory", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(tmp, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "nested-plugin" }),
      );

      // Create nested skills
      mkdirSync(join(tmp, "skills", "level1"), { recursive: true });
      writeFileSync(
        join(tmp, "skills", "level1", "SKILL.md"),
        "---\nname: level1-skill\n---\nBody.",
      );
      mkdirSync(join(tmp, "skills", "level1", "level2"), { recursive: true });
      writeFileSync(
        join(tmp, "skills", "level1", "level2", "SKILL.md"),
        "---\nname: level2-skill\n---\nBody.",
      );

      const raw = resolveRawSource(tmp);
      expect(raw.skills.length).toBe(2);
      const names = raw.skills.map((s) => s.name).sort();
      expect(names).toEqual(["level1-skill", "level2-skill"]);
    } finally {
      cleanupDir(tmp);
    }
  });
});
