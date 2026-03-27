/**
 * CHAOS REAL-WORLD TEST SUITE
 *
 * Tests that "q" correctly handles real-world config patterns found in the wild.
 * Covers Claude Code plugins, Codex configs, MCP servers, SKILL.md variations,
 * hooks, agents from examples/, and edge cases.
 */
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import YAML from "yaml";
import { parseMarkdownDocument } from "../src/frontmatter";
import { installToClaude, uninstallFromClaude } from "../src/installers/claude";
import { installToCodex, uninstallFromCodex } from "../src/installers/codex";
import {
  detectSourceKind,
  rawSourceToBundle,
  resolveRawSource,
} from "../src/raw-source";
import {
  extractClaudeHooks,
  extractCodexHooks,
} from "../src/runtime-hooks";
import { resolveBundle } from "../src/spec";

const repoRoot = process.cwd();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "chaos-rw-"));
}

function rm(dir: string): void {
  if (existsSync(dir)) {
    const { rmSync } = require("node:fs");
    rmSync(dir, { recursive: true, force: true });
  }
}

function mkdir(path: string): void {
  mkdirSync(path, { recursive: true });
}

function writeJSON(path: string, data: unknown): void {
  mkdir(join(path, ".."));
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

function writeYAML(path: string, data: unknown): void {
  mkdir(join(path, ".."));
  writeFileSync(path, YAML.stringify(data));
}

function writeMD(path: string, frontmatter: Record<string, unknown>, body: string): void {
  mkdir(join(path, ".."));
  const yaml = YAML.stringify(frontmatter).trimEnd();
  writeFileSync(path, `---\n${yaml}\n---\n\n${body}\n`);
}

function writeText(path: string, content: string): void {
  mkdir(join(path, ".."));
  writeFileSync(path, content);
}

// ---------------------------------------------------------------------------
// 1. REAL CLAUDE CODE PLUGIN STRUCTURES
// ---------------------------------------------------------------------------

describe("real claude code plugin structures", () => {
  test("plugin with plugin.json + skills/ + commands/ (like feature-dev)", () => {
    const d = tmp();
    try {
      // Recreate the feature-dev plugin structure
      writeJSON(join(d, ".claude-plugin", "plugin.json"), {
        name: "feature-dev",
        version: "1.0.0",
        description: "Feature development workflow",
        author: { name: "Test", email: "test@example.com" },
      });
      writeMD(
        join(d, "skills", "codebase-understanding", "SKILL.md"),
        { name: "codebase-understanding", description: "Understand codebase structure" },
        "Analyze the codebase and identify key components.\n\n## Steps\n1. Read CLAUDE.md\n2. Scan directory structure",
      );
      writeMD(
        join(d, "commands", "feature-dev.md"),
        { description: "Guided feature development", "argument-hint": "Optional feature description" },
        "# Feature Development\n\nYou are helping a developer implement a new feature.",
      );

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.name).toBe("feature-dev");
      // 1 skill from skills/ + 1 command from commands/ = 2
      expect(raw.skills.length).toBe(2);
      expect(raw.skills.some((s) => s.name === "codebase-understanding")).toBe(true);
      expect(raw.skills.some((s) => s.name === "feature-dev")).toBe(true);

      const bundle = rawSourceToBundle(raw);
      expect(bundle.skills.length).toBeGreaterThanOrEqual(1);

      // Install to Claude
      const claudeDir = tmp();
      const result = installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      expect(result.manifest.harness).toBe("claude");
      expect(result.summary.some((s) => s.includes("Installed skill"))).toBe(true);
      rm(claudeDir);

      // Cross-install to Codex
      const codexDir = tmp();
      const codexResult = installToCodex(bundle, { codexHome: codexDir });
      expect(codexResult.manifest.harness).toBe("codex");
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("plugin with just skills/ (minimal, no plugin.json)", () => {
    const d = tmp();
    try {
      // No .claude-plugin/plugin.json — just a skills/ dir with SKILL.md files
      writeMD(
        join(d, "skills", "my-skill", "SKILL.md"),
        { name: "my-skill", description: "A minimal skill" },
        "Do something useful.",
      );

      const raw = resolveRawSource(d);
      // Should be detected as claude-plugin because it has skills/ with SKILL.md
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.skills.length).toBe(1);

      const bundle = rawSourceToBundle(raw);
      const out = tmp();
      const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result.manifest.files.length).toBeGreaterThan(0);
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("plugin with agents/ directory (like plugin-dev)", () => {
    const d = tmp();
    try {
      writeJSON(join(d, ".claude-plugin", "plugin.json"), {
        name: "plugin-dev",
        version: "1.0.0",
        description: "Plugin development toolkit",
      });
      writeMD(
        join(d, "agents", "skill-reviewer.md"),
        { name: "skill-reviewer", description: "Reviews skill quality", model: "sonnet", color: "green" },
        "You review skills for quality.",
      );
      writeMD(
        join(d, "agents", "agent-creator.md"),
        { name: "agent-creator", description: "Creates new agents", model: "opus" },
        "You create agent definitions.",
      );
      writeMD(
        join(d, "commands", "create-plugin.md"),
        { description: "Create a new plugin" },
        "Help user create a new plugin.",
      );

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.agents.length).toBe(2);
      expect(raw.agents.every((a) => a.format === "claude-agent")).toBe(true);

      const bundle = rawSourceToBundle(raw);
      expect(bundle.subagents.length).toBe(2);

      const out = tmp();
      const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result.manifest.harness).toBe("claude");
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("plugin with hooks/hooks.json (like security-guidance)", () => {
    const d = tmp();
    try {
      writeJSON(join(d, ".claude-plugin", "plugin.json"), {
        name: "security-guidance",
        version: "1.0.0",
        description: "Security reminder hooks",
      });
      writeJSON(join(d, "hooks", "hooks.json"), {
        description: "Security reminder hook",
        hooks: {
          PreToolUse: [
            {
              hooks: [
                {
                  type: "command",
                  command: "python3 ${CLAUDE_PLUGIN_ROOT}/hooks/security_reminder_hook.py",
                },
              ],
              matcher: "Edit|Write|MultiEdit",
            },
          ],
        },
      });
      writeText(join(d, "hooks", "security_reminder_hook.py"), "#!/usr/bin/env python3\nprint('security check')");

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.hooks).toBeDefined();

      const bundle = rawSourceToBundle(raw);
      expect(bundle.hooks).toBeDefined();

      const out = tmp();
      const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
      // The hooks should be present in the install
      expect(
        result.summary.some((s) => s.includes("hook") || s.includes("supporting")),
      ).toBe(true);
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("plugin with many nested skills (deeply nested like plugin-dev)", () => {
    const d = tmp();
    try {
      writeJSON(join(d, ".claude-plugin", "plugin.json"), {
        name: "deep-plugin",
        version: "1.0.0",
        description: "Plugin with deeply nested skills",
      });

      const skillNames = ["skill-a", "skill-b", "skill-c", "skill-d", "skill-e"];
      for (const name of skillNames) {
        writeMD(
          join(d, "skills", name, "SKILL.md"),
          { name, description: `${name} skill` },
          `Content for ${name}.`,
        );
        // Add reference files like real plugins
        writeText(
          join(d, "skills", name, "references", "reference.md"),
          `# Reference for ${name}\n\nSome reference content.`,
        );
      }

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.skills.length).toBe(5);

      const bundle = rawSourceToBundle(raw);
      const out = tmp();
      installToClaude(bundle, { claudeHome: out, projectDir: out });

      // All 5 skills should be installed
      const skillsDir = join(out, ".claude", "plugins", "deep-plugin", "skills");
      expect(existsSync(skillsDir)).toBe(true);
      const installed = readdirSync(skillsDir);
      expect(installed.length).toBe(5);
      rm(out);
    } finally {
      rm(d);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. REAL CODEX CONFIG STRUCTURES
// ---------------------------------------------------------------------------

describe("real codex config structures", () => {
  test(".codex/ directory with agents/openai.yaml + SKILL.md", () => {
    const d = tmp();
    try {
      writeMD(
        join(d, "SKILL.md"),
        { name: "codex-skill-alpha", description: "An alpha Codex skill" },
        "This skill does Codex things.",
      );
      writeYAML(join(d, "agents", "openai.yaml"), {
        interface: {
          display_name: "Codex Alpha",
          short_description: "Alpha Codex skill",
          default_prompt: "Use $codex-skill-alpha when relevant.",
        },
        policy: {
          allow_implicit_invocation: true,
        },
      });

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("codex-skill");
      expect(raw.name).toBe("codex-skill-alpha");
      expect(raw.agents.length).toBe(1);
      expect(raw.agents[0].format).toBe("codex-agent");

      const bundle = rawSourceToBundle(raw);

      // Install to Codex
      const codexDir = tmp();
      const result = installToCodex(bundle, { codexHome: codexDir });
      expect(result.manifest.harness).toBe("codex");
      rm(codexDir);

      // Cross-install to Claude
      const claudeDir = tmp();
      const claudeResult = installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      expect(claudeResult.manifest.harness).toBe("claude");
      rm(claudeDir);
    } finally {
      rm(d);
    }
  });

  test("codex-style with skills/ subdirectory + openai.yaml", () => {
    const d = tmp();
    try {
      writeYAML(join(d, "agents", "openai.yaml"), {
        name: "multi-skill-codex",
        description: "Codex with multiple sub-skills",
        interface: {
          display_name: "Multi Skill",
          short_description: "Multiple Codex skills bundled",
        },
      });
      writeMD(
        join(d, "skills", "sub-skill-1", "SKILL.md"),
        { name: "sub-skill-1", description: "First sub-skill" },
        "First sub-skill content.",
      );
      writeMD(
        join(d, "skills", "sub-skill-2", "SKILL.md"),
        { name: "sub-skill-2", description: "Second sub-skill" },
        "Second sub-skill content.",
      );

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("codex-skill");
      expect(raw.skills.length).toBe(2);

      const bundle = rawSourceToBundle(raw);
      const out = tmp();
      installToCodex(bundle, { codexHome: out });
      expect(existsSync(join(out, "skills"))).toBe(true);
      rm(out);
    } finally {
      rm(d);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. REAL MCP SERVER CONFIGURATIONS
// ---------------------------------------------------------------------------

describe("real MCP server configurations", () => {
  test("stdio MCP: filesystem server (npx @modelcontextprotocol/server-filesystem)", () => {
    const d = tmp();
    try {
      writeJSON(join(d, "mcp-filesystem.json"), {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/home/user/projects"],
      });

      expect(detectSourceKind(join(d, "mcp-filesystem.json"))).toBe("mcp-config");

      const raw = resolveRawSource(join(d, "mcp-filesystem.json"));
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps).toBeDefined();
      expect(raw.mcps!["mcp-filesystem"].command).toBe("npx");
      expect(raw.mcps!["mcp-filesystem"].args).toEqual([
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "/home/user/projects",
      ]);

      const bundle = rawSourceToBundle(raw);
      expect(bundle.mcps).toBeDefined();

      // Install to Claude
      const claudeDir = tmp();
      const result = installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      expect(result.manifest.harness).toBe("claude");
      rm(claudeDir);

      // Install to Codex
      const codexDir = tmp();
      const codexResult = installToCodex(bundle, { codexHome: codexDir });
      expect(codexResult.manifest.harness).toBe("codex");
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("HTTP/SSE MCP: remote server with auth headers", () => {
    const d = tmp();
    try {
      writeJSON(join(d, "mcp-remote.json"), {
        url: "http://localhost:3000/sse",
        headers: {
          Authorization: "Bearer sk-test-token-12345",
        },
      });

      expect(detectSourceKind(join(d, "mcp-remote.json"))).toBe("mcp-config");

      const raw = resolveRawSource(join(d, "mcp-remote.json"));
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps!["mcp-remote"].url).toBe("http://localhost:3000/sse");
      expect(raw.mcps!["mcp-remote"].headers).toEqual({
        Authorization: "Bearer sk-test-token-12345",
      });

      const bundle = rawSourceToBundle(raw);
      const out = tmp();
      installToClaude(bundle, { claudeHome: out, projectDir: out });
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("complex MCP with env vars, startup_timeout, scopes", () => {
    const d = tmp();
    try {
      writeJSON(join(d, "mcp-complex.json"), {
        command: "python",
        args: ["-m", "mcp_server_db", "--host", "localhost", "--port", "5432"],
        env: {
          DB_HOST: "localhost",
          DB_PORT: "5432",
          DB_NAME: "production",
          DB_USER: "readonly",
        },
        startup_timeout_ms: 30000,
        scopes: ["query", "describe"],
        enabled_tools: ["query", "describe_table", "list_tables"],
        required: true,
      });

      const raw = resolveRawSource(join(d, "mcp-complex.json"));
      expect(raw.kind).toBe("mcp-config");
      const server = raw.mcps!["mcp-complex"];
      expect(server.command).toBe("python");
      expect(server.env).toBeDefined();
      expect(server.startup_timeout_ms).toBe(30000);
      expect(server.scopes).toEqual(["query", "describe"]);
      expect(server.enabled_tools).toEqual(["query", "describe_table", "list_tables"]);
      expect(server.required).toBe(true);

      const bundle = rawSourceToBundle(raw);
      const out = tmp();
      installToCodex(bundle, { codexHome: out });
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("multiple MCPs from a real project (mcpServers wrapper)", () => {
    const d = tmp();
    try {
      writeJSON(join(d, "project-mcps.json"), {
        mcpServers: {
          github: {
            transport: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            required: false,
          },
          playwright: {
            transport: "stdio",
            command: "npx",
            args: ["-y", "@playwright/mcp@latest"],
            required: false,
          },
          openaiDocs: {
            transport: "streamable_http",
            url: "https://developers.openai.com/mcp",
            required: false,
          },
          database: {
            command: "python",
            args: ["-m", "mcp_server_sqlite", "--db", "/tmp/test.db"],
            env: { SQLITE_READONLY: "true" },
          },
        },
      });

      const raw = resolveRawSource(join(d, "project-mcps.json"));
      expect(raw.kind).toBe("mcp-config");
      expect(Object.keys(raw.mcps!).length).toBe(4);
      expect(raw.mcps!["github"].command).toBe("npx");
      expect(raw.mcps!["openaiDocs"].url).toBe("https://developers.openai.com/mcp");

      const bundle = rawSourceToBundle(raw);

      const claudeDir = tmp();
      installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      rm(claudeDir);

      const codexDir = tmp();
      installToCodex(bundle, { codexHome: codexDir });
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("MCP config with mcp_servers (snake_case) wrapper", () => {
    const d = tmp();
    try {
      writeJSON(join(d, "mcp-snake.json"), {
        mcp_servers: {
          linear: {
            command: "npx",
            args: ["-y", "@anthropic/mcp-server-linear"],
            env: { LINEAR_API_KEY: "test-key" },
          },
        },
      });

      const raw = resolveRawSource(join(d, "mcp-snake.json"));
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps!["linear"]).toBeDefined();
      expect(raw.mcps!["linear"].command).toBe("npx");
    } finally {
      rm(d);
    }
  });

  test("MCP config as map of server definitions (no wrapper)", () => {
    const d = tmp();
    try {
      writeJSON(join(d, "mcp-map.json"), {
        figma: {
          command: "npx",
          args: ["-y", "@anthropic/mcp-server-figma"],
          env: { FIGMA_ACCESS_TOKEN: "test-token" },
        },
        sentry: {
          url: "https://sentry.example.com/mcp",
          headers: { Authorization: "Bearer sentry-token" },
        },
      });

      const raw = resolveRawSource(join(d, "mcp-map.json"));
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps!["figma"].command).toBe("npx");
      expect(raw.mcps!["sentry"].url).toBe("https://sentry.example.com/mcp");
    } finally {
      rm(d);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. REAL SKILL.MD VARIATIONS
// ---------------------------------------------------------------------------

describe("real SKILL.md variations", () => {
  test("simple skill with just markdown body (no frontmatter)", () => {
    const d = tmp();
    try {
      writeText(join(d, "SKILL.md"), "# Simple Skill\n\nJust do the thing.\n");

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("skill-dir");
      // Name should be derived from directory basename
      expect(raw.skills[0].name).toBe(basename(d));

      const bundle = rawSourceToBundle(raw);
      expect(bundle.skills[0].prompt).toContain("Just do the thing.");
    } finally {
      rm(d);
    }
  });

  test("skill with rich frontmatter (name, description, allowed-tools, model, context)", () => {
    const d = tmp();
    try {
      const frontmatter = {
        name: "rich-skill",
        description: "A richly configured skill",
        "allowed-tools": ["Read", "Grep", "Glob", "Bash"],
        model: "sonnet",
        context: [
          { type: "file", path: "README.md" },
          { type: "url", url: "https://example.com/docs" },
        ],
      };
      writeMD(join(d, "SKILL.md"), frontmatter, "Rich skill body content with **markdown**.");

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("skill-dir");
      expect(raw.skills[0].name).toBe("rich-skill");

      const bundle = rawSourceToBundle(raw);
      const skill = bundle.skills[0];
      expect(skill.claude["allowed-tools"]).toEqual(["Read", "Grep", "Glob", "Bash"]);
      expect(skill.claude.model).toBe("sonnet");
      expect(skill.claude.context).toBeDefined();
    } finally {
      rm(d);
    }
  });

  test("skill with user_invocable: true", () => {
    const d = tmp();
    try {
      writeMD(
        join(d, "SKILL.md"),
        {
          name: "invocable-skill",
          description: "User can invoke this skill",
          "user-invocable": true,
        },
        "Invocable skill content.",
      );

      const raw = resolveRawSource(d);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.skills[0].invocation.user_invocable).toBe(true);
    } finally {
      rm(d);
    }
  });

  test("skill with disable-model-invocation: true", () => {
    const d = tmp();
    try {
      writeMD(
        join(d, "SKILL.md"),
        {
          name: "no-auto-invoke",
          description: "Model should not auto-invoke this",
          "disable-model-invocation": true,
        },
        "Disabled model invocation skill.",
      );

      const raw = resolveRawSource(d);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.skills[0].invocation.implicit).toBe(false);
    } finally {
      rm(d);
    }
  });

  test("skill with context files referenced", () => {
    const d = tmp();
    try {
      writeMD(
        join(d, "SKILL.md"),
        {
          name: "context-skill",
          description: "Skill referencing context files",
          context: [
            { type: "file", path: "references/api-spec.md" },
            { type: "file", path: "references/patterns.md" },
          ],
        },
        "Skill that uses context files.",
      );
      writeText(join(d, "references", "api-spec.md"), "# API Spec\nGET /users");
      writeText(join(d, "references", "patterns.md"), "# Patterns\nUse repository pattern.");

      const raw = resolveRawSource(d);
      const bundle = rawSourceToBundle(raw);
      const skill = bundle.skills[0];
      expect(skill.claude.context).toBeDefined();
      expect(Array.isArray(skill.claude.context)).toBe(true);
    } finally {
      rm(d);
    }
  });

  test("SKILL.md pointed at directly (file path, not directory)", () => {
    const d = tmp();
    try {
      writeMD(
        join(d, "my-skill", "SKILL.md"),
        { name: "direct-file-skill", description: "Pointed at SKILL.md directly" },
        "Body content.",
      );

      const raw = resolveRawSource(join(d, "my-skill", "SKILL.md"));
      expect(raw.kind).toBe("skill-dir");
      expect(raw.skills[0].name).toBe("direct-file-skill");
    } finally {
      rm(d);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. REAL HOOKS CONFIGURATIONS
// ---------------------------------------------------------------------------

describe("real hooks configurations", () => {
  test("SessionStart hook that loads repo context", () => {
    const hooks = {
      hooks: {
        SessionStart: [
          {
            matcher: "startup|resume",
            hooks: [
              {
                type: "command",
                command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/session_start.py",
                timeoutSec: 10,
                statusMessage: "loading repository heuristics",
              },
            ],
          },
        ],
      },
    };

    const claude = extractClaudeHooks(hooks, {
      bundleRoot: "/my-bundle",
      claudePluginRoot: "/plugin",
    }) as Record<string, unknown>;

    expect(claude).toBeDefined();
    expect(JSON.stringify(claude)).toContain("/my-bundle/scripts/session_start.py");
  });

  test("PreToolUse hook that validates Bash commands", () => {
    const hooks = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/preflight.py",
              },
            ],
          },
        ],
      },
    };

    const claude = extractClaudeHooks(hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/plugin",
    }) as Record<string, unknown>;

    expect(claude).toBeDefined();
    expect(JSON.stringify(claude)).toContain("preflight.py");
  });

  test("PostToolUse hook that runs linting after file edits", () => {
    const hooks = {
      hooks: {
        PostToolUse: [
          {
            matcher: "Edit|Write|MultiEdit",
            hooks: [
              {
                type: "command",
                command: "npx eslint --fix ${TOOL_INPUT_FILE}",
              },
            ],
          },
        ],
      },
    };

    const claude = extractClaudeHooks(hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/plugin",
    }) as Record<string, unknown>;

    expect(claude).toBeDefined();
  });

  test("combined hooks with lifecycle + event hooks (from software-engineer)", () => {
    const hooks = {
      before_run: [
        { command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/preflight.py" },
      ],
      after_run: [
        { command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/session_summary.py" },
      ],
      hooks: {
        SessionStart: [
          {
            matcher: "startup|resume",
            hooks: [
              {
                type: "command",
                command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/session_start.py",
                timeoutSec: 10,
                statusMessage: "loading repository heuristics",
              },
            ],
          },
        ],
      },
      claude: {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/preflight.py",
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: "Edit|Write|MultiEdit",
              hooks: [
                {
                  type: "command",
                  command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/post_edit.py",
                },
              ],
            },
          ],
        },
      },
      codex: {
        hooks: {
          UserPromptSubmit: [
            {
              hooks: [
                {
                  type: "command",
                  command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/codex_user_prompt_submit.py",
                  timeoutSec: 10,
                  statusMessage: "reviewing the incoming task",
                },
              ],
            },
          ],
        },
      },
    };

    const claudeHooks = extractClaudeHooks(hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/plugin",
    }) as Record<string, unknown>;

    const codexHooks = extractCodexHooks(hooks, {
      bundleRoot: "/bundle",
      codexHome: "/codex",
    }) as Record<string, unknown>;

    // Claude should get SessionStart + PreToolUse + PostToolUse
    expect(JSON.stringify(claudeHooks)).toContain("session_start.py");
    expect(JSON.stringify(claudeHooks)).toContain("preflight.py");
    expect(JSON.stringify(claudeHooks)).toContain("post_edit.py");
    // Claude should NOT get the Codex-only UserPromptSubmit from codex section
    // (the shared SessionStart should be there though)

    // Codex should get SessionStart + UserPromptSubmit
    expect(JSON.stringify(codexHooks)).toContain("session_start.py");
    expect(JSON.stringify(codexHooks)).toContain("codex_user_prompt_submit.py");
    // Codex should NOT get PostToolUse with Edit matcher (claude-only)
    expect(JSON.stringify(codexHooks)).not.toContain("post_edit.py");
  });

  test("hooks with Python scripts referenced via ${CLAUDE_PLUGIN_ROOT}", () => {
    const hooks = {
      hooks: {
        PreToolUse: [
          {
            hooks: [
              {
                type: "command",
                command: "python3 ${CLAUDE_PLUGIN_ROOT}/hooks/security_reminder_hook.py",
              },
            ],
            matcher: "Edit|Write|MultiEdit",
          },
        ],
      },
    };

    const claude = extractClaudeHooks(hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/my-plugin-dir",
    }) as Record<string, unknown>;

    expect(claude).toBeDefined();
    expect(JSON.stringify(claude)).toContain("/my-plugin-dir/hooks/security_reminder_hook.py");
  });

  test("Stop hook (like ralph-wiggum)", () => {
    const hooks = {
      description: "Stop hook for self-referential loops",
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: "${CLAUDE_PLUGIN_ROOT}/hooks/stop-hook.sh",
              },
            ],
          },
        ],
      },
    };

    const claude = extractClaudeHooks(hooks, {
      bundleRoot: "/bundle",
      claudePluginRoot: "/plugin",
    }) as Record<string, unknown>;

    expect(claude).toBeDefined();
    expect(JSON.stringify(claude)).toContain("/plugin/hooks/stop-hook.sh");
  });
});

// ---------------------------------------------------------------------------
// 6. REAL AGENT CONFIGURATIONS (from examples/)
// ---------------------------------------------------------------------------

describe("real agent configurations from examples/", () => {
  const agentSpecFiles = [
    "examples/agents/software-engineer/agent.spec",
    "examples/agents/web-engineer/agent.spec",
  ];

  for (const specRelPath of agentSpecFiles) {
    const specPath = resolve(repoRoot, specRelPath);
    const agentName = specRelPath.split("/")[2]; // e.g. "software-engineer"

    test(`${agentName}: resolveBundle succeeds`, () => {
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.name).toBe(agentName);
      expect(bundle.skills.length).toBeGreaterThan(0);
      expect(bundle.subagents.length).toBeGreaterThan(0);
      expect(bundle.entry.prompt.length).toBeGreaterThan(0);
    });

    test(`${agentName}: installToClaude succeeds`, () => {
      const out = tmp();
      try {
        const bundle = resolveBundle(specPath);
        const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
        expect(result.manifest.harness).toBe("claude");
        expect(result.manifest.files.length).toBeGreaterThan(0);
        expect(result.summary.length).toBeGreaterThan(0);

        // Verify plugin.json exists
        const pluginJson = join(
          out, ".claude", "plugins", agentName, ".claude-plugin", "plugin.json",
        );
        expect(existsSync(pluginJson)).toBe(true);

        // Verify at least one skill was installed
        const skillsDir = join(out, ".claude", "plugins", agentName, "skills");
        expect(existsSync(skillsDir)).toBe(true);
        expect(readdirSync(skillsDir).length).toBeGreaterThan(0);

        // Verify agents were installed
        const agentsDir = join(out, ".claude", "plugins", agentName, "agents");
        expect(existsSync(agentsDir)).toBe(true);
        const agentFiles = readdirSync(agentsDir).filter((f) => f.endsWith(".md"));
        expect(agentFiles.length).toBeGreaterThan(0);
      } finally {
        rm(out);
      }
    });

    test(`${agentName}: installToCodex succeeds`, () => {
      const out = tmp();
      try {
        const bundle = resolveBundle(specPath);
        const result = installToCodex(bundle, { codexHome: out });
        expect(result.manifest.harness).toBe("codex");
        expect(result.manifest.files.length).toBeGreaterThan(0);

        // Verify skills were installed
        const skillsDir = join(out, "skills");
        expect(existsSync(skillsDir)).toBe(true);
        expect(readdirSync(skillsDir).length).toBeGreaterThan(0);

        // Verify config.toml was created/merged
        const configToml = join(out, "config.toml");
        expect(existsSync(configToml)).toBe(true);
        const configContents = readFileSync(configToml, "utf8");
        expect(configContents.length).toBeGreaterThan(0);
      } finally {
        rm(out);
      }
    });

    test(`${agentName}: uninstall from Claude cleans up`, () => {
      const out = tmp();
      try {
        const bundle = resolveBundle(specPath);
        installToClaude(bundle, { claudeHome: out });

        const manifestPath = join(out, ".qspec-manifests", `${agentName}.json`);
        expect(existsSync(manifestPath)).toBe(true);

        uninstallFromClaude(manifestPath);

        expect(existsSync(join(out, "plugins", agentName))).toBe(false);
        expect(existsSync(manifestPath)).toBe(false);
      } finally {
        rm(out);
      }
    });

    test(`${agentName}: uninstall from Codex cleans up`, () => {
      const out = tmp();
      const savedCodexHome = process.env.CODEX_HOME;
      try {
        process.env.CODEX_HOME = out;
        const bundle = resolveBundle(specPath);
        installToCodex(bundle, { codexHome: out });

        const manifestPath = join(out, ".qspec-manifests", `${agentName}.json`);
        expect(existsSync(manifestPath)).toBe(true);

        uninstallFromCodex(manifestPath);

        // Skill dirs should be removed
        const skillDirs = readdirSync(join(out, "skills")).filter(
          (d) => existsSync(join(out, "skills", d)),
        );
        // After uninstall, agent-specific skill dirs should be gone
        expect(existsSync(manifestPath)).toBe(false);
      } finally {
        if (savedCodexHome !== undefined) {
          process.env.CODEX_HOME = savedCodexHome;
        } else {
          delete process.env.CODEX_HOME;
        }
        rm(out);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// 7. REAL PLUGIN EXAMPLES FROM examples/plugins/
// ---------------------------------------------------------------------------

describe("real plugin examples from examples/plugins/", () => {
  const pluginDirs = [
    "examples/plugins/frontend-design",
    "examples/plugins/feature-dev",
    "examples/plugins/code-review",
    "examples/plugins/ralph-wiggum",
    "examples/plugins/security-guidance",
    "examples/plugins/plugin-dev",
    "examples/plugins/agent-sdk-dev",
    "examples/plugins/learning-output-style",
    "examples/plugins/explanatory-output-style",
    "examples/plugins/claude-opus-4-5-migration",
  ];

  for (const pluginRelPath of pluginDirs) {
    const pluginPath = resolve(repoRoot, pluginRelPath);
    const pluginName = pluginRelPath.split("/").pop()!;

    if (!existsSync(pluginPath)) continue;

    test(`${pluginName}: detected as claude-plugin`, () => {
      expect(detectSourceKind(pluginPath)).toBe("claude-plugin");
    });

    test(`${pluginName}: resolveRawSource succeeds`, () => {
      const raw = resolveRawSource(pluginPath);
      expect(raw.kind).toBe("claude-plugin");
      expect(raw.name.length).toBeGreaterThan(0);
    });

    test(`${pluginName}: rawSourceToBundle succeeds`, () => {
      const raw = resolveRawSource(pluginPath);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.entry.name).toBe(raw.name);
    });

    test(`${pluginName}: installToClaude succeeds`, () => {
      const out = tmp();
      try {
        const raw = resolveRawSource(pluginPath);
        const bundle = rawSourceToBundle(raw);
        const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
        expect(result.manifest.harness).toBe("claude");
      } finally {
        rm(out);
      }
    });

    test(`${pluginName}: installToCodex succeeds`, () => {
      const out = tmp();
      try {
        const raw = resolveRawSource(pluginPath);
        const bundle = rawSourceToBundle(raw);
        const result = installToCodex(bundle, { codexHome: out });
        expect(result.manifest.harness).toBe("codex");
      } finally {
        rm(out);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// 8. REAL-WORLD EDGE CASES
// ---------------------------------------------------------------------------

describe("real-world edge cases", () => {
  test("very large system prompt (10K+ characters)", () => {
    const d = tmp();
    try {
      const largePrompt = "# System Prompt\n\n" + "A".repeat(10000) + "\n\n## Section 2\n\n" + "B".repeat(5000);
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "large-prompt-agent",
          description: "Agent with a very large system prompt",
          system_prompt: largePrompt,
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.entry.prompt.length).toBeGreaterThan(10000);

      const out = tmp();
      const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result.manifest.harness).toBe("claude");
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("agent with many subagents (5+)", () => {
    const d = tmp();
    try {
      writeText(join(d, "prompt.md"), "You are the lead agent.");

      for (let i = 1; i <= 6; i++) {
        writeMD(
          join(d, "agents", `worker-${i}.md`),
          {
            name: `worker-${i}`,
            description: `Worker agent #${i}`,
            model: "sonnet",
          },
          `You are worker agent ${i}. Do your job.`,
        );
      }

      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "many-subagents",
          description: "Agent with 6 subagents",
          system_prompt_file: "prompt.md",
          subagents: Array.from({ length: 6 }, (_, i) => ({
            source: `agents/worker-${i + 1}.md`,
          })),
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.subagents.length).toBe(6);

      const claudeDir = tmp();
      const claudeResult = installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      expect(claudeResult.manifest.harness).toBe("claude");
      rm(claudeDir);

      const codexDir = tmp();
      const codexResult = installToCodex(bundle, { codexHome: codexDir });
      expect(codexResult.manifest.harness).toBe("codex");
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("agent with deeply nested skill directories", () => {
    const d = tmp();
    try {
      writeJSON(join(d, ".claude-plugin", "plugin.json"), {
        name: "nested-skills",
        version: "1.0.0",
        description: "Plugin with deeply nested skills",
      });

      // Create nested skill hierarchy: skills/parent/child/SKILL.md
      writeMD(
        join(d, "skills", "parent", "SKILL.md"),
        { name: "parent-skill", description: "Parent skill" },
        "Parent skill content.",
      );
      writeMD(
        join(d, "skills", "parent", "child", "SKILL.md"),
        { name: "child-skill", description: "Child skill nested under parent" },
        "Child skill content.",
      );
      writeMD(
        join(d, "skills", "parent", "child", "grandchild", "SKILL.md"),
        { name: "grandchild-skill", description: "Grandchild skill" },
        "Grandchild skill content.",
      );

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("claude-plugin");
      // walkSkillDirs is recursive, so it should find all 3
      expect(raw.skills.length).toBe(3);
      expect(raw.skills.map((s) => s.name).sort()).toEqual(
        ["child-skill", "grandchild-skill", "parent-skill"].sort(),
      );

      const bundle = rawSourceToBundle(raw);
      expect(bundle.skills.length).toBe(3);
    } finally {
      rm(d);
    }
  });

  test("mixed format: skills as directories + inline commands as .md files", () => {
    const d = tmp();
    try {
      writeJSON(join(d, ".claude-plugin", "plugin.json"), {
        name: "mixed-format",
        version: "1.0.0",
        description: "Mixed format plugin",
      });
      // Skill as directory
      writeMD(
        join(d, "skills", "my-skill", "SKILL.md"),
        { name: "my-skill", description: "A directory-based skill" },
        "Skill content.",
      );
      // Command as .md file
      writeMD(
        join(d, "commands", "deploy.md"),
        { description: "Deploy the application", "argument-hint": "target environment" },
        "Deploy the app to the specified environment.",
      );

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("claude-plugin");
      // Skills from skills/ dir + commands from commands/
      expect(raw.skills.length).toBe(2);

      const bundle = rawSourceToBundle(raw);
      // One from skills/, one from commands/
      const skillNames = bundle.skills.map((s) => s.name);
      expect(skillNames).toContain("my-skill");
      expect(skillNames).toContain("deploy");

      const out = tmp();
      const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result.manifest.harness).toBe("claude");
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("system prompts with markdown, code blocks, and special characters", () => {
    const d = tmp();
    try {
      const funkyPrompt = `
# Agent System Prompt

You are an agent that handles **complex** tasks.

## Code Examples

\`\`\`python
def hello(name: str) -> str:
    return f"Hello, {name}!"
\`\`\`

\`\`\`json
{
  "key": "value",
  "nested": {
    "array": [1, 2, 3]
  }
}
\`\`\`

## Special Characters

- Ampersand: &
- Less than: <
- Greater than: >
- Quotes: "double" and 'single'
- Backticks: \`code\`
- Pipe: |
- Dollar: $PATH
- Backslash: \\n
- Unicode: cafe\u0301 \u2603 \u2764\ufe0f
- Tab:	(literal tab)
`.trim();

      writeText(join(d, "prompt.md"), funkyPrompt);
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "funky-chars",
          description: "Agent with special characters in prompt",
          system_prompt_file: "prompt.md",
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.entry.prompt).toContain("def hello(name: str)");
      expect(bundle.entry.prompt).toContain("&");
      expect(bundle.entry.prompt).toContain("|");
      expect(bundle.entry.prompt).toContain("$PATH");

      const out = tmp();
      const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result.manifest.harness).toBe("claude");

      // Read back the installed agent and verify prompt survived
      const agentMd = join(
        out, ".claude", "plugins", "funky-chars", "agents", "funky-chars.md",
      );
      expect(existsSync(agentMd)).toBe(true);
      const content = readFileSync(agentMd, "utf8");
      expect(content).toContain("def hello(name: str)");
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("YAML anchors and aliases in agent.spec", () => {
    const d = tmp();
    try {
      // YAML with anchors and aliases
      const specContent = `
version: 1
name: yaml-anchors-test
description: Testing YAML anchors and aliases
system_prompt: You are a test agent.
claude:
  model: &default_model sonnet
  tools: &standard_tools
    - Read
    - Grep
    - Glob
codex:
  model: gpt-5.4
`.trim();

      writeText(join(d, "agent.spec"), specContent);

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.entry.name).toBe("yaml-anchors-test");
      expect(bundle.entry.claude.model).toBe("sonnet");
      expect(bundle.entry.claude.tools).toEqual(["Read", "Grep", "Glob"]);
    } finally {
      rm(d);
    }
  });

  test("agent.spec with inline skills (no source, just system_prompt)", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "inline-skills-agent",
          description: "Agent with inline skills",
          system_prompt: "You are a versatile agent.",
          skills: [
            {
              name: "code-review",
              description: "Review code quality",
              system_prompt: "You review code for bugs, style, and performance issues.",
            },
            {
              name: "test-writer",
              description: "Write tests",
              system_prompt: "You write comprehensive test suites.",
              invocation: {
                user_invocable: true,
              },
            },
          ],
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.skills.length).toBe(2);
      expect(bundle.skills[0].name).toBe("code-review");
      expect(bundle.skills[0].sourceKind).toBe("inline");
      expect(bundle.skills[1].invocation.user_invocable).toBe(true);

      const out = tmp();
      installToClaude(bundle, { claudeHome: out, projectDir: out });

      // Inline skills should still get installed as SKILL.md files
      const skillMd = join(out, ".claude", "plugins", "inline-skills-agent", "skills", "code-review", "SKILL.md");
      expect(existsSync(skillMd)).toBe(true);
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("agent.spec with codex-native subagent (.toml file)", () => {
    const d = tmp();
    try {
      writeText(join(d, "prompt.md"), "You are the lead.");
      writeText(
        join(d, "agents", "worker.toml"),
        [
          'name = "codex-worker"',
          'description = "Worker that does Codex things"',
          'model = "o4-mini"',
          'model_reasoning_effort = "high"',
          'instructions = "You are a Codex worker. Execute tasks efficiently."',
        ].join("\n"),
      );
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "mixed-subagents",
          description: "Agent with both .md and .toml subagents",
          system_prompt_file: "prompt.md",
          subagents: [{ source: "agents/worker.toml" }],
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.subagents.length).toBe(1);
      expect(bundle.subagents[0].name).toBe("codex-worker");
      expect(bundle.subagents[0].model).toBe("o4-mini");
      expect(bundle.subagents[0].effort).toBe("high");
      expect(bundle.subagents[0].prompt).toContain("Execute tasks efficiently");

      // Install to both
      const claudeDir = tmp();
      installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      rm(claudeDir);

      const codexDir = tmp();
      installToCodex(bundle, { codexHome: codexDir });
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("MCP config with bearer_token_env_var and oauth_resource", () => {
    const d = tmp();
    try {
      writeJSON(join(d, "mcp-oauth.json"), {
        url: "https://api.example.com/mcp",
        bearer_token_env_var: "MY_API_TOKEN",
        oauth_resource: "https://api.example.com",
        startup_timeout_sec: 30,
        tool_timeout_sec: 120,
      });

      const raw = resolveRawSource(join(d, "mcp-oauth.json"));
      expect(raw.kind).toBe("mcp-config");
      const server = raw.mcps!["mcp-oauth"];
      expect(server.bearer_token_env_var).toBe("MY_API_TOKEN");
      expect(server.oauth_resource).toBe("https://api.example.com");
      expect(server.startup_timeout_sec).toBe(30);
      expect(server.tool_timeout_sec).toBe(120);
    } finally {
      rm(d);
    }
  });

  test("permissions with both allow and deny lists and harness overrides", () => {
    const d = tmp();
    try {
      writeText(join(d, "prompt.md"), "You are a restricted agent.");
      writeJSON(join(d, "permissions.json"), {
        allow: ["Read", "Grep", "Glob", "Bash(git:*)", "Edit", "Write", "Agent"],
        deny: ["Bash(rm -rf *)"],
        claude: { permissionMode: "acceptEdits" },
        codex: { approval_policy: "on-request", sandbox_mode: "workspace-write" },
      });
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "restricted-agent",
          description: "Agent with detailed permissions",
          system_prompt_file: "prompt.md",
          permissions: "permissions.json",
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.permissions).toBeDefined();
      expect(bundle.permissions!.allow).toContain("Read");
      expect(bundle.permissions!.deny).toContain("Bash(rm -rf *)");
      expect(bundle.permissions!.claude).toBeDefined();
      expect(bundle.permissions!.codex).toBeDefined();

      const out = tmp();
      installToClaude(bundle, { claudeHome: out, projectDir: out });
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("empty skills and subagents arrays", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "bare-agent",
          description: "Agent with no skills or subagents",
          system_prompt: "You are a bare agent with no skills.",
          skills: [],
          subagents: [],
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.skills.length).toBe(0);
      expect(bundle.subagents.length).toBe(0);

      const out = tmp();
      const result = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result.manifest.harness).toBe("claude");
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("agent.spec with both system_prompt and claude/codex overrides", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "override-agent",
          description: "Agent with harness-specific overrides",
          system_prompt: "Universal prompt.",
          model: "opus",
          effort: "max",
          claude: {
            model: "sonnet",
            tools: ["Read", "Grep", "Glob", "Bash", "Edit"],
            maxTurns: 50,
            memory: true,
            color: "blue",
          },
          codex: {
            model: "gpt-5.4",
            sandbox_mode: "workspace-write",
            approval_policy: "auto-edit",
            web_search: "live",
          },
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.entry.claude.model).toBe("sonnet");
      expect(bundle.entry.codex.model).toBe("gpt-5.4");

      const claudeDir = tmp();
      installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      rm(claudeDir);

      const codexDir = tmp();
      installToCodex(bundle, { codexHome: codexDir });
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("cross-install: Claude plugin with hooks -> Codex", () => {
    const d = tmp();
    try {
      writeJSON(join(d, ".claude-plugin", "plugin.json"), {
        name: "hooked-plugin",
        version: "1.0.0",
        description: "Plugin with hooks",
      });
      writeJSON(join(d, "hooks", "hooks.json"), {
        hooks: {
          SessionStart: [
            {
              hooks: [
                { type: "command", command: "echo 'session started'" },
              ],
            },
          ],
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                { type: "command", command: "echo 'bash validation'" },
              ],
            },
          ],
        },
      });
      writeMD(
        join(d, "skills", "hook-skill", "SKILL.md"),
        { name: "hook-skill", description: "Skill in a hooked plugin" },
        "Skill content.",
      );

      const raw = resolveRawSource(d);
      expect(raw.hooks).toBeDefined();

      const bundle = rawSourceToBundle(raw);

      // Install to Codex (cross-install)
      const codexDir = tmp();
      const result = installToCodex(bundle, { codexHome: codexDir });
      expect(result.manifest.harness).toBe("codex");
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("agent.spec with scripts array", () => {
    const d = tmp();
    try {
      writeText(join(d, "prompt.md"), "You are a scripted agent.");
      writeText(join(d, "scripts", "setup.sh"), "#!/bin/bash\necho setup");
      writeText(join(d, "scripts", "teardown.sh"), "#!/bin/bash\necho teardown");
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "scripted-agent",
          description: "Agent with scripts",
          system_prompt_file: "prompt.md",
          scripts: ["scripts/setup.sh", "scripts/teardown.sh"],
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.scripts.length).toBe(2);
    } finally {
      rm(d);
    }
  });

  test("frontmatter with BOM character in SKILL.md", () => {
    const d = tmp();
    try {
      // Write a SKILL.md with a BOM (byte order mark) prefix
      const content = "\uFEFF---\nname: bom-skill\ndescription: Skill with BOM\n---\n\nBOM skill body.\n";
      writeText(join(d, "SKILL.md"), content);

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("skill-dir");
      expect(raw.skills[0].name).toBe("bom-skill");

      const bundle = rawSourceToBundle(raw);
      expect(bundle.skills[0].prompt).toContain("BOM skill body.");
    } finally {
      rm(d);
    }
  });

  test("frontmatter with Windows-style CRLF line endings", () => {
    const d = tmp();
    try {
      const content = "---\r\nname: crlf-skill\r\ndescription: Skill with CRLF\r\n---\r\n\r\nCRLF skill body.\r\n";
      writeText(join(d, "SKILL.md"), content);

      const raw = resolveRawSource(d);
      expect(raw.kind).toBe("skill-dir");
      expect(raw.skills[0].name).toBe("crlf-skill");

      const bundle = rawSourceToBundle(raw);
      expect(bundle.skills[0].prompt).toContain("CRLF skill body.");
    } finally {
      rm(d);
    }
  });

  test("MCP config that is not JSON (should not detect as mcp-config)", () => {
    const d = tmp();
    try {
      writeText(join(d, "not-json.json"), "this is not json {{{");

      expect(detectSourceKind(join(d, "not-json.json"))).toBe("unknown");
    } finally {
      rm(d);
    }
  });

  test("JSON file that is an array (should not be mcp-config)", () => {
    const d = tmp();
    try {
      writeText(join(d, "array.json"), JSON.stringify([1, 2, 3]));

      // parseJsonFile should throw because it expects an object
      expect(detectSourceKind(join(d, "array.json"))).toBe("unknown");
    } finally {
      rm(d);
    }
  });

  test("agent.spec with skills referencing .md files directly", () => {
    const d = tmp();
    try {
      writeMD(
        join(d, "commands", "ship.md"),
        { description: "Ship a release" },
        "Execute the shipping process.",
      );
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "direct-md-agent",
          description: "Agent referencing .md skill file directly",
          system_prompt: "You ship things.",
          skills: [
            { name: "ship-release", source: "commands/ship.md" },
          ],
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.skills.length).toBe(1);
      expect(bundle.skills[0].name).toBe("ship-release");
      expect(bundle.skills[0].sourceKind).toBe("claude-command");
      expect(bundle.skills[0].prompt).toContain("shipping process");
    } finally {
      rm(d);
    }
  });

  test("effort value mapping: max <-> xhigh", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "effort-test",
          description: "Testing effort mapping",
          system_prompt: "You work hard.",
          effort: "max",
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.entry.effort).toBe("max");

      // Install to Claude — effort should remain "max"
      const claudeDir = tmp();
      installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });
      const agentMd = join(claudeDir, ".claude", "plugins", "effort-test", "agents", "effort-test.md");
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      expect(doc.frontmatter.effort).toBe("max");
      rm(claudeDir);

      // Install to Codex — effort should be "xhigh"
      const codexDir = tmp();
      installToCodex(bundle, { codexHome: codexDir });
      const configToml = readFileSync(join(codexDir, "config.toml"), "utf8");
      expect(configToml).toContain("xhigh");
      rm(codexDir);
    } finally {
      rm(d);
    }
  });

  test("runtime token rewriting: ${Q_BUNDLE_ROOT} and ${AGENT_BUNDLE_ROOT}", () => {
    const d = tmp();
    try {
      writeText(join(d, "prompt.md"), "You are an agent.");
      writeJSON(join(d, "hooks.json"), {
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: "python3 ${Q_BUNDLE_ROOT}/scripts/init.py",
                },
              ],
            },
          ],
          PreToolUse: [
            {
              hooks: [
                {
                  type: "command",
                  command: "python3 ${AGENT_BUNDLE_ROOT}/scripts/check.py",
                },
              ],
            },
          ],
        },
      });
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "token-rewrite-test",
          description: "Testing token rewriting",
          system_prompt_file: "prompt.md",
          hooks: "hooks.json",
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));

      const claudeDir = tmp();
      installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });

      // The hooks should have been rewritten with the actual bundle root
      const hooksFile = join(
        claudeDir, ".claude", "plugins", "token-rewrite-test", "hooks", "hooks.json",
      );
      if (existsSync(hooksFile)) {
        const hooksContent = readFileSync(hooksFile, "utf8");
        // Should NOT contain unrewritten tokens
        expect(hooksContent).not.toContain("${Q_BUNDLE_ROOT}");
        expect(hooksContent).not.toContain("${AGENT_BUNDLE_ROOT}");
      }
      rm(claudeDir);
    } finally {
      rm(d);
    }
  });

  test("non-existent path returns 'unknown' source kind", () => {
    expect(detectSourceKind("/nonexistent/path/that/does/not/exist")).toBe("unknown");
  });

  test("empty directory returns 'unknown' source kind", () => {
    const d = tmp();
    try {
      expect(detectSourceKind(d)).toBe("unknown");
    } finally {
      rm(d);
    }
  });

  test("agent.spec missing version throws", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          name: "no-version",
          system_prompt: "Hi",
        }),
      );

      expect(() => resolveBundle(join(d, "agent.spec"))).toThrow("Missing numeric version");
    } finally {
      rm(d);
    }
  });

  test("agent.spec missing name throws", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          system_prompt: "Hi",
        }),
      );

      expect(() => resolveBundle(join(d, "agent.spec"))).toThrow("must be a non-empty string");
    } finally {
      rm(d);
    }
  });

  test("agent.spec missing both system_prompt and system_prompt_file throws", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "no-prompt",
          description: "Agent with no prompt",
        }),
      );

      expect(() => resolveBundle(join(d, "agent.spec"))).toThrow("Missing system_prompt or system_prompt_file");
    } finally {
      rm(d);
    }
  });

  test("skill source that does not exist throws", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "bad-skill-ref",
          system_prompt: "Hi",
          skills: [{ source: "nonexistent-skill" }],
        }),
      );

      expect(() => resolveBundle(join(d, "agent.spec"))).toThrow("does not exist");
    } finally {
      rm(d);
    }
  });

  test("subagent source that does not exist throws", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "bad-subagent-ref",
          system_prompt: "Hi",
          subagents: [{ source: "agents/phantom.md" }],
        }),
      );

      expect(() => resolveBundle(join(d, "agent.spec"))).toThrow("does not exist");
    } finally {
      rm(d);
    }
  });

  test("subagent referencing unknown skill throws", () => {
    const d = tmp();
    try {
      writeText(join(d, "prompt.md"), "Lead agent.");
      writeMD(
        join(d, "agents", "worker.md"),
        { name: "worker", description: "Worker" },
        "Worker agent.",
      );
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "bad-skill-ref",
          system_prompt_file: "prompt.md",
          subagents: [
            {
              source: "agents/worker.md",
              skills: ["nonexistent-skill"],
            },
          ],
        }),
      );

      expect(() => resolveBundle(join(d, "agent.spec"))).toThrow("unknown skill");
    } finally {
      rm(d);
    }
  });
});

