import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CshClient } from "../client";
import {
  DEFAULT_BASE_URL,
  resolveConfigPath,
  resolveRuntimeConnection,
} from "../config";
import { buildRechargeLinks } from "../errors";
import { emitResult, formatFenToYuan } from "../format";
import { checkCliUpdate } from "../updateCheck";
import {
  buildMembershipSummary,
  extractWalletOverviewSummary,
  type MembershipSummary,
} from "./account";
import type { CommandContext } from "./auth";
import { BUNDLED_SKILL_NAME, resolveBundledSkillDir } from "./skill";

export function doctorHelpText(): string {
  return [
    "用法: csh doctor [options]",
    "",
    "一键诊断 CLI 版本、官网连通性、登录态、会员时长、钱包余额与本机 Skill 安装状态。",
  ].join("\n");
}

export async function runDoctorCommand(
  ctx: CommandContext,
  cliVersion: string,
): Promise<void> {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride,
  });
  const configPath = resolveConfigPath();
  const configExists = fs.existsSync(configPath);
  const links = buildRechargeLinks(conn.baseUrl);

  const client = new CshClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: ctx.fetchImpl,
  });

  let reachable = false;
  let authenticated = false;
  let user: Record<string, unknown> | null = null;
  let membership: MembershipSummary | null = null;
  let walletSummary: {
    availableFen: number;
    frozenFen: number;
    status: string;
  } | null = null;
  let connectivityError: string | null = null;

  try {
    const { data: me } = await client.trpcQuery<Record<string, unknown> | null>(
      "auth.me",
      undefined,
      10_000,
    );
    reachable = true;
    if (me) {
      authenticated = true;
      user = me;
      membership = buildMembershipSummary(me, conn.baseUrl);
      const walletRes = await client
        .trpcQuery<Record<string, unknown>>("wallet.overview", undefined, 10_000)
        .catch(() => null);
      if (walletRes?.data) {
        walletSummary = extractWalletOverviewSummary(walletRes.data);
      }
    }
  } catch (error) {
    connectivityError =
      error instanceof Error ? error.message : String(error);
  }

  let bundledSkillDir: string | null = null;
  try {
    bundledSkillDir = resolveBundledSkillDir();
  } catch {
    bundledSkillDir = null;
  }

  const skillTargets = [
    { name: "agents", dir: path.join(os.homedir(), ".agents", "skills", BUNDLED_SKILL_NAME) },
    { name: "claude", dir: path.join(os.homedir(), ".claude", "skills", BUNDLED_SKILL_NAME) },
    { name: "cursor", dir: path.join(os.homedir(), ".cursor", "skills", BUNDLED_SKILL_NAME) },
    { name: "codex", dir: path.join(os.homedir(), ".codex", "skills", BUNDLED_SKILL_NAME) },
  ].map((item) => ({
    ...item,
    installed: fs.existsSync(path.join(item.dir, "SKILL.md")),
  }));

  const updateInfo = await checkCliUpdate({
    currentVersion: cliVersion,
    force: true,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: 3_000,
  });

  const report = {
    cliVersion,
    latestVersion: updateInfo.latestVersion,
    updateAvailable: updateInfo.updateAvailable,
    upgradeCommand: updateInfo.upgradeCommand,
    nodeVersion: process.version,
    defaultBaseUrl: DEFAULT_BASE_URL,
    baseUrl: conn.baseUrl,
    configPath,
    configExists,
    hasToken: Boolean(conn.token),
    reachable,
    connectivityError,
    authenticated,
    user,
    hasActiveSubscription: membership?.active ?? false,
    membership,
    wallet: walletSummary,
    ...links,
    bundledSkillDir,
    skillTargets,
  };

  const lines = [
    `CLI 版本: v${cliVersion} (Node ${process.version})${
      updateInfo.updateAvailable && updateInfo.latestVersion
        ? ` → 发现新版本 v${updateInfo.latestVersion}（运行 \`csh upgrade\` 一键更新）`
        : updateInfo.latestVersion
          ? "（已是最新）"
          : ""
    }`,
    `目标官网: ${conn.baseUrl}`,
    `配置文件: ${configPath}（${configExists ? "已存在" : "未创建"}）`,
    `官网连通性: ${reachable ? "正常" : `失败（${connectivityError ?? "不可达"}）`}`,
    `登录状态: ${authenticated ? `已登录（${String(user?.name || user?.username || user?.id || "")}）` : "未登录 → 请运行 csh auth qr-login"}`,
    ...(membership ? [`会员状态: ${membership.label}`] : []),
    ...(walletSummary
      ? [
          `钱包余额: ${formatFenToYuan(walletSummary.availableFen)}（充值：${links.rechargeUrl}）`,
        ]
      : []),
    `Skill 安装状态: ${
      skillTargets
        .filter((s) => s.installed)
        .map((s) => s.name)
        .join(", ") || "尚未安装 → 请运行 csh skill init"
    }`,
  ];

  emitResult(ctx.output, report, lines);
}
