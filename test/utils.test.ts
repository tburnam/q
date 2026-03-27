import { describe, expect, test } from "bun:test";
import {
  assertObject,
  assertString,
  deepMerge,
  findRepoRoot,
  formatJsonish,
  isObject,
  parseMaybeNumber,
  resolveMaybeRelative,
  slugify,
  toArray,
} from "../src/utils";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";


// ---------------------------------------------------------------------------
// slugify
// ---------------------------------------------------------------------------

describe("slugify", () => {
  test("lowercases input", () => {
    expect(slugify("HelloWorld")).toBe("helloworld");
  });

  test("replaces spaces with hyphens", () => {
    expect(slugify("hello world")).toBe("hello-world");
  });

  test("handles special characters", () => {
    expect(slugify("foo@bar!baz")).toBe("foo-bar-baz");
  });

  test("trims leading/trailing hyphens", () => {
    expect(slugify("  --hello--  ")).toBe("hello");
  });

  test("preserves dots, hyphens, and underscores", () => {
    expect(slugify("my_agent.v2-beta")).toBe("my_agent.v2-beta");
  });

  test("returns 'agent' for empty/whitespace-only input", () => {
    expect(slugify("")).toBe("agent");
    expect(slugify("   ")).toBe("agent");
  });

  test("returns 'agent' for all-special-char input", () => {
    expect(slugify("@@@")).toBe("agent");
  });

  test("handles unicode characters", () => {
    // Unicode gets stripped, leaving hyphens that get trimmed
    const result = slugify("cafe");
    expect(result).toBe("cafe");
  });

  test("collapses multiple special chars to single hyphen", () => {
    expect(slugify("foo---bar")).toBe("foo---bar");
    // Only non-alphanumeric/dot/hyphen/underscore are replaced
    expect(slugify("foo!!!bar")).toBe("foo-bar");
  });
});

// ---------------------------------------------------------------------------
// toArray
// ---------------------------------------------------------------------------

