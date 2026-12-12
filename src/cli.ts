import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { getBooleanFlag, getStringFlag, parseArgv } from "./args";
import { accountHelpText, runAccountCommand } from "./commands/account";
import { authHelpText, runAuthCommand } from "./commands/auth";
import { detectHelpText, runDetectCommand } from "./commands/detect";
import { doctorHelpText, runDoctorCommand } from "./commands/doctor";
import { rewriteHelpText, runRewriteCommand } from "./commands/rewrite";
import { runSkillCommand, skillHelpText } from "./commands/skill";
import { runSurveyCommand, surveyHelpText } from "./commands/survey";
import { runUpgradeCommand, upgradeHelpText } from "./commands/upgrade";
import { DEFAULT_BASE_URL } from "./config";
import { CliError, EXIT_CODES } from "./errors";
import { emitError, type OutputContext } from "./format";
import { maybeNotifyCliUpdate } from "./updateCheck";

export const CLI_VERSION = "0.1.5";

export function rootHelpText(): string {
  return [
    `创三好 CLI (csh / chuangsanhao-cli v${CLI_VERSION}) — 降AI / 降重 / 增加重复率 / 查AI / 问卷工具`,
    "",
    "用法: csh <group> <subcommand> [options]",
    "",
    "命令组:",
    "  auth       微信扫码登录、账号密码登录与令牌管理",
    "  account    查看当前用户信息、钱包余额与额度",
    "  rewrite    降AI / 降重 / 增加重复率（文本流式改写、文档改写与参考文献增重）",
    "  detect     查AI / AIGC 检测（文本与文档检测、报告下载）",
    "  survey     问卷工具（导入解析、诊断、AI生成/定制、报价下单、答卷导出）",
    "  skill      一键安装或管理内置 AI Agent Skill（csh-assistant）",
    "  doctor     一键诊断网络连通性、登录态、余额、版本与 Skill 状态",
    "  upgrade    检查并一键升级 CLI 到最新版本（同时同步内置 Skill）",
    "",
    "全局选项:",
    "  --json                 以结构化 JSON 输出到 stdout（推荐 AI Agent 使用）",
    "  --quiet                静默进度日志（不向 stderr 输出进度）",
    `  --base-url <url>       覆盖默认官网地址（默认 ${DEFAULT_BASE_URL}，或用 CSH_BASE_URL）`,
    "  --token <token>        覆盖本地会话令牌（也可用环境变量 CSH_TOKEN）",
    "  -h, --help             查看帮助",
    "  -v, --version          查看版本号",
    "",
    "快速上手:",
    "  csh auth qr-login --open",
    "  csh skill init",
    "  csh doctor",
    "  csh rewrite --help",
    "  csh detect --help",
    "  csh survey --help",
  ].join("\n");
}

export async function runCli(
  argv: string[],
  options: { fetchImpl?: typeof fetch } = {},
): Promise<number> {
  const args = parseArgv(argv);
  const output: OutputContext = {
    json: getBooleanFlag(args.flags, "json"),
    quiet: getBooleanFlag(args.flags, "quiet"),
  };

  try {
    if (getBooleanFlag(args.flags, "version")) {
      process.stdout.write(`${CLI_VERSION}\n`);
      return EXIT_CODES.OK;
    }

    const group = args.positionals[0];
    const wantsHelp = getBooleanFlag(args.flags, "help");
    if (!group || group === "help" || wantsHelp) {
      const helpByGroup: Record<string, (sub?: string) => string> = {
        auth: authHelpText,
        account: accountHelpText,
        rewrite: rewriteHelpText,
        detect: detectHelpText,
        survey: surveyHelpText,
        skill: skillHelpText,
        doctor: doctorHelpText,
        upgrade: upgradeHelpText,
        update: upgradeHelpText,
      };
      const targetGroup =
        group === "help" ? args.positionals[1] : group;
      const targetSub =
        group === "help" ? args.positionals[2] : args.positionals[1];
      const text =
        targetGroup && targetGroup in helpByGroup
          ? helpByGroup[targetGroup](targetSub)
          : rootHelpText();
      process.stdout.write(`${text}\n`);
      return EXIT_CODES.OK;
    }

    const ctx = {
      args,
      output,
      baseUrlOverride: getStringFlag(args.flags, "base-url"),
      tokenOverride: getStringFlag(args.flags, "token"),
      fetchImpl: options.fetchImpl,
    };

    let exitCode = EXIT_CODES.OK;
    switch (group) {
      case "auth":
        await runAuthCommand(ctx);
        break;
      case "account":
        await runAccountCommand(ctx);
        break;
      case "rewrite":
        await runRewriteCommand(ctx);
        break;
      case "detect":
        await runDetectCommand(ctx);
        break;
      case "survey":
        await runSurveyCommand(ctx);
        break;
      case "skill":
        await runSkillCommand(ctx);
        break;
      case "doctor":
        await runDoctorCommand(ctx, CLI_VERSION);
        break;
      case "upgrade":
      case "update":
        await runUpgradeCommand(ctx, CLI_VERSION);
        break;
      default:
        throw new CliError(`未知命令组 "${group}"，请运行 \`csh --help\` 查看用法`, {
          code: "UNKNOWN_COMMAND",
          exitCode: EXIT_CODES.USAGE_ERROR,
        });
    }
    await maybeNotifyCliUpdate({
      currentVersion: CLI_VERSION,
      quiet: output.quiet,
      commandGroup: group,
      hasCustomFetch: Boolean(options.fetchImpl),
    });
    return exitCode;
  } catch (error) {
    return emitError(output, error);
  }
}

function isDirectCliExecution(): boolean {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(fileURLToPath(import.meta.url)) ===
      fs.realpathSync(process.argv[1])
    );
  } catch {
    return fileURLToPath(import.meta.url) === process.argv[1];
  }
}

if (isDirectCliExecution()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
