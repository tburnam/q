#!/usr/bin/env bun
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { getRegistryRoot, listInstalledBundles, ensureRegistry, findInstalledBundle, formatBundlePath, removeBundle, scanForSpecFiles, upsertBundle } from "./registry";
import { resolveBundle } from "./spec";
import { runClaude } from "./runners/claude";
import { runCodex } from "./runners/codex";
import { installToClaude, uninstallFromClaude } from "./installers/claude";
import { installToCodex, uninstallFromCodex } from "./installers/codex";
import {
  materializeGitHubSource,
  parseGitHubTreeUrl,
  rawSourceToBundle,
  resolveRawSource,
} from "./raw-source";
import type { Harness, ResolvedBundle, StorageLevel, StorageMode } from "./types";

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(args: string[]): ParsedArgs {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const current = args[index];
    if (current.startsWith("-")) {
      const next = args[index + 1];
      if (
        (current === "-p" || current === "--prompt" || current === "--cwd" || current === "--name") &&
        next &&
        !next.startsWith("-")
      ) {
        flags.set(current, next);
        index += 1;
        continue;
      }
      flags.set(current, true);
      continue;
    }
    positionals.push(current);
  }

  return { flags, positionals };
}

function getStringFlag(flags: Map<string, string | boolean>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = flags.get(key);
    if (typeof value === "string") {
      return value;
    }
  }
  return undefined;
}

function hasHelpFlag(args: string[]): boolean {
  return args.includes("-h") || args.includes("--help") || args.includes("help");
}

// ---------------------------------------------------------------------------
// Interactive prompt helper
// ---------------------------------------------------------------------------

interface PromptOption {
  key: string;
  label: string;
  default?: boolean;
}

async function promptChoice(question: string, options: PromptOption[]): Promise<string> {
  const labels = options.map((o) => {
    const tag = o.default ? `${o.label} (default)` : o.label;
    return `[${o.key.toUpperCase()}]${tag.slice(1)}`;
  });

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<string>((res) => {
    rl.question(`${question} ${labels.join(" / ")} `, (answer) => {
      rl.close();
      const trimmed = answer.trim().toLowerCase();
      if (trimmed === "") {
        const def = options.find((o) => o.default);
        res(def ? def.key : options[0].key);
        return;
      }
      const match = options.find((o) => o.key.toLowerCase() === trimmed);
      res(match ? match.key : (options.find((o) => o.default) ?? options[0]).key);
    });
  });
}

// ---------------------------------------------------------------------------
// Harness arg parsing (passthrough unknown flags to the harness binary)
// ---------------------------------------------------------------------------

interface HarnessArgs {
  name?: string;
  prompt?: string;
  cwd?: string;
  passthrough: string[];
}

function parseHarnessArgs(args: string[]): HarnessArgs {
  let name: string | undefined;
  let prompt: string | undefined;
  let cwd: string | undefined;
  const passthrough: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    // q's own flags — always consumed
    if (arg === "-p" || arg === "--prompt") {
      prompt = args[++i];
      continue;
    }
    if (arg === "--cwd") {
      cwd = args[++i];
      continue;
    }

    // Any other flag → passthrough to harness
    if (arg.startsWith("-")) {
      passthrough.push(arg);
      continue;
    }

    // First positional → agent name; rest → passthrough
    if (!name) {
      name = arg;
    } else {
      passthrough.push(arg);
    }
  }

  return { name, prompt, cwd, passthrough };
}

// ---------------------------------------------------------------------------
// Harness & scope detection
// ---------------------------------------------------------------------------

function isHarness(value: string): value is Harness {
  return value === "claude" || value === "codex";
}

type InstallScope = "user" | "project";

function isScope(value: string): value is InstallScope {
  return value === "user" || value === "project";
}

// ---------------------------------------------------------------------------
// Fuzzy name matching
// ---------------------------------------------------------------------------

