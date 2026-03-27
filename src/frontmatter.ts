import YAML from "yaml";
import { assertObject } from "./utils";

export interface MarkdownDocument {
  frontmatter: Record<string, unknown>;
  body: string;
}

export function parseMarkdownDocument(contents: string): MarkdownDocument {
  contents = contents.replace(/^\uFEFF/, "");
  contents = contents.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  if (!contents.startsWith("---\n")) {
    return {
      frontmatter: {},
      body: contents.trim(),
    };
  }

  const end = contents.indexOf("\n---\n", 4);
  if (end === -1) {
    return {
      frontmatter: {},
      body: contents.trim(),
    };
  }

  const rawFrontmatter = contents.slice(4, end);
  const body = contents.slice(end + 5).trim();
  const parsed = parseLooseYaml(rawFrontmatter);
  const frontmatter = parsed == null ? {} : assertObject(parsed, "frontmatter");

  return {
    frontmatter,
    body,
  };
}

function parseLooseYaml(rawFrontmatter: string): unknown {
  const parsedByField = parseFrontmatterByField(rawFrontmatter);
  if (Object.keys(parsedByField).length > 0) {
    return parsedByField;
  }
  return YAML.parse(rawFrontmatter);
}

const KNOWN_FRONTMATTER_KEYS = new Set([
  "name",
  "description",
  "tools",
  "disallowedTools",
  "model",
  "permissionMode",
  "maxTurns",
  "skills",
  "mcpServers",
  "hooks",
  "memory",
  "effort",
  "background",
  "isolation",
  "color",
  "allowed-tools",
  "disable-model-invocation",
  "user-invocable",
  "context",
  "agent",
  "argument-hint",
]);

function parseFrontmatterByField(rawFrontmatter: string): Record<string, unknown> {
  const lines = rawFrontmatter.split("\n");
  const result: Record<string, unknown> = {};
  let currentKey: string | undefined;
  let buffer: string[] = [];

  const flush = () => {
    if (!currentKey) {
      return;
    }
    result[currentKey] = parseFieldValue(currentKey, buffer);
    currentKey = undefined;
    buffer = [];
  };

  for (const line of lines) {
    const match = line.match(/^([A-Za-z0-9_-]+):(.*)$/);
    if (match && KNOWN_FRONTMATTER_KEYS.has(match[1])) {
      flush();
      currentKey = match[1];
      buffer.push(match[2].replace(/^ /, ""));
      continue;
    }

    if (currentKey) {
      buffer.push(line);
    }
  }

  flush();
  return result;
}

function parseFieldValue(key: string, lines: string[]): unknown {
  const firstLine = lines[0] ?? "";
  const remainder = lines.slice(1);
  const combined = [firstLine, ...remainder].join("\n").trimEnd();

  const looksStructured =
    firstLine.trim() === "" ||
    firstLine.trim() === "|" ||
    firstLine.trim() === ">" ||
    firstLine.trim().startsWith("[") ||
    firstLine.trim().startsWith("{") ||
    remainder.some((line) => line.startsWith(" ") || line.startsWith("\t"));

  if (!looksStructured) {
    const trimmed = combined.trim();
    // Use YAML.parse to properly handle quoted strings, escape sequences, etc.
    const yamlSnippet = `v: ${trimmed}`;
    try {
      const parsed = YAML.parse(yamlSnippet);
      if (parsed && typeof parsed === "object" && "v" in parsed) {
        return parsed.v;
      }
    } catch {
      // Fall through to raw value
    }
    return trimmed;
  }

  const yamlSnippet = `${key}:${firstLine ? ` ${firstLine}` : ""}${remainder.length > 0 ? `\n${remainder.join("\n")}` : ""}`;
  const parsed = YAML.parse(yamlSnippet);
  return assertObject(parsed, "frontmatter field")[key];
}

export function renderMarkdownDocument(
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const yaml = YAML.stringify(frontmatter).trimEnd();
  return `---\n${yaml}\n---\n\n${body.trim()}\n`;
}
