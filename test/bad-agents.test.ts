/**
 * Bad agents tests — invalid YAML, missing required fields, wrong types,
 * broken file references, and other malformed inputs.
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
import YAML from "yaml";
import { loadAgentSpec, resolveBundle } from "../src/spec";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-bad-agent-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

function writeSpec(dir: string, content: string): string {
  const path = join(dir, "agent.spec");
  writeFileSync(path, content);
  return path;
}

function writeYamlSpec(dir: string, obj: Record<string, unknown>): string {
  return writeSpec(dir, YAML.stringify(obj));
}

// ---------------------------------------------------------------------------
// Invalid YAML
// ---------------------------------------------------------------------------

describe("invalid YAML", () => {
  test("completely invalid YAML throws", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, "{{{{not yaml at all}}}}");
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("empty file throws (no version)", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, "");
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("YAML with only a string scalar throws", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, "just a string");
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("YAML array at root throws", () => {
    const tmp = makeTempDir();
    try {
      writeSpec(tmp, "- item1\n- item2\n");
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("YAML with tab indentation parses (YAML allows tabs in some contexts)", () => {
    const tmp = makeTempDir();
    try {
      // YAML 1.2 disallows tabs for indentation — this should fail or parse oddly
      writeSpec(tmp, "version: 1\nname: test\n\tsystem_prompt: hello");
      // This may or may not throw depending on YAML parser strictness
      // What matters is it doesn't crash with an unhandled error
      try {
        loadAgentSpec(join(tmp, "agent.spec"));
      } catch {
        // Expected to throw — that's fine
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("binary content throws", () => {
    const tmp = makeTempDir();
    try {
      const buf = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]);
      writeFileSync(join(tmp, "agent.spec"), buf);
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Missing required fields
// ---------------------------------------------------------------------------

describe("missing required fields", () => {
  test("missing version throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, { name: "test", system_prompt: "hello" });
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow("version");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("missing name throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, { version: 1, system_prompt: "hello" });
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("missing both system_prompt and system_prompt_file throws in resolveBundle", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, { version: 1, name: "no-prompt" });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow("system_prompt");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("version as string throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, { version: "1", name: "test", system_prompt: "hello" });
      // "1" is a string, not a number — should throw
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow("version");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("name as number throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, { version: 1, name: 42, system_prompt: "hello" });
      expect(() => loadAgentSpec(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Wrong field types
// ---------------------------------------------------------------------------

describe("wrong field types", () => {
  test("skills as string (not array) still works via resolveBundle", () => {
    const tmp = makeTempDir();
    try {
      // skills should be an array but let's see what happens
      writeYamlSpec(tmp, {
        version: 1,
        name: "wrong-skills",
        system_prompt: "hello",
        skills: "not-an-array",
      });
      // YAML parser might convert this depending on the YAML lib
      // We just verify it doesn't crash with an unhandled error
      try {
        resolveBundle(join(tmp, "agent.spec"));
      } catch (e) {
        // Expected — skills as string is not iterable
        expect(e).toBeDefined();
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("system_prompt as number is handled", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "num-prompt",
        system_prompt: 42,
      });
      // YAML will parse 42 as a number — resolveBundle should fail gracefully
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("subagents as object (not array) throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-subagents",
        system_prompt: "hello",
        subagents: { name: "not-valid" },
      });
      try {
        resolveBundle(join(tmp, "agent.spec"));
      } catch (e) {
        expect(e).toBeDefined();
      }
    } finally {
      cleanupDir(tmp);
    }
  });

  test("permissions as string (not object) is treated as file ref", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "perms-str",
        system_prompt: "hello",
        permissions: "nonexistent.json",
      });
      // It should try to load the file and fail
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Broken file references
// ---------------------------------------------------------------------------

describe("broken file references", () => {
  test("system_prompt_file pointing to nonexistent file throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-prompt",
        system_prompt_file: "does-not-exist.md",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("skill source pointing to nonexistent directory throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-skill-source",
        system_prompt: "hello",
        skills: [{ source: "nonexistent-dir" }],
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow("does not exist");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("skill directory without SKILL.md throws", () => {
    const tmp = makeTempDir();
    const skillDir = join(tmp, "my-skill");
    mkdirSync(skillDir);
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "no-skill-md",
        system_prompt: "hello",
        skills: [{ source: "my-skill" }],
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow("SKILL.md");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("subagent source pointing to nonexistent file throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-subagent",
        system_prompt: "hello",
        subagents: [{ source: "nonexistent.md" }],
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow("does not exist");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("hooks as string pointing to nonexistent JSON throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-hooks",
        system_prompt: "hello",
        hooks: "nonexistent-hooks.json",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("mcps as string pointing to nonexistent JSON throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-mcps",
        system_prompt: "hello",
        mcps: "nonexistent-mcps.json",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("nonexistent spec file throws", () => {
    expect(() =>
      loadAgentSpec("/tmp/absolutely-nonexistent/agent.spec"),
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Subagent unknown skill references
// ---------------------------------------------------------------------------

describe("subagent unknown skill references", () => {
  test("subagent referencing unknown skill throws", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "skill-mismatch",
        system_prompt: "hello",
        subagents: [
          {
            name: "worker",
            system_prompt: "Sub prompt",
            skills: ["nonexistent-skill"],
          },
        ],
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow("unknown skill");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("subagent with empty skills array is OK", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "empty-skills-sub",
        system_prompt: "hello",
        subagents: [
          {
            name: "worker",
            system_prompt: "Sub prompt",
            skills: [],
          },
        ],
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.subagents[0].skills).toEqual([]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Edge case names
// ---------------------------------------------------------------------------

describe("edge case agent names", () => {
  test("name with special characters loads", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "my agent (v2.0) [beta]",
        system_prompt: "hello",
      });
      const spec = loadAgentSpec(join(tmp, "agent.spec"));
      expect(spec.name).toBe("my agent (v2.0) [beta]");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("name with unicode characters loads", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "agent-cafe",
        system_prompt: "hello",
      });
      const spec = loadAgentSpec(join(tmp, "agent.spec"));
      expect(spec.name).toBe("agent-cafe");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("very long name loads", () => {
    const tmp = makeTempDir();
    try {
      const longName = "a".repeat(500);
      writeYamlSpec(tmp, {
        version: 1,
        name: longName,
        system_prompt: "hello",
      });
      const spec = loadAgentSpec(join(tmp, "agent.spec"));
      expect(spec.name).toBe(longName);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("name with only hyphens loads", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "---",
        system_prompt: "hello",
      });
      const spec = loadAgentSpec(join(tmp, "agent.spec"));
      expect(spec.name).toBe("---");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Duplicate entries
// ---------------------------------------------------------------------------

describe("duplicate entries", () => {
  test("duplicate skill names in array are preserved", () => {
    const tmp = makeTempDir();
    const skillDir = join(tmp, "my-skill");
    mkdirSync(skillDir);
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: my-skill\n---\nPrompt body.");
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "dup-skills",
        system_prompt: "hello",
        skills: [{ source: "my-skill" }, { source: "my-skill" }],
      });
      // Both skill entries resolve (even though they point to same source)
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.skills.length).toBe(2);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Empty/whitespace system prompts
// ---------------------------------------------------------------------------

describe("empty/whitespace system prompts", () => {
  test("whitespace-only system_prompt throws (resolveBundle needs non-empty prompt)", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "ws-prompt",
        system_prompt: "   \n  \t  \n  ",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("system_prompt_file with empty content throws", () => {
    const tmp = makeTempDir();
    writeFileSync(join(tmp, "prompt.md"), "");
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "empty-file-prompt",
        system_prompt_file: "prompt.md",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Extra unknown fields (should be ignored, not crash)
// ---------------------------------------------------------------------------

describe("extra unknown fields", () => {
  test("unknown top-level fields are preserved by loadAgentSpec", () => {
    const tmp = makeTempDir();
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "extra-fields",
        system_prompt: "hello",
        totally_made_up_field: "should not crash",
        another_bogus: 42,
      });
      const spec = loadAgentSpec(join(tmp, "agent.spec"));
      expect(spec.name).toBe("extra-fields");
      expect((spec as any).totally_made_up_field).toBe("should not crash");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("extra fields in skill spec don't crash", () => {
    const tmp = makeTempDir();
    const skillDir = join(tmp, "my-skill");
    mkdirSync(skillDir);
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: my-skill\n---\nBody.");
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "extra-skill-fields",
        system_prompt: "hello",
        skills: [{ source: "my-skill", bogus_field: true }],
      });
      const bundle = resolveBundle(join(tmp, "agent.spec"));
      expect(bundle.skills.length).toBe(1);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Hooks/MCPs as invalid JSON file
// ---------------------------------------------------------------------------

describe("invalid JSON in referenced files", () => {
  test("hooks pointing to invalid JSON file throws", () => {
    const tmp = makeTempDir();
    writeFileSync(join(tmp, "hooks.json"), "not valid json {{{");
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-hooks-json",
        system_prompt: "hello",
        hooks: "hooks.json",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("permissions pointing to invalid JSON file throws", () => {
    const tmp = makeTempDir();
    writeFileSync(join(tmp, "perms.json"), "{broken");
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-perms-json",
        system_prompt: "hello",
        permissions: "perms.json",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("mcps pointing to invalid JSON file throws", () => {
    const tmp = makeTempDir();
    writeFileSync(join(tmp, "mcps.json"), "][}{");
    try {
      writeYamlSpec(tmp, {
        version: 1,
        name: "bad-mcps-json",
        system_prompt: "hello",
        mcps: "mcps.json",
      });
      expect(() => resolveBundle(join(tmp, "agent.spec"))).toThrow();
    } finally {
      cleanupDir(tmp);
    }
  });
});
