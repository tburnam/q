/**
 * TOML serialization tests — flattenTomlEntries, writeCodexConfig,
 * and config.toml merge/remove agent sections.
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
import { join } from "node:path";
import { flattenTomlEntries, writeCodexConfig } from "../src/installers/codex";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-toml-test-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// flattenTomlEntries
// ---------------------------------------------------------------------------

describe("flattenTomlEntries", () => {
  test("flat string value", () => {
    const entries = flattenTomlEntries({ key: "value" });
    expect(entries).toEqual([["key", '"value"']]);
  });

  test("flat number value", () => {
    const entries = flattenTomlEntries({ count: 42 });
    expect(entries).toEqual([["count", "42"]]);
  });

  test("flat boolean value", () => {
    expect(flattenTomlEntries({ enabled: true })).toEqual([["enabled", "true"]]);
    expect(flattenTomlEntries({ enabled: false })).toEqual([["enabled", "false"]]);
  });

  test("nested object flattens to dotted keys", () => {
    const entries = flattenTomlEntries({
      features: { shell_tool: true, multi_agent: false },
    });
    expect(entries).toContainEqual(["features.shell_tool", "true"]);
    expect(entries).toContainEqual(["features.multi_agent", "false"]);
  });

  test("deeply nested objects", () => {
    const entries = flattenTomlEntries({
      a: { b: { c: { d: "deep" } } },
    });
    expect(entries).toEqual([['a.b.c.d', '"deep"']]);
  });

  test("array value", () => {
    const entries = flattenTomlEntries({ items: [1, 2, 3] });
    expect(entries).toEqual([["items", "[1, 2, 3]"]]);
  });

  test("array of strings", () => {
    const entries = flattenTomlEntries({ tools: ["read", "write"] });
    expect(entries).toEqual([["tools", '["read", "write"]']]);
  });

  test("null value is skipped", () => {
    const entries = flattenTomlEntries({ key: null });
    expect(entries).toEqual([]);
  });

  test("undefined value is skipped", () => {
    const entries = flattenTomlEntries({ key: undefined });
    expect(entries).toEqual([]);
  });

  test("empty object produces no entries", () => {
    expect(flattenTomlEntries({})).toEqual([]);
  });

  test("non-object input is skipped", () => {
    expect(flattenTomlEntries(null)).toEqual([]);
    expect(flattenTomlEntries(undefined)).toEqual([]);
  });

  test("inline object value", () => {
    const entries = flattenTomlEntries({
      skills: { bundled: { enabled: true } },
    });
    expect(entries).toContainEqual(["skills.bundled.enabled", "true"]);
  });

  test("key with special characters gets quoted", () => {
    const entries = flattenTomlEntries({ "key with spaces": "val" });
    expect(entries[0][0]).toBe('"key with spaces"');
  });

  test("key with only alphanumeric/underscore/dash is unquoted", () => {
    const entries = flattenTomlEntries({ "my-key_2": "val" });
    expect(entries[0][0]).toBe("my-key_2");
  });

  test("mixed types at same level", () => {
    const entries = flattenTomlEntries({
      name: "test",
      count: 5,
      enabled: true,
      tags: ["a", "b"],
    });
    expect(entries.length).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// writeCodexConfig
// ---------------------------------------------------------------------------

describe("writeCodexConfig", () => {
  test("writes TOML config file", () => {
    const tmp = makeTempDir();
    try {
      const path = join(tmp, "config.toml");
      writeCodexConfig(path, {
        instructions: "You are an agent.",
        model: "gpt-5.4",
        features: { shell_tool: true },
      });

      expect(existsSync(path)).toBe(true);
      const content = readFileSync(path, "utf8");
      expect(content).toContain('instructions = "You are an agent."');
      expect(content).toContain('model = "gpt-5.4"');
      expect(content).toContain("features.shell_tool = true");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("writes empty config", () => {
    const tmp = makeTempDir();
    try {
      const path = join(tmp, "config.toml");
      writeCodexConfig(path, {});
      expect(readFileSync(path, "utf8")).toBe("\n");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("handles multiline string values (escaped)", () => {
    const tmp = makeTempDir();
    try {
      const path = join(tmp, "config.toml");
      writeCodexConfig(path, {
        instructions: "Line 1\nLine 2\nLine 3",
      });
      const content = readFileSync(path, "utf8");
      expect(content).toContain("instructions = ");
      // The string should be JSON-escaped (newlines become \n)
      expect(content).toContain("\\n");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("handles array values in config", () => {
    const tmp = makeTempDir();
    try {
      const path = join(tmp, "config.toml");
      writeCodexConfig(path, {
        notify: ["python3", "script.py"],
      });
      const content = readFileSync(path, "utf8");
      expect(content).toContain('notify = ["python3", "script.py"]');
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Agent section markers in config.toml
// ---------------------------------------------------------------------------

describe("agent section markers", () => {
  test("install creates section markers", () => {
    const tmp = makeTempDir();
    try {
      const { resolveBundle } = require("../src/spec");
      const { installToCodex } = require("../src/installers/codex");
      const bundle = resolveBundle(
        join(process.cwd(), "examples/agents/software-engineer/agent.spec"),
      );
      installToCodex(bundle, { codexHome: tmp });

      const content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).toContain("# --- q-install: software-engineer (start) ---");
      expect(content).toContain("# --- q-install: software-engineer (end) ---");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("two agents installed have separate sections", () => {
    const tmp = makeTempDir();
    try {
      const { resolveBundle } = require("../src/spec");
      const { installToCodex } = require("../src/installers/codex");

      const sw = resolveBundle(
        join(process.cwd(), "examples/agents/software-engineer/agent.spec"),
      );
      const web = resolveBundle(
        join(process.cwd(), "examples/agents/web-engineer/agent.spec"),
      );

      installToCodex(sw, { codexHome: tmp });
      installToCodex(web, { codexHome: tmp });

      const content = readFileSync(join(tmp, "config.toml"), "utf8");
      expect(content).toContain("q-install: software-engineer (start)");
      expect(content).toContain("q-install: software-engineer (end)");
      expect(content).toContain("q-install: web-engineer (start)");
      expect(content).toContain("q-install: web-engineer (end)");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("reinstalling same agent replaces section (no duplicates)", () => {
    const tmp = makeTempDir();
    try {
      const { resolveBundle } = require("../src/spec");
      const { installToCodex } = require("../src/installers/codex");

      const bundle = resolveBundle(
        join(process.cwd(), "examples/agents/software-engineer/agent.spec"),
      );

      installToCodex(bundle, { codexHome: tmp });
      installToCodex(bundle, { codexHome: tmp });

      const content = readFileSync(join(tmp, "config.toml"), "utf8");
      const starts = content.split("q-install: software-engineer (start)").length - 1;
      expect(starts).toBe(1);
    } finally {
      cleanupDir(tmp);
    }
  });
});
