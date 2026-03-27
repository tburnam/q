import {
  cpSync,
  existsSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import type { RegistryEntry, RegistryFile, StorageLevel } from "./types";
import { findRepoRoot, slugify } from "./utils";

function uniqueSlug(packagesDir: string, name: string, existingSlug?: string): string {
  let slug = slugify(name);
  if (existingSlug === slug) return slug;
  let candidate = slug;
  let counter = 1;
  while (existsSync(join(packagesDir, candidate))) {
    candidate = `${slug}-${counter}`;
    counter++;
  }
  return candidate;
}

const REGISTRY_VERSION = 1;

export function getRegistryRoot(cwd: string, level?: StorageLevel): string {
  // Intentional: user-level storage always resolves to ~/.qspec/ regardless of
  // Q_HOME or AGENT_HOME. Those env vars override the *project*-level registry
  // location only. User-level config is global by design and should not move
  // when a project overrides its storage root.
  if (level === "user") {
    return join(homedir(), ".qspec");
  }

  // Project level (default)
  if (process.env.Q_HOME) {
    return resolve(process.env.Q_HOME);
  }
  // Deprecated: AGENT_HOME is kept as a fallback
  if (process.env.AGENT_HOME) {
    return resolve(process.env.AGENT_HOME);
  }

  const repoRoot = findRepoRoot(cwd);
  return join(repoRoot ?? cwd, ".qspec");
}

export function ensureRegistry(root: string): void {
  mkdirSync(root, { recursive: true });
  mkdirSync(join(root, "packages"), { recursive: true });
  mkdirSync(join(root, "manifests"), { recursive: true });

  if (!existsSync(join(root, "registry.json"))) {
    writeRegistry(root, {
      version: REGISTRY_VERSION,
      entries: [],
    });
  }
}

export function readRegistry(root: string): RegistryFile {
  ensureRegistry(root);
  return JSON.parse(
    readFileSync(join(root, "registry.json"), "utf8"),
  ) as RegistryFile;
}

export function writeRegistry(root: string, registry: RegistryFile): void {
  writeFileSync(
    join(root, "registry.json"),
    JSON.stringify(registry, null, 2) + "\n",
  );
}

export function upsertBundle(
  root: string,
  specName: string,
  description: string | undefined,
  source: string,
  bundleDir: string,
  specPath: string,
  level: StorageLevel = "project",
  storageMode: "q" | "native" = "q",
): RegistryEntry {
  ensureRegistry(root);

  const registry = readRegistry(root);
  const existingEntry = registry.entries.find((item) => item.name === specName);
  const existingSlug = existingEntry ? basename(existingEntry.bundlePath) : undefined;
  const packageName = uniqueSlug(join(root, "packages"), specName, existingSlug);
  const targetDir = join(root, "packages", packageName);

  removePathIfExists(targetDir);
  cpSync(bundleDir, targetDir, { recursive: true });

  const copiedSpecPath = join(targetDir, basename(specPath));
  const entry: RegistryEntry = {
    name: specName,
    description,
    source,
    addedAt: new Date().toISOString(),
    bundlePath: targetDir,
    specPath: copiedSpecPath,
    level,
    storageMode,
  };

  const filtered = registry.entries.filter((item) => item.name !== specName);
  filtered.push(entry);

  writeRegistry(root, {
    version: REGISTRY_VERSION,
    entries: filtered.sort((left, right) => left.name.localeCompare(right.name)),
  });

  return entry;
}

export function removeBundle(root: string, name: string): boolean {
  const registry = readRegistry(root);
  const entry = registry.entries.find((item) => item.name === name);
  if (!entry) {
    return false;
  }

  removePathIfExists(entry.bundlePath);
  writeRegistry(root, {
    version: REGISTRY_VERSION,
    entries: registry.entries.filter((item) => item.name !== name),
  });

  return true;
}

export function findInstalledBundle(
  root: string,
  name: string,
): RegistryEntry | undefined {
  const registry = readRegistry(root);
  return registry.entries.find((entry) => entry.name === name);
}

export function listInstalledBundles(root: string): RegistryEntry[] {
  return readRegistry(root).entries;
}

export function formatBundlePath(root: string, bundlePath: string): string {
  return relative(root, bundlePath) || ".";
}

export function scanForSpecFiles(targetPath: string): string[] {
  const resolved = resolve(targetPath);
  if (!existsSync(resolved)) {
    return [];
  }

  const results: string[] = [];
  const queue = [resolved];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const stats = statSync(current);

    if (current.endsWith("agent.spec")) {
      results.push(current);
      continue;
    }

    if (!stats.isDirectory()) {
      continue;
    }

    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry === ".git" || entry === "node_modules" || entry === ".qspec" || entry === ".agents") {
        continue;
      }
      queue.push(join(current, entry));
    }
  }

  return results.sort();
}

// ---------------------------------------------------------------------------
// Install manifest persistence — tracks what q installed into native configs
// ---------------------------------------------------------------------------

export function writeInstallManifest(
  root: string,
  name: string,
  manifest: unknown,
): void {
  ensureRegistry(root);
  const manifestPath = join(root, "manifests", `${slugify(name)}.json`);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

export function readInstallManifest(
  root: string,
  name: string,
): unknown | undefined {
  const manifestPath = join(root, "manifests", `${slugify(name)}.json`);
  if (!existsSync(manifestPath)) {
    return undefined;
  }
  return JSON.parse(readFileSync(manifestPath, "utf8"));
}

export function removeInstallManifest(
  root: string,
  name: string,
): boolean {
  const manifestPath = join(root, "manifests", `${slugify(name)}.json`);
  if (!existsSync(manifestPath)) {
    return false;
  }
  unlinkSync(manifestPath);
  return true;
}

// ---------------------------------------------------------------------------

function removePathIfExists(targetPath: string): void {
  if (!existsSync(targetPath)) {
    return;
  }

  const stats = lstatSync(targetPath);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    unlinkSync(targetPath);
    return;
  }

  for (const entry of readdirSync(targetPath)) {
    removePathIfExists(join(targetPath, entry));
  }

  rmdirSync(targetPath);
}
