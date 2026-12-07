import { spawnSync } from "node:child_process";
import { getBooleanFlag, getStringFlag } from "../args";
import { CliError, EXIT_CODES } from "../errors";
import { emitResult, logProgress } from "../format";
import {
  checkCliUpdate,
  CLI_PACKAGE_NAME,
  DEFAULT_UPDATE_REGISTRIES,
} from "../updateCheck";
import type { CommandContext } from "./auth";

export function upgradeHelpText(): string {
  return [
    "用法: csh upgrade [options]   (别名: csh update)",
    "",
    "检查并一键升级 chuangsanhao-cli 到最新版本，同时自动同步内置 csh-assistant Skill。",
    "",
    "选项:",
    "  --check               仅检查是否有新版本，不执行安装",
    "  --force               即使当前已是最新版，也强制重新安装并同步 Skill",
    "  --registry <url>      指定 npm 镜像源（默认优先国内 npmmirror，失败自动回退 npmjs）",
    "  --no-skill-sync       仅升级 CLI，不自动刷新本机 Agent Skill 目录",
    "  --json                输出结构化 JSON",
    "",
    "示例:",
    "  csh upgrade --check --json",
    "  csh upgrade",
    "  csh upgrade --registry https://registry.npmjs.org",
  ].join("\n");
}

function runNpmGlobalInstall(registry: string): {
  ok: boolean;
  stderr: string;
  stdout: string;
} {
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(
    npmBin,
    ["install", "-g", `${CLI_PACKAGE_NAME}@latest`, `--registry=${registry}`],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return {
    ok: res.status === 0,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function runPostUpgradeSkillSync(): boolean {
  const cshBin = process.platform === "win32" ? "csh.cmd" : "csh";
  const res = spawnSync(cshBin, ["skill", "init", "--target", "auto", "--quiet"], {
    encoding: "utf8",
    stdio: "ignore",
  });
  return res.status === 0;
}

export async function runUpgradeCommand(
  ctx: CommandContext,
  cliVersion: string,
): Promise<void> {
  const checkOnly = getBooleanFlag(ctx.args.flags, "check");
  const force = getBooleanFlag(ctx.args.flags, "force");
  const skipSkillSync = getBooleanFlag(ctx.args.flags, "no-skill-sync");
  const customRegistry = getStringFlag(ctx.args.flags, "registry");

  logProgress(ctx.output, "正在检查 chuangsanhao-cli 最新版本...");
  const status = await checkCliUpdate({
    currentVersion: cliVersion,
    force: true,
    registry: customRegistry,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: 6_000,
  });

  if (checkOnly) {
    const lines = status.latestVersion
      ? status.updateAvailable
        ? [
            `发现新版本: v${status.latestVersion}（当前 v${status.currentVersion}）`,
            `更新源: ${status.registry ?? "-"}`,
            "执行 `csh upgrade` 即可一键升级 CLI 并同步最新 Skill。",
          ]
        : [
            `当前已是最新版本: v${status.currentVersion}（远端 v${status.latestVersion}）`,
          ]
      : [
          `当前版本: v${status.currentVersion}`,
          "暂时无法连接 npm 源获取最新版本号，请稍后重试或手动指定 --registry。",
        ];
    emitResult(ctx.output, status, lines);
    return;
  }

  if (!force && status.latestVersion && !status.updateAvailable) {
    emitResult(
      ctx.output,
      {
        ...status,
        upgraded: false,
        skillSynced: false,
      },
      [
        `当前已是最新版本 v${status.currentVersion}，无需升级。`,
        "如需重新同步内置 Skill，可运行 `csh skill init` 或 `csh upgrade --force`。",
      ],
    );
    return;
  }

  const registriesToTry = customRegistry
    ? [customRegistry]
    : status.registry
      ? [
          status.registry,
          ...DEFAULT_UPDATE_REGISTRIES.filter((r) => r !== status.registry),
        ]
      : [...DEFAULT_UPDATE_REGISTRIES];

  let installedRegistry: string | null = null;
  let lastError = "";

  for (const registry of registriesToTry) {
    logProgress(ctx.output, `正在通过 ${registry} 安装 ${CLI_PACKAGE_NAME}@latest ...`);
    const res = runNpmGlobalInstall(registry);
    if (res.ok) {
      installedRegistry = registry;
      break;
    }
    lastError = (res.stderr || res.stdout || "").trim();
  }

  if (!installedRegistry) {
    const manualCmd = `npm i -g ${CLI_PACKAGE_NAME}@latest --registry=${registriesToTry[0]} && csh skill init`;
    throw new CliError(
      `自动升级失败，可能是全局目录权限不足或网络波动。请手动执行：\n  ${manualCmd}${
        lastError ? `\n\n错误详情：${lastError.slice(0, 400)}` : ""
      }`,
      {
        code: "UPGRADE_FAILED",
        exitCode: EXIT_CODES.GENERAL_ERROR,
        details: {
          currentVersion: cliVersion,
          latestVersion: status.latestVersion,
          manualCommand: manualCmd,
        },
      },
    );
  }

  let skillSynced = false;
  if (!skipSkillSync) {
    logProgress(ctx.output, "正在同步最新内置 Skill 到已安装的 AI Agent 目录...");
    skillSynced = runPostUpgradeSkillSync();
  }

  const targetVersion = status.latestVersion ?? "latest";
  emitResult(
    ctx.output,
    {
      upgraded: true,
      fromVersion: cliVersion,
      toVersion: targetVersion,
      registry: installedRegistry,
      skillSynced,
    },
    [
      `升级完成：v${cliVersion} -> v${targetVersion}（来源：${installedRegistry}）`,
      skillSynced
        ? "内置 Skill (csh-assistant) 已同步更新到本机 AI Agent 目录。"
        : "提示：可运行 `csh skill init` 确认本机 AI Agent Skill 已同步。",
    ],
  );
}
