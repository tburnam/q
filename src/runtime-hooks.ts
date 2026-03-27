import type { JsonishValue } from "./types";
import { deepMerge, isObject } from "./utils";

import {
  ALL_CLAUDE_HOOK_EVENTS,
  ALL_CODEX_HOOK_EVENTS,
} from "./field-map";

const KNOWN_HOOK_EVENT_KEYS = new Set<string>(ALL_CLAUDE_HOOK_EVENTS);

const KNOWN_CODEX_HOOK_EVENT_KEYS = new Set<string>(ALL_CODEX_HOOK_EVENTS);

const ROOT_HOOK_RESERVED_KEYS = new Set([
  "before_run",
  "after_run",
  "claude",
  "codex",
  "notify",
]);

const CODEX_HOOK_RESERVED_KEYS = new Set(["notify"]);

type HookPayload = Record<string, JsonishValue>;

interface RuntimeTokenContext {
  bundleRoot: string;
  claudePluginRoot?: string;
  codexHome?: string;
}

export interface LifecycleHookContext extends RuntimeTokenContext {
  cwd: string;
  harness: string;
  agentName: string;
  exitCode?: number;
}

interface ExecutableHook {
  argv?: string[];
  shell?: string;
  env?: Record<string, string>;
  cwd?: string;
}

export function rewriteRuntimeTokens(
  value: string,
  context: RuntimeTokenContext,
): string {
  let rewritten = value
    .replaceAll("${AGENT_BUNDLE_ROOT}", context.bundleRoot)
    .replaceAll("${Q_BUNDLE_ROOT}", context.bundleRoot)
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", context.claudePluginRoot ?? context.bundleRoot);

  if (context.codexHome) {
    rewritten = rewritten
      .replaceAll("${CODEX_HOME}", context.codexHome)
      .replaceAll("${Q_CODEX_HOME}", context.codexHome)
      .replaceAll("${AGENT_CODEX_HOME}", context.codexHome);
  }

  return rewritten;
}

export function rewriteRuntimeTokensInJsonish(
  value: JsonishValue,
  context: RuntimeTokenContext,
): JsonishValue {
  if (typeof value === "string") {
    return rewriteRuntimeTokens(value, context);
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      rewriteRuntimeTokensInJsonish(entry as JsonishValue, context)
    );
  }
  if (!isObject(value)) {
    return value;
  }

  const rewritten: Record<string, JsonishValue> = {};
  for (const [key, child] of Object.entries(value)) {
    rewritten[key] = rewriteRuntimeTokensInJsonish(
      child as JsonishValue,
      context,
    );
  }
  return rewritten;
}

export function extractClaudeHooks(
  value: JsonishValue | undefined,
  context: RuntimeTokenContext,
  explicit: JsonishValue | undefined = undefined,
): JsonishValue | undefined {
  return extractHarnessHooks(
    value,
    explicit,
    context,
    {
      harness: "claude",
      sharedAllowPascalCaseEvents: true,
    },
  );
}

export function extractCodexHooks(
  value: JsonishValue | undefined,
  context: RuntimeTokenContext,
  explicit: JsonishValue | undefined = undefined,
): JsonishValue | undefined {
  return extractHarnessHooks(
    value,
    explicit,
    context,
    {
      harness: "codex",
      sharedAllowedEvents: KNOWN_CODEX_HOOK_EVENT_KEYS,
      nestedReservedKeys: CODEX_HOOK_RESERVED_KEYS,
    },
  );
}

export function extractCodexNotifyCommand(
  value: JsonishValue | undefined,
  context: RuntimeTokenContext,
): string[] | undefined {
  if (!value || !isObject(value)) {
    return undefined;
  }

  const candidate =
    isObject(value.codex) && (value.codex as Record<string, unknown>).notify != null
      ? (value.codex as Record<string, unknown>).notify
      : value.notify;

  if (candidate == null) {
    return undefined;
  }

  return normalizeNotifyCommand(candidate, context);
}

export function extractLifecycleHooks(
  value: JsonishValue | undefined,
  phase: "before_run" | "after_run",
  context: RuntimeTokenContext,
): ExecutableHook[] {
  if (!value || !isObject(value)) {
    return [];
  }

  return normalizeExecutableHooks(value[phase], context);
}

export function runLifecycleHooks(
  hooks: ExecutableHook[],
  context: LifecycleHookContext,
): number {
  for (const hook of hooks) {
    const env = buildHookEnv(context, hook.env);
    const proc = Bun.spawnSync({
      cmd: hook.argv ?? [process.env.SHELL ?? "/bin/sh", "-lc", hook.shell ?? ""],
      cwd: hook.cwd ?? context.cwd,
      env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });

    if (proc.exitCode !== 0) {
      return proc.exitCode;
    }
  }

  return 0;
}

