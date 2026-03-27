import type { Harness } from "../types";

export interface InstallManifest {
  harness: Harness;
  name: string;
  source: string;
  installedAt: string;
  files: string[];
  directories: string[];
  configPatches: ConfigPatch[];
}

export interface ConfigPatch {
  file: string;
  keys: string[];
}

export interface InstallOptions {
  name?: string;
  dryRun?: boolean;
}

export interface CodexInstallOptions extends InstallOptions {
  codexHome?: string;
  projectDir?: string;
}

export interface ClaudeInstallOptions extends InstallOptions {
  claudeHome?: string;
  projectDir?: string;
}

export interface InstallResult {
  manifest: InstallManifest;
  summary: string[];
}
