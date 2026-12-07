import { CshClient } from "../client";
import { resolveRuntimeConnection } from "../config";
import { CliError, EXIT_CODES } from "../errors";
import { emitResult, formatFenToYuan } from "../format";
import type { CommandContext } from "./auth";

export function accountHelpText(): string {
  return [
    "用法: csh account <subcommand> [options]",
    "",
    "子命令:",
    "  me       查看当前账号基础信息",
    "  wallet   查看钱包余额、冻结金额与会员概览",
    "  quota    查看改写/检测额度使用情况",
  ].join("\n");
}

function createAuthedClient(ctx: CommandContext): CshClient {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride,
  });
  if (!conn.token) {
    throw new CliError("当前未登录，请先运行 `csh auth login` 或 `csh auth set-token`", {
      code: "UNAUTHORIZED",
      exitCode: EXIT_CODES.AUTH_ERROR,
    });
  }
  return new CshClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: ctx.fetchImpl,
  });
}

export async function runAccountCommand(ctx: CommandContext): Promise<void> {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${accountHelpText()}\n`);
    return;
  }

  const client = createAuthedClient(ctx);

  if (sub === "me") {
    const { data: me } = await client.trpcQuery<Record<string, unknown> | null>(
      "auth.me",
    );
    if (!me) {
      throw new CliError("登录状态已失效，请重新登录", {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR,
      });
    }
    const expiryRaw = me.subscriptionExpiry;
    const expiryDate =
      typeof expiryRaw === "string" || expiryRaw instanceof Date
        ? new Date(expiryRaw)
        : null;
    const hasActiveSubscription = Boolean(
      expiryDate && !Number.isNaN(expiryDate.getTime()) && expiryDate.getTime() > Date.now(),
    );
    emitResult(
      ctx.output,
      {
        ...me,
        hasActiveSubscription,
        packagesUrl: `${client.baseUrl}/payment/packages`,
      },
      [
        `用户 ID: ${String(me.id ?? "-")}`,
        `名称: ${String(me.name || me.username || "-")}`,
        `邮箱: ${String(me.email || "-")}`,
        `角色: ${String(me.role || "user")}`,
        `会员状态: ${
          hasActiveSubscription && expiryDate
            ? `有效（到期 ${expiryDate.toLocaleString("zh-CN")}，有效期内降AI/降重免费）`
            : `未开通或已过期（非会员按千字扣钱包；开通会员套餐：${client.baseUrl}/payment/packages）`
        }`,
      ],
    );
    return;
  }

  if (sub === "wallet") {
    const { data } = await client.trpcQuery<Record<string, unknown>>(
      "wallet.overview",
    );
    const wallet =
      data && typeof data === "object" && "wallet" in data
        ? ((data.wallet as Record<string, unknown>) ?? {})
        : (data ?? {});
    const availableFen = wallet.availableFen ?? data?.availableFen;
    const frozenFen = wallet.frozenFen ?? data?.frozenFen;
    const payload = {
      ...data,
      rechargeUrl: `${client.baseUrl}/payment/wallet`,
      packagesUrl: `${client.baseUrl}/payment/packages`,
    };
    emitResult(ctx.output, payload, [
      `可用余额: ${formatFenToYuan(availableFen)}`,
      `冻结金额: ${formatFenToYuan(frozenFen)}`,
      `账户状态: ${String(wallet.status ?? data?.status ?? "active")}`,
      `官网充值: ${payload.rechargeUrl}`,
      `套餐购买: ${payload.packagesUrl}`,
    ]);
    return;
  }

  if (sub === "quota") {
    const { data } = await client.requestJson<{
      success?: boolean;
      data?: Record<string, unknown>;
    }>("/api/rewrite/quota");
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [
      `改写/检测额度快照: ${JSON.stringify(payload)}`,
    ]);
    return;
  }

  throw new CliError(`未知的 account 子命令：${sub}\n\n${accountHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR,
  });
}