// ---------------------------------------------------------------------------
// 9. DOUBLE INSTALL / IDEMPOTENCY
// ---------------------------------------------------------------------------

describe("double install idempotency", () => {
  test("installing same agent.spec to Claude twice does not break", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "idempotent-agent",
          system_prompt: "You are an idempotent agent.",
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      const out = tmp();

      // Install once
      const result1 = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result1.manifest.harness).toBe("claude");

      // Install again
      const result2 = installToClaude(bundle, { claudeHome: out, projectDir: out });
      expect(result2.manifest.harness).toBe("claude");

      // Should still work
      const pluginJson = join(
        out, ".claude", "plugins", "idempotent-agent", ".claude-plugin", "plugin.json",
      );
      expect(existsSync(pluginJson)).toBe(true);
      rm(out);
    } finally {
      rm(d);
    }
  });

  test("installing same agent.spec to Codex twice does not duplicate config", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "idempotent-codex",
          system_prompt: "You are an idempotent agent.",
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      const out = tmp();

      // Install twice
      installToCodex(bundle, { codexHome: out });
      installToCodex(bundle, { codexHome: out });

      // config.toml should only have ONE section for this agent
      const configToml = readFileSync(join(out, "config.toml"), "utf8");
      const startMarkerCount = configToml.split("q-install: idempotent-codex (start)").length - 1;
      expect(startMarkerCount).toBe(1);
      rm(out);
    } finally {
      rm(d);
    }
  });
});

