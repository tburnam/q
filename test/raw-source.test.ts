import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import {
  detectSourceKind,
  parseGitHubTreeUrl,
  rawSourceToBundle,
  resolveRawSource,
} from "../src/raw-source";

const repoRoot = process.cwd();

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-raw-source-test-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// detectSourceKind
// ---------------------------------------------------------------------------

describe("detectSourceKind", () => {
  test("detects Claude plugin (has .claude-plugin/plugin.json)", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
    expect(detectSourceKind(pluginPath)).toBe("claude-plugin");
  });

  test("detects Codex skill (has agents/openai.yaml)", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, "agents"), { recursive: true });
      writeFileSync(join(tmp, "SKILL.md"), "---\nname: test\n---\n\nContent.");
      writeFileSync(
        join(tmp, "agents", "openai.yaml"),
        YAML.stringify({ interface: { display_name: "test" } }),
      );
      expect(detectSourceKind(tmp)).toBe("codex-skill");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects skill directory (has SKILL.md)", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(join(tmp, "SKILL.md"), "---\nname: test\n---\n\nContent.");
      expect(detectSourceKind(tmp)).toBe("skill-dir");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns unknown for unrecognized format", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(join(tmp, "random.txt"), "nothing");
      expect(detectSourceKind(tmp)).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns unknown for empty directory", () => {
    const tmp = makeTempDir();
    try {
      expect(detectSourceKind(tmp)).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects claude-plugin-like directory with skills/ but no plugin.json", () => {
    const tmp = makeTempDir();
    try {
      const skillDir = join(tmp, "skills", "my-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "---\nname: my-skill\n---\n\nContent.");
      expect(detectSourceKind(tmp)).toBe("claude-plugin");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects bare SKILL.md file", () => {
    const tmp = makeTempDir();
    try {
      const skillMd = join(tmp, "SKILL.md");
      writeFileSync(skillMd, "---\nname: test\n---\n\nContent.");
      expect(detectSourceKind(skillMd)).toBe("skill-dir");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects MCP config (JSON file with command field)", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "mcp.json");
      writeFileSync(mcpFile, JSON.stringify({ command: "npx", args: ["-y", "server"] }));
      expect(detectSourceKind(mcpFile)).toBe("mcp-config");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects MCP config with url field", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "mcp.json");
      writeFileSync(mcpFile, JSON.stringify({ url: "http://localhost:3000" }));
      expect(detectSourceKind(mcpFile)).toBe("mcp-config");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("detects MCP config with mcpServers wrapper", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "mcp.json");
      writeFileSync(
        mcpFile,
        JSON.stringify({
          mcpServers: {
            github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
          },
        }),
      );
      expect(detectSourceKind(mcpFile)).toBe("mcp-config");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns unknown for non-JSON file", () => {
    const tmp = makeTempDir();
    try {
      const textFile = join(tmp, "notes.txt");
      writeFileSync(textFile, "Just text");
      expect(detectSourceKind(textFile)).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// resolveRawSource
// ---------------------------------------------------------------------------

describe("resolveRawSource", () => {
  test("resolves Claude plugin into RawSource", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
    const raw = resolveRawSource(pluginPath);
    expect(raw.kind).toBe("claude-plugin");
    expect(raw.name).toBe("frontend-design");
    expect(raw.skills.length).toBeGreaterThanOrEqual(1);
  });

  test("resolves skill directory into RawSource", () => {
    const skillPath = resolve(
      repoRoot,
      "examples/plugins/frontend-design/skills/frontend-design",
    );
    const raw = resolveRawSource(skillPath);
    expect(raw.kind).toBe("skill-dir");
    expect(raw.skills.length).toBe(1);
    expect(raw.skills[0].name).toBe("frontend-design");
  });

  test("resolves Codex skill into RawSource", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, "agents"), { recursive: true });
      writeFileSync(
        join(tmp, "SKILL.md"),
        "---\nname: codex-skill\ndescription: A codex skill\n---\n\nInstructions.",
      );
      writeFileSync(
        join(tmp, "agents", "openai.yaml"),
        YAML.stringify({ interface: { display_name: "codex-skill" } }),
      );

      const raw = resolveRawSource(tmp);
      expect(raw.kind).toBe("codex-skill");
      expect(raw.name).toBe("codex-skill");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves unknown source with 'unknown' kind", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(join(tmp, "random.txt"), "nothing");
      const raw = resolveRawSource(tmp);
      expect(raw.kind).toBe("unknown");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves MCP config into RawSource", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "my-server.json");
      writeFileSync(
        mcpFile,
        JSON.stringify({
          command: "npx",
          args: ["-y", "server"],
        }),
      );
      const raw = resolveRawSource(mcpFile);
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("name override works", () => {
    const skillPath = resolve(
      repoRoot,
      "examples/plugins/frontend-design/skills/frontend-design",
    );
    const raw = resolveRawSource(skillPath, "custom-name");
    expect(raw.name).toBe("custom-name");
  });

  test("Claude plugin with commands/ resolves commands as skills", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/code-review");
    const raw = resolveRawSource(pluginPath);
    expect(raw.kind).toBe("claude-plugin");
    expect(raw.skills.some(s => s.name === "code-review")).toBe(true);
  });

  test("Claude plugin with agents/ resolves agents", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/feature-dev");
    const raw = resolveRawSource(pluginPath);
    expect(raw.kind).toBe("claude-plugin");
    expect(raw.agents.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// rawSourceToBundle
// ---------------------------------------------------------------------------

describe("rawSourceToBundle", () => {
  test("converts RawSource to ResolvedBundle", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
    const raw = resolveRawSource(pluginPath);
    const bundle = rawSourceToBundle(raw);

    expect(bundle.entry.name).toBe("frontend-design");
    expect(bundle.skills.length).toBeGreaterThanOrEqual(1);
    expect(bundle.spec.version).toBe(1);
  });

  test("synthetic prompt is generated", () => {
    const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
    const raw = resolveRawSource(pluginPath);
    const bundle = rawSourceToBundle(raw);

    expect(bundle.entry.prompt).toContain("frontend-design");
  });

  test("MCP source creates bundle with mcps", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "my-server.json");
      writeFileSync(
        mcpFile,
        JSON.stringify({
          command: "npx",
          args: ["-y", "test-server"],
        }),
      );
      const raw = resolveRawSource(mcpFile);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.mcps).toBeDefined();
      expect(bundle.entry.mcps).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("unknown source creates minimal bundle", () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(join(tmp, "random.txt"), "text");
      const raw = resolveRawSource(tmp);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.entry.name).toBe(raw.name);
      expect(bundle.skills.length).toBe(0);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// parseGitHubTreeUrl
// ---------------------------------------------------------------------------

describe("parseGitHubTreeUrl", () => {
  test("parses full tree URL with ref and path", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/anthropics/claude-code/tree/main/plugins/frontend-design",
    );
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("anthropics");
    expect(result!.repo).toBe("claude-code");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("plugins/frontend-design");
  });

  test("parses owner/repo slug", () => {
    const result = parseGitHubTreeUrl("tburnam/agent");
    expect(result).not.toBeNull();
    expect(result!.owner).toBe("tburnam");
    expect(result!.repo).toBe("agent");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("");
  });

  test("parses extended slug with path", () => {
    const result = parseGitHubTreeUrl("anthropics/claude-code/plugins/dir");
    expect(result).not.toBeNull();
    expect(result!.path).toBe("plugins/dir");
  });

  test("parses slug with tree/ref/path", () => {
    const result = parseGitHubTreeUrl(
      "anthropics/claude-code/tree/main/plugins/frontend-design",
    );
    expect(result).toEqual({
      owner: "anthropics",
      repo: "claude-code",
      ref: "main",
      path: "plugins/frontend-design",
    });
  });

  test("parses tree URL without path", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo/tree/v2.0");
    expect(result!.ref).toBe("v2.0");
    expect(result!.path).toBe("");
  });

  test("parses bare repo URL", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo");
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.ref).toBe("main");
    expect(result!.path).toBe("");
  });

  test("returns null for non-GitHub URLs", () => {
    expect(parseGitHubTreeUrl("https://gitlab.com/foo/bar")).toBeNull();
  });

  test("returns null for non-URL single words", () => {
    expect(parseGitHubTreeUrl("not-a-url")).toBeNull();
  });

  test("returns null for empty string", () => {
    expect(parseGitHubTreeUrl("")).toBeNull();
  });

  test("handles trailing slash", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo/tree/main/path/");
    expect(result!.path).toBe("path");
  });

  test("handles query parameters", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/path?foo=bar",
    );
    expect(result!.path).toBe("path");
  });

  test("handles fragment", () => {
    const result = parseGitHubTreeUrl(
      "https://github.com/owner/repo/tree/main/path#readme",
    );
    expect(result!.path).toBe("path");
  });

  test("handles branch with dots", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo/tree/v1.2.3");
    expect(result!.ref).toBe("v1.2.3");
  });

  test("parses bare repo URL with trailing slash", () => {
    const result = parseGitHubTreeUrl("https://github.com/owner/repo/");
    expect(result!.owner).toBe("owner");
    expect(result!.repo).toBe("repo");
    expect(result!.ref).toBe("main");
  });
});
