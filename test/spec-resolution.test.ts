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
import { loadAgentSpec, resolveBundle, buildAgentAvailabilityAppendix, buildAvailabilityAppendix } from "../src/spec";

const repoRoot = process.cwd();

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "q-spec-test-"));
}

function cleanupDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeSpec(dir: string, spec: Record<string, unknown>): string {
  const specPath = join(dir, "agent.spec");
  writeFileSync(specPath, YAML.stringify(spec));
  return specPath;
}

function writePromptFile(dir: string, filename: string, content: string): void {
  writeFileSync(join(dir, filename), content);
}

// ---------------------------------------------------------------------------
// loadAgentSpec — basic YAML parsing
// ---------------------------------------------------------------------------

describe("loadAgentSpec", () => {
  test("loads a minimal valid spec", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "minimal",
        system_prompt: "You are minimal.",
      });
      const spec = loadAgentSpec(specPath);
      expect(spec.name).toBe("minimal");
      expect(spec.version).toBe(1);
      expect(spec.system_prompt).toBe("You are minimal.");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("throws for missing version", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        name: "no-version",
        system_prompt: "Prompt.",
      });
      expect(() => loadAgentSpec(specPath)).toThrow("Missing numeric version");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("throws for missing name", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        system_prompt: "Prompt.",
      });
      expect(() => loadAgentSpec(specPath)).toThrow("agent name must be a non-empty string");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("loads full spec with all fields", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "full-agent",
        description: "A fully specified agent",
        model: "sonnet",
        effort: "high",
        system_prompt: "You are a full agent.",
        skills: [],
        subagents: [],
        scripts: ["script.sh"],
        claude: { model: "sonnet", tools: ["Read"] },
        codex: { model: "gpt-5.4" },
      });
      const spec = loadAgentSpec(specPath);
      expect(spec.description).toBe("A fully specified agent");
      expect(spec.model).toBe("sonnet");
      expect(spec.effort).toBe("high");
      expect(spec.scripts).toEqual(["script.sh"]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// resolveBundle — integration
// ---------------------------------------------------------------------------

describe("resolveBundle", () => {
  test("resolves example software-engineer bundle", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);

    expect(bundle.entry.name).toBe("software-engineer");
    expect(bundle.skills.length).toBe(3); // implementation-playbook, test-discipline, ship-release
    expect(bundle.subagents.length).toBe(3); // implementation-worker, bug-hunter, release-manager
    expect(bundle.entry.prompt.length).toBeGreaterThan(0);
  });

  test("resolves example web-engineer bundle", () => {
    const specPath = resolve(repoRoot, "examples/agents/web-engineer/agent.spec");
    const bundle = resolveBundle(specPath);

    expect(bundle.entry.name).toBe("web-engineer");
    expect(bundle.skills.length).toBe(3);
    expect(bundle.subagents.length).toBe(3);
  });

  test("resolves system_prompt_file", () => {
    const tmp = makeTempDir();
    try {
      writePromptFile(tmp, "prompt.md", "You are a test agent.");
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "file-prompt-agent",
        system_prompt_file: "prompt.md",
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.prompt).toContain("You are a test agent.");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("throws if neither system_prompt nor system_prompt_file provided", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "no-prompt-agent",
      });
      expect(() => resolveBundle(specPath)).toThrow("Missing system_prompt or system_prompt_file");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("inline system_prompt takes precedence over system_prompt_file", () => {
    const tmp = makeTempDir();
    try {
      writePromptFile(tmp, "prompt.md", "From file.");
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "priority-test",
        system_prompt: "From inline.",
        system_prompt_file: "prompt.md",
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.prompt).toContain("From inline.");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("description defaults to '<name> agent bundle'", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "no-desc",
        system_prompt: "Prompt.",
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.description).toBe("no-desc agent bundle");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("model field is passed through", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "model-test",
        model: "opus",
        system_prompt: "Prompt.",
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.model).toBe("opus");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("effort field is passed through", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "effort-test",
        effort: "max",
        system_prompt: "Prompt.",
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.effort).toBe("max");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("harness overrides: claude block is preserved", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "harness-test",
        system_prompt: "Prompt.",
        claude: { model: "sonnet", tools: ["Read", "Bash"] },
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.claude.model).toBe("sonnet");
      expect(bundle.entry.claude.tools).toEqual(["Read", "Bash"]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("harness overrides: codex block is preserved", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "codex-override",
        system_prompt: "Prompt.",
        codex: { model: "gpt-5.4", sandbox_mode: "workspace-write" },
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.entry.codex.model).toBe("gpt-5.4");
      expect(bundle.entry.codex.sandbox_mode).toBe("workspace-write");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("scripts are preserved in bundle", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "scripts-test",
        system_prompt: "Prompt.",
        scripts: ["script1.sh", "script2.py"],
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.scripts).toEqual(["script1.sh", "script2.py"]);
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Skills resolution
// ---------------------------------------------------------------------------

describe("skill resolution", () => {
  test("resolves skill from directory source", () => {
    const tmp = makeTempDir();
    try {
      const skillDir = join(tmp, "skills", "my-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        "---\nname: my-skill\ndescription: A skill\n---\n\nSkill instructions.",
      );
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "skill-test",
        system_prompt: "Prompt.",
        skills: [{ source: "skills/my-skill" }],
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.skills.length).toBe(1);
      expect(bundle.skills[0].name).toBe("my-skill");
      expect(bundle.skills[0].sourceKind).toBe("skill");
      expect(bundle.skills[0].prompt).toBe("Skill instructions.");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves skill from markdown source (claude-command)", () => {
    const tmp = makeTempDir();
    try {
      const cmdDir = join(tmp, "commands");
      mkdirSync(cmdDir, { recursive: true });
      writeFileSync(
        join(cmdDir, "my-command.md"),
        "---\nname: my-command\ndescription: A command\n---\n\nCommand instructions.",
      );
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "cmd-test",
        system_prompt: "Prompt.",
        skills: [{ source: "commands/my-command.md" }],
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.skills.length).toBe(1);
      expect(bundle.skills[0].name).toBe("my-command");
      expect(bundle.skills[0].sourceKind).toBe("claude-command");
      // Claude commands default to user_invocable=true, implicit=false
      expect(bundle.skills[0].invocation.user_invocable).toBe(true);
      expect(bundle.skills[0].invocation.implicit).toBe(false);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("resolves inline skill with system_prompt", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "inline-skill-test",
        system_prompt: "Prompt.",
        skills: [
          {
            name: "inline-skill",
            description: "An inline skill",
            system_prompt: "Inline skill instructions.",
          },
        ],
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.skills.length).toBe(1);
      expect(bundle.skills[0].name).toBe("inline-skill");
      expect(bundle.skills[0].sourceKind).toBe("inline");
      expect(bundle.skills[0].prompt).toBe("Inline skill instructions.");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("throws for skill with missing source and no system_prompt", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "bad-skill",
        system_prompt: "Prompt.",
        skills: [{ name: "orphan" }],
      });
      expect(() => resolveBundle(specPath)).toThrow("needs source or system_prompt");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("skill name override takes precedence", () => {
    const tmp = makeTempDir();
    try {
      const skillDir = join(tmp, "skills", "original-name");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        "---\nname: original-name\n---\n\nContent.",
      );
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "name-override",
        system_prompt: "Prompt.",
        skills: [{ name: "overridden", source: "skills/original-name" }],
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.skills[0].name).toBe("overridden");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("throws for non-existent skill source", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "missing-source",
        system_prompt: "Prompt.",
        skills: [{ source: "skills/nonexistent" }],
      });
      expect(() => resolveBundle(specPath)).toThrow("does not exist");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Subagent resolution
// ---------------------------------------------------------------------------

describe("subagent resolution", () => {
  test("resolves subagent from .md file source (claude-agent)", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    const worker = bundle.subagents.find(s => s.name === "implementation-worker");
    expect(worker).toBeDefined();
    expect(worker!.prompt.length).toBeGreaterThan(0);
  });

  test("resolves inline subagent with system_prompt_file", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    const rm = bundle.subagents.find(s => s.name === "release-manager");
    expect(rm).toBeDefined();
    expect(rm!.skills).toEqual(["implementation-playbook", "test-discipline"]);
    expect(rm!.prompt.length).toBeGreaterThan(0);
  });

  test("throws for subagent referencing unknown skill", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "bad-subagent-skills",
        system_prompt: "Prompt.",
        skills: [],
        subagents: [
          {
            name: "bad-ref",
            system_prompt: "Sub prompt.",
            skills: ["nonexistent-skill"],
          },
        ],
      });
      expect(() => resolveBundle(specPath)).toThrow("references unknown skill");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("subagent without explicit skills gets all bundle skills", () => {
    const tmp = makeTempDir();
    try {
      const skillDir = join(tmp, "skills", "my-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "---\nname: my-skill\n---\n\nContent.");

      const specPath = writeSpec(tmp, {
        version: 1,
        name: "all-skills",
        system_prompt: "Prompt.",
        skills: [{ source: "skills/my-skill" }],
        subagents: [{ name: "sub", system_prompt: "Sub prompt." }],
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.subagents[0].skills).toEqual(["my-skill"]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("inline subagent without source or system_prompt throws", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "orphan-sub",
        system_prompt: "Prompt.",
        subagents: [{ name: "no-prompt" }],
      });
      expect(() => resolveBundle(specPath)).toThrow("needs source or system_prompt");
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// Permissions, hooks, and MCPs
// ---------------------------------------------------------------------------

describe("permissions, hooks, and MCPs via file refs", () => {
  test("loads permissions from JSON file", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    expect(bundle.permissions).toBeDefined();
    expect(bundle.permissions!.allow).toBeDefined();
  });

  test("loads hooks from JSON file", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    expect(bundle.hooks).toBeDefined();
  });

  test("loads MCPs from JSON file", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    expect(bundle.mcps).toBeDefined();
  });

  test("inline permissions are resolved", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "inline-perms",
        system_prompt: "Prompt.",
        permissions: { allow: ["Read", "Bash"], deny: ["Write"] },
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.permissions!.allow).toEqual(["Read", "Bash"]);
      expect(bundle.permissions!.deny).toEqual(["Write"]);
    } finally {
      cleanupDir(tmp);
    }
  });

  test("inline hooks are resolved", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "inline-hooks",
        system_prompt: "Prompt.",
        hooks: {
          SessionStart: [{ command: "echo start" }],
        },
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.hooks).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });

  test("inline MCPs are resolved", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "inline-mcps",
        system_prompt: "Prompt.",
        mcps: {
          "test-server": {
            command: "npx",
            args: ["-y", "test-server"],
          },
        },
      });
      const bundle = resolveBundle(specPath);
      expect(bundle.mcps).toBeDefined();
      expect(bundle.mcps!["test-server"]).toBeDefined();
    } finally {
      cleanupDir(tmp);
    }
  });
});

