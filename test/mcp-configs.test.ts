/**
 * Exhaustive MCP configuration tests — stdio servers, HTTP servers,
 * mixed configs, normalization, and cross-harness field conversion.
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
import { join, resolve } from "node:path";
import YAML from "yaml";
import { normalizeMcpMap, resolveBundle } from "../src/spec";
import { installToClaude } from "../src/installers/claude";
import { installToCodex } from "../src/installers/codex";
import { resolveRawSource, rawSourceToBundle } from "../src/raw-source";

const repoRoot = process.cwd();

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-mcp-test-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

function writeSpec(dir: string, spec: Record<string, unknown>): string {
  const path = join(dir, "agent.spec");
  writeFileSync(path, YAML.stringify(spec));
  return path;
}

// ---------------------------------------------------------------------------
// normalizeMcpMap
// ---------------------------------------------------------------------------

describe("normalizeMcpMap", () => {
  test("normalizes flat map of server definitions", () => {
    const map = normalizeMcpMap({
      github: { command: "npx", args: ["-y", "@mcp/github"] },
      slack: { command: "npx", args: ["-y", "@mcp/slack"] },
    });
    expect(map.github).toBeDefined();
    expect(map.slack).toBeDefined();
    expect(map.github.command).toBe("npx");
  });

  test("normalizes mcpServers wrapper", () => {
    const map = normalizeMcpMap({
      mcpServers: {
        github: { command: "npx", args: ["-y", "@mcp/github"] },
      },
    });
    expect(map.github).toBeDefined();
    expect(map.github.command).toBe("npx");
  });

  test("normalizes mcp_servers wrapper (snake_case)", () => {
    const map = normalizeMcpMap({
      mcp_servers: {
        github: { command: "npx", args: ["-y", "@mcp/github"] },
      },
    });
    expect(map.github).toBeDefined();
  });

  test("throws for non-object input", () => {
    expect(() => normalizeMcpMap("not an object")).toThrow("must be an object");
    expect(() => normalizeMcpMap(42)).toThrow("must be an object");
    expect(() => normalizeMcpMap(null)).toThrow("must be an object");
  });

  test("handles empty object", () => {
    const map = normalizeMcpMap({});
    expect(Object.keys(map).length).toBe(0);
  });

  test("single stdio server config", () => {
    const map = normalizeMcpMap({
      "my-server": {
        command: "node",
        args: ["server.js"],
        env: { PORT: "3000" },
      },
    });
    expect(map["my-server"].command).toBe("node");
    expect(map["my-server"].args).toEqual(["server.js"]);
    expect(map["my-server"].env).toEqual({ PORT: "3000" });
  });

  test("single HTTP server config", () => {
    const map = normalizeMcpMap({
      "http-server": {
        url: "http://localhost:3000/mcp",
        headers: { Authorization: "Bearer token" },
      },
    });
    expect(map["http-server"].url).toBe("http://localhost:3000/mcp");
    expect(map["http-server"].headers).toEqual({ Authorization: "Bearer token" });
  });

  test("mixed stdio and HTTP servers", () => {
    const map = normalizeMcpMap({
      stdio: { command: "my-server" },
      http: { url: "http://localhost:8080" },
    });
    expect(map.stdio.command).toBe("my-server");
    expect(map.http.url).toBe("http://localhost:8080");
  });

  test("server with all fields populated", () => {
    const map = normalizeMcpMap({
      full: {
        type: "stdio",
        command: "npx",
        args: ["-y", "server"],
        env: { KEY: "val" },
        cwd: "/work",
        enabled: true,
        enabled_tools: ["tool1"],
        disabled_tools: ["tool2"],
        startup_timeout_ms: 5000,
        tool_timeout_sec: 30,
      },
    });
    const server = map.full;
    expect(server.type).toBe("stdio");
    expect(server.command).toBe("npx");
    expect(server.enabled).toBe(true);
    expect(server.startup_timeout_ms).toBe(5000);
  });
});

// ---------------------------------------------------------------------------
// MCP in agent.spec (inline)
// ---------------------------------------------------------------------------

describe("MCP in agent.spec inline", () => {
  test("inline MCP servers are resolved", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "mcp-inline",
        system_prompt: "Agent with MCPs.",
        mcps: {
          github: { command: "npx", args: ["-y", "@mcp/github"] },
        },
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.mcps).toBeDefined();
      expect(bundle.mcps!.github.command).toBe("npx");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("MCP servers from file ref", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps).toBeDefined();
    expect(Object.keys(bundle.mcps!).length).toBeGreaterThan(0);
  });

  test("bundle with no MCPs has undefined mcps", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "no-mcps",
        system_prompt: "No MCPs.",
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.mcps).toBeUndefined();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// MCP in file-based raw source
// ---------------------------------------------------------------------------

describe("MCP as raw source (mcp-config kind)", () => {
  test("single stdio MCP file", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "my-server.json");
      writeFileSync(mcpFile, JSON.stringify({
        command: "npx",
        args: ["-y", "@mcp/server"],
      }));
      const raw = resolveRawSource(mcpFile);
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps).toBeDefined();
      expect(raw.mcps!["my-server"].command).toBe("npx");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("single HTTP MCP file", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "api.json");
      writeFileSync(mcpFile, JSON.stringify({
        url: "https://api.example.com/mcp",
        headers: { "X-API-Key": "secret" },
      }));
      const raw = resolveRawSource(mcpFile);
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps!["api"].url).toBe("https://api.example.com/mcp");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("multi-server MCP config file", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "servers.json");
      writeFileSync(mcpFile, JSON.stringify({
        mcpServers: {
          github: { command: "npx", args: ["-y", "@mcp/github"] },
          linear: { command: "npx", args: ["-y", "@mcp/linear"] },
        },
      }));
      const raw = resolveRawSource(mcpFile);
      expect(raw.kind).toBe("mcp-config");
      expect(raw.mcps!.github).toBeDefined();
      expect(raw.mcps!.linear).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("MCP file converts to bundle", () => {
    const tmp = makeTempDir();
    try {
      const mcpFile = join(tmp, "my-mcp.json");
      writeFileSync(mcpFile, JSON.stringify({
        command: "node",
        args: ["server.js"],
      }));
      const raw = resolveRawSource(mcpFile);
      const bundle = rawSourceToBundle(raw);
      expect(bundle.mcps).toBeDefined();
      expect(bundle.entry.mcps).toBeDefined();
      expect(bundle.entry.name).toBe("my-mcp");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// MCP field conversion (Claude -> Codex)
// ---------------------------------------------------------------------------

describe("MCP field conversion during install", () => {
  test("Claude install converts http_headers to headers in MCP config", () => {
    const tmp = makeTempDir();
    // Create a subdirectory for the spec so copySupportingFiles doesn't scan temp root
    const specDir = join(tmp, "agent-src");
    mkdirSync(specDir, { recursive: true });
    try {
      writeSpec(specDir, {
        version: 1,
        name: "mcp-convert",
        system_prompt: "Prompt.",
        mcps: {
          api: {
            url: "http://localhost:3000",
            http_headers: { Authorization: "Bearer tok" },
          },
        },
      });
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      const outDir = join(tmp, "out");
      mkdirSync(outDir, { recursive: true });
      const result = installToClaude(bundle, { claudeHome: outDir, projectDir: outDir });

      // Read the installed entry agent .md to check mcpServers
      const agentMd = join(
        outDir, ".claude", "plugins", "mcp-convert",
        "agents", "mcp-convert.md",
      );
      const content = readFileSync(agentMd, "utf8");
      // http_headers should be converted to headers for Claude
      expect(content).toContain("headers");
    } finally {
      cleanupDir(tmp);
    }
  }, 15000);

  test("Codex install converts headers to http_headers", () => {
    const tmp = makeTempDir();
    const specDir = join(tmp, "agent-src");
    mkdirSync(specDir, { recursive: true });
    try {
      writeSpec(specDir, {
        version: 1,
        name: "mcp-codex",
        system_prompt: "Prompt.",
        mcps: {
          api: {
            url: "http://localhost:3000",
            headers: { Authorization: "Bearer tok" },
          },
        },
      });
      const bundle = resolveBundle(join(specDir, "agent.spec"));
      const outDir = join(tmp, "out");
      mkdirSync(outDir, { recursive: true });
      installToCodex(bundle, { codexHome: outDir });

      const configContent = readFileSync(join(outDir, "config.toml"), "utf8");
      // headers should be converted to http_headers for Codex
      expect(configContent).toContain("http_headers");
    } finally {
      cleanupDir(tmp);
    }
  }, 15000);

  test("empty MCP config server entry is handled", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "empty-mcp",
        system_prompt: "Prompt.",
        mcps: {
          "empty-server": {},
        },
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      // Should not crash
      expect(bundle.mcps!["empty-server"]).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("MCP with transport field is handled", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "transport-mcp",
        system_prompt: "Prompt.",
        mcps: {
          api: {
            transport: "http",
            url: "http://localhost:3000",
          },
        },
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.mcps!.api.transport).toBe("http");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("MCP with startup_timeout_ms field", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "timeout-mcp",
        system_prompt: "Prompt.",
        mcps: {
          api: {
            command: "server",
            startup_timeout_ms: 10000,
          },
        },
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.mcps!.api.startup_timeout_ms).toBe(10000);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("MCP with env_vars list", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "envvar-mcp",
        system_prompt: "Prompt.",
        mcps: {
          api: {
            command: "server",
            env_vars: ["API_KEY", "SECRET"],
          },
        },
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.mcps!.api.env_vars).toEqual(["API_KEY", "SECRET"]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("MCP with bearer_token_env_var", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "bearer-mcp",
        system_prompt: "Prompt.",
        mcps: {
          api: {
            url: "http://localhost:3000",
            bearer_token_env_var: "MY_TOKEN",
          },
        },
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.mcps!.api.bearer_token_env_var).toBe("MY_TOKEN");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("MCP with scopes", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, {
        version: 1,
        name: "scopes-mcp",
        system_prompt: "Prompt.",
        mcps: {
          api: {
            url: "http://localhost:3000",
            scopes: ["read", "write"],
          },
        },
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.mcps!.api.scopes).toEqual(["read", "write"]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Real-world MCP patterns
// ---------------------------------------------------------------------------

describe("real-world MCP patterns", () => {
  test("GitHub MCP server", () => {
    const map = normalizeMcpMap({
      github: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: "${GITHUB_TOKEN}" },
      },
    });
    expect(map.github.command).toBe("npx");
  });

  test("filesystem MCP server", () => {
    const map = normalizeMcpMap({
      filesystem: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/allowed/path"],
      },
    });
    expect(map.filesystem.args).toContain("/allowed/path");
  });

  test("database MCP server", () => {
    const map = normalizeMcpMap({
      postgres: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-postgres"],
        env: { DATABASE_URL: "postgres://localhost/mydb" },
      },
    });
    expect(map.postgres.env).toBeDefined();
  });

  test("SSE-based HTTP MCP server", () => {
    const map = normalizeMcpMap({
      remote: {
        type: "sse",
        url: "https://api.example.com/mcp/sse",
        headers: { Authorization: "Bearer tok" },
      },
    });
    expect(map.remote.type).toBe("sse");
    expect(map.remote.url).toContain("sse");
  });

  test("Figma MCP pattern", () => {
    const map = normalizeMcpMap({
      figma: {
        command: "npx",
        args: ["-y", "@anthropic/mcp-server-figma"],
        env: { FIGMA_ACCESS_TOKEN: "token" },
      },
    });
    expect(map.figma.command).toBe("npx");
  });

  test("multiple real-world servers together", () => {
    const map = normalizeMcpMap({
      github: { command: "npx", args: ["-y", "@mcp/github"] },
      linear: { command: "npx", args: ["-y", "@mcp/linear"] },
      postgres: { command: "npx", args: ["-y", "@mcp/postgres"] },
      "custom-api": { url: "http://localhost:8080/mcp" },
    });
    expect(Object.keys(map).length).toBe(4);
  });
});