function fuzzyMatchAgent(
  query: string,
  registryRoot: string,
): string {
  const entries = listInstalledBundles(registryRoot);
  const names = entries.map((e) => e.name);

  if (names.length === 0) {
    throw new Error("No agents installed. Run `q add <source>` first.");
  }

  const lowerQuery = query.toLowerCase();

  const exact = names.find((n) => n.toLowerCase() === lowerQuery);
  if (exact) return exact;

  const prefixMatches = names.filter((n) => n.toLowerCase().startsWith(lowerQuery));
  if (prefixMatches.length === 1) return prefixMatches[0];

  const substringMatches = names.filter((n) => n.toLowerCase().includes(lowerQuery));
  if (substringMatches.length === 1) return substringMatches[0];

  const matches = prefixMatches.length > 0 ? prefixMatches : substringMatches;
  if (matches.length > 1) {
    throw new Error(
      `Ambiguous agent name '${query}'. Did you mean one of these?\n` +
      matches.map((n) => `  ${n}`).join("\n"),
    );
  }

  throw new Error(
    `No agent found matching '${query}'.\n` +
    `Installed agents:\n` +
    names.map((n) => `  ${n}`).join("\n"),
  );
}

// ---------------------------------------------------------------------------
// Main dispatch
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (!command || command === "--help" || command === "-h" || command === "help") {
    printHelp();
    return;
  }

  const cwd = process.cwd();
  const registryRoot = getRegistryRoot(cwd);
  ensureRegistry(registryRoot);

  const rest = argv.slice(1);

  switch (command) {
    case "add":
      if (hasHelpFlag(rest)) { printAddHelp(); return; }
      await handleAdd(rest, cwd, registryRoot);
      return;
    case "remove":
    case "rm":
      if (hasHelpFlag(rest)) { printRemoveHelp(); return; }
      handleRemove(rest, registryRoot);
      return;
    case "create":
      if (hasHelpFlag(rest)) { printCreateHelp(); return; }
      handleCreate(rest, cwd);
      return;
    case "list":
    case "ls":
      handleList(registryRoot);
      return;
    case "install":
      if (hasHelpFlag(rest)) { printInstallHelp(); return; }
      await handleInstall(rest, cwd, registryRoot);
      return;
    case "uninstall":
      if (hasHelpFlag(rest)) { printUninstallHelp(); return; }
      handleUninstall(rest, cwd);
      return;
    case "claude":
      if (hasHelpFlag(rest)) { printHarnessHelp("claude"); return; }
      await handleHarness("claude", rest, cwd, registryRoot);
      return;
    case "codex":
      if (hasHelpFlag(rest)) { printHarnessHelp("codex"); return; }
      await handleHarness("codex", rest, cwd, registryRoot);
      return;
    default:
      throw new Error(`Unknown command: ${command}. Run 'q help' for usage.`);
  }
}

// ---------------------------------------------------------------------------
// q add <source>
// ---------------------------------------------------------------------------