// ---------------------------------------------------------------------------
// buildAgentAvailabilityAppendix
// ---------------------------------------------------------------------------

describe("buildAgentAvailabilityAppendix", () => {
  test("entry agent shows all subagents", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    const appendix = buildAgentAvailabilityAppendix(bundle, bundle.entry, true);
    expect(appendix).toContain("Entry agent: software-engineer");
    expect(appendix).toContain("Active agent: software-engineer");
    expect(appendix).toContain("implementation-worker");
    expect(appendix).toContain("bug-hunter");
    expect(appendix).toContain("release-manager");
  });

  test("subagent shows 'Subagents available: None'", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    const sub = bundle.subagents[0];
    const appendix = buildAgentAvailabilityAppendix(bundle, sub, false);
    expect(appendix).toContain("Subagents available: None");
  });

  test("agent with no skills shows 'None'", () => {
    const tmp = makeTempDir();
    try {
      const specPath = writeSpec(tmp, {
        version: 1,
        name: "no-skills",
        system_prompt: "Prompt.",
      });
      const bundle = resolveBundle(specPath);
      const appendix = buildAgentAvailabilityAppendix(bundle, bundle.entry, true);
      expect(appendix).toContain("Skills available: None");
    } finally {
      cleanupDir(tmp);
    }
  });

  test("buildAvailabilityAppendix uses entry agent", () => {
    const specPath = resolve(repoRoot, "examples/agents/software-engineer/agent.spec");
    const bundle = resolveBundle(specPath);
    const appendix = buildAvailabilityAppendix(bundle);
    expect(appendix).toContain("Active agent: software-engineer");
  });
});
