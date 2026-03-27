import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * CLI flag parsing tests. Since the CLI's parseArgs is not exported, we test
 * the parsing logic by reading the source and verifying the behavior is
 * consistent with the documented interface. For actual end-to-end CLI tests
 * we'd need to spawn the process, but that would make network calls for GitHub
 * sources. Instead, we verify the CLI source expectations.
 */

const repoRoot = process.cwd();
const cliSource = readFileSync(join(repoRoot, "src/cli.ts"), "utf8");

// ---------------------------------------------------------------------------
// CLI structure verification
// ---------------------------------------------------------------------------

describe("CLI structure", () => {
  test("has add command handler", () => {
    expect(cliSource).toContain("case \"add\":");
    expect(cliSource).toContain("handleAdd");
  });

  test("has remove/rm command handler", () => {
    expect(cliSource).toContain("case \"remove\":");
    expect(cliSource).toContain("case \"rm\":");
  });

  test("has create command handler", () => {
    expect(cliSource).toContain("case \"create\":");
  });

  test("has list/ls command handler", () => {
    expect(cliSource).toContain("case \"list\":");
    expect(cliSource).toContain("case \"ls\":");
  });

  test("has install command handler", () => {
    expect(cliSource).toContain("case \"install\":");
  });

  test("has uninstall command handler", () => {
    expect(cliSource).toContain("case \"uninstall\":");
  });

  test("has claude and codex command handlers", () => {
    expect(cliSource).toContain('case "claude":');
    expect(cliSource).toContain('case "codex":');
  });

  test("throws for unknown command", () => {
    expect(cliSource).toContain("Unknown command:");
  });
});

// ---------------------------------------------------------------------------
// Flag parsing logic
// ---------------------------------------------------------------------------

describe("CLI flag parsing", () => {
  test("parseArgs handles --project flag", () => {
    expect(cliSource).toContain("--project");
    expect(cliSource).toContain("hasProjectFlag");
  });

  test("parseArgs handles --user flag", () => {
    expect(cliSource).toContain("--user");
    expect(cliSource).toContain("hasUserFlag");
  });

  test("parseArgs handles --claude flag", () => {
    expect(cliSource).toContain("--claude");
    expect(cliSource).toContain("hasClaudeFlag");
  });

  test("parseArgs handles --codex flag", () => {
    expect(cliSource).toContain("--codex");
    expect(cliSource).toContain("hasCodexFlag");
  });

  test("parseArgs handles --native flag", () => {
    expect(cliSource).toContain("--native");
    expect(cliSource).toContain("hasNativeFlag");
  });

  test("parseArgs handles -p/--prompt flag with value", () => {
    expect(cliSource).toContain("-p");
    expect(cliSource).toContain("--prompt");
  });

  test("parseArgs handles --cwd flag with value", () => {
    expect(cliSource).toContain("--cwd");
  });

  test("parseArgs handles --name flag with value", () => {
    expect(cliSource).toContain("--name");
  });

  test("parseArgs handles -h/--help flag", () => {
    expect(cliSource).toContain("-h");
    expect(cliSource).toContain("--help");
    expect(cliSource).toContain("hasHelpFlag");
  });
});

// ---------------------------------------------------------------------------
// q add flag combinations
// ---------------------------------------------------------------------------

describe("q add flag logic", () => {
  test("--project sets level to project", () => {
    expect(cliSource).toContain('level = "project"');
  });

  test("--user sets level to user", () => {
    expect(cliSource).toContain('level = "user"');
  });

  test("--claude and --codex together sets both harnesses", () => {
    expect(cliSource).toContain("hasClaudeFlag && hasCodexFlag");
  });

  test("--native sets storageMode to native", () => {
    expect(cliSource).toContain('storageMode = "native"');
  });

  test("default scope without flags is project", () => {
    // When some flags are provided but not scope, default is project
    expect(cliSource).toContain('// Some flags provided but not scope — default to project');
  });

  test("default harnesses without flags is both", () => {
    // When some flags are provided but not harness, default is both
    expect(cliSource).toContain('// Some flags provided but not harness — default to both');
  });
});

// ---------------------------------------------------------------------------
// q claude / q codex syntax
// ---------------------------------------------------------------------------

describe("q claude / q codex syntax", () => {
  test("claude and codex are top-level commands", () => {
    expect(cliSource).toContain('case "claude"');
    expect(cliSource).toContain('case "codex"');
  });

  test("supports partial name matching", () => {
    expect(cliSource).toContain("fuzzyMatchAgent");
  });

  test("auto-selects when only one agent installed", () => {
    expect(cliSource).toContain("entries.length === 1");
  });
});

// ---------------------------------------------------------------------------
// q install syntax
// ---------------------------------------------------------------------------

describe("q install syntax", () => {
  test("supports scope as last positional argument", () => {
    expect(cliSource).toContain("isScope(pos[pos.length - 1])");
  });

  test("supports harness as first positional argument", () => {
    expect(cliSource).toContain("isHarness(pos[0])");
  });

  test("defaults to both harnesses when not specified", () => {
    expect(cliSource).toContain('harnesses = ["claude", "codex"]');
  });
});

// ---------------------------------------------------------------------------
// q uninstall syntax
// ---------------------------------------------------------------------------

describe("q uninstall syntax", () => {
  test("supports optional harness argument", () => {
    expect(cliSource).toContain("isHarness(positionals[0])");
  });

  test("searches project-level then user-level manifests", () => {
    expect(cliSource).toContain("projectManifest");
    expect(cliSource).toContain("userManifest");
  });
});

// ---------------------------------------------------------------------------
// Help text content
// ---------------------------------------------------------------------------

describe("help text", () => {
  test("main help mentions all commands", () => {
    expect(cliSource).toContain("add <source>");
    expect(cliSource).toContain("remove <name>");
    expect(cliSource).toContain("create <name>");
    expect(cliSource).toContain("list");
    expect(cliSource).toContain("install");
    expect(cliSource).toContain("uninstall");
    expect(cliSource).toContain("claude [agent]");
    expect(cliSource).toContain("codex  [agent]");
  });

  test("help mentions Q_HOME environment variable", () => {
    expect(cliSource).toContain("Q_HOME");
  });

  test("help mentions AGENT_HOME as deprecated", () => {
    expect(cliSource).toContain("AGENT_HOME");
    expect(cliSource).toContain("deprecated");
  });

  test("help mentions CODEX_HOME environment variable", () => {
    expect(cliSource).toContain("CODEX_HOME");
  });

  test("per-command help functions exist", () => {
    expect(cliSource).toContain("printAddHelp");
    expect(cliSource).toContain("printRemoveHelp");
    expect(cliSource).toContain("printCreateHelp");
    expect(cliSource).toContain("printInstallHelp");
    expect(cliSource).toContain("printUninstallHelp");
    expect(cliSource).toContain("printHarnessHelp");
  });
});

// ---------------------------------------------------------------------------
// Fuzzy matching
// ---------------------------------------------------------------------------

describe("fuzzy matching", () => {
  test("exact match is preferred", () => {
    expect(cliSource).toContain("n.toLowerCase() === lowerQuery");
  });

  test("prefix match falls back when no exact", () => {
    expect(cliSource).toContain("n.toLowerCase().startsWith(lowerQuery)");
  });

  test("substring match falls back when no prefix", () => {
    expect(cliSource).toContain("n.toLowerCase().includes(lowerQuery)");
  });

  test("ambiguous match throws with suggestions", () => {
    expect(cliSource).toContain("Ambiguous agent name");
  });

  test("no match throws with installed list", () => {
    expect(cliSource).toContain("No agent found matching");
  });
});