function buildHookEnv(
  context: LifecycleHookContext,
  envOverrides?: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {
    ...process.env,
    AGENT_BUNDLE_ROOT: context.bundleRoot,
    Q_BUNDLE_ROOT: context.bundleRoot,
    CLAUDE_PLUGIN_ROOT: context.claudePluginRoot ?? context.bundleRoot,
    Q_HARNESS: context.harness,
    Q_AGENT_NAME: context.agentName,
    ...envOverrides,
  };

  if (context.codexHome) {
    env.CODEX_HOME = context.codexHome;
    env.Q_CODEX_HOME = context.codexHome;
  }

  if (context.exitCode != null) {
    env.Q_EXIT_CODE = String(context.exitCode);
  }

  return env;
}

function normalizeNotifyCommand(
  value: unknown,
  context: RuntimeTokenContext,
): string[] {
  if (typeof value === "string") {
    return [process.env.SHELL ?? "/bin/sh", "-lc", rewriteRuntimeTokens(value, context)];
  }

  if (Array.isArray(value)) {
    if (!value.every((entry) => typeof entry === "string")) {
      throw new Error("Codex notify must be a single argv array or shell command string");
    }
    return value.map((entry) => rewriteRuntimeTokens(entry, context));
  }

  if (isObject(value)) {
    if (Array.isArray(value.argv)) {
      const argv = value.argv.filter((entry): entry is string => typeof entry === "string");
      if (argv.length === 0) {
        throw new Error("Codex notify argv cannot be empty");
      }
      return argv.map((entry) => rewriteRuntimeTokens(entry, context));
    }

    if (typeof value.command === "string") {
      const args = Array.isArray(value.args)
        ? value.args.filter((entry): entry is string => typeof entry === "string")
        : [];
      if (args.length > 0) {
        return [
          rewriteRuntimeTokens(value.command, context),
          ...args.map((entry) => rewriteRuntimeTokens(entry, context)),
        ];
      }
      return [
        process.env.SHELL ?? "/bin/sh",
        "-lc",
        rewriteRuntimeTokens(value.command, context),
      ];
    }
  }

  throw new Error("Unsupported Codex notify hook format");
}

function extractHarnessHooks(
  value: JsonishValue | undefined,
  explicit: JsonishValue | undefined,
  context: RuntimeTokenContext,
  options: {
    harness: "claude" | "codex";
    sharedAllowedEvents?: Set<string>;
    sharedAllowPascalCaseEvents?: boolean;
    nestedReservedKeys?: Set<string>;
  },
): JsonishValue | undefined {
  const shared = normalizeHookPayload(value, {
    reservedKeys: ROOT_HOOK_RESERVED_KEYS,
    allowedEvents: options.sharedAllowedEvents,
    allowPascalCaseEvents: options.sharedAllowPascalCaseEvents,
  });
  const nested =
    value && isObject(value) && isObject(value[options.harness])
      ? normalizeHookPayload(value[options.harness] as JsonishValue, {
          reservedKeys: options.nestedReservedKeys,
          allowPascalCaseEvents: true,
        })
      : undefined;
  const override = normalizeHookPayload(explicit, {
    allowPascalCaseEvents: true,
  });
  const merged = mergeHookPayloads(shared, nested, override);
  if (!merged) {
    return undefined;
  }
  return rewriteRuntimeTokensInJsonish(merged, context);
}

function normalizeHookPayload(
  value: JsonishValue | undefined,
  options: {
    reservedKeys?: Set<string>;
    allowedEvents?: Set<string>;
    allowPascalCaseEvents?: boolean;
  },
): HookPayload | undefined {
  if (!value || !isObject(value)) {
    return undefined;
  }

  const payload: HookPayload = {};
  let hookMap: HookPayload = {};

  for (const [key, child] of Object.entries(value)) {
    if (options.reservedKeys?.has(key)) {
      continue;
    }

    if (key === "hooks" && isObject(child)) {
      hookMap = mergeHookMaps(
        hookMap,
        extractHookMapEntries(child, options),
      );
      continue;
    }

    if (isHookEventEntry(key, child, options)) {
      hookMap[key] = child as JsonishValue;
      continue;
    }

    payload[key] = child as JsonishValue;
  }

  if (Object.keys(hookMap).length === 0) {
    return undefined;
  }

  payload.hooks = hookMap;
  return payload;
}

