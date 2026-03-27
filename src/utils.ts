import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { JsonishValue } from "./types";

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepMerge<T>(base: T, override: unknown): T {
  if (!isObject(base) || !isObject(override)) {
    return (override as T) ?? base;
  }

  const merged: Record<string, unknown> = { ...base };

  for (const [key, value] of Object.entries(override)) {
    const current = merged[key];
    if (isObject(current) && isObject(value)) {
      merged[key] = deepMerge(current, value);
      continue;
    }
    merged[key] = value;
  }

  return merged as T;
}

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "agent";
}

export function toArray(value: unknown): string[] {
  if (value == null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => toArray(entry)).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return [];
}

export function assertString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

export function assertObject(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (!isObject(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

export function resolveMaybeRelative(baseDir: string, target: string): string {
  if (target.startsWith("~")) {
    const home = process.env.HOME;
    if (!home) {
      return resolve(baseDir, target);
    }
    if (target === "~") {
      return home;
    }
    return resolve(home, target.slice(2));
  }
  return resolve(baseDir, target);
}

export function findRepoRoot(startDir: string): string | null {
  let current = resolve(startDir);
  while (true) {
    if (existsSync(join(current, ".git"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function formatJsonish(value: JsonishValue): string {
  return JSON.stringify(value, null, 2);
}

export function parseMaybeNumber(value: string): number | string {
  if (/^-?\d+$/.test(value)) {
    return Number(value);
  }
  return value;
}