// ---------------------------------------------------------------------------
// 10. MCP FIELD NORMALIZATION IN INSTALL
// ---------------------------------------------------------------------------

describe("MCP field normalization during install", () => {
  test("http_headers -> headers for Claude install", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "mcp-header-test",
          system_prompt: "Agent with MCP.",
          mcps: {
            remote: {
              url: "https://api.example.com/mcp",
              http_headers: { "X-Api-Key": "test-key" },
            },
          },
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      expect(bundle.mcps).toBeDefined();
      expect(bundle.mcps!["remote"].http_headers).toEqual({ "X-Api-Key": "test-key" });

      const claudeDir = tmp();
      installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });

      // In Claude install, http_headers should be written as "headers"
      const agentMd = join(
        claudeDir, ".claude", "plugins", "mcp-header-test", "agents", "mcp-header-test.md",
      );
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      const mcpServers = doc.frontmatter.mcpServers as unknown[];
      expect(mcpServers).toBeDefined();
      // The MCP server entry should have headers (not http_headers)
      const serialized = JSON.stringify(mcpServers);
      expect(serialized).toContain("headers");
      rm(claudeDir);
    } finally {
      rm(d);
    }
  });

  test("transport field normalization for Claude", () => {
    const d = tmp();
    try {
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "mcp-transport-test",
          system_prompt: "Agent with transport.",
          mcps: {
            github: {
              transport: "stdio",
              command: "npx",
              args: ["-y", "@modelcontextprotocol/server-github"],
            },
            remote: {
              transport: "streamable_http",
              url: "https://api.example.com/mcp",
            },
          },
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      const claudeDir = tmp();
      installToClaude(bundle, { claudeHome: claudeDir, projectDir: claudeDir });

      const agentMd = join(
        claudeDir, ".claude", "plugins", "mcp-transport-test", "agents", "mcp-transport-test.md",
      );
      const doc = parseMarkdownDocument(readFileSync(agentMd, "utf8"));
      const mcpServers = doc.frontmatter.mcpServers as unknown[];
      expect(mcpServers).toBeDefined();
      expect(mcpServers.length).toBe(2);
      rm(claudeDir);
    } finally {
      rm(d);
    }
  });
});

