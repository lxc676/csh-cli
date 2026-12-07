import fs from "node:fs";
import path from "node:path";
import { CliError, EXIT_CODES } from "./errors";

export type ParsedArgs = {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
};

const BOOLEAN_FLAGS = new Set([
  "help",
  "version",
  "json",
  "quiet",
  "wait",
  "stdin",
  "open",
  "check",
  "force",
  "no-skill-sync",
  "structure-only",
  "drafts-only",
  "no-proposal",
  "no-local-scale",
]);

export function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  const recordFlag = (key: string, value: string | boolean) => {
    const existing = flags[key];
    if (existing === undefined) {
      flags[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(String(value));
    } else {
      flags[key] = [String(existing), String(value)];
    }
  };

  let stopOptions = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (stopOptions) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      stopOptions = true;
      continue;
    }
    if (token.startsWith("--") && token.length > 2) {
      const eqIndex = token.indexOf("=");
      if (eqIndex !== -1) {
        const key = token.slice(2, eqIndex);
        const value = token.slice(eqIndex + 1);
        recordFlag(key, value);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (BOOLEAN_FLAGS.has(key)) {
          recordFlag(key, true);
        } else if (next !== undefined) {
          recordFlag(key, next);
          i += 1;
        } else {
          recordFlag(key, true);
        }
      }
      continue;
    }
    if (token === "-h") {
      recordFlag("help", true);
      continue;
    }
    if (token === "-v") {
      recordFlag("version", true);
      continue;
    }
    if (token === "-o" && argv[i + 1] !== undefined) {
      recordFlag("out", argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === "-f" && argv[i + 1] !== undefined) {
      recordFlag("file", argv[i + 1]);
      i += 1;
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags };
}

export function getStringFlag(
  flags: ParsedArgs["flags"],
  ...names: string[]
): string | undefined {
  for (const name of names) {
    const value = flags[name];
    if (typeof value === "string") {
      return value;
    }
    if (Array.isArray(value) && value.length > 0) {
      return value[value.length - 1];
    }
  }
  return undefined;
}

export function getBooleanFlag(
  flags: ParsedArgs["flags"],
  ...names: string[]
): boolean {
  for (const name of names) {
    const value = flags[name];
    if (value === true) return true;
    if (typeof value === "string") {
      const lowered = value.trim().toLowerCase();
      if (lowered === "true" || lowered === "1" || lowered === "yes") {
        return true;
      }
      if (lowered === "false" || lowered === "0" || lowered === "no") {
        return false;
      }
    }
  }
  return false;
}

export function getNumberFlag(
  flags: ParsedArgs["flags"],
  ...names: string[]
): number | undefined {
  const raw = getStringFlag(flags, ...names);
  if (raw === undefined) return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new CliError(`参数 --${names[0]} 必须是有效数字，收到：${raw}`, {
      code: "INVALID_NUMBER",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  return num;
}

export function requireStringFlag(
  flags: ParsedArgs["flags"],
  name: string,
  description: string,
  aliases: string[] = [],
): string {
  const value = getStringFlag(flags, name, ...aliases)?.trim();
  if (!value) {
    throw new CliError(`缺少必填参数 --${name}（${description}）`, {
      code: "MISSING_ARGUMENT",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  return value;
}

export async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new CliError("标准输入为空，请通过管道传入内容或使用 --text / --file", {
      code: "EMPTY_STDIN",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readTextInput(flags: ParsedArgs["flags"]): Promise<string> {
  const inlineText = getStringFlag(flags, "text");
  if (inlineText !== undefined) {
    return inlineText;
  }
  const filePath = getStringFlag(flags, "file");
  if (filePath) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new CliError(`文件不存在：${resolved}`, {
        code: "FILE_NOT_FOUND",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    return fs.readFileSync(resolved, "utf8");
  }
  if (getBooleanFlag(flags, "stdin")) {
    return readStdinText();
  }
  throw new CliError("请通过 --text <内容>、--file <路径> 或 --stdin 提供文本内容", {
    code: "TEXT_REQUIRED",
    exitCode: EXIT_CODES.USAGE_ERROR,
  });
}

export function readJsonFile<T = Record<string, unknown>>(filePath: string): T {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new CliError(`JSON 文件不存在：${resolved}`, {
      code: "FILE_NOT_FOUND",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  try {
    return JSON.parse(fs.readFileSync(resolved, "utf8")) as T;
  } catch (error) {
    throw new CliError(
      `无法解析 JSON 文件 ${resolved}：${error instanceof Error ? error.message : String(error)}`,
      {
        code: "INVALID_JSON_FILE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      },
    );
  }
}

export function writeOutputFile(filePath: string, content: string | Buffer): string {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, content);
  return resolved;
}
