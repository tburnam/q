import { describe, expect, test } from "bun:test";
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { getRegistryRoot, ensureRegistry } from "../src/registry";
import { rewriteRuntimeTokens } from "../src/runtime-hooks";

const repoRoot = process.cwd();

// ---------------------------------------------------------------------------
// Package.json verification
// ---------------------------------------------------------------------------

describe("package.json rename verification", () => {
  const pkg = JSON.parse(
    readFileSync(join(repoRoot, "package.json"), "utf8"),
  );

  test("package name is @tburnam/q", () => {
    expect(pkg.name).toBe("@tburnam/q");
  });

  test("bin entry is 'q'", () => {
    expect(pkg.bin).toHaveProperty("q");
    expect(pkg.bin.q).toBe("dist/cli.js");
  });

  test("scripts use 'q' naming", () => {
    expect(pkg.scripts.q).toBe("bun run src/cli.ts");
  });

  test("description mentions Q", () => {
    expect(pkg.description.toLowerCase()).toContain("q");
  });

  test("keywords include 'q'", () => {
    expect(pkg.keywords).toContain("q");
  });

  test("keywords include 'quartermaster'", () => {
    expect(pkg.keywords).toContain("quartermaster");
  });
});

// ---------------------------------------------------------------------------
// CLI help text uses 'q'
// ---------------------------------------------------------------------------

describe("CLI help text uses q", () => {
  test("help text references q not agents", () => {
    const cliSource = readFileSync(join(repoRoot, "src/cli.ts"), "utf8");
    // The printHelp function should reference "q"
    expect(cliSource).toContain("q — the quartermaster");
    expect(cliSource).toContain("q <command>");
  });
});

// ---------------------------------------------------------------------------
// Registry uses .qspec/ not .agents/
// ---------------------------------------------------------------------------

describe("registry uses .qspec/", () => {
  test("getRegistryRoot returns .qspec/ for project level", () => {
    const tmp = mkdtempSync(join(tmpdir(), "q-rename-test-"));
    try {
      // Create a .git directory so findRepoRoot can find it
      mkdirSync(join(tmp, ".git"), { recursive: true });
      const root = getRegistryRoot(tmp, "project");
      expect(root).toContain(".qspec");
      expect(root).not.toContain(".agents");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("getRegistryRoot returns ~/.qspec/ for user level", () => {
    const root = getRegistryRoot("/dummy", "user");
    expect(root).toBe(join(homedir(), ".qspec"));
  });

  test("Q_HOME environment variable is checked", () => {
    const originalQHome = process.env.Q_HOME;
    const originalAgentHome = process.env.AGENT_HOME;
    try {
      process.env.Q_HOME = "/custom/q/home";
      delete process.env.AGENT_HOME;
      const root = getRegistryRoot("/dummy", "project");
      expect(root).toBe(resolve("/custom/q/home"));
    } finally {
      if (originalQHome !== undefined) process.env.Q_HOME = originalQHome;
      else delete process.env.Q_HOME;
      if (originalAgentHome !== undefined) process.env.AGENT_HOME = originalAgentHome;
      else delete process.env.AGENT_HOME;
    }
  });

  test("AGENT_HOME still works as fallback", () => {
    const originalQHome = process.env.Q_HOME;
    const originalAgentHome = process.env.AGENT_HOME;
    try {
      delete process.env.Q_HOME;
      process.env.AGENT_HOME = "/legacy/agent/home";
      const root = getRegistryRoot("/dummy", "project");
      expect(root).toBe(resolve("/legacy/agent/home"));
    } finally {
      if (originalQHome !== undefined) process.env.Q_HOME = originalQHome;
      else delete process.env.Q_HOME;
      if (originalAgentHome !== undefined) process.env.AGENT_HOME = originalAgentHome;
      else delete process.env.AGENT_HOME;
    }
  });

  test("Q_HOME takes precedence over AGENT_HOME", () => {
    const originalQHome = process.env.Q_HOME;
    const originalAgentHome = process.env.AGENT_HOME;
    try {
      process.env.Q_HOME = "/q/home";
      process.env.AGENT_HOME = "/agent/home";
      const root = getRegistryRoot("/dummy", "project");
      expect(root).toBe(resolve("/q/home"));
    } finally {
      if (originalQHome !== undefined) process.env.Q_HOME = originalQHome;
      else delete process.env.Q_HOME;
      if (originalAgentHome !== undefined) process.env.AGENT_HOME = originalAgentHome;
      else delete process.env.AGENT_HOME;
    }
  });
});

// ---------------------------------------------------------------------------
// Runtime token rewriting
// ---------------------------------------------------------------------------

describe("runtime token rewriting", () => {
  test("${Q_BUNDLE_ROOT} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "path/${Q_BUNDLE_ROOT}/file",
      { bundleRoot: "/bundle" },
    );
    expect(result).toBe("path//bundle/file");
  });

  test("${AGENT_BUNDLE_ROOT} is rewritten (backward compat)", () => {
    const result = rewriteRuntimeTokens(
      "path/${AGENT_BUNDLE_ROOT}/file",
      { bundleRoot: "/bundle" },
    );
    expect(result).toBe("path//bundle/file");
  });

  test("${CLAUDE_PLUGIN_ROOT} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "${CLAUDE_PLUGIN_ROOT}/scripts/run.sh",
      { bundleRoot: "/bundle", claudePluginRoot: "/plugin" },
    );
    expect(result).toBe("/plugin/scripts/run.sh");
  });

  test("${CLAUDE_PLUGIN_ROOT} falls back to bundleRoot", () => {
    const result = rewriteRuntimeTokens(
      "${CLAUDE_PLUGIN_ROOT}/file",
      { bundleRoot: "/bundle" },
    );
    expect(result).toBe("/bundle/file");
  });

  test("${Q_CODEX_HOME} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "${Q_CODEX_HOME}/config",
      { bundleRoot: "/bundle", codexHome: "/codex" },
    );
    expect(result).toBe("/codex/config");
  });

  test("${AGENT_CODEX_HOME} is rewritten (backward compat)", () => {
    const result = rewriteRuntimeTokens(
      "${AGENT_CODEX_HOME}/config",
      { bundleRoot: "/bundle", codexHome: "/codex" },
    );
    expect(result).toBe("/codex/config");
  });

  test("${CODEX_HOME} is rewritten", () => {
    const result = rewriteRuntimeTokens(
      "${CODEX_HOME}/config",
      { bundleRoot: "/bundle", codexHome: "/codex" },
    );
    expect(result).toBe("/codex/config");
  });

  test("multiple tokens in same string", () => {
    const result = rewriteRuntimeTokens(
      "${Q_BUNDLE_ROOT}/scripts/${AGENT_BUNDLE_ROOT}",
      { bundleRoot: "/b" },
    );
    expect(result).toBe("/b/scripts//b");
  });
});

// ---------------------------------------------------------------------------
// Install manifests go to .qspec-manifests/
// ---------------------------------------------------------------------------

describe("install manifests directory", () => {
  test("ensureRegistry creates manifests/ directory", () => {
    const tmp = mkdtempSync(join(tmpdir(), "q-manifest-test-"));
    try {
      ensureRegistry(tmp);
      expect(existsSync(join(tmp, "manifests"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