async function handleAdd(args: string[], cwd: string, registryRoot: string): Promise<void> {
  const parsed = parseArgs(args);
  const target = parsed.positionals[0];
  if (!target) {
    throw new Error("Usage: q add <source> [flags]\nRun 'q add --help' for details.");
  }

  // -- Parse flags ----------------------------------------------------------
  const hasProjectFlag = parsed.flags.has("--project");
  const hasUserFlag = parsed.flags.has("--user");
  const hasClaudeFlag = parsed.flags.has("--claude");
  const hasCodexFlag = parsed.flags.has("--codex");
  const hasNativeFlag = parsed.flags.has("--native");

  // -- Resolve the source ---------------------------------------------------
  const sourceRoot = await materializeSource(target, cwd);
  let bundles: ResolvedBundle[] = [];
  const specFiles = scanForSpecFiles(sourceRoot);

  if (specFiles.length > 0) {
    for (const specPath of specFiles) {
      bundles.push(resolveBundle(specPath));
    }
  } else {
    const rawSource = resolveRawSource(sourceRoot);
    if (rawSource.kind === "unknown") {
      cleanupMaterializedSource(target, sourceRoot);
      throw new Error(
        `No agent.spec or recognized source format found under ${target}.\n` +
        `Expected agent.spec, .claude-plugin/plugin.json, SKILL.md, or MCP config.`,
      );
    }
    bundles.push(rawSourceToBundle(rawSource));
  }

  // -- Display what was found -----------------------------------------------
  for (const bundle of bundles) {
    const desc = bundle.entry.description ? ` — ${bundle.entry.description}` : "";
    console.log(`Found: ${bundle.entry.name}${desc}`);
  }

  // -- Determine scope (project / user) -------------------------------------
  let level: StorageLevel;
  if (hasProjectFlag) {
    level = "project";
  } else if (hasUserFlag) {
    level = "user";
  } else if (hasClaudeFlag || hasCodexFlag || hasNativeFlag) {
    // Some flags provided but not scope — default to project
    level = "project";
  } else {
    // Interactive
    const scopeKey = await promptChoice("Scope?", [
      { key: "p", label: "Project", default: true },
      { key: "u", label: "User" },
    ]);
    level = scopeKey === "u" ? "user" : "project";
  }

  // -- Determine harnesses --------------------------------------------------
  const anyFlagProvided = hasProjectFlag || hasUserFlag || hasClaudeFlag || hasCodexFlag || hasNativeFlag;
  let harnesses: Harness[];
  if (hasClaudeFlag && hasCodexFlag) {
    harnesses = ["claude", "codex"];
  } else if (hasClaudeFlag) {
    harnesses = ["claude"];
  } else if (hasCodexFlag) {
    harnesses = ["codex"];
  } else if (anyFlagProvided) {
    // Some flags provided but not harness — default to both
    harnesses = ["claude", "codex"];
  } else {
    // Interactive
    const harnessKey = await promptChoice("Harnesses?", [
      { key: "c", label: "Claude Code" },
      { key: "d", label: "Codex" },
      { key: "b", label: "Both", default: true },
    ]);
    if (harnessKey === "c") {
      harnesses = ["claude"];
    } else if (harnessKey === "d") {
      harnesses = ["codex"];
    } else {
      harnesses = ["claude", "codex"];
    }
  }

  // -- Determine storage mode -----------------------------------------------
  let storageMode: StorageMode;
  if (hasNativeFlag) {
    storageMode = "native";
  } else if (anyFlagProvided) {
    // Some flags provided but not --native — default to q
    storageMode = "q";
  } else {
    // Interactive
    const storageKey = await promptChoice("Storage?", [
      { key: "q", label: "Q store (recommended)", default: true },
      { key: "n", label: "Native config" },
    ]);
    storageMode = storageKey === "n" ? "native" : "q";
  }

  // -- Execute --------------------------------------------------------------
  for (const bundle of bundles) {
    if (storageMode === "q") {
      // Store in q registry (.qspec/ for project, ~/.qspec/ for user)
      const targetRoot = getRegistryRoot(cwd, level);
      ensureRegistry(targetRoot);
      const specPath = bundle.specPath;
      upsertBundle(
        targetRoot,
        bundle.entry.name,
        bundle.entry.description,
        target,
        dirname(specPath),
        specPath,
        level,
        "q",
      );
      const loc = level === "project" ? ".qspec/" : "~/.qspec/";
      console.log(`\nAdded '${bundle.entry.name}' to ${loc} (${level})`);
      console.log(`\nRun it with:`);
      for (const h of harnesses) {
        console.log(`  q ${h} ${bundle.entry.name}`);
      }
    } else {
      // Native install: write directly to harness config dirs
      const targetRoot = getRegistryRoot(cwd, level);
      ensureRegistry(targetRoot);
      for (const harness of harnesses) {
        const isProject = level === "project";
        if (harness === "claude") {
          const result = installToClaude(bundle, {
            projectDir: isProject ? cwd : undefined,
          });
          for (const line of result.summary) {
            console.log(line);
          }
          const installName = result.manifest.name;
          const loc = isProject
            ? `.claude/plugins/${installName}/`
            : `~/.claude/plugins/${installName}/`;
          console.log(`\nInstalled '${installName}' to ${loc} (${level})`);
          console.log("Restart Claude Code to pick up the new plugin.");
        } else {
          const result = installToCodex(bundle, {
            projectDir: isProject ? cwd : undefined,
          });
          for (const line of result.summary) {
            console.log(line);
          }
          const installName = result.manifest.name;
          const loc = isProject ? `.codex/` : `~/.codex/`;
          console.log(`\nInstalled '${installName}' to ${loc} (${level})`);
          console.log("Restart Codex to pick up new skills.");
        }
      }

      // Record in registry as native install
      upsertBundle(
        targetRoot,
        bundle.entry.name,
        bundle.entry.description,
        target,
        dirname(bundle.specPath),
        bundle.specPath,
        level,
        "native",
      );
    }
  }

  cleanupMaterializedSource(target, sourceRoot);
}

