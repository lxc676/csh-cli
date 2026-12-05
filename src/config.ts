import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliError, EXIT_CODES } from "./errors";

export const DEFAULT_BASE_URL = "https://c.cpaper.top";

export type CliConfig = {
  baseUrl?: string;
  token?: string;
  account?: string;
  userId?: number;
  userName?: string;
  updatedAt?: string;
};

export function resolveConfigPath(): string {
  const customPath = process.env.CSH_CONFIG_PATH?.trim();
  if (customPath) {
    return path.resolve(customPath);
  }
  return path.join(os.homedir(), ".csh", "config.json");
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized)
  );
}

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new CliError(
      `服务地址不能为空，默认官网为 ${DEFAULT_BASE_URL}，也可通过 --base-url 或 CSH_BASE_URL 指定`,
      {
        code: "BASE_URL_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR,
      },
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CliError(
      `无效的服务地址：${rawUrl}（示例：${DEFAULT_BASE_URL}）`,
      {
        code: "INVALID_BASE_URL",
        exitCode: EXIT_CODES.USAGE_ERROR,
      },
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CliError("服务地址仅支持 http:// 或 https://", {
      code: "INVALID_BASE_URL",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  if (
    parsed.protocol === "http:" &&
    !isLoopbackHostname(parsed.hostname) &&
    process.env.CSH_ALLOW_INSECURE_HTTP !== "1"
  ) {
    throw new CliError(
      `为防止会话令牌明文传输，非本机地址必须使用 https://（收到：${rawUrl}）。如确需内网 HTTP 联调，请显式设置 CSH_ALLOW_INSECURE_HTTP=1。`,
      {
        code: "INSECURE_BASE_URL",
        exitCode: EXIT_CODES.USAGE_ERROR,
      },
    );
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

export function readConfig(): CliConfig {
  const configPath = resolveConfigPath();
  if (!fs.existsSync(configPath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as CliConfig;
  } catch {
    return {};
  }
}

export function writeConfig(next: CliConfig): string {
  const configPath = resolveConfigPath();
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const payload: CliConfig = {
    ...next,
    updatedAt: new Date().toISOString(),
  };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const tempPath = path.join(
    dir,
    `.${path.basename(configPath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  fs.writeFileSync(tempPath, serialized, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(tempPath, 0o600);
  } catch {
    // Ignore chmod failures on non-POSIX filesystems
  }
  fs.renameSync(tempPath, configPath);
  return configPath;
}

export function clearAuthInConfig(): string {
  const current = readConfig();
  return writeConfig({
    baseUrl: current.baseUrl,
  });
}

export function resolveRuntimeConnection(overrides?: {
  baseUrl?: string;
  token?: string;
}): {
  baseUrl: string;
  token?: string;
  configPath: string;
} {
  const stored = readConfig();
  const rawBaseUrl =
    overrides?.baseUrl?.trim() ||
    process.env.CSH_BASE_URL?.trim() ||
    stored.baseUrl?.trim() ||
    DEFAULT_BASE_URL;
  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const token =
    overrides?.token?.trim() ||
    process.env.CSH_TOKEN?.trim() ||
    stored.token?.trim() ||
    undefined;
  return {
    baseUrl,
    token,
    configPath: resolveConfigPath(),
  };
}
