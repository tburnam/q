import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ensureRegistry,
  findInstalledBundle,
  getRegistryRoot,
  listInstalledBundles,
  readInstallManifest,
  readRegistry,
  removeBundle,
  removeInstallManifest,
  upsertBundle,
  writeInstallManifest,
} from "../src/registry";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-storage-test-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// getRegistryRoot
// ---------------------------------------------------------------------------

describe("getRegistryRoot", () => {
  test("project level returns .qspec/ under repo root", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".git"), { recursive: true });
      const originalQHome = process.env.Q_HOME;
      const originalAgentHome = process.env.AGENT_HOME;
      try {
        delete process.env.Q_HOME;
        delete process.env.AGENT_HOME;
        const root = getRegistryRoot(tmp, "project");
        expect(root).toBe(join(tmp, ".qspec"));
      } finally {
        if (originalQHome !== undefined) process.env.Q_HOME = originalQHome;
        else delete process.env.Q_HOME;
        if (originalAgentHome !== undefined) process.env.AGENT_HOME = originalAgentHome;
        else delete process.env.AGENT_HOME;
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("user level returns ~/.qspec/", () => {
    const root = getRegistryRoot("/dummy", "user");
    expect(root).toBe(join(homedir(), ".qspec"));
  });

  test("default level is project", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".git"), { recursive: true });
      const originalQHome = process.env.Q_HOME;
      const originalAgentHome = process.env.AGENT_HOME;
      try {
        delete process.env.Q_HOME;
        delete process.env.AGENT_HOME;
        const root = getRegistryRoot(tmp);
        expect(root).toBe(join(tmp, ".qspec"));
      } finally {
        if (originalQHome !== undefined) process.env.Q_HOME = originalQHome;
        else delete process.env.Q_HOME;
        if (originalAgentHome !== undefined) process.env.AGENT_HOME = originalAgentHome;
        else delete process.env.AGENT_HOME;
      }
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// ensureRegistry
// ---------------------------------------------------------------------------

describe("ensureRegistry", () => {
  test("creates root directory", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(existsSync(root)).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("creates packages/ directory", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(existsSync(join(root, "packages"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("creates manifests/ directory", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(existsSync(join(root, "manifests"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("creates registry.json", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(existsSync(join(root, "registry.json"))).toBe(true);
      const content = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
      expect(content.version).toBe(1);
      expect(content.entries).toEqual([]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("idempotent: calling twice does not reset entries", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      // Manually add an entry
      const registry = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
      registry.entries.push({ name: "test" });
      writeFileSync(join(root, "registry.json"), JSON.stringify(registry));

      // Call again
      ensureRegistry(root);
      const after = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
      expect(after.entries.length).toBe(1);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// upsertBundle
// ---------------------------------------------------------------------------

describe("upsertBundle", () => {
  test("adds a new entry to registry", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      const entry = upsertBundle(
        root,
        "test-agent",
        "A test agent",
        "./source",
        bundleDir,
        join(bundleDir, "agent.spec"),
        "project",
        "q",
      );

      expect(entry.name).toBe("test-agent");
      expect(entry.level).toBe("project");
      expect(entry.storageMode).toBe("q");
      expect(entry.description).toBe("A test agent");

      const registry = readRegistry(root);
      expect(registry.entries.length).toBe(1);
      expect(registry.entries[0].name).toBe("test-agent");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("upserts (replaces) existing entry with same name", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "test-agent", "v1", "./source", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "test-agent", "v2", "./source2", bundleDir, join(bundleDir, "agent.spec"));

      const registry = readRegistry(root);
      expect(registry.entries.length).toBe(1);
      expect(registry.entries[0].description).toBe("v2");
      expect(registry.entries[0].source).toBe("./source2");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("with level=user writes to user storage path", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      const entry = upsertBundle(
        root,
        "test-agent",
        "desc",
        "./source",
        bundleDir,
        join(bundleDir, "agent.spec"),
        "user",
        "q",
      );
      expect(entry.level).toBe("user");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("with storageMode=native records native mode", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      const entry = upsertBundle(
        root,
        "test-agent",
        "desc",
        "./source",
        bundleDir,
        join(bundleDir, "agent.spec"),
        "project",
        "native",
      );
      expect(entry.storageMode).toBe("native");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("copies bundle files to packages/ directory", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");
      writeFileSync(join(bundleDir, "prompt.md"), "Prompt content");

      upsertBundle(root, "test-agent", "desc", "./source", bundleDir, join(bundleDir, "agent.spec"));

      expect(existsSync(join(root, "packages", "test-agent", "agent.spec"))).toBe(true);
      expect(existsSync(join(root, "packages", "test-agent", "prompt.md"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("entries are sorted alphabetically", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "zeta", undefined, "./z", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "alpha", undefined, "./a", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "mid", undefined, "./m", bundleDir, join(bundleDir, "agent.spec"));

      const registry = readRegistry(root);
      expect(registry.entries.map(e => e.name)).toEqual(["alpha", "mid", "zeta"]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// removeBundle
// ---------------------------------------------------------------------------

describe("removeBundle", () => {
  test("removes existing bundle and returns true", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "test-agent", "desc", "./source", bundleDir, join(bundleDir, "agent.spec"));
      const removed = removeBundle(root, "test-agent");
      expect(removed).toBe(true);

      const registry = readRegistry(root);
      expect(registry.entries.length).toBe(0);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns false for non-existent bundle", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(removeBundle(root, "nonexistent")).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("removes the bundle directory from packages/", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "test-agent", "desc", "./source", bundleDir, join(bundleDir, "agent.spec"));
      expect(existsSync(join(root, "packages", "test-agent"))).toBe(true);

      removeBundle(root, "test-agent");
      expect(existsSync(join(root, "packages", "test-agent"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// findInstalledBundle
// ---------------------------------------------------------------------------

describe("findInstalledBundle", () => {
  test("finds existing entry", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "test-agent", "desc", "./source", bundleDir, join(bundleDir, "agent.spec"));
      const found = findInstalledBundle(root, "test-agent");
      expect(found).toBeDefined();
      expect(found!.name).toBe("test-agent");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns undefined for non-existent entry", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(findInstalledBundle(root, "nope")).toBeUndefined();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// listInstalledBundles
// ---------------------------------------------------------------------------

describe("listInstalledBundles", () => {
  test("returns all entries", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    const bundleDir = join(tmp, "source-bundle");
    try {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");

      upsertBundle(root, "agent-a", "desc a", "./a", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "agent-b", "desc b", "./b", bundleDir, join(bundleDir, "agent.spec"));

      const entries = listInstalledBundles(root);
      expect(entries.length).toBe(2);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns empty array when no entries", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(listInstalledBundles(root)).toEqual([]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Install manifest CRUD
// ---------------------------------------------------------------------------

describe("install manifest persistence", () => {
  test("writeInstallManifest creates a JSON file", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      const manifest = { harness: "claude", name: "test", files: [] };
      writeInstallManifest(root, "test", manifest);
      expect(existsSync(join(root, "manifests", "test.json"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("readInstallManifest returns written data", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      const manifest = { harness: "claude", name: "test", files: ["a", "b"] };
      writeInstallManifest(root, "test", manifest);
      const read = readInstallManifest(root, "test") as any;
      expect(read.harness).toBe("claude");
      expect(read.name).toBe("test");
      expect(read.files).toEqual(["a", "b"]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("readInstallManifest returns undefined for missing manifest", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(readInstallManifest(root, "nonexistent")).toBeUndefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("removeInstallManifest deletes the file and returns true", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      writeInstallManifest(root, "test", { name: "test" });
      expect(removeInstallManifest(root, "test")).toBe(true);
      expect(existsSync(join(root, "manifests", "test.json"))).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("removeInstallManifest returns false for missing manifest", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      ensureRegistry(root);
      expect(removeInstallManifest(root, "nonexistent")).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("manifest round-trip: write then read returns same data", () => {
    const tmp = makeTempDir();
    const root = join(tmp, ".qspec");
    try {
      const manifest = {
        harness: "codex",
        name: "round-trip-test",
        source: "/some/path",
        files: ["/a", "/b/c"],
        directories: ["/d"],
        configPatches: [{ file: "/e", keys: ["x"] }],
      };
      writeInstallManifest(root, "round-trip-test", manifest);
      const read = readInstallManifest(root, "round-trip-test");
      expect(read).toEqual(manifest);
    } finally {
      cleanupDir(tmp);
    }
  });
});