// ---------------------------------------------------------------------------
// q remove <name>
// ---------------------------------------------------------------------------

function handleRemove(args: string[], registryRoot: string): void {
  if (args.length === 0) {
    throw new Error("Usage: q remove <name>\nRun 'q remove --help' for details.");
  }

  for (const name of args) {
    const removed = removeBundle(registryRoot, name);
    if (!removed) {
      throw new Error(`No installed agent named '${name}'.`);
    }
    console.log(`Removed '${name}' from q registry.`);
  }
}

// ---------------------------------------------------------------------------
// q create <name>
// ---------------------------------------------------------------------------

function handleCreate(args: string[], cwd: string): void {
  const name = args[0];
  if (!name) {
    throw new Error("Usage: q create <name>\nRun 'q create --help' for details.");
  }

  const agentDir = resolve(cwd, name);
  if (existsSync(agentDir)) {
    throw new Error(`Directory already exists: ${agentDir}`);
  }

  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(agentDir, "skills"), { recursive: true });

  writeFileSync(
    join(agentDir, "agent.spec"),
    [
      "version: 1",
      `name: ${name}`,
      `description: ${name} agent.`,
      "system_prompt_file: prompt.md",
      "effort: high",
      "",
      "skills: []",
      "subagents: []",
      "",
      "claude:",
      "  model: sonnet",
      "",
      "codex:",
      "  model: gpt-5.4",
      "",
    ].join("\n"),
  );

  writeFileSync(
    join(agentDir, "prompt.md"),
    [
      `You are ${name}.`,
      "",
      "Describe the agent's purpose and behavior here.",
      "",
    ].join("\n"),
  );

  console.log(`Created ${name}/`);
  console.log(`  ${name}/agent.spec`);
  console.log(`  ${name}/prompt.md`);
  console.log(`  ${name}/skills/`);
  console.log("");
  console.log(`Next: edit agent.spec and prompt.md, then run:`);
  console.log(`  q add ./${name}`);
  console.log(`  q claude ${name}`);
}

// ---------------------------------------------------------------------------
// q list
// ---------------------------------------------------------------------------

function handleList(registryRoot: string): void {
  const entries = listInstalledBundles(registryRoot);
  if (entries.length === 0) {
    console.log("No agents installed.");
    return;
  }

  for (const entry of entries) {
    const location = formatBundlePath(registryRoot, entry.bundlePath);
    const description = entry.description ? ` - ${entry.description}` : "";
    const levelTag = entry.level ? ` [${entry.level}]` : "";
    const modeTag = entry.storageMode ? ` (${entry.storageMode})` : "";
    console.log(`${entry.name}${description}${levelTag}${modeTag}`);
    console.log(`  source: ${entry.source}`);
    console.log(`  path: ${location}`);
  }
}

// ---------------------------------------------------------------------------
// q install [claude|codex] <source> [user|project] [--name]
// ---------------------------------------------------------------------------

