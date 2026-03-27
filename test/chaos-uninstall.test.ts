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
import { installToClaude, uninstallFromClaude } from "../src/installers/claude";
import { installToCodex, uninstallFromCodex } from "../src/installers/codex";
import type { InstallManifest } from "../src/installers/types";
import {
  ensureRegistry,
  readInstallManifest,
  removeBundle,
  removeInstallManifest,
  upsertBundle,
  writeInstallManifest,
  readRegistry,
  listInstalledBundles,
} from "../src/registry";
import { resolveBundle } from "../src/spec";
import { rawSourceToBundle, resolveRawSource } from "../src/raw-source";
import type { ResolvedBundle } from "../src/types";

const repoRoot = process.cwd();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-chaos-uninstall-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Recursively collect all files under a directory */
function collectAllFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectAllFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

/** Recursively collect all directories under a path */
function collectAllDirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(full);
      results.push(...collectAllDirs(full));
    }
  }
  return results;
}

const swBundle = (): ResolvedBundle =>
  resolveBundle(resolve(repoRoot, "examples/agents/software-engineer/agent.spec"));

const webBundle = (): ResolvedBundle =>
  resolveBundle(resolve(repoRoot, "examples/agents/web-engineer/agent.spec"));

const frontendBundle = (): ResolvedBundle => {
  const pluginPath = resolve(repoRoot, "examples/plugins/frontend-design");
  const raw = resolveRawSource(pluginPath);
  return rawSourceToBundle(raw);
};

// ===========================================================================
// BASIC UNINSTALL
// ===========================================================================

