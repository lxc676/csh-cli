import { CshClient } from "../client";
import { resolveRuntimeConnection } from "../config";
import { CliError, EXIT_CODES } from "../errors";
import { emitResult, formatFenToYuan } from "../format";
import type { CommandContext } from "./auth";

export type MembershipSummary = {
  active: boolean;
  expiresAt: string | null;
  remainingMinutes: number;
  remainingLabel: string;
  label: string;
  benefits: string;
  packagesUrl: string;
};

function formatRemainingDuration(totalMinutes: number): string {
  if (totalMinutes <= 0) return "0 分钟";
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const mins = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (mins > 0 && days === 0) parts.push(`${mins} 分钟`);
  return parts.join(" ") || "不足 1 分钟";
}

export function buildMembershipSummary(
  me: Record<string, unknown> | null | undefined,
  baseUrl: string,
): MembershipSummary {
  const packagesUrl = `${baseUrl}/payment/packages`;
  const expiryRaw = me?.subscriptionExpiry;
  const expiryDate =
    typeof expiryRaw === "string" || expiryRaw instanceof Date
      ? new Date(expiryRaw)
      : null;
  const validExpiry =
    expiryDate && !Number.isNaN(expiryDate.getTime()) ? expiryDate : null;
  const remainingMs = validExpiry ? validExpiry.getTime() - Date.now() : 0;
  const active = remainingMs > 0;
  const remainingMinutes = active ? Math.ceil(remainingMs / 60_000) : 0;
  const remainingLabel = active
    ? formatRemainingDuration(remainingMinutes)
    : "已过期或未开通";
  return {
    active,
    expiresAt: validExpiry ? validExpiry.toISOString() : null,
    remainingMinutes,
    remainingLabel,
    label: active
      ? `有效（剩余 ${remainingLabel}，到期 ${validExpiry!.toLocaleString("zh-CN")}）`
      : "未开通或已过期（非会员按千字扣钱包）",
    benefits: active
      ? "有效期内文本与文档降AI/降重免费（不扣钱包余额）"
      : "开通会员时长套餐后，有效期内文本与文档降AI/降重均免费不扣钱包",
    packagesUrl,
  };
}

export function extractWalletOverviewSummary(
  data: Record<string, unknown> | null | undefined,
): {
  availableFen: number;
  frozenFen: number;
  status: string;
} {
  if (!data || typeof data !== "object") {
    return { availableFen: 0, frozenFen: 0, status: "active" };
  }
  const source =
    data.summary && typeof data.summary === "object"
      ? (data.summary as Record<string, unknown>)
      : data.wallet && typeof data.wallet === "object"
        ? (data.wallet as Record<string, unknown>)
        : data;
  const availableFen = Number(source.availableFen ?? data.availableFen ?? 0);
  const directFrozen = source.frozenFen ?? data.frozenFen;
  const frozenFen =
    directFrozen !== undefined && directFrozen !== null
      ? Number(directFrozen)
      : Number(source.cashFrozenFen ?? 0) + Number(source.bonusFrozenFen ?? 0);
  const status = String(source.status ?? data.status ?? "active");
  return {
    availableFen: Number.isFinite(availableFen) ? availableFen : 0,
    frozenFen: Number.isFinite(frozenFen) ? frozenFen : 0,
    status,
  };
}