async function handleInstall(
  args: string[],
  cwd: string,
  registryRoot: string,
): Promise<void> {
  const parsed = parseArgs(args);
  const pos = [...parsed.positionals];

  // Pop scope from end if present, otherwise ask interactively
  let scope: InstallScope;
  if (pos.length >= 2 && isScope(pos[pos.length - 1])) {
    scope = pos.pop()! as InstallScope;
  } else {
    const choice = await promptChoice("Scope?", [
      { key: "p", label: "Project", default: true },
      { key: "u", label: "User" },
    ]);
    scope = choice === "u" ? "user" : "project";
  }

  // Parse harness and source
  let harnesses: Harness[];
  let source: string;

  if (pos.length >= 2 && isHarness(pos[0])) {
    harnesses = [pos[0]];
    source = pos[1];
  } else if (pos.length >= 1 && !isHarness(pos[0])) {
    harnesses = ["claude", "codex"];
    source = pos[0];
  } else {
    throw new Error("Usage: q install [claude|codex] <source> [user|project]\nRun 'q install --help' for details.");
  }

  const nameOverride = getStringFlag(parsed.flags, "--name");
  const { bundle, cleanupDir } = await resolveInstallSource(source, cwd, registryRoot);

  try {
    for (const harness of harnesses) {
      if (harness === "claude") {
        const isProject = scope === "project";
        const result = installToClaude(bundle, {
          name: nameOverride,
          projectDir: isProject ? cwd : undefined,
        });
        for (const line of result.summary) {
          console.log(line);
        }
        const installName = result.manifest.name;
        const loc = isProject
          ? `.claude/plugins/${installName}/`
          : `~/.claude/plugins/${installName}/`;
        console.log(`\nInstalled '${installName}' to ${loc} (${scope})`);
        console.log("Restart Claude Code to pick up the new plugin.");
      } else {
        const isProject = scope === "project";
        const result = installToCodex(bundle, {
          name: nameOverride,
          projectDir: isProject ? cwd : undefined,
        });
        for (const line of result.summary) {
          console.log(line);
        }
        const installName = result.manifest.name;
        const loc = isProject
          ? `.codex/`
          : `~/.codex/`;
        console.log(`\nInstalled '${installName}' to ${loc} (${scope})`);
        console.log("Restart Codex to pick up new skills.");
      }

      if (harnesses.length > 1) {
        console.log("");
      }
    }
  } finally {
    if (cleanupDir) {
      rmSync(cleanupDir, { recursive: true, force: true });
    }
  }
}

// ---------------------------------------------------------------------------
// q uninstall [claude|codex] <name>
// ---------------------------------------------------------------------------

function handleUninstall(args: string[], cwd: string): void {
  const parsed = parseArgs(args);
  const positionals = parsed.positionals;

  let harnesses: Harness[];
  let name: string;

  if (positionals.length >= 2 && isHarness(positionals[0])) {
    harnesses = [positionals[0]];
    name = positionals[1];
  } else if (positionals.length >= 1 && !isHarness(positionals[0])) {
    harnesses = ["claude", "codex"];
    name = positionals[0];
  } else {
    throw new Error("Usage: q uninstall [claude|codex] <name>\nRun 'q uninstall --help' for details.");
  }

  for (const harness of harnesses) {
    if (harness === "claude") {
      // Try project-level first, then user-level
      const projectManifest = join(cwd, ".claude", ".qspec-manifests", `${name}.json`);
      const userManifest = join(homedir(), ".claude", ".qspec-manifests", `${name}.json`);
      const mPath = existsSync(projectManifest) ? projectManifest
        : existsSync(userManifest) ? userManifest
        : null;

      if (!mPath) {
        if (harnesses.length === 1) {
          throw new Error(`No Claude install manifest found for '${name}'.`);
        }
        continue;
      }
      uninstallFromClaude(mPath);
      const where = mPath === projectManifest ? "project" : "user";
      console.log(`Uninstalled '${name}' from Claude Code (${where}).`);
      console.log("Restart Claude Code to apply changes.");
    } else {
      // Try project-level first, then CODEX_HOME (if set), then user-level
      const projectManifest = join(cwd, ".codex", ".qspec-manifests", `${name}.json`);
      const codexHomeEnv = process.env.CODEX_HOME;
      const codexHomeManifest = codexHomeEnv
        ? join(codexHomeEnv, ".qspec-manifests", `${name}.json`)
        : null;
      const userManifest = join(homedir(), ".codex", ".qspec-manifests", `${name}.json`);
      const mPath = existsSync(projectManifest) ? projectManifest
        : codexHomeManifest && existsSync(codexHomeManifest) ? codexHomeManifest
        : existsSync(userManifest) ? userManifest
        : null;

      if (!mPath) {
        if (harnesses.length === 1) {
          throw new Error(`No Codex install manifest found for '${name}'.`);
        }
        continue;
      }
      const summary = uninstallFromCodex(mPath);
      for (const line of summary) {
        console.log(line);
      }
      const where = mPath === projectManifest ? "project" : "user";
      console.log(`Uninstalled '${name}' from Codex (${where}).`);
      console.log("Restart Codex to apply changes.");
    }

    if (harnesses.length > 1) {
      console.log("");
    }
  }
}

