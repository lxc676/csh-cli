import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getStringFlag } from "../args";
import { CliError, EXIT_CODES } from "../errors";
import { emitResult } from "../format";
import type { CommandContext } from "./auth";

export const BUNDLED_SKILL_NAME = "csh-assistant";

const TARGET_DIRS: Record<string, () => string> = {
  agents: () => path.join(os.homedir(), ".agents", "skills"),
  claude: () => path.join(os.homedir(), ".claude", "skills"),
  cursor: () => path.join(os.homedir(), ".cursor", "skills"),
  codex: () => path.join(os.homedir(), ".codex", "skills"),
};

function resolveAutoDetectedSkillRoots(): string[] {
  const roots = new Set<string>([TARGET_DIRS.agents()]);
  for (const key of ["claude", "cursor", "codex"] as const) {
    const skillRoot = TARGET_DIRS[key]();
    const agentHome = path.dirname(skillRoot);
    if (fs.existsSync(agentHome)) {
      roots.add(skillRoot);
    }
  }
  return Array.from(roots);
}

export function resolveBundledSkillDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const candidates = [
    path.resolve(currentDir, "..", "skills", BUNDLED_SKILL_NAME),
    path.resolve(currentDir, "..", "..", "skills", BUNDLED_SKILL_NAME),
    path.resolve(process.cwd(), "packages", "cli", "skills", BUNDLED_SKILL_NAME),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "SKILL.md"))) {
      return candidate;
    }
  }
  throw new CliError(
    `未找到内置 Skill 目录（预期包含 ${BUNDLED_SKILL_NAME}/SKILL.md）`,
    {
      code: "BUNDLED_SKILL_NOT_FOUND",
      exitCode: EXIT_CODES.GENERAL_ERROR,
    },
  );
}

export function resolveTargetSkillRoots(target: string): string[] {
  const normalized = target.trim().toLowerCase();
  if (normalized === "auto") {
    return resolveAutoDetectedSkillRoots();
  }
  if (normalized === "all") {
    return Object.values(TARGET_DIRS).map((fn) => fn());
  }
  if (normalized in TARGET_DIRS) {
    return [TARGET_DIRS[normalized]()];
  }
  return [path.resolve(target)];
}

function copyDirectoryRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function skillHelpText(): string {
  return [
    "用法: csh skill <subcommand> [options]   (管理内置 AI Agent Skill)",
    "",
    "子命令:",
    "  init     将内置的 csh-assistant Skill 安装到本机 AI Agent 技能目录",
    "  status   检查各常用 Agent 目录下的 Skill 安装状态",
    "  path     打印内置 SKILL.md 路径",
    "  remove   卸载指定目标目录中的 csh-assistant Skill",
    "",
    "参数:",
    "  --target <auto|agents|claude|cursor|codex|all|自定义目录>  默认 auto（自动同步到已安装的 Agent 目录）",
    "",
    "示例:",
    "  csh skill init",
    "  csh skill init --target all",
    "  csh skill status",
  ].join("\n");
}

export async function runSkillCommand(ctx: CommandContext): Promise<void> {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${skillHelpText()}\n`);
    return;
  }

  if (sub === "path") {
    const sourceDir = resolveBundledSkillDir();
    const skillMdPath = path.join(sourceDir, "SKILL.md");
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, dir: sourceDir, skillMdPath },
      [skillMdPath],
    );
    return;
  }

  if (sub === "init") {
    const sourceDir = resolveBundledSkillDir();
    const target = getStringFlag(ctx.args.flags, "target") || "auto";
    const roots = resolveTargetSkillRoots(target);
    const installed: string[] = [];
    for (const root of roots) {
      const dest = path.join(root, BUNDLED_SKILL_NAME);
      fs.rmSync(dest, { recursive: true, force: true });
      copyDirectoryRecursive(sourceDir, dest);
      installed.push(dest);
    }
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, sourceDir, installed },
      [
        `已安装 Skill "${BUNDLED_SKILL_NAME}" 到以下目录：`,
        ...installed.map((dir) => `  - ${dir}`),
        "重启或刷新你的 AI Agent 即可自动识别并使用 `csh` 命令。",
      ],
    );
    return;
  }

  if (sub === "status") {
    const checks = Object.entries(TARGET_DIRS).map(([name, getRoot]) => {
      const dir = path.join(getRoot(), BUNDLED_SKILL_NAME);
      const installed = fs.existsSync(path.join(dir, "SKILL.md"));
      return { target: name, dir, installed };
    });
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, targets: checks },
      checks.map(
        (item) =>
          `${item.target.padEnd(8)} ${item.installed ? "[已安装]" : "[未安装]"} ${item.dir}`,
      ),
    );
    return;
  }

  if (sub === "remove") {
    const target = getStringFlag(ctx.args.flags, "target") || "agents";
    const roots = resolveTargetSkillRoots(target);
    const removed: string[] = [];
    for (const root of roots) {
      const dest = path.join(root, BUNDLED_SKILL_NAME);
      if (fs.existsSync(dest)) {
        fs.rmSync(dest, { recursive: true, force: true });
        removed.push(dest);
      }
    }
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, removed },
      removed.length > 0
        ? [`已卸载：`, ...removed.map((dir) => `  - ${dir}`)]
        : ["目标目录未发现已安装的 Skill"],
    );
    return;
  }

  throw new CliError(`未知的 skill 子命令：${sub}\n\n${skillHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR,
  });
}