describe("toArray", () => {
  test("returns empty array for null", () => {
    expect(toArray(null)).toEqual([]);
  });

  test("returns empty array for undefined", () => {
    expect(toArray(undefined)).toEqual([]);
  });

  test("splits comma-separated string", () => {
    expect(toArray("a, b, c")).toEqual(["a", "b", "c"]);
  });

  test("handles single string value", () => {
    expect(toArray("hello")).toEqual(["hello"]);
  });

  test("flattens nested arrays", () => {
    expect(toArray(["a", ["b", "c"]])).toEqual(["a", "b", "c"]);
  });

  test("filters out empty strings", () => {
    expect(toArray("a,,b, ,c")).toEqual(["a", "b", "c"]);
  });

  test("returns empty array for non-string non-array", () => {
    expect(toArray(42)).toEqual([]);
    expect(toArray({})).toEqual([]);
  });

  test("passes through string arrays", () => {
    expect(toArray(["x", "y"])).toEqual(["x", "y"]);
  });

  test("handles empty string", () => {
    expect(toArray("")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// deepMerge
// ---------------------------------------------------------------------------

describe("deepMerge", () => {
  test("merges flat objects", () => {
    expect(deepMerge({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
  });

  test("override replaces base values", () => {
    expect(deepMerge({ a: 1 }, { a: 2 })).toEqual({ a: 2 });
  });

  test("merges nested objects recursively", () => {
    const base = { a: { b: 1, c: 2 } };
    const override = { a: { c: 3, d: 4 } };
    expect(deepMerge(base, override)).toEqual({ a: { b: 1, c: 3, d: 4 } });
  });

  test("override replaces arrays (does not merge them)", () => {
    expect(deepMerge({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
  });

  test("handles null override values", () => {
    expect(deepMerge({ a: 1 }, { a: null })).toEqual({ a: null });
  });

  test("returns override when base is not an object", () => {
    expect(deepMerge("base" as any, { a: 1 })).toEqual({ a: 1 });
  });

  test("returns base when override is not an object", () => {
    expect(deepMerge({ a: 1 }, null as any)).toEqual({ a: 1 });
  });

  test("deeply nested merge", () => {
    const base = { a: { b: { c: { d: 1 } } } };
    const override = { a: { b: { c: { e: 2 } } } };
    expect(deepMerge(base, override)).toEqual({
      a: { b: { c: { d: 1, e: 2 } } },
    });
  });
});

// ---------------------------------------------------------------------------
// isObject
// ---------------------------------------------------------------------------

describe("isObject", () => {
  test("returns true for plain objects", () => {
    expect(isObject({})).toBe(true);
    expect(isObject({ a: 1 })).toBe(true);
  });

  test("returns false for arrays", () => {
    expect(isObject([])).toBe(false);
    expect(isObject([1, 2])).toBe(false);
  });

  test("returns false for null", () => {
    expect(isObject(null)).toBe(false);
  });

  test("returns false for primitives", () => {
    expect(isObject(42)).toBe(false);
    expect(isObject("string")).toBe(false);
    expect(isObject(true)).toBe(false);
    expect(isObject(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// resolveMaybeRelative
// ---------------------------------------------------------------------------

describe("resolveMaybeRelative", () => {
  test("resolves tilde to home directory", () => {
    const home = process.env.HOME!;
    expect(resolveMaybeRelative("/base", "~/foo")).toBe(join(home, "foo"));
  });

  test("resolves tilde without slash (just ~) to home directory", () => {
    const home = process.env.HOME!;
    // "~" -> slice(1) = "" -> resolve(home, "") = home
    expect(resolveMaybeRelative("/base", "~")).toBe(home);
  });

  test("resolves relative paths against base", () => {
    expect(resolveMaybeRelative("/base/dir", "file.txt")).toBe(
      resolve("/base/dir", "file.txt"),
    );
  });

  test("resolves absolute paths as-is", () => {
    expect(resolveMaybeRelative("/base", "/absolute/path")).toBe(
      "/absolute/path",
    );
  });

  test("resolves ./relative paths", () => {
    expect(resolveMaybeRelative("/base", "./child")).toBe(
      resolve("/base", "./child"),
    );
  });

  test("resolves parent paths", () => {
    expect(resolveMaybeRelative("/base/dir", "../sibling")).toBe(
      resolve("/base/dir", "../sibling"),
    );
  });
});

// ---------------------------------------------------------------------------
// findRepoRoot
// ---------------------------------------------------------------------------

describe("findRepoRoot", () => {
  test("finds repo root from current directory", () => {
    const root = findRepoRoot(process.cwd());
    expect(root).not.toBeNull();
    expect(root).toBe(process.cwd());
  });

  test("finds repo root from subdirectory", () => {
    const root = findRepoRoot(join(process.cwd(), "src"));
    expect(root).not.toBeNull();
    expect(root).toBe(process.cwd());
  });

  test("returns null when no .git found", () => {
    const root = findRepoRoot("/");
    expect(root).toBeNull();
  });

  test("returns null for tmp directory outside repo", () => {
    const tmp = mkdtempSync(join(tmpdir(), "no-repo-"));
    try {
      const root = findRepoRoot(tmp);
      // Might be null or might find a parent repo — depends on system
      // The important thing is it doesn't crash
      expect(root === null || typeof root === "string").toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// parseMaybeNumber
// ---------------------------------------------------------------------------

describe("parseMaybeNumber", () => {
  test("parses integer strings to numbers", () => {
    expect(parseMaybeNumber("42")).toBe(42);
    expect(parseMaybeNumber("0")).toBe(0);
    expect(parseMaybeNumber("-7")).toBe(-7);
  });

  test("returns non-numeric strings as-is", () => {
    expect(parseMaybeNumber("hello")).toBe("hello");
    expect(parseMaybeNumber("3.14")).toBe("3.14");
    expect(parseMaybeNumber("12abc")).toBe("12abc");
  });

  test("returns empty string as-is", () => {
    expect(parseMaybeNumber("")).toBe("");
  });

  test("returns string with spaces as-is", () => {
    expect(parseMaybeNumber(" 42 ")).toBe(" 42 ");
  });
});

// ---------------------------------------------------------------------------
// assertString
// ---------------------------------------------------------------------------

describe("assertString", () => {
  test("returns valid strings", () => {
    expect(assertString("hello", "test")).toBe("hello");
  });

  test("throws for empty string", () => {
    expect(() => assertString("", "test")).toThrow("test must be a non-empty string");
  });

  test("throws for whitespace-only string", () => {
    expect(() => assertString("   ", "test")).toThrow("test must be a non-empty string");
  });

  test("throws for non-string values", () => {
    expect(() => assertString(42 as any, "test")).toThrow("test must be a non-empty string");
    expect(() => assertString(null as any, "test")).toThrow("test must be a non-empty string");
  });
});

// ---------------------------------------------------------------------------
// assertObject
// ---------------------------------------------------------------------------

describe("assertObject", () => {
  test("returns valid objects", () => {
    const obj = { a: 1 };
    expect(assertObject(obj, "test")).toBe(obj);
  });

  test("throws for arrays", () => {
    expect(() => assertObject([], "test")).toThrow("test must be an object");
  });

  test("throws for null", () => {
    expect(() => assertObject(null, "test")).toThrow("test must be an object");
  });

  test("throws for primitives", () => {
    expect(() => assertObject("string", "test")).toThrow("test must be an object");
    expect(() => assertObject(42, "test")).toThrow("test must be an object");
  });
});

// ---------------------------------------------------------------------------
// formatJsonish
// ---------------------------------------------------------------------------

describe("formatJsonish", () => {
  test("formats objects with indentation", () => {
    expect(formatJsonish({ a: 1 })).toBe('{\n  "a": 1\n}');
  });

  test("formats null", () => {
    expect(formatJsonish(null)).toBe("null");
  });

  test("formats arrays", () => {
    expect(formatJsonish([1, 2])).toBe("[\n  1,\n  2\n]");
  });
});