// ---------------------------------------------------------------------------
// q <claude|codex> [agent-name] [-p <prompt>] [--cwd <path>] [...harness flags]
// ---------------------------------------------------------------------------

async function handleHarness(harness: Harness, args: string[], cwd: string, registryRoot: string): Promise<void> {
  const parsed = parseHarnessArgs(args);
  const runCwd = resolve(cwd, parsed.cwd ?? cwd);
  const prompt = parsed.prompt;
  const target = parsed.name;
  const passthrough = parsed.passthrough;

  let bundlePath: string;

  if (!target) {
    const entries = listInstalledBundles(registryRoot);
    if (entries.length === 0) {
      throw new Error("No agents installed. Run `q add <source>` first.");
    }
    if (entries.length === 1) {
      bundlePath = entries[0].specPath;
    } else {
      throw new Error(
        `Which agent? Specify a name:\n` +
        entries.map((e) => `  q ${harness} ${e.name}`).join("\n"),
      );
    }
  } else {
    const installed = findInstalledBundle(registryRoot, target);
    if (installed) {
      bundlePath = installed.specPath;
    } else if (looksLikeSource(target, cwd)) {
      const { bundle: resolvedBundle, cleanupDir } = await resolveInstallSource(target, cwd, registryRoot);
      const exitCode =
        harness === "claude"
          ? await runClaude(resolvedBundle, { cwd: runCwd, prompt, passthrough })
          : await runCodex(resolvedBundle, { cwd: runCwd, prompt, passthrough });
      if (cleanupDir) {
        rmSync(cleanupDir, { recursive: true, force: true });
      }
      process.exit(exitCode);
    } else {
      const matched = fuzzyMatchAgent(target, registryRoot);
      const entry = findInstalledBundle(registryRoot, matched)!;
      bundlePath = entry.specPath;
    }
  }

  const bundle = resolveBundle(bundlePath);
  const exitCode =
    harness === "claude"
      ? await runClaude(bundle, { cwd: runCwd, prompt, passthrough })
      : await runCodex(bundle, { cwd: runCwd, prompt, passthrough });

  process.exit(exitCode);
}

// ---------------------------------------------------------------------------
// Source resolution (shared)
// ---------------------------------------------------------------------------

async function resolveInstallSource(
  source: string,
  cwd: string,
  registryRoot: string,
): Promise<{ bundle: ResolvedBundle; cleanupDir?: string }> {
  const installed = findInstalledBundle(registryRoot, source);
  if (installed) {
    return { bundle: resolveBundle(installed.specPath) };
  }

  const localPath = resolve(cwd, source);
  if (existsSync(localPath)) {
    return { bundle: resolveLocalSource(localPath) };
  }

  const ghRef = parseGitHubTreeUrl(source);
  if (ghRef || source.startsWith("https://") || source.startsWith("http://")) {
    if (!ghRef) {
      throw new Error(`Unrecognized URL format: ${source}`);
    }
    const materializedPath = await materializeGitHubSource(source);
    const cleanupDir = findTempParent(materializedPath);
    const bundle = resolveLocalSource(materializedPath);
    return { bundle, cleanupDir };
  }

  throw new Error(
    `Cannot resolve source '${source}'.\n` +
    `Not a local path, installed agent, GitHub URL, or GitHub slug.`,
  );
}

function resolveLocalSource(localPath: string): ResolvedBundle {
  const specFiles = scanForSpecFiles(localPath);
  if (specFiles.length >= 1) {
    return resolveBundle(specFiles[0]);
  }

  const rawSource = resolveRawSource(localPath);
  if (rawSource.kind === "unknown") {
    throw new Error(
      `Cannot detect source format at ${localPath}.\n` +
      `Expected agent.spec, .claude-plugin/plugin.json, SKILL.md, or MCP config.`,
    );
  }

  return rawSourceToBundle(rawSource);
}

