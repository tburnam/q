/**
 * Edge case tests — paths with spaces, special characters, empty directories,
 * concurrent-ish access, large configs, and boundary conditions.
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
import { resolveBundle } from "../src/spec";
import { slugify, deepMerge, isObject, toArray, resolveMaybeRelative } from "../src/utils";
import { flattenTomlEntries, writeCodexConfig } from "../src/installers/codex";
import { installToCodex } from "../src/installers/codex";
import { installToClaude } from "../src/installers/claude";
import {
  ensureRegistry,
  readRegistry,
  upsertBundle,
  removeBundle,
  listInstalledBundles,
  scanForSpecFiles,
} from "../src/registry";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-edge-"));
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
// Paths with spaces
// ---------------------------------------------------------------------------

describe("paths with spaces", () => {
  test("agent.spec in directory with spaces resolves", () => {
    const base = makeTempDir();
    const dir = join(base, "my agent dir");
    mkdirSync(dir, { recursive: true });
    try {
      writeSpec(dir, {
        version: 1,
        name: "space-path",
        system_prompt: "Agent in spaced path.",
      });
      const bundle = resolveBundle(join(dir, "agent.spec"));
      expect(bundle.entry.name).toBe("space-path");
    } finally {
      cleanupDir(base);
    }
  });

  test("skills in directory with spaces resolve", () => {
    const base = makeTempDir();
    const dir = join(base, "my agent");
    mkdirSync(dir, { recursive: true });
    const skillDir = join(dir, "skills", "my skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: my-skill\n---\nBody.");
    try {
      writeSpec(dir, {
        version: 1,
        name: "spaced-skills",
        system_prompt: "Agent with spaced skills.",
        skills: [{ source: "skills/my skill" }],
      });
      const bundle = resolveBundle(join(dir, "agent.spec"));
      expect(bundle.skills.length).toBe(1);
    } finally {
      cleanupDir(base);
    }
  });

  test("system_prompt_file with spaces resolves", () => {
    const base = makeTempDir();
    const dir = join(base, "agent dir");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "my prompt.md"), "This is the prompt.");
    try {
      writeSpec(dir, {
        version: 1,
        name: "spaced-prompt",
        system_prompt_file: "my prompt.md",
      });
      const bundle = resolveBundle(join(dir, "agent.spec"));
      expect(bundle.entry.prompt).toContain("This is the prompt.");
    } finally {
      cleanupDir(base);
    }
  });
});

// ---------------------------------------------------------------------------
// slugify edge cases
// ---------------------------------------------------------------------------

describe("slugify edge cases", () => {
  test("already slugified string unchanged", () => {
    expect(slugify("my-agent")).toBe("my-agent");
  });

  test("spaces become hyphens", () => {
    expect(slugify("my agent name")).toBe("my-agent-name");
  });

  test("uppercase becomes lowercase", () => {
    expect(slugify("MyAgent")).toBe("myagent");
  });

  test("special chars replaced with hyphens", () => {
    // Non-alphanumeric sequences become a single hyphen
    expect(slugify("my@agent!v2")).toBe("my-agent-v2");
  });

  test("consecutive hyphens preserved (only non-alnum sequences are collapsed)", () => {
    // Hyphens are in the allowed set [a-z0-9._-], so they pass through as-is
    expect(slugify("my---agent")).toBe("my---agent");
  });

  test("leading/trailing hyphens removed", () => {
    expect(slugify("-my-agent-")).toBe("my-agent");
  });

  test("empty string returns 'agent' fallback", () => {
    // slugify defaults to "agent" when result would be empty
    expect(slugify("")).toBe("agent");
  });

  test("only special chars returns 'agent' fallback", () => {
    expect(slugify("@#$%")).toBe("agent");
  });

  test("dots preserved in slugify", () => {
    expect(slugify("agent-v2.0")).toBe("agent-v2.0");
  });

  test("underscores preserved", () => {
    expect(slugify("my_agent_v2")).toBe("my_agent_v2");
  });
});

// ---------------------------------------------------------------------------
// deepMerge edge cases
// ---------------------------------------------------------------------------

describe("deepMerge edge cases", () => {
  test("empty objects merge to empty", () => {
    expect(deepMerge({}, {})).toEqual({});
  });

  test("non-overlapping keys are combined", () => {
    expect(deepMerge({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
  });

  test("override wins for same key", () => {
    expect(deepMerge({ a: 1 }, { a: 2 })).toEqual({ a: 2 });
  });

  test("nested objects are recursively merged", () => {
    expect(
      deepMerge({ a: { b: 1, c: 2 } }, { a: { c: 3, d: 4 } }),
    ).toEqual({ a: { b: 1, c: 3, d: 4 } });
  });

  test("arrays are replaced, not merged", () => {
    expect(deepMerge({ a: [1, 2] }, { a: [3, 4] })).toEqual({ a: [3, 4] });
  });

  test("null override replaces value", () => {
    expect(deepMerge({ a: 1 }, { a: null })).toEqual({ a: null });
  });

  test("deeply nested merge", () => {
    expect(
      deepMerge(
        { a: { b: { c: { d: 1 } } } },
        { a: { b: { c: { e: 2 } } } },
      ),
    ).toEqual({ a: { b: { c: { d: 1, e: 2 } } } });
  });
});

// ---------------------------------------------------------------------------
// isObject edge cases
// ---------------------------------------------------------------------------

describe("isObject edge cases", () => {
  test("plain object is true", () => {
    expect(isObject({})).toBe(true);
  });

  test("array is false", () => {
    expect(isObject([])).toBe(false);
  });

  test("null is false", () => {
    expect(isObject(null)).toBe(false);
  });

  test("undefined is false", () => {
    expect(isObject(undefined)).toBe(false);
  });

  test("string is false", () => {
    expect(isObject("string")).toBe(false);
  });

  test("number is false", () => {
    expect(isObject(42)).toBe(false);
  });

  test("Date object is true (it's an object)", () => {
    // Date is technically an object — verify behavior
    expect(isObject(new Date())).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// toArray edge cases
// ---------------------------------------------------------------------------

describe("toArray edge cases", () => {
  test("undefined returns empty array", () => {
    expect(toArray(undefined)).toEqual([]);
  });

  test("null returns empty array", () => {
    expect(toArray(null)).toEqual([]);
  });

  test("string returns comma-split array", () => {
    expect(toArray("hello")).toEqual(["hello"]);
  });

  test("comma-separated string splits into array", () => {
    expect(toArray("a, b, c")).toEqual(["a", "b", "c"]);
  });

  test("array of strings flattened to string[]", () => {
    expect(toArray(["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  test("array of non-strings returns empty (filtered out)", () => {
    // toArray recursively calls itself — numbers become [] since they're not strings
    expect(toArray([1, 2, 3])).toEqual([]);
  });

  test("empty array returns empty array", () => {
    expect(toArray([])).toEqual([]);
  });

  test("number returns empty array", () => {
    // Non-string, non-array, non-null returns []
    expect(toArray(42)).toEqual([]);
  });

  test("object returns empty array", () => {
    expect(toArray({ key: "val" })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// TOML serialization edge cases
// ---------------------------------------------------------------------------

describe("TOML serialization edge cases", () => {
  test("inline object value serializes as { key = value }", () => {
    const entries = flattenTomlEntries({ config: { a: 1, b: "x" } });
    expect(entries).toContainEqual(["config.a", "1"]);
    expect(entries).toContainEqual(["config.b", '"x"']);
  });

  test("empty nested object produces no entries", () => {
    const entries = flattenTomlEntries({ features: {} });
    expect(entries).toEqual([]);
  });

  test("string with newlines is JSON-escaped", () => {
    const entries = flattenTomlEntries({ text: "line1\nline2" });
    expect(entries[0][1]).toContain("\\n");
  });

  test("string with quotes is JSON-escaped", () => {
    const entries = flattenTomlEntries({ text: 'say "hello"' });
    expect(entries[0][1]).toContain('\\"');
  });

  test("large number of keys all serialize", () => {
    const config: Record<string, unknown> = {};
    for (let i = 0; i < 100; i++) {
      config[`key${i}`] = `value${i}`;
    }
    const entries = flattenTomlEntries(config);
    expect(entries.length).toBe(100);
  });

  test("deeply nested 5 levels serializes as dotted key", () => {
    const entries = flattenTomlEntries({
      a: { b: { c: { d: { e: "deep" } } } },
    });
    expect(entries).toEqual([['a.b.c.d.e', '"deep"']]);
  });

  test("mixed array values", () => {
    const entries = flattenTomlEntries({ items: ["a", 1, true] });
    expect(entries).toEqual([["items", '["a", 1, true]']]);
  });
});

// ---------------------------------------------------------------------------
// Registry edge cases
// ---------------------------------------------------------------------------

describe("registry edge cases", () => {
  test("ensureRegistry creates all subdirectories", () => {
    const tmp = makeTempDir();
    const root = join(tmp, "registry");
    try {
      ensureRegistry(root);
      expect(existsSync(join(root, "packages"))).toBe(true);
      expect(existsSync(join(root, "manifests"))).toBe(true);
      expect(existsSync(join(root, "registry.json"))).toBe(true);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("ensureRegistry is idempotent", () => {
    const tmp = makeTempDir();
    const root = join(tmp, "registry");
    try {
      ensureRegistry(root);
      ensureRegistry(root);
      const reg = readRegistry(root);
      expect(reg.version).toBe(1);
      expect(reg.entries).toEqual([]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("upsert then remove round trip", () => {
    const tmp = makeTempDir();
    const root = join(tmp, "registry");
    const bundleDir = join(tmp, "bundle");
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");
    try {
      ensureRegistry(root);
      upsertBundle(root, "test-agent", "A test", "local", bundleDir, join(bundleDir, "agent.spec"));

      let bundles = listInstalledBundles(root);
      expect(bundles.length).toBe(1);
      expect(bundles[0].name).toBe("test-agent");

      removeBundle(root, "test-agent");
      bundles = listInstalledBundles(root);
      expect(bundles.length).toBe(0);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("upsert same name replaces entry", () => {
    const tmp = makeTempDir();
    const root = join(tmp, "registry");
    const bundleDir = join(tmp, "bundle");
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");
    try {
      ensureRegistry(root);
      upsertBundle(root, "agent", "v1", "local", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "agent", "v2", "local", bundleDir, join(bundleDir, "agent.spec"));

      const bundles = listInstalledBundles(root);
      expect(bundles.length).toBe(1);
      expect(bundles[0].description).toBe("v2");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("remove nonexistent bundle returns false", () => {
    const tmp = makeTempDir();
    const root = join(tmp, "registry");
    try {
      ensureRegistry(root);
      expect(removeBundle(root, "nonexistent")).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("entries are sorted by name", () => {
    const tmp = makeTempDir();
    const root = join(tmp, "registry");
    const bundleDir = join(tmp, "bundle");
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(join(bundleDir, "agent.spec"), "version: 1\nname: test");
    try {
      ensureRegistry(root);
      upsertBundle(root, "zebra", "Z", "local", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "alpha", "A", "local", bundleDir, join(bundleDir, "agent.spec"));
      upsertBundle(root, "middle", "M", "local", bundleDir, join(bundleDir, "agent.spec"));

      const bundles = listInstalledBundles(root);
      expect(bundles.map((b) => b.name)).toEqual(["alpha", "middle", "zebra"]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// scanForSpecFiles
// ---------------------------------------------------------------------------

describe("scanForSpecFiles", () => {
  test("finds agent.spec files recursively", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, "a"), { recursive: true });
      mkdirSync(join(tmp, "b", "c"), { recursive: true });
      writeFileSync(join(tmp, "a", "agent.spec"), "version: 1\nname: a");
      writeFileSync(join(tmp, "b", "c", "agent.spec"), "version: 1\nname: bc");

      const files = scanForSpecFiles(tmp);
      expect(files.length).toBe(2);
      expect(files).toContain(join(tmp, "a", "agent.spec"));
      expect(files).toContain(join(tmp, "b", "c", "agent.spec"));
    } finally {
      cleanupDir(tmp);
    }
  });

  test("skips .git, node_modules, .qspec, .agents", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, ".git", "hooks"), { recursive: true });
      mkdirSync(join(tmp, "node_modules", "pkg"), { recursive: true });
      mkdirSync(join(tmp, ".qspec", "packages"), { recursive: true });
      mkdirSync(join(tmp, ".agents"), { recursive: true });
      writeFileSync(join(tmp, ".git", "agent.spec"), "version: 1");
      writeFileSync(join(tmp, "node_modules", "pkg", "agent.spec"), "version: 1");
      writeFileSync(join(tmp, ".qspec", "agent.spec"), "version: 1");
      writeFileSync(join(tmp, ".agents", "agent.spec"), "version: 1");

      const files = scanForSpecFiles(tmp);
      expect(files.length).toBe(0);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("returns empty for nonexistent path", () => {
    expect(scanForSpecFiles("/nonexistent/path/xyz")).toEqual([]);
  });

  test("returns sorted results", () => {
    const tmp = makeTempDir();
    try {
      mkdirSync(join(tmp, "z"), { recursive: true });
      mkdirSync(join(tmp, "a"), { recursive: true });
      writeFileSync(join(tmp, "z", "agent.spec"), "version: 1");
      writeFileSync(join(tmp, "a", "agent.spec"), "version: 1");

      const files = scanForSpecFiles(tmp);
      expect(files[0]).toContain("/a/agent.spec");
      expect(files[1]).toContain("/z/agent.spec");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Large/stress configs
// ---------------------------------------------------------------------------

describe("large configs", () => {
  test("agent with many skills resolves", () => {
    const tmp = makeTempDir();
    try {
      const skills: Record<string, unknown>[] = [];
      for (let i = 0; i < 20; i++) {
        const skillDir = join(tmp, "skills", `skill-${i}`);
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(
          join(skillDir, "SKILL.md"),
          `---\nname: skill-${i}\n---\nSkill ${i} body.`,
        );
        skills.push({ source: `skills/skill-${i}` });
      }
      writeSpec(tmp, {
        version: 1,
        name: "many-skills",
        system_prompt: "Agent with many skills.",
        skills,
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.skills.length).toBe(20);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("agent with many subagents resolves", () => {
    const tmp = makeTempDir();
    try {
      const subagents: Record<string, unknown>[] = [];
      for (let i = 0; i < 10; i++) {
        subagents.push({
          name: `worker-${i}`,
          system_prompt: `Worker ${i} prompt.`,
        });
      }
      writeSpec(tmp, {
        version: 1,
        name: "many-subagents",
        system_prompt: "Entry agent.",
        subagents,
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.subagents.length).toBe(10);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("very long system prompt resolves", () => {
    const tmp = makeTempDir();
    try {
      const longPrompt = "A".repeat(100000);
      writeSpec(tmp, {
        version: 1,
        name: "long-prompt",
        system_prompt: longPrompt,
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.entry.prompt.length).toBeGreaterThan(99000);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// resolveMaybeRelative edge cases
// ---------------------------------------------------------------------------

describe("resolveMaybeRelative edge cases", () => {
  test("absolute path is returned as-is", () => {
    expect(resolveMaybeRelative("/base", "/absolute/path")).toBe("/absolute/path");
  });

  test("relative path is resolved against base", () => {
    const result = resolveMaybeRelative("/base/dir", "sub/file.txt");
    expect(result).toBe(resolve("/base/dir", "sub/file.txt"));
  });

  test("dot path resolves to base", () => {
    const result = resolveMaybeRelative("/base/dir", ".");
    expect(result).toBe(resolve("/base/dir", "."));
  });

  test("parent reference resolves correctly", () => {
    const result = resolveMaybeRelative("/base/dir/sub", "../sibling");
    expect(result).toBe(resolve("/base/dir/sub", "../sibling"));
  });
});

// ---------------------------------------------------------------------------
// writeCodexConfig with existing file
// ---------------------------------------------------------------------------

describe("writeCodexConfig file operations", () => {
  test("writes to new file in existing directory", () => {
    const tmp = makeTempDir();
    try {
      const path = join(tmp, "config.toml");
      writeCodexConfig(path, { key: "value" });
      expect(existsSync(path)).toBe(true);
      const content = readFileSync(path, "utf8");
      expect(content).toContain('key = "value"');
    } finally {
      cleanupDir(tmp);
    }
  });

  test("overwrites existing file", () => {
    const tmp = makeTempDir();
    try {
      const path = join(tmp, "config.toml");
      writeCodexConfig(path, { old: "data" });
      writeCodexConfig(path, { new: "data" });
      const content = readFileSync(path, "utf8");
      expect(content).not.toContain("old");
      expect(content).toContain('new = "data"');
    } finally {
      cleanupDir(tmp);
    }
  });
});