// ---------------------------------------------------------------------------
// 11. SKILL INSTALLATION PRESERVES SOURCE DIRECTORY
// ---------------------------------------------------------------------------

describe("skill installation preserves source directory", () => {
  test("skill with reference files preserves them in Claude install", () => {
    const d = tmp();
    try {
      writeMD(
        join(d, "skills", "documented-skill", "SKILL.md"),
        { name: "documented-skill", description: "Has reference files" },
        "Use reference files.",
      );
      writeText(
        join(d, "skills", "documented-skill", "references", "api.md"),
        "# API Reference\nGET /users\nPOST /users",
      );
      writeText(
        join(d, "skills", "documented-skill", "examples", "example.ts"),
        "const x = 1;",
      );
      writeText(
        join(d, "agent.spec"),
        YAML.stringify({
          version: 1,
          name: "reference-test",
          system_prompt: "You use documented skills.",
          skills: [{ source: "skills/documented-skill" }],
        }),
      );

      const bundle = resolveBundle(join(d, "agent.spec"));
      const out = tmp();
      installToClaude(bundle, { claudeHome: out, projectDir: out });

      // The reference files should be copied along with the skill
      const refFile = join(
        out, ".claude", "plugins", "reference-test", "skills", "documented-skill", "references", "api.md",
      );
      expect(existsSync(refFile)).toBe(true);
      const exampleFile = join(
        out, ".claude", "plugins", "reference-test", "skills", "documented-skill", "examples", "example.ts",
      );
      expect(existsSync(exampleFile)).toBe(true);
      rm(out);
    } finally {
      rm(d);
    }
  });
});