export function accountHelpText(sub?: string): string {
  switch (sub) {
    case "me":
      return [
        "用法: csh account me [--json]",
        "",
        "查看当前登录账号基础信息与会员状态（hasActiveSubscription / membership）。",
      ].join("\n");
    case "membership":
    case "sub":
    case "subscription":
      return [
        "用法: csh account membership [--json]   (别名: csh account sub)",
        "",
        "查询当前账号的会员时长是否有效、到期时间、剩余时长与免费权益。",
        "注：购买会员时长卡不会改变钱包现金余额，可通过本命令或 `csh account wallet` 直接核验。",
      ].join("\n");
    case "wallet":
      return [
        "用法: csh account wallet [--json]",
        "",
        "一次查看钱包可用余额、冻结金额、交易流水，以及当前会员时长状态（membership）。",
      ].join("\n");
    case "quota":
      return [
        "用法: csh account quota [--json]",
        "",
        "查看当前账号改写/检测滚动窗口字数配额使用快照。",
      ].join("\n");
    default:
      return [
        "用法: csh account <subcommand> [options]",
        "",
        "子命令:",
        "  me           查看当前账号基础信息与会员到期状态",
        "  membership   查看会员时长状态、到期时间、剩余时长与免费权益（别名: sub）",
        "  wallet       查看钱包余额、冻结金额与会员时长状态总览",
        "  quota        查看改写/检测滚动字数额度使用情况",
        "",
        "提示: 运行 `csh account <subcommand> --help` 查看具体子命令说明。",
      ].join("\n");
  }
}

function createAuthedClient(ctx: CommandContext): CshClient {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride,
  });
  if (!conn.token) {
    throw new CliError(
      "当前未登录，请先运行 `csh auth qr-login`（微信扫码）、`csh auth login` 或 `csh auth set-token`",
      {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR,
      },
    );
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
    process.stdout.write(`${accountHelpText(ctx.args.positionals[2])}\n`);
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
    const membership = buildMembershipSummary(me, client.baseUrl);
    emitResult(
      ctx.output,
      {
        ...me,
        hasActiveSubscription: membership.active,
        membership,
        packagesUrl: membership.packagesUrl,
      },
      [
        `用户 ID: ${String(me.id ?? "-")}`,
        `名称: ${String(me.name || me.username || "-")}`,
        `邮箱: ${String(me.email || "-")}`,
        `角色: ${String(me.role || "user")}`,
        `会员状态: ${membership.label}`,
        `会员权益: ${membership.benefits}`,
      ],
    );
    return;
  }

  if (sub === "membership" || sub === "sub" || sub === "subscription") {
    const { data: me } = await client.trpcQuery<Record<string, unknown> | null>(
      "auth.me",
    );
    if (!me) {
      throw new CliError("登录状态已失效，请重新登录", {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR,
      });
    }
    const membership = buildMembershipSummary(me, client.baseUrl);
    emitResult(
      ctx.output,
      {
        userId: me.id,
        name: me.name || me.username || null,
        ...membership,
      },
      [
        `账号: ${String(me.name || me.username || me.email || me.id || "-")}`,
        `会员状态: ${membership.label}`,
        `权益说明: ${membership.benefits}`,
        ...(!membership.active
          ? [`开通会员套餐: ${membership.packagesUrl}`]
          : []),
      ],
    );
    return;
  }

  if (sub === "wallet") {
    const { data } = await client.trpcQuery<Record<string, unknown>>(
      "wallet.overview",
    );
    const meRes = await client
      .trpcQuery<Record<string, unknown> | null>("auth.me")
      .catch(() => null);
    const membership = meRes?.data
      ? buildMembershipSummary(meRes.data, client.baseUrl)
      : undefined;
    const walletSummary = extractWalletOverviewSummary(data);
    const payload = {
      ...data,
      availableFen: walletSummary.availableFen,
      frozenFen: walletSummary.frozenFen,
      status: walletSummary.status,
      ...(membership ? { membership, hasActiveSubscription: membership.active } : {}),
      rechargeUrl: `${client.baseUrl}/payment/wallet`,
      packagesUrl: `${client.baseUrl}/payment/packages`,
    };
    emitResult(ctx.output, payload, [
      `可用余额: ${formatFenToYuan(walletSummary.availableFen)}`,
      `冻结金额: ${formatFenToYuan(walletSummary.frozenFen)}`,
      `账户状态: ${walletSummary.status}`,
      ...(membership
        ? [
            `会员状态: ${membership.label}`,
            `会员权益: ${membership.benefits}`,
          ]
        : []),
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