// ---------------------------------------------------------------------------
// Materialization helpers
// ---------------------------------------------------------------------------

async function materializeSource(target: string, cwd: string): Promise<string> {
  if (existsLocalTarget(target, cwd)) {
    return resolve(cwd, target);
  }

  const ghRef = parseGitHubTreeUrl(target);
  if (ghRef) {
    return materializeGitHubSource(target);
  }

  if (isGitHubSlug(target)) {
    const tempRoot = mkdtempSync(join(tmpdir(), "agent-source-"));
    const repoUrl = `https://github.com/${target}.git`;
    const proc = Bun.spawnSync({
      cmd: ["git", "clone", "--depth", "1", repoUrl, tempRoot],
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });

    if (proc.exitCode !== 0) {
      throw new Error(`git clone failed:\n${new TextDecoder().decode(proc.stderr)}`);
    }

    return tempRoot;
  }

  throw new Error(`Target does not exist locally and is not a GitHub slug or URL: ${target}`);
}

function cleanupMaterializedSource(target: string, sourceRoot: string): void {
  if (isRemoteSource(target, "") && sourceRoot.startsWith(tmpdir())) {
    rmSync(sourceRoot, { recursive: true, force: true });
  }
}

function findTempParent(materializedPath: string): string {
  const tmp = tmpdir();
  if (!materializedPath.startsWith(tmp)) {
    return materializedPath;
  }
  const relative = materializedPath.slice(tmp.length);
  const segments = relative.split("/").filter(Boolean);
  if (segments.length > 0) {
    return join(tmp, segments[0]);
  }
  return materializedPath;
}

function existsLocalTarget(target: string, cwd: string): boolean {
  return existsSync(resolve(cwd, target));
}

function isGitHubSlug(target: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(target);
}

function looksLikeSource(target: string, cwd: string): boolean {
  if (target.startsWith(".") || target.startsWith("/")) return true;
  if (target.startsWith("https://") || target.startsWith("http://")) return true;
  if (parseGitHubTreeUrl(target) !== null) return true;
  if (isGitHubSlug(target)) return true;
  return existsSync(resolve(cwd, target));
}