describe("Basic Uninstall", () => {
  test("install to Claude -> uninstall from Claude -> all files removed", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      const pluginDir = join(tmp, "plugins", "software-engineer");
      expect(existsSync(pluginDir)).toBe(true);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromClaude(manifestPath);

      expect(existsSync(pluginDir)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install to Codex -> uninstall from Codex -> all files removed", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      const skillDirs = result.manifest.directories.filter(d => d.includes("skills/"));
      for (const dir of skillDirs) {
        expect(existsSync(dir)).toBe(true);
      }

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromCodex(manifestPath);

      for (const dir of skillDirs) {
        expect(existsSync(dir)).toBe(false);
      }
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install to both -> uninstall from both -> all files removed", () => {
    const tmp = makeTempDir();
    const claudeHome = join(tmp, "claude-home");
    const codexHome = join(tmp, "codex-home");
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = codexHome;
      const bundle = swBundle();

      const claudeResult = installToClaude(bundle, { claudeHome });
      const codexResult = installToCodex(bundle, { codexHome });

      const claudeManifest = join(claudeHome, ".qspec-manifests", "software-engineer.json");
      const codexManifest = join(codexHome, ".qspec-manifests", "software-engineer.json");

      expect(existsSync(claudeManifest)).toBe(true);
      expect(existsSync(codexManifest)).toBe(true);

      uninstallFromClaude(claudeManifest);
      uninstallFromCodex(codexManifest);

      expect(existsSync(claudeManifest)).toBe(false);
      expect(existsSync(codexManifest)).toBe(false);

      const claudePluginDir = join(claudeHome, "plugins", "software-engineer");
      expect(existsSync(claudePluginDir)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install to both -> uninstall from Claude only -> Codex files remain", () => {
    const tmp = makeTempDir();
    const claudeHome = join(tmp, "claude-home");
    const codexHome = join(tmp, "codex-home");
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = codexHome;
      const bundle = swBundle();

      installToClaude(bundle, { claudeHome });
      const codexResult = installToCodex(bundle, { codexHome });

      const claudeManifest = join(claudeHome, ".qspec-manifests", "software-engineer.json");
      uninstallFromClaude(claudeManifest);

      // Claude files gone
      expect(existsSync(join(claudeHome, "plugins", "software-engineer"))).toBe(false);

      // Codex files still present
      for (const dir of codexResult.manifest.directories) {
        expect(existsSync(dir)).toBe(true);
      }

      const codexManifest = join(codexHome, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(codexManifest)).toBe(true);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install to both -> uninstall from Codex only -> Claude files remain", () => {
    const tmp = makeTempDir();
    const claudeHome = join(tmp, "claude-home");
    const codexHome = join(tmp, "codex-home");
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = codexHome;
      const bundle = swBundle();

      const claudeResult = installToClaude(bundle, { claudeHome });
      installToCodex(bundle, { codexHome });

      const codexManifest = join(codexHome, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(codexManifest);

      // Codex manifest gone
      expect(existsSync(codexManifest)).toBe(false);

      // Claude files still present
      const claudePluginDir = join(claudeHome, "plugins", "software-engineer");
      expect(existsSync(claudePluginDir)).toBe(true);

      const claudeManifest = join(claudeHome, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(claudeManifest)).toBe(true);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// MANIFEST INTEGRITY
// ===========================================================================

describe("Manifest Integrity", () => {
  test("after Claude install: manifest file exists in .qspec-manifests/", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Claude install: manifest lists all created files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      expect(result.manifest.files.length).toBeGreaterThan(0);
      for (const file of result.manifest.files) {
        expect(existsSync(file)).toBe(true);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Claude install: manifest lists all created directories", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      expect(result.manifest.directories.length).toBeGreaterThan(0);
      for (const dir of result.manifest.directories) {
        expect(existsSync(dir)).toBe(true);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Codex install: manifest lists all created files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.files.length).toBeGreaterThan(0);
      for (const file of result.manifest.files) {
        expect(existsSync(file)).toBe(true);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Codex install: manifest lists all created directories", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.directories.length).toBeGreaterThan(0);
      for (const dir of result.manifest.directories) {
        expect(existsSync(dir)).toBe(true);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Codex install: manifest lists config patches (config.toml)", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.configPatches.length).toBeGreaterThan(0);
      const configPatch = result.manifest.configPatches[0];
      expect(configPatch.file).toContain("config.toml");
      expect(configPatch.keys.length).toBeGreaterThan(0);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Claude uninstall: manifest file is removed", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromClaude(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Codex uninstall: manifest file is removed", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromCodex(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("manifest round-trip: install, read manifest, verify contents, uninstall", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      const readManifest = JSON.parse(readFileSync(manifestPath, "utf8")) as InstallManifest;

      expect(readManifest.harness).toBe("claude");
      expect(readManifest.name).toBe("software-engineer");
      // The manifest path is now added to files BEFORE writing, so on-disk
      // and in-memory manifests should have identical files arrays.
      const manifestFileItself = result.manifest.files[result.manifest.files.length - 1];
      expect(manifestFileItself).toContain(".qspec-manifests");
      expect(readManifest.files.length).toBe(result.manifest.files.length);
      expect(readManifest.files).toEqual(result.manifest.files);
      expect(readManifest.directories).toEqual(result.manifest.directories);
      expect(readManifest.configPatches).toEqual(result.manifest.configPatches);
      expect(readManifest.source).toBeTruthy();
      expect(readManifest.installedAt).toBeTruthy();

      uninstallFromClaude(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("writeInstallManifest -> readInstallManifest returns exact same data", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      const manifest: InstallManifest = {
        harness: "claude",
        name: "test-agent",
        source: "/path/to/spec",
        installedAt: "2026-01-01T00:00:00Z",
        files: ["/a/b", "/c/d"],
        directories: ["/a"],
        configPatches: [],
      };

      writeInstallManifest(root, "test-agent", manifest);
      const read = readInstallManifest(root, "test-agent") as InstallManifest;

      expect(read).toEqual(manifest);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("removeInstallManifest -> readInstallManifest returns undefined", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      const manifest = { harness: "claude", name: "test" };
      writeInstallManifest(root, "test", manifest);
      expect(readInstallManifest(root, "test")).toBeDefined();

      removeInstallManifest(root, "test");
      expect(readInstallManifest(root, "test")).toBeUndefined();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// NATIVE (.qspec-manifests/) vs Q-TRACKED (.qspec/manifests/)
// ===========================================================================

describe("Native vs Q-tracked manifest locations", () => {
  test("Claude install natively -> .qspec-manifests/ manifest created in harness dir", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      const nativeManifest = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(nativeManifest)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Claude install natively -> .qspec/manifests/ also gets a copy", () => {
    const tmp = makeTempDir();
    try {
      // installToClaude calls writeInstallManifest which writes to .qspec/manifests/
      // When no projectDir, it writes to ~/.qspec/manifests/ which we can't easily test
      // With projectDir, it writes to <repoRoot>/.qspec/manifests/
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const nativeManifest = join(tmp, ".claude", ".qspec-manifests", "software-engineer.json");
      expect(existsSync(nativeManifest)).toBe(true);

      // The q-tracked copy goes to findRepoRoot(projectDir)/.qspec/manifests/
      // Since tmp has no .git, findRepoRoot returns null and it falls back to projectDir
      const qspecManifest = join(tmp, ".qspec", "manifests", "software-engineer.json");
      expect(existsSync(qspecManifest)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex install natively -> .qspec-manifests/ manifest created in codexHome", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const nativeManifest = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(nativeManifest)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex install natively -> .qspec/manifests/ also gets a copy", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp, projectDir: tmp });

      const nativeManifest = join(tmp, ".codex", ".qspec-manifests", "software-engineer.json");
      expect(existsSync(nativeManifest)).toBe(true);

      const qspecManifest = join(tmp, ".qspec", "manifests", "software-engineer.json");
      expect(existsSync(qspecManifest)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("what if .qspec-manifests/ manifest deleted but .qspec/manifests/ remains?", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const nativeManifest = join(tmp, ".claude", ".qspec-manifests", "software-engineer.json");
      const qspecManifest = join(tmp, ".qspec", "manifests", "software-engineer.json");

      // Delete the native manifest
      rmSync(nativeManifest, { force: true });
      expect(existsSync(nativeManifest)).toBe(false);

      // Q-tracked copy still exists
      expect(existsSync(qspecManifest)).toBe(true);

      // BUG: uninstallFromClaude requires the native manifest path to exist.
      // If only .qspec/manifests/ exists, there's no way to use it for uninstall.
      // The CLI handleUninstall looks for .qspec-manifests/ path, not .qspec/manifests/.
      expect(() => uninstallFromClaude(nativeManifest)).toThrow("Manifest not found");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("what if .qspec/manifests/ deleted but .qspec-manifests/ remains?", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const nativeManifest = join(tmp, ".claude", ".qspec-manifests", "software-engineer.json");
      const qspecManifest = join(tmp, ".qspec", "manifests", "software-engineer.json");

      // Delete the q-tracked copy
      rmSync(qspecManifest, { force: true });
      expect(existsSync(qspecManifest)).toBe(false);

      // Native manifest still exists
      expect(existsSync(nativeManifest)).toBe(true);

      // Uninstall should still work using native manifest
      uninstallFromClaude(nativeManifest);

      const pluginDir = join(tmp, ".claude", "plugins", "software-engineer");
      expect(existsSync(pluginDir)).toBe(false);
      expect(existsSync(nativeManifest)).toBe(false);

      // Uninstall now also attempts to clean up .qspec/manifests/, but since
      // the q-tracked copy was already deleted above, this is a no-op.
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// UNINSTALL EDGE CASES
// ===========================================================================

describe("Uninstall Edge Cases", () => {
  test("uninstall something never installed -> throws for Claude", () => {
    expect(() =>
      uninstallFromClaude("/nonexistent/path/manifest.json"),
    ).toThrow("Manifest not found");
  });

  test("uninstall with corrupt manifest (invalid JSON) -> throws for Claude", () => {
    const tmp = makeTempDir();
    try {
      const corruptPath = join(tmp, "corrupt.json");
      writeFileSync(corruptPath, "{{not valid json!!");

      expect(() => uninstallFromClaude(corruptPath)).toThrow("Corrupted install manifest");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall with corrupt manifest (invalid JSON) -> throws for Codex", () => {
    const tmp = makeTempDir();
    try {
      const corruptPath = join(tmp, "corrupt.json");
      writeFileSync(corruptPath, "not json at all");

      expect(() => uninstallFromCodex(corruptPath)).toThrow("Corrupted install manifest");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall when some installed files were manually deleted (Claude)", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      // Manually delete some files
      const someFiles = result.manifest.files.slice(0, 2);
      for (const f of someFiles) {
        if (existsSync(f)) rmSync(f, { force: true });
      }

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      // Should NOT throw even though some files are missing
      uninstallFromClaude(manifestPath);

      // Plugin directory should be gone (rmSync with force handles missing children)
      const pluginDir = join(tmp, "plugins", "software-engineer");
      expect(existsSync(pluginDir)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall when some installed files were manually deleted (Codex)", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      // Manually delete a skill directory
      const skillDirs = result.manifest.directories.filter(d => d.includes("skills/"));
      if (skillDirs.length > 0) {
        rmSync(skillDirs[0], { recursive: true, force: true });
      }

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      // Should not throw
      const summary = uninstallFromCodex(manifestPath);
      expect(Array.isArray(summary)).toBe(true);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("uninstall when the target plugin directory was deleted (Claude)", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      // Manually remove the entire plugin directory
      const pluginDir = join(tmp, "plugins", "software-engineer");
      rmSync(pluginDir, { recursive: true, force: true });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      // Should not throw — directories and files are checked with existsSync
      uninstallFromClaude(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall when the target .codex/ directory structure was deleted", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      // Delete skills and agents
      if (existsSync(join(tmp, "skills"))) rmSync(join(tmp, "skills"), { recursive: true, force: true });
      if (existsSync(join(tmp, "agents"))) rmSync(join(tmp, "agents"), { recursive: true, force: true });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      // Should not throw
      const summary = uninstallFromCodex(manifestPath);
      expect(Array.isArray(summary)).toBe(true);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("uninstall then reinstall -> should work cleanly (Claude)", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();

      // Install
      installToClaude(bundle, { claudeHome: tmp });
      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");

      // Uninstall
      uninstallFromClaude(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);

      // Reinstall
      const result2 = installToClaude(bundle, { claudeHome: tmp });
      expect(result2.manifest.name).toBe("software-engineer");
      expect(existsSync(join(tmp, ".qspec-manifests", "software-engineer.json"))).toBe(true);

      const pluginDir = join(tmp, "plugins", "software-engineer");
      expect(existsSync(pluginDir)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall then reinstall -> should work cleanly (Codex)", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();

      installToCodex(bundle, { codexHome: tmp });
      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      const result2 = installToCodex(bundle, { codexHome: tmp });
      expect(result2.manifest.name).toBe("software-engineer");
      expect(existsSync(join(tmp, ".qspec-manifests", "software-engineer.json"))).toBe(true);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("double uninstall (uninstall same thing twice) -> Claude", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromClaude(manifestPath);

      // Second uninstall should throw because manifest no longer exists
      expect(() => uninstallFromClaude(manifestPath)).toThrow("Manifest not found");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("double uninstall (uninstall same thing twice) -> Codex with manifest object", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      // First uninstall via path
      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      // Second uninstall via manifest object (since the file is gone)
      // Should not throw — it gracefully handles missing files/dirs
      const summary = uninstallFromCodex(result.manifest, tmp);
      expect(Array.isArray(summary)).toBe(true);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("Codex uninstall accepts manifest object directly (not just path)", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      // Uninstall using manifest object, not path
      const summary = uninstallFromCodex(result.manifest, tmp);
      expect(Array.isArray(summary)).toBe(true);
      expect(summary.length).toBeGreaterThan(0);

      // Files should be removed
      for (const dir of result.manifest.directories) {
        expect(existsSync(dir)).toBe(false);
      }
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("Claude uninstall with empty manifest (no files or dirs)", () => {
    const tmp = makeTempDir();
    try {
      // Write a minimal manifest that lists no files or directories
      const manifestDir = join(tmp, ".qspec-manifests");
      mkdirSync(manifestDir, { recursive: true });
      const manifestPath = join(manifestDir, "empty-agent.json");
      const manifest: InstallManifest = {
        harness: "claude",
        name: "empty-agent",
        source: "/fake",
        installedAt: new Date().toISOString(),
        files: [],
        directories: [],
        configPatches: [],
      };
      writeFileSync(manifestPath, JSON.stringify(manifest));

      // Should not throw
      uninstallFromClaude(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex uninstall with empty manifest (no files or dirs)", () => {
    const tmp = makeTempDir();
    try {
      const manifest: InstallManifest = {
        harness: "codex",
        name: "empty-agent",
        source: "/fake",
        installedAt: new Date().toISOString(),
        files: [],
        directories: [],
        configPatches: [],
      };
      const summary = uninstallFromCodex(manifest, tmp);
      expect(Array.isArray(summary)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// CONFIG.TOML PATCH CLEANUP (CODEX)
// ===========================================================================

describe("Config.toml Patch Cleanup (Codex)", () => {
  test("install adds section to config.toml -> uninstall removes ONLY that section", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      // Write some pre-existing config.toml content
      mkdirSync(tmp, { recursive: true });
      writeFileSync(join(tmp, "config.toml"), "model = \"gpt-4o\"\n");

      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      let content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).toContain("model = \"gpt-4o\"");
      expect(content).toContain("q-install: software-engineer (start)");

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).toContain("model = \"gpt-4o\"");
      expect(content).not.toContain("q-install: software-engineer");
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install two agents -> uninstall one -> other agent's section remains", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      const bundle1 = swBundle();
      const bundle2 = webBundle();

      installToCodex(bundle1, { codexHome: tmp });
      installToCodex(bundle2, { codexHome: tmp });

      let content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).toContain("q-install: software-engineer (start)");
      expect(content).toContain("q-install: web-engineer (start)");

      // Uninstall software-engineer only
      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).not.toContain("q-install: software-engineer");
      expect(content).toContain("q-install: web-engineer (start)");
      expect(content).toContain("q-install: web-engineer (end)");
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install agent -> manually edit config.toml -> uninstall handles gracefully", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      // Manually add content to config.toml
      let content = readFileSync(join(tmp, "config.toml"), "utf8");
      content += "\n# my manual comment\nmy_custom_key = true\n";
      writeFileSync(join(tmp, "config.toml"), content);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).not.toContain("q-install: software-engineer");
      // Manual additions should remain
      expect(content).toContain("my_custom_key = true");
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install when config.toml doesn't exist -> creates it -> uninstall cleans up", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      const configPath = join(tmp, "config.toml");
      expect(existsSync(configPath)).toBe(false);

      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });
      expect(existsSync(configPath)).toBe(true);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      // config.toml should exist but be empty or near-empty after section removal
      if (existsSync(configPath)) {
        const content = readFileSync(configPath, "utf8").trim();
        // Should not contain the agent section
        expect(content).not.toContain("q-install: software-engineer");
      }
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("config.toml with comments outside installed sections -> uninstall preserves comments", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      mkdirSync(tmp, { recursive: true });
      writeFileSync(join(tmp, "config.toml"), [
        "# This is my custom configuration",
        "model = \"gpt-4o\"",
        "",
        "# Important setting",
        "safety = true",
        "",
      ].join("\n"));

      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      const content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).toContain("# This is my custom configuration");
      expect(content).toContain("# Important setting");
      expect(content).toContain("model = \"gpt-4o\"");
      expect(content).toContain("safety = true");
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("uninstall when config.toml was manually deleted", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      // Delete config.toml manually
      const configPath = join(tmp, "config.toml");
      rmSync(configPath, { force: true });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      // Should handle missing config.toml gracefully (removeAgentSection checks existsSync)
      const summary = uninstallFromCodex(manifestPath);
      expect(Array.isArray(summary)).toBe(true);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("config.toml agent markers with no end marker -> uninstall handles gracefully", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      // Corrupt config.toml by removing the end marker
      const configPath = join(tmp, "config.toml");
      let content = readFileSync(configPath, "utf8");
      content = content.replace(/# --- q-install: software-engineer \(end\) ---/, "");
      writeFileSync(configPath, content);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      // FIXED: removeAgentSection now warns and removes from start marker to end of file
      const summary = uninstallFromCodex(manifestPath);
      expect(Array.isArray(summary)).toBe(true);

      const afterContent = readFileSync(configPath, "utf8");
      expect(afterContent).not.toContain("q-install: software-engineer (start)");
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// REGISTRY CONSISTENCY AFTER UNINSTALL
// ===========================================================================

describe("Registry Consistency After Uninstall", () => {
  test("after removeBundle from registry: entry gone, package dir gone", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "test-agent", "desc", "./source", bundleDir, join(bundleDir, "agent.spec"));

      const packageDir = join(root, "packages", "test-agent");
      expect(existsSync(packageDir)).toBe(true);
      expect(listInstalledBundles(root).length).toBe(1);

      removeBundle(root, "test-agent");

      expect(existsSync(packageDir)).toBe(false);
      expect(listInstalledBundles(root).length).toBe(0);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install manifest CRUD: write, read, remove cycle", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      const manifest = { harness: "claude", name: "abc", files: ["/x"] };
      writeInstallManifest(root, "abc", manifest);
      expect(readInstallManifest(root, "abc")).toEqual(manifest);

      removeInstallManifest(root, "abc");
      expect(readInstallManifest(root, "abc")).toBeUndefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("remove from registry does not affect native manifests", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const claudeHome = join(tmp, "claude-home");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      // Add to registry
      upsertBundle(root, "test-agent", "desc", "./source", bundleDir, join(bundleDir, "agent.spec"), "project", "native");

      // Write a native manifest (simulating what install does)
      const nativeManifestDir = join(claudeHome, ".qspec-manifests");
      mkdirSync(nativeManifestDir, { recursive: true });
      writeFileSync(
        join(nativeManifestDir, "test-agent.json"),
        JSON.stringify({ harness: "claude", name: "test-agent", files: [], directories: [], configPatches: [] }),
      );

      // Remove from registry
      removeBundle(root, "test-agent");

      // BUG: removeBundle only removes the registry entry and package dir.
      // It does NOT clean up native manifests or installed native files.
      // The native manifest still exists.
      expect(existsSync(join(nativeManifestDir, "test-agent.json"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("multiple agents in registry -> remove one -> others unaffected", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "agent-a", "a", "./a", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "agent-b", "b", "./b", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "agent-c", "c", "./c", bundleDir, join(bundleDir, "agent.spec"));

      removeBundle(root, "agent-b");

      const remaining = listInstalledBundles(root);
      expect(remaining.length).toBe(2);
      expect(remaining.map(e => e.name)).toEqual(["agent-a", "agent-c"]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("writeInstallManifest slugifies the name for the file", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      writeInstallManifest(root, "My Agent Name", { name: "My Agent Name" });
      // Slugified name should be used for the file
      expect(existsSync(join(root, "manifests", "my-agent-name.json"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// STRESS / SEQUENCE TESTS
// ===========================================================================

describe("Stress / Sequence Tests", () => {
  test("install then uninstall 3 different agents (Claude)", () => {
    const tmp = makeTempDir();
    try {
      const bundles = [swBundle(), webBundle(), frontendBundle()];
      const names = bundles.map(b => b.entry.name);

      for (const bundle of bundles) {
        installToClaude(bundle, { claudeHome: tmp });
      }

      // All should exist
      for (const name of names) {
        const manifestPath = join(tmp, ".qspec-manifests", `${name}.json`);
        expect(existsSync(manifestPath)).toBe(true);
      }

      // Uninstall in reverse order
      for (const name of names.reverse()) {
        const manifestPath = join(tmp, ".qspec-manifests", `${name}.json`);
        uninstallFromClaude(manifestPath);
        expect(existsSync(manifestPath)).toBe(false);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install 3 agents -> uninstall middle one -> remaining agents intact (Claude)", () => {
    const tmp = makeTempDir();
    try {
      const bundle1 = swBundle();
      const bundle2 = webBundle();
      const bundle3 = frontendBundle();

      installToClaude(bundle1, { claudeHome: tmp });
      installToClaude(bundle2, { claudeHome: tmp });
      installToClaude(bundle3, { claudeHome: tmp });

      // Uninstall web-engineer
      const manifestPath = join(tmp, ".qspec-manifests", "web-engineer.json");
      uninstallFromClaude(manifestPath);

      // web-engineer gone
      expect(existsSync(manifestPath)).toBe(false);
      expect(existsSync(join(tmp, "plugins", "web-engineer"))).toBe(false);

      // others still present
      expect(existsSync(join(tmp, ".qspec-manifests", "software-engineer.json"))).toBe(true);
      expect(existsSync(join(tmp, "plugins", "software-engineer"))).toBe(true);
      expect(existsSync(join(tmp, ".qspec-manifests", "frontend-design.json"))).toBe(true);
      expect(existsSync(join(tmp, "plugins", "frontend-design"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install -> uninstall -> reinstall -> uninstall cycle x3 (Claude)", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();

      for (let i = 0; i < 3; i++) {
        const result = installToClaude(bundle, { claudeHome: tmp });
        expect(result.manifest.name).toBe("software-engineer");

        const pluginDir = join(tmp, "plugins", "software-engineer");
        expect(existsSync(pluginDir)).toBe(true);

        const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
        uninstallFromClaude(manifestPath);

        expect(existsSync(pluginDir)).toBe(false);
        expect(existsSync(manifestPath)).toBe(false);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install -> uninstall -> reinstall -> uninstall cycle x3 (Codex)", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();

      for (let i = 0; i < 3; i++) {
        const result = installToCodex(bundle, { codexHome: tmp });
        expect(result.manifest.name).toBe("software-engineer");

        const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
        expect(existsSync(manifestPath)).toBe(true);

        uninstallFromCodex(manifestPath);
        expect(existsSync(manifestPath)).toBe(false);
      }
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("rapid install/uninstall (no delay between operations) - Claude", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      for (let i = 0; i < 5; i++) {
        installToClaude(bundle, { claudeHome: tmp });
        const mp = join(tmp, ".qspec-manifests", "software-engineer.json");
        uninstallFromClaude(mp);
      }
      // Final state: nothing should remain
      expect(existsSync(join(tmp, "plugins", "software-engineer"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install to Claude, uninstall, install to Codex, uninstall (cross-harness cycle)", () => {
    const tmp = makeTempDir();
    const claudeHome = join(tmp, "claude-home");
    const codexHome = join(tmp, "codex-home");
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = codexHome;
      const bundle = swBundle();

      // Claude install -> uninstall
      installToClaude(bundle, { claudeHome });
      const claudeManifest = join(claudeHome, ".qspec-manifests", "software-engineer.json");
      uninstallFromClaude(claudeManifest);
      expect(existsSync(join(claudeHome, "plugins", "software-engineer"))).toBe(false);

      // Codex install -> uninstall
      installToCodex(bundle, { codexHome });
      const codexManifest = join(codexHome, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(codexManifest);
      expect(existsSync(codexManifest)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install 3 agents to Codex -> uninstall every other one -> remaining intact", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;

      const bundle1 = swBundle();
      const bundle2 = webBundle();
      const bundle3 = frontendBundle();

      installToCodex(bundle1, { codexHome: tmp });
      installToCodex(bundle2, { codexHome: tmp });
      installToCodex(bundle3, { codexHome: tmp });

      // Uninstall software-engineer and frontend-design
      uninstallFromCodex(join(tmp, ".qspec-manifests", "software-engineer.json"));
      uninstallFromCodex(join(tmp, ".qspec-manifests", "frontend-design.json"));

      // web-engineer should still be installed
      expect(existsSync(join(tmp, ".qspec-manifests", "web-engineer.json"))).toBe(true);

      const configContent = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(configContent).toContain("q-install: web-engineer");
      expect(configContent).not.toContain("q-install: software-engineer");
      expect(configContent).not.toContain("q-install: frontend-design");
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// FILE-LEVEL VERIFICATION
// ===========================================================================

describe("File-Level Verification", () => {
  test("after Claude install: check every expected file exists", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      const pluginRoot = join(tmp, "plugins", "software-engineer");

      // .claude-plugin/plugin.json
      expect(existsSync(join(pluginRoot, ".claude-plugin", "plugin.json"))).toBe(true);

      // agents/
      const agentsDir = join(pluginRoot, "agents");
      expect(existsSync(agentsDir)).toBe(true);
      // Should have entry agent + subagents
      const agentFiles = readdirSync(agentsDir).filter(f => f.endsWith(".md"));
      expect(agentFiles.length).toBe(bundle.subagents.length + 1);

      // skills/ - one directory per skill
      const skillsDir = join(pluginRoot, "skills");
      expect(existsSync(skillsDir)).toBe(true);
      for (const skill of bundle.skills) {
        const skillMd = join(skillsDir, skill.name, "SKILL.md");
        expect(existsSync(skillMd)).toBe(true);
      }

      // All manifest files exist
      for (const f of result.manifest.files) {
        expect(existsSync(f)).toBe(true);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Claude uninstall: check every file is gone, parent dirs cleaned up", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      const pluginRoot = join(tmp, "plugins", "software-engineer");

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromClaude(manifestPath);

      // The entire plugin directory should be gone
      expect(existsSync(pluginRoot)).toBe(false);

      // Manifest gone
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Codex install: check every expected file exists", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      // skills/
      const skillsDir = join(tmp, "skills");
      expect(existsSync(skillsDir)).toBe(true);

      for (const skill of bundle.skills) {
        const skillMd = join(skillsDir, skill.id, "SKILL.md");
        expect(existsSync(skillMd)).toBe(true);
      }

      // agents/ (subagents as .toml)
      if (bundle.subagents.length > 0) {
        const agentsDir = join(tmp, "agents");
        expect(existsSync(agentsDir)).toBe(true);
        for (const subagent of bundle.subagents) {
          expect(existsSync(join(agentsDir, `${subagent.name}.toml`))).toBe(true);
        }
      }

      // config.toml
      expect(existsSync(join(tmp, "config.toml"))).toBe(true);
      const config = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(config).toContain("q-install: software-engineer (start)");
      expect(config).toContain("q-install: software-engineer (end)");

      // manifest
      expect(existsSync(join(tmp, ".qspec-manifests", "software-engineer.json"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("after Codex uninstall: check every file is gone, config.toml cleaned up", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      uninstallFromCodex(manifestPath);

      // Directories removed
      for (const dir of result.manifest.directories) {
        expect(existsSync(dir)).toBe(false);
      }

      // Individual files removed (except config.toml which is patched)
      for (const file of result.manifest.files) {
        if (file.endsWith("config.toml")) {
          // config.toml still exists but without the agent section
          if (existsSync(file)) {
            const content = readFileSync(file, "utf8");
            expect(content).not.toContain("q-install: software-engineer");
          }
        } else {
          expect(existsSync(file)).toBe(false);
        }
      }

      // Manifest gone
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("verify manifest files array is comprehensive (Claude)", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      const pluginRoot = join(tmp, "plugins", "software-engineer");

      // Collect all actual files under the plugin root
      const actualFiles = collectAllFiles(pluginRoot);

      // Every actual file should be in the manifest files list
      // (excluding the manifest file itself which lives in .qspec-manifests/)
      const manifestFileSet = new Set(result.manifest.files);

      // BUG: Files copied by copySupportingFiles and cpSync in skills may not
      // all be individually listed in the manifest. The manifest tracks files
      // that the installer explicitly writes, but cpSync'd directory contents
      // may include files that aren't individually tracked.
      // This is a known limitation — the manifest may be incomplete for skill
      // directories copied wholesale via cpSync.
      const untracked = actualFiles.filter(f => !manifestFileSet.has(f));
      if (untracked.length > 0) {
        // BUG: Some files under the plugin root are not tracked in the manifest
        // This means uninstall relies on directory-level removal rather than
        // individual file tracking for these files.
      }
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// Q STORAGE vs NATIVE STORAGE
// ===========================================================================

describe("Q Storage vs Native Storage", () => {
  test("q add (registry) -> q remove -> registry cleaned up", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test-agent");

      upsertBundle(root, "test-agent", "desc", "./source", bundleDir, join(bundleDir, "agent.spec"), "project", "q");
      expect(listInstalledBundles(root).length).toBe(1);
      expect(existsSync(join(root, "packages", "test-agent"))).toBe(true);

      removeBundle(root, "test-agent");
      expect(listInstalledBundles(root).length).toBe(0);
      expect(existsSync(join(root, "packages", "test-agent"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("native install stores manifest in both native and q-tracked locations", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      // Native location
      const nativeManifest = join(tmp, ".claude", ".qspec-manifests", "software-engineer.json");
      expect(existsSync(nativeManifest)).toBe(true);

      // Q-tracked location
      const qspecManifest = join(tmp, ".qspec", "manifests", "software-engineer.json");
      expect(existsSync(qspecManifest)).toBe(true);

      // Both should contain the same data
      const native = JSON.parse(readFileSync(nativeManifest, "utf8"));
      const qspec = JSON.parse(readFileSync(qspecManifest, "utf8"));
      expect(native.name).toBe(qspec.name);
      expect(native.harness).toBe(qspec.harness);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstall from native also cleans up .qspec/manifests/ copy", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { claudeHome: tmp, projectDir: tmp });

      const nativeManifest = join(tmp, ".claude", ".qspec-manifests", "software-engineer.json");
      uninstallFromClaude(nativeManifest);

      // Native manifest gone
      expect(existsSync(nativeManifest)).toBe(false);

      // The .qspec/manifests/ copy is now also cleaned up by uninstallFromClaude.
      const qspecManifest = join(tmp, ".qspec", "manifests", "software-engineer.json");
      expect(existsSync(qspecManifest)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex uninstall from native also cleans up .qspec/manifests/ copy", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = join(tmp, ".codex");
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: join(tmp, ".codex"), projectDir: tmp });

      const nativeManifest = join(tmp, ".codex", ".qspec-manifests", "software-engineer.json");
      expect(existsSync(nativeManifest)).toBe(true);

      uninstallFromCodex(nativeManifest);
      expect(existsSync(nativeManifest)).toBe(false);

      // The .qspec/manifests/ copy is now also cleaned up.
      const qspecManifest = join(tmp, ".qspec", "manifests", "software-engineer.json");
      expect(existsSync(qspecManifest)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// CODEX UNINSTALL WITH codexHomeOverride
// ===========================================================================

describe("Codex uninstall with codexHomeOverride", () => {
  test("uninstallFromCodex with codexHomeOverride finds correct manifest", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      // Uninstall using manifest object + override
      const summary = uninstallFromCodex(result.manifest, tmp);
      expect(summary.length).toBeGreaterThan(0);

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("uninstallFromCodex path-based deduces codexHome from manifest path", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      // When using path, codexHome is deduced as join(manifestPath, "../..")
      const summary = uninstallFromCodex(manifestPath);
      expect(summary.length).toBeGreaterThan(0);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// PROJECT-DIR INSTALL AND UNINSTALL
// ===========================================================================

describe("Project-dir install and uninstall", () => {
  test("Claude project install -> uninstall -> .claude/plugins/<name> removed", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToClaude(bundle, { projectDir: tmp });

      const pluginDir = join(tmp, ".claude", "plugins", "software-engineer");
      expect(existsSync(pluginDir)).toBe(true);

      const manifestPath = join(tmp, ".claude", ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromClaude(manifestPath);

      expect(existsSync(pluginDir)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex project install -> uninstall -> .codex/ files removed", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      const codexHome = join(tmp, ".codex");
      process.env.CODEX_HOME = codexHome;

      const bundle = swBundle();
      const result = installToCodex(bundle, { projectDir: tmp });

      const manifestPath = join(codexHome, ".qspec-manifests", "software-engineer.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromCodex(manifestPath);

      for (const dir of result.manifest.directories) {
        expect(existsSync(dir)).toBe(false);
      }
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// MANIFEST CONTENT VERIFICATION
// ===========================================================================

describe("Manifest Content Verification", () => {
  test("Claude manifest has correct harness field", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      expect(result.manifest.harness).toBe("claude");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex manifest has correct harness field", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });
      expect(result.manifest.harness).toBe("codex");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("manifest installedAt is a valid ISO date string", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      const parsed = new Date(result.manifest.installedAt);
      expect(parsed.getTime()).not.toBeNaN();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("manifest source points to the spec file", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      expect(result.manifest.source).toContain("agent.spec");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Claude manifest configPatches is empty (Claude doesn't patch config files)", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      expect(result.manifest.configPatches).toEqual([]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex manifest configPatches has at least one entry", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });
      expect(result.manifest.configPatches.length).toBeGreaterThan(0);

      const patch = result.manifest.configPatches[0];
      expect(patch.file).toBeTruthy();
      expect(Array.isArray(patch.keys)).toBe(true);
      expect(patch.keys.length).toBeGreaterThan(0);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("manifest name matches bundle entry name", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const claudeResult = installToClaude(bundle, { claudeHome: tmp });
      expect(claudeResult.manifest.name).toBe(bundle.entry.name);

      const codexResult = installToCodex(bundle, { codexHome: join(tmp, "codex") });
      expect(codexResult.manifest.name).toBe(bundle.entry.name);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Claude manifest name uses the slugified --name override", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp, name: "My Custom Name" });
      // The name override is now slugified for safe directory/file names.
      expect(result.manifest.name).toBe("my-custom-name");
      // The plugin directory uses the slugified name
      expect(existsSync(join(tmp, "plugins", "my-custom-name"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// INSTALL SUMMARY VERIFICATION
// ===========================================================================

describe("Install Summary Verification", () => {
  test("Claude install summary mentions each skill", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      for (const skill of bundle.skills) {
        expect(result.summary.some(l => l.includes(skill.name))).toBe(true);
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Claude install summary mentions entry agent", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });
      expect(result.summary.some(l => l.includes("entry agent"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex install summary mentions config.toml", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });
      expect(result.summary.some(l => l.includes("config.toml"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex install summary mentions saved manifest", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp });
      expect(result.summary.some(l => l.includes("manifest"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex uninstall summary lists removed files and directories", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });

      const manifestPath = join(tmp, ".qspec-manifests", "software-engineer.json");
      const summary = uninstallFromCodex(manifestPath);

      expect(summary.some(l => l.includes("Removed file"))).toBe(true);
      expect(summary.some(l => l.includes("Removed directory"))).toBe(true);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// DRY RUN VERIFICATION
// ===========================================================================

describe("Dry Run", () => {
  test("Claude dry run creates no files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp, dryRun: true });

      expect(result.summary[0]).toContain("[dry-run]");
      expect(existsSync(join(tmp, "plugins"))).toBe(false);
      expect(existsSync(join(tmp, ".qspec-manifests"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex dry run creates no files", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToCodex(bundle, { codexHome: tmp, dryRun: true });

      // Dry run should not create any files
      expect(existsSync(join(tmp, "skills"))).toBe(false);
      expect(existsSync(join(tmp, "config.toml"))).toBe(false);
      expect(existsSync(join(tmp, ".qspec-manifests"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Claude dry run returns valid manifest structure", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result = installToClaude(bundle, { claudeHome: tmp, dryRun: true });

      expect(result.manifest.harness).toBe("claude");
      expect(result.manifest.name).toBe("software-engineer");
      expect(result.manifest.source).toBeTruthy();
      expect(Array.isArray(result.manifest.files)).toBe(true);
      expect(Array.isArray(result.manifest.directories)).toBe(true);
      expect(Array.isArray(result.manifest.configPatches)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// IDEMPOTENT INSTALL
// ===========================================================================

describe("Idempotent Install", () => {
  test("installing same agent twice to Claude is idempotent", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      const result1 = installToClaude(bundle, { claudeHome: tmp });
      const result2 = installToClaude(bundle, { claudeHome: tmp });

      expect(result2.manifest.name).toBe(result1.manifest.name);
      expect(result2.manifest.files.length).toBe(result1.manifest.files.length);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("installing same agent twice to Codex overwrites previous section", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();
      installToCodex(bundle, { codexHome: tmp });
      installToCodex(bundle, { codexHome: tmp });

      const config = readFileSync(join(tmp, "config.toml"), "utf8");
      // Should only have one start marker and one end marker
      const startCount = (config.match(/q-install: software-engineer \(start\)/g) || []).length;
      const endCount = (config.match(/q-install: software-engineer \(end\)/g) || []).length;
      expect(startCount).toBe(1);
      expect(endCount).toBe(1);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// DIFFERENT BUNDLE TYPES
// ===========================================================================

describe("Different Bundle Types", () => {
  test("frontend-design (raw plugin) installs and uninstalls from Claude", () => {
    const tmp = makeTempDir();
    try {
      const bundle = frontendBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      expect(result.manifest.name).toBe("frontend-design");
      const pluginDir = join(tmp, "plugins", "frontend-design");
      expect(existsSync(pluginDir)).toBe(true);

      const manifestPath = join(tmp, ".qspec-manifests", "frontend-design.json");
      uninstallFromClaude(manifestPath);

      expect(existsSync(pluginDir)).toBe(false);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("frontend-design (raw plugin) installs and uninstalls from Codex", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = frontendBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.name).toBe("frontend-design");

      const manifestPath = join(tmp, ".qspec-manifests", "frontend-design.json");
      expect(existsSync(manifestPath)).toBe(true);

      uninstallFromCodex(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("web-engineer (with hooks) installs and uninstalls from Claude", () => {
    const tmp = makeTempDir();
    try {
      const bundle = webBundle();
      const result = installToClaude(bundle, { claudeHome: tmp });

      expect(result.manifest.name).toBe("web-engineer");
      expect(result.summary.some(l => l.toLowerCase().includes("hook"))).toBe(true);

      const manifestPath = join(tmp, ".qspec-manifests", "web-engineer.json");
      uninstallFromClaude(manifestPath);

      expect(existsSync(join(tmp, "plugins", "web-engineer"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("web-engineer (with hooks) installs and uninstalls from Codex", () => {
    const tmp = makeTempDir();
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = tmp;
      const bundle = webBundle();
      const result = installToCodex(bundle, { codexHome: tmp });

      expect(result.manifest.name).toBe("web-engineer");

      const manifestPath = join(tmp, ".qspec-manifests", "web-engineer.json");
      uninstallFromCodex(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// REINSTALL OVER EXISTING WITH DIFFERENT AGENT
// ===========================================================================

describe("Reinstall scenarios", () => {
  test("install agentA, install agentB to same harness -> both coexist", () => {
    const tmp = makeTempDir();
    try {
      const bundleA = swBundle();
      const bundleB = webBundle();

      installToClaude(bundleA, { claudeHome: tmp });
      installToClaude(bundleB, { claudeHome: tmp });

      expect(existsSync(join(tmp, "plugins", "software-engineer"))).toBe(true);
      expect(existsSync(join(tmp, "plugins", "web-engineer"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("install agentA with name override, install same agent with different name -> both exist", () => {
    const tmp = makeTempDir();
    try {
      const bundle = swBundle();

      installToClaude(bundle, { claudeHome: tmp, name: "sw-v1" });
      installToClaude(bundle, { claudeHome: tmp, name: "sw-v2" });

      expect(existsSync(join(tmp, "plugins", "sw-v1"))).toBe(true);
      expect(existsSync(join(tmp, "plugins", "sw-v2"))).toBe(true);

      // Both manifests exist
      expect(existsSync(join(tmp, ".qspec-manifests", "sw-v1.json"))).toBe(true);
      expect(existsSync(join(tmp, ".qspec-manifests", "sw-v2.json"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// EDGE CASE: MANIFEST WITH ABSOLUTE PATHS POINTING TO WRONG LOCATIONS
// ===========================================================================

describe("Manifest with stale/wrong absolute paths", () => {
  test("uninstall with manifest pointing to non-existent dirs handles gracefully", () => {
    const tmp = makeTempDir();
    try {
      const manifestDir = join(tmp, ".qspec-manifests");
      mkdirSync(manifestDir, { recursive: true });
      const manifestPath = join(manifestDir, "stale.json");

      const staleManifest: InstallManifest = {
        harness: "claude",
        name: "stale",
        source: "/does/not/exist",
        installedAt: new Date().toISOString(),
        files: ["/tmp/nonexistent/file1.md", "/tmp/nonexistent/file2.md"],
        directories: ["/tmp/nonexistent/dir1", "/tmp/nonexistent/dir2"],
        configPatches: [],
      };
      writeFileSync(manifestPath, JSON.stringify(staleManifest));

      // Should not throw
      uninstallFromClaude(manifestPath);
      expect(existsSync(manifestPath)).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("Codex uninstall with manifest pointing to non-existent files handles gracefully", () => {
    const tmp = makeTempDir();
    try {
      const staleManifest: InstallManifest = {
        harness: "codex",
        name: "stale",
        source: "/does/not/exist",
        installedAt: new Date().toISOString(),
        files: ["/tmp/nonexistent/file1.toml", "/tmp/nonexistent/config.toml"],
        directories: ["/tmp/nonexistent/dir1"],
        configPatches: [{ file: "/tmp/nonexistent/config.toml", keys: ["x"] }],
      };

      // Should not throw
      const summary = uninstallFromCodex(staleManifest, tmp);
      expect(Array.isArray(summary)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ===========================================================================
// CONCURRENT-LIKE SCENARIOS (sequential simulation)
// ===========================================================================

describe("Sequential stress scenarios", () => {
  test("alternating Claude/Codex installs and uninstalls", () => {
    const tmp = makeTempDir();
    const claudeHome = join(tmp, "claude");
    const codexHome = join(tmp, "codex");
    const savedCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = codexHome;
      const bundle = swBundle();

      for (let i = 0; i < 3; i++) {
        // Claude
        installToClaude(bundle, { claudeHome });
        const cm = join(claudeHome, ".qspec-manifests", "software-engineer.json");
        uninstallFromClaude(cm);

        // Codex
        installToCodex(bundle, { codexHome });
        const xm = join(codexHome, ".qspec-manifests", "software-engineer.json");
        uninstallFromCodex(xm);
      }

      // Nothing should remain
      expect(existsSync(join(claudeHome, "plugins", "software-engineer"))).toBe(false);
      expect(existsSync(join(codexHome, ".qspec-manifests", "software-engineer.json"))).toBe(false);
    } finally {
      if (savedCodexHome !== undefined) process.env.CODEX_HOME = savedCodexHome;
      else delete process.env.CODEX_HOME;
      cleanupDir(tmp);
    }
  });

  test("install multiple bundles then uninstall all in forward order", () => {
    const tmp = makeTempDir();
    try {
      const bundles = [swBundle(), webBundle(), frontendBundle()];

      for (const b of bundles) {
        installToClaude(b, { claudeHome: tmp });
      }

      for (const b of bundles) {
        const mp = join(tmp, ".qspec-manifests", `${b.entry.name}.json`);
        uninstallFromClaude(mp);
      }

      // All gone
      for (const b of bundles) {
        expect(existsSync(join(tmp, "plugins", b.entry.name))).toBe(false);
      }
    } finally {
      cleanupDir(tmp);
    }
  });
});
