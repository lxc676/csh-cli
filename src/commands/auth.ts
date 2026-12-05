import { spawn } from "node:child_process";
import readline from "node:readline";
import {
  clearAuthInConfig,
  DEFAULT_BASE_URL,
  normalizeBaseUrl,
  readConfig,
  resolveConfigPath,
  resolveRuntimeConnection,
  writeConfig,
} from "../config";
import {
  CshClient,
  extractCookieValue,
  getResponseSetCookies,
  SESSION_COOKIE_NAME,
} from "../client";
import {
  getBooleanFlag,
  getNumberFlag,
  getStringFlag,
  type ParsedArgs,
  requireStringFlag,
} from "../args";
import { CliError, EXIT_CODES } from "../errors";
import { emitResult, logProgress, type OutputContext } from "../format";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized)
  );
}

export function validateSafeBrowserUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s|^<>!"'`]/.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.protocol === "https:") {
    return parsed.toString();
  }
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
    return parsed.toString();
  }
  return null;
}

function tryOpenInBrowser(url: string): boolean {
  const safeUrl = validateSafeBrowserUrl(url);
  if (!safeUrl) {
    return false;
  }
  try {
    let command: string;
    let args: string[];
    if (process.platform === "darwin") {
      command = "open";
      args = [safeUrl];
    } else if (process.platform === "win32") {
      // Avoid cmd.exe shell parsing completely to prevent metacharacter injection.
      command = "rundll32.exe";
      args = ["url.dll,FileProtocolHandler", safeUrl];
    } else {
      command = "xdg-open";
      args = [safeUrl];
    }
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function resolveLoginBaseUrl(ctx: CommandContext): string {
  const stored = readConfig();
  const rawBaseUrl =
    ctx.baseUrlOverride ||
    getStringFlag(ctx.args.flags, "base-url") ||
    process.env.CSH_BASE_URL ||
    stored.baseUrl ||
    DEFAULT_BASE_URL;
  return normalizeBaseUrl(rawBaseUrl);
}

export type CommandContext = {
  args: ParsedArgs;
  output: OutputContext;
  baseUrlOverride?: string;
  tokenOverride?: string;
  fetchImpl?: typeof fetch;
};

async function promptSecret(promptText: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new CliError(
      "非交互终端下请通过 --password 或环境变量 CSH_PASSWORD 提供密码",
      {
        code: "PASSWORD_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR,
      },
    );
  }
  return new Promise<string>((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true,
    });
    const mutableRl = rl as readline.Interface & {
      stdoutMuted?: boolean;
      _writeToOutput?: (str: string) => void;
    };
    const origWrite = mutableRl._writeToOutput?.bind(rl);
    mutableRl.stdoutMuted = true;
    mutableRl._writeToOutput = (str: string) => {
      if (mutableRl.stdoutMuted) {
        if (str.includes("\n") || str.includes("\r")) {
          process.stderr.write("\n");
        }
      } else if (origWrite) {
        origWrite(str);
      }
    };
    process.stderr.write(promptText);
    rl.question("", (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

export function authHelpText(): string {
  return [
    "用法: csh auth <subcommand> [options]",
    "",
    "子命令:",
    "  qr-login    微信扫码登录（默认连官网，生成二维码并自动等待扫码完成，支持 --open 打开浏览器）",
    "  qr-create   仅生成微信登录二维码与 loginToken（适合 AI Agent 展示给用户扫码）",
    "  qr-wait     等待指定 loginToken 扫码完成并保存本地登录态（--token）",
    "  login       使用账号密码登录并保存会话令牌到 ~/.csh/config.json",
    "  set-token   直接保存已有会话令牌",
    "  status      检查当前登录状态与官网地址",
    "  logout      退出登录并清除本地令牌",
    "",
    `默认官网地址: ${DEFAULT_BASE_URL}（可用 --base-url 或 CSH_BASE_URL 覆盖）`,
    "",
    "示例:",
    "  csh auth qr-login --open",
    "  csh auth qr-create --json",
    "  csh auth qr-wait --token <loginToken> --json",
    "  csh auth login --account user@example.com",
    "  csh auth status --json",
  ].join("\n");
}

async function waitForWechatQrSession(options: {
  client: CshClient;
  baseUrl: string;
  loginToken: string;
  pollIntervalSec: number;
  timeoutSec: number;
  output: OutputContext;
}) {
  const deadline = Date.now() + options.timeoutSec * 1000;
  while (true) {
    const { data, response } = await options.client.requestJson<{
      success?: boolean;
      status?: string;
      message?: string;
      expiresAt?: string;
      user?: {
        id?: number;
        username?: string | null;
        name?: string | null;
        role?: string;
      };
    }>(
      `/api/auth/wechat/qr/status?token=${encodeURIComponent(options.loginToken)}`,
    );

    if (data.status === "authenticated") {
      const sessionToken = extractCookieValue(
        getResponseSetCookies(response),
        SESSION_COOKIE_NAME,
      );
      if (!sessionToken) {
        throw new CliError(
          "微信扫码已确认，但未收到会话 Cookie（app_session_id），请检查代理配置",
          {
            code: "SESSION_COOKIE_MISSING",
            exitCode: EXIT_CODES.AUTH_ERROR,
          },
        );
      }
      const configPath = writeConfig({
        baseUrl: options.baseUrl,
        token: sessionToken,
        userId: data.user?.id,
        userName: data.user?.name || data.user?.username || undefined,
      });
      return {
        authenticated: true,
        baseUrl: options.baseUrl,
        configPath,
        user: data.user ?? null,
      };
    }

    if (data.status === "expired") {
      throw new CliError(data.message || "登录二维码已过期，请重新生成扫码", {
        code: "QR_EXPIRED",
        exitCode: EXIT_CODES.AUTH_ERROR,
      });
    }

    if (Date.now() >= deadline) {
      throw new CliError(
        `等待微信扫码超时（>${options.timeoutSec}s），请重试或重新生成二维码`,
        {
          code: "QR_TIMEOUT",
          exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
          details: { loginToken: options.loginToken },
        },
      );
    }

    logProgress(options.output, "等待微信扫码确认中...");
    await sleep(options.pollIntervalSec * 1000);
  }
}

export async function runAuthCommand(ctx: CommandContext): Promise<void> {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${authHelpText()}\n`);
    return;
  }

  if (sub === "qr-create") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const { data } = await client.requestJson<{
      success?: boolean;
      loginToken?: string;
      qrCodeUrl?: string;
      expiresAt?: string;
      expireSeconds?: number;
      message?: string;
    }>("/api/auth/wechat/qr/create", { method: "POST" });

    if (!data.loginToken || !data.qrCodeUrl) {
      throw new CliError(data.message || "无法生成微信登录二维码", {
        code: "QR_CREATE_FAILED",
        exitCode: EXIT_CODES.AUTH_ERROR,
      });
    }

    const stored = readConfig();
    writeConfig({ ...stored, baseUrl });

    const payload = {
      baseUrl,
      loginToken: data.loginToken,
      qrCodeUrl: data.qrCodeUrl,
      expiresAt: data.expiresAt ?? null,
      expireSeconds: data.expireSeconds ?? 600,
      loginPageUrl: `${baseUrl}/login`,
    };
    emitResult(ctx.output, payload, [
      "请使用微信扫描以下二维码完成登录：",
      `二维码链接: ${payload.qrCodeUrl}`,
      `登录令牌: ${payload.loginToken}`,
      `有效期至: ${payload.expiresAt ?? "-"}`,
      `扫码后执行: csh auth qr-wait --token ${payload.loginToken}`,
    ]);
    return;
  }

  if (sub === "qr-wait") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const loginToken = requireStringFlag(
      ctx.args.flags,
      "token",
      "由 qr-create 返回的 loginToken",
    );
    const pollIntervalSec = Math.max(
      1,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 2,
    );
    const timeoutSec = Math.max(
      15,
      getNumberFlag(ctx.args.flags, "timeout") ?? 180,
    );
    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const result = await waitForWechatQrSession({
      client,
      baseUrl,
      loginToken,
      pollIntervalSec,
      timeoutSec,
      output: ctx.output,
    });
    emitResult(ctx.output, result, [
      `微信扫码登录成功：${result.user?.name || result.user?.username || result.user?.id || "已登录"}`,
      `官网地址：${result.baseUrl}`,
      `配置已保存：${result.configPath}`,
    ]);
    return;
  }

  if (sub === "qr-login") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const pollIntervalSec = Math.max(
      1,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 2,
    );
    const timeoutSec = Math.max(
      15,
      getNumberFlag(ctx.args.flags, "timeout") ?? 180,
    );
    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const { data } = await client.requestJson<{
      success?: boolean;
      loginToken?: string;
      qrCodeUrl?: string;
      expiresAt?: string;
      message?: string;
    }>("/api/auth/wechat/qr/create", { method: "POST" });

    if (!data.loginToken || !data.qrCodeUrl) {
      throw new CliError(data.message || "无法生成微信登录二维码", {
        code: "QR_CREATE_FAILED",
        exitCode: EXIT_CODES.AUTH_ERROR,
      });
    }

    logProgress(ctx.output, `请用微信打开或扫描二维码登录：${data.qrCodeUrl}`);
    logProgress(ctx.output, `（或访问官网登录页：${baseUrl}/login）`);
    if (getBooleanFlag(ctx.args.flags, "open")) {
      if (tryOpenInBrowser(data.qrCodeUrl)) {
        logProgress(ctx.output, "已尝试在默认浏览器中打开二维码页面。");
      }
    }

    const result = await waitForWechatQrSession({
      client,
      baseUrl,
      loginToken: data.loginToken,
      pollIntervalSec,
      timeoutSec,
      output: ctx.output,
    });
    emitResult(ctx.output, result, [
      `微信扫码登录成功：${result.user?.name || result.user?.username || result.user?.id || "已登录"}`,
      `官网地址：${result.baseUrl}`,
      `配置已保存：${result.configPath}`,
    ]);
    return;
  }

  if (sub === "login") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const account = requireStringFlag(ctx.args.flags, "account", "邮箱或用户名");
    const cliPasswordFlag = getStringFlag(ctx.args.flags, "password");
    if (cliPasswordFlag !== undefined) {
      logProgress(
        ctx.output,
        "[安全提示] 通过 --password 传参可能被记录到终端历史，建议改用交互输入、CSH_PASSWORD 环境变量或微信扫码登录。",
      );
    }
    const password =
      cliPasswordFlag ??
      process.env.CSH_PASSWORD ??
      (await promptSecret("请输入密码: "));
    if (!password) {
      throw new CliError("密码不能为空", {
        code: "PASSWORD_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }

    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const { data, response } = await client.trpcMutation<{
      success: boolean;
      user?: { id?: number; username?: string | null; name?: string | null; role?: string };
    }>("auth.login", { account, password });

    const token = extractCookieValue(
      getResponseSetCookies(response),
      SESSION_COOKIE_NAME,
    );
    if (!token) {
      throw new CliError(
        "登录接口已返回成功，但响应头中未包含会话 Cookie（app_session_id），请检查代理配置",
        {
          code: "SESSION_COOKIE_MISSING",
          exitCode: EXIT_CODES.AUTH_ERROR,
        },
      );
    }

    const configPath = writeConfig({
      baseUrl,
      token,
      account,
      userId: data.user?.id,
      userName: data.user?.name || data.user?.username || account,
    });

    const result = {
      baseUrl,
      configPath,
      user: data.user ?? null,
    };
    emitResult(ctx.output, result, [
      `登录成功：${data.user?.name || data.user?.username || account}（ID: ${data.user?.id ?? "-"}）`,
      `服务地址：${baseUrl}`,
      `配置已保存：${configPath}`,
    ]);
    return;
  }

  if (sub === "set-token") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const token = requireStringFlag(ctx.args.flags, "token", "会话令牌");

    const client = new CshClient({ baseUrl, token, fetchImpl: ctx.fetchImpl });
    const { data: me } = await client.trpcQuery<Record<string, unknown> | null>(
      "auth.me",
    );
    if (!me) {
      throw new CliError("提供的令牌无效或已过期", {
        code: "INVALID_TOKEN",
        exitCode: EXIT_CODES.AUTH_ERROR,
      });
    }
    const configPath = writeConfig({
      baseUrl,
      token,
      userId: typeof me.id === "number" ? me.id : undefined,
      userName:
        typeof me.name === "string"
          ? me.name
          : typeof me.username === "string"
            ? me.username
            : undefined,
    });
    emitResult(ctx.output, { baseUrl, configPath, user: me }, [
      `令牌验证通过并已保存至：${configPath}`,
      `当前用户：${String(me.name || me.username || me.email || me.id || "未知")}`,
    ]);
    return;
  }

  if (sub === "status") {
    const stored = readConfig();
    const configPath = resolveConfigPath();
    let conn: { baseUrl: string; token?: string; configPath: string };
    try {
      conn = resolveRuntimeConnection({
        baseUrl: ctx.baseUrlOverride,
        token: ctx.tokenOverride,
      });
    } catch {
      emitResult(
        ctx.output,
        { authenticated: false, baseUrl: stored.baseUrl ?? null, configPath },
        [`未登录（配置文件：${configPath}）`],
      );
      return;
    }

    if (!conn.token) {
      emitResult(
        ctx.output,
        { authenticated: false, baseUrl: conn.baseUrl, configPath },
        [`未登录，服务地址：${conn.baseUrl}`],
      );
      return;
    }

    const client = new CshClient({
      baseUrl: conn.baseUrl,
      token: conn.token,
      fetchImpl: ctx.fetchImpl,
    });
    const { data: me } = await client.trpcQuery<Record<string, unknown> | null>(
      "auth.me",
    );
    const authenticated = Boolean(me);
    emitResult(
      ctx.output,
      {
        authenticated,
        baseUrl: conn.baseUrl,
        configPath,
        user: me,
      },
      authenticated
        ? [
            `已登录：${String(me?.name || me?.username || me?.email || me?.id)}`,
            `服务地址：${conn.baseUrl}`,
          ]
        : [`会话已失效，请重新运行 csh auth login（服务地址：${conn.baseUrl}）`],
    );
    return;
  }

  if (sub === "logout") {
    try {
      const conn = resolveRuntimeConnection({
        baseUrl: ctx.baseUrlOverride,
        token: ctx.tokenOverride,
      });
      if (conn.token) {
        const client = new CshClient({
          baseUrl: conn.baseUrl,
          token: conn.token,
          fetchImpl: ctx.fetchImpl,
        });
        await client.trpcMutation("auth.logout").catch(() => {});
      }
    } catch {
      // Ignore if not configured yet
    }
    const configPath = clearAuthInConfig();
    emitResult(ctx.output, { loggedOut: true, configPath }, [
      `已退出登录并清除本地令牌（${configPath}）`,
    ]);
    return;
  }

  throw new CliError(`未知的 auth 子命令：${sub}\n\n${authHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR,
  });
}