function extractHookMapEntries(
  value: Record<string, unknown>,
  options: {
    allowedEvents?: Set<string>;
    allowPascalCaseEvents?: boolean;
  },
): HookPayload {
  const payload: HookPayload = {};
  for (const [key, child] of Object.entries(value)) {
    if (isHookEventEntry(key, child, options)) {
      payload[key] = child as JsonishValue;
    }
  }
  return payload;
}

function isHookEventEntry(
  key: string,
  value: unknown,
  options: {
    allowedEvents?: Set<string>;
    allowPascalCaseEvents?: boolean;
  },
): boolean {
  if (!Array.isArray(value)) {
    return false;
  }

  if (options.allowedEvents) {
    return options.allowedEvents.has(key);
  }

  return KNOWN_HOOK_EVENT_KEYS.has(key) || (
    options.allowPascalCaseEvents === true &&
    /^[A-Z]/.test(key)
  );
}

function mergeHookPayloads(
  ...payloads: Array<HookPayload | undefined>
): HookPayload | undefined {
  const merged: HookPayload = {};

  for (const payload of payloads) {
    if (!payload) {
      continue;
    }

    for (const [key, child] of Object.entries(payload)) {
      if (key === "hooks" && isObject(child)) {
        const current = isObject(merged.hooks) ? merged.hooks as HookPayload : {};
        merged.hooks = mergeHookMaps(current, child as HookPayload);
        continue;
      }

      const current = merged[key];
      if (isObject(current) && isObject(child)) {
        merged[key] = deepMerge(current, child) as JsonishValue;
        continue;
      }

      merged[key] = child as JsonishValue;
    }
  }

  return isObject(merged.hooks) && Object.keys(merged.hooks).length > 0
    ? merged
    : undefined;
}

function mergeHookMaps(
  base: HookPayload,
  override: HookPayload,
): HookPayload {
  const merged: HookPayload = { ...base };

  for (const [eventName, value] of Object.entries(override)) {
    const current = merged[eventName];
    if (Array.isArray(current) && Array.isArray(value)) {
      merged[eventName] = [...current, ...value] as JsonishValue;
      continue;
    }
    if (isObject(current) && isObject(value)) {
      merged[eventName] = deepMerge(current, value) as JsonishValue;
      continue;
    }
    merged[eventName] = value;
  }

  return merged;
}

function normalizeExecutableHooks(
  value: unknown,
  context: RuntimeTokenContext,
): ExecutableHook[] {
  if (value == null) {
    return [];
  }

  if (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string")
  ) {
    return [normalizeExecutableHook(value, context)];
  }

  if (Array.isArray(value)) {
    return value.flatMap((entry) => normalizeExecutableHooks(entry, context));
  }

  return [normalizeExecutableHook(value, context)];
}

function normalizeExecutableHook(
  value: unknown,
  context: RuntimeTokenContext,
): ExecutableHook {
  if (typeof value === "string") {
    return { shell: rewriteRuntimeTokens(value, context) };
  }

  if (Array.isArray(value)) {
    const argv = value.filter((entry): entry is string => typeof entry === "string");
    if (argv.length === 0) {
      throw new Error("Hook argv cannot be empty");
    }
    return {
      argv: argv.map((entry) => rewriteRuntimeTokens(entry, context)),
    };
  }

  if (!isObject(value)) {
    throw new Error("Unsupported hook command format");
  }

  if (Array.isArray(value.argv)) {
    const argv = value.argv.filter((entry): entry is string => typeof entry === "string");
    if (argv.length === 0) {
      throw new Error("Hook argv cannot be empty");
    }
    return {
      argv: argv.map((entry) => rewriteRuntimeTokens(entry, context)),
      cwd:
        typeof value.cwd === "string"
          ? rewriteRuntimeTokens(value.cwd, context)
          : undefined,
      env: normalizeHookEnv(value.env, context),
    };
  }

  if (typeof value.command !== "string") {
    throw new Error("Hook object must include command or argv");
  }

  const args = Array.isArray(value.args)
    ? value.args.filter((entry): entry is string => typeof entry === "string")
    : [];
  const command = rewriteRuntimeTokens(value.command, context);

  return {
    argv: args.length > 0
      ? [command, ...args.map((entry) => rewriteRuntimeTokens(entry, context))]
      : undefined,
    shell: args.length === 0 ? command : undefined,
    cwd:
      typeof value.cwd === "string"
        ? rewriteRuntimeTokens(value.cwd, context)
        : undefined,
    env: normalizeHookEnv(value.env, context),
  };
}

function normalizeHookEnv(
  value: unknown,
  context: RuntimeTokenContext,
): Record<string, string> | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const env: Record<string, string> = {};
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string") {
      env[key] = rewriteRuntimeTokens(child, context);
    }
  }

  return Object.keys(env).length > 0 ? env : undefined;
}