function isRemoteSource(target: string, _cwd: string): boolean {
  return (
    isGitHubSlug(target) ||
    parseGitHubTreeUrl(target) !== null ||
    target.startsWith("https://") ||
    target.startsWith("http://")
  );
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

function printHelp(): void {
  console.log(`q — the quartermaster for your AI coding agents

Usage:  q <command> [options]

Registry:
  add <source> [flags]                   Add an agent to q (interactive or flags)
  remove <name>                          Remove an agent from the registry
  create <name>                          Scaffold a new agent directory
  list                                   List installed agents

Native Install:
  install [claude|codex] <source> [user|project]
    Install into Claude Code, Codex, or both.
    Scope: project (default) writes to .claude/ in cwd; user writes to ~/.claude/

  uninstall [claude|codex] <name>
    Uninstall from Claude Code, Codex, or both.
    Searches project-level (.claude/, .codex/) first, then user-level.

Run:
  claude [agent] [-p <prompt>] [--cwd <dir>] [...claude flags]
  codex  [agent] [-p <prompt>] [--cwd <dir>] [...codex flags]
    Run an installed agent in Claude Code or Codex.
    Any flags not consumed by q are passed through to the harness.
    Agent name supports partial matching (e.g. "software" matches "software-engineer").

Sources:
  ./path/to/agent                        Local directory (agent.spec, plugin, or skill)
  owner/repo                             GitHub repository
  owner/repo/tree/ref/path               GitHub subtree (with branch)
  owner/repo/path/to/thing               GitHub subtree (defaults to main)
  https://github.com/owner/repo/...      Full GitHub URL
  software-engineer                      Installed agent name

Options:
  --name <name>                          Override installed name (install)
  -p, --prompt <text>                    Non-interactive prompt (run)
  --cwd <dir>                            Working directory (run)
  -h, --help                             Show help (global or per-command)

Environment:
  Q_HOME         Override the local registry root (default: <repo>/.qspec/)
  AGENT_HOME     (deprecated) Alias for Q_HOME
  CODEX_HOME     Override the Codex config directory (default: ~/.codex/)

Run 'q <command> --help' for command-specific details.
`);
}

function printAddHelp(): void {
  console.log(`q add — add an agent to q

Usage:  q add <source> [flags]

Discovers agent.spec files under <source> and adds them to q. If no
agent.spec is found, falls back to raw source detection (Claude plugins,
Codex skills, SKILL.md directories).

Flags:
  --project    Store at project level (default)
  --user       Store at user level
  --claude     Target Claude Code only
  --codex      Target Codex only
  --native     Install to native config instead of q

Without flags, q will ask interactively.

Examples:
  q add ./my-agent                       Interactive prompts
  q add ./my-agent --project --claude    Project-scoped, Claude only, q store
  q add owner/repo --user --native       User-scoped, both harnesses, native config
  q add ./examples/agents                Add all agents found recursively
`);
}

function printRemoveHelp(): void {
  console.log(`q remove — remove an agent from the registry

Usage:  q remove <name> [<name> ...]

Removes the named agent(s) from the local registry and deletes their
package directories.

Examples:
  q remove software-engineer
  q remove web-engineer pr-reviewer
`);
}

function printCreateHelp(): void {
  console.log(`q create — scaffold a new agent directory

Usage:  q create <name>

Creates a new directory with a starter agent.spec, prompt.md, and skills/
directory. Edit these files, then add and run:

  q create my-agent
  q add ./my-agent
  q claude my-agent
`);
}

function printInstallHelp(): void {
  console.log(`q install — install natively into Claude Code, Codex, or both

Usage:  q install [claude|codex] <source> [user|project] [--name <name>]

Installs an agent, skill, or plugin directly into the harness's native config.
This is different from 'q add' which stores in the local registry.

Arguments:
  harness       claude, codex, or omit for both (default: both)
  source        local path, GitHub slug/URL, or installed agent name
  scope         where to install (default: project)
                  project   .claude/ or .codex/ in current directory
                  user      ~/.claude/ or ~/.codex/ (available everywhere)

Options:
  --name <n>    Override the installed name

Examples:
  q install ./my-agent                              Both harnesses, project scope
  q install codex ./my-agent                        Codex only
  q install ./my-agent user                         Both harnesses, user scope
  q install codex ./my-agent user                   Codex only, user scope
  q install examples/plugins/frontend-design        Raw plugin (no agent.spec needed)
  q install anthropics/claude-code/tree/main/plugins/frontend-design/skills/frontend-design
`);
}

function printUninstallHelp(): void {
  console.log(`q uninstall — remove a native install from Claude Code, Codex, or both

Usage:  q uninstall [claude|codex] <name>

Removes a previously installed agent/plugin using its install manifest.
Searches project-level first, then user-level for Claude Code.

Examples:
  q uninstall frontend-design               Uninstall from both
  q uninstall claude software-engineer       Uninstall from Claude only
  q uninstall codex frontend-design          Uninstall from Codex only
`);
}

function printHarnessHelp(harness: string): void {
  const name = harness === "claude" ? "Claude Code" : "Codex";
  console.log(`q ${harness} — run an agent in ${name}

Usage:  q ${harness} [agent-name] [-p <prompt>] [--cwd <dir>] [...${harness} flags]

Launches ${name} with the agent's configuration projected into
the harness's native format. All config (prompts, skills, hooks, permissions,
MCP servers) is transpiled automatically.

Agent name supports partial matching:
  "software" matches "software-engineer", "web" matches "web-engineer".
If only one agent is installed, it's auto-selected when name is omitted.

You can also point directly at a path or GitHub source instead of a name.

q flags (consumed by q):
  -p, --prompt <text>    Run non-interactively with the given prompt
  --cwd <dir>            Set the working directory for the harness

All other flags are passed through to ${harness} directly.

Examples:
  q ${harness} software-engineer                  Run by name
  q ${harness} software-engineer -p "list skills" Non-interactive
  q ${harness} software-engineer --verbose        --verbose passed to ${harness}
  q ${harness} software-engineer --model opus     --model opus passed to ${harness}
  q ${harness} ./examples/agents/web-engineer     Run from path directly
`);
}


// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
