import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  countDocumentWords,
  FILE_UPLOAD_MAX_BYTES,
  FILE_UPLOAD_MAX_MB,
  isRewritePlatformKey,
  normalizeRewritePlatform,
  REWRITE_PLATFORM_OPTIONS,
  TEXT_REWRITE_MAX_CHARS,
  TEXT_REWRITE_MIN_CHARS,
} from "../constants";
import {
  getBooleanFlag,
  getNumberFlag,
  getStringFlag,
  readTextInput,
  requireStringFlag,
  writeOutputFile,
} from "../args";
import { CshClient } from "../client";
import { resolveRuntimeConnection } from "../config";
import {
  buildRechargeLinks,
  CliError,
  EXIT_CODES,
  isBillingOrQuotaMessage,
} from "../errors";
import { emitResult, formatFenToYuan, logProgress } from "../format";
import type { CommandContext } from "./auth";

const REWRITE_TYPES = new Set(["aigc", "dedup", "both"]);
const REWRITE_STRENGTHS = new Set(["default", "standard", "professional"]);
const REWRITE_LANGUAGES = new Set(["zh", "en"]);
const BOOST_MODES = new Set(["blend", "quote"]);
const TERMINAL_BOOST_STATUSES = new Set(["completed", "stopped", "error"]);
const TERMINAL_JOB_STATUSES = new Set([
  "done",
  "completed",
  "error",
  "failed",
  "cancelled",
  "timed_out",
  "expired",
  "unknown",
]);

type BoostUploadSource = {
  kind: "file" | "text";
  filePath?: string;
  bytes: Buffer;
  filename: string;
  ext: ".docx" | ".txt";
};

async function resolveBoostInput(
  flags: CommandContext["args"]["flags"],
): Promise<BoostUploadSource> {
  const fileFlag = getStringFlag(flags, "file");
  const textFlag = getStringFlag(flags, "text");
  const useStdin = getBooleanFlag(flags, "stdin");

  if (fileFlag) {
    const resolved = validateUploadDocument(fileFlag);
    const ext = path.extname(resolved).toLowerCase() === ".docx" ? ".docx" : ".txt";
    return {
      kind: "file",
      filePath: resolved,
      bytes: fs.readFileSync(resolved),
      filename: path.basename(resolved),
      ext,
    };
  }

  if (textFlag !== undefined || useStdin) {
    const text = await readTextInput(flags);
    if (!text.trim()) {
      throw new CliError("待增重内容不能为空", {
        code: "EMPTY_INPUT",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    return {
      kind: "text",
      bytes: Buffer.from(text, "utf8"),
      filename: "paper.txt",
      ext: ".txt",
    };
  }

  throw new CliError(
    "请通过 --file <path>（.docx/.txt）、--text <文本> 或 --stdin 提供待增重论文内容",
    {
      code: "MISSING_INPUT",
      exitCode: EXIT_CODES.USAGE_ERROR,
    },
  );
}

function buildDefaultBoostDocxOutPath(sourcePath?: string): string {
  if (!sourcePath) {
    return path.resolve("paper_增重版.docx");
  }
  const dir = path.dirname(sourcePath);
  const ext = path.extname(sourcePath) || ".docx";
  const base = path.basename(sourcePath, ext);
  return path.join(dir, `${base}_增重版${ext}`);
}

function extractBoostSummary(
  session: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  const messages = Array.isArray(session?.messages)
    ? (session.messages as Array<Record<string, unknown>>)
    : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const card = messages[i]?.card as Record<string, unknown> | undefined;
    const cardData = card?.data as Record<string, unknown> | undefined;
    if (
      card?.kind === "completion_summary" &&
      cardData?.boostSummary &&
      typeof cardData.boostSummary === "object"
    ) {
      return cardData.boostSummary as Record<string, unknown>;
    }
  }
  return null;
}

function formatBoostStatusLabel(status: string): string {
  switch (status) {
    case "diagnosing":
      return "解析参考文献与检索知网原文中";
    case "ready":
      return "文献准备就绪，即将开始增重";
    case "running":
      return "正在将参考文献原文融入正文";
    case "completed":
      return "增重完成";
    case "stopped":
      return "已停止";
    case "error":
      return "执行失败";
    default:
      return status || "处理中";
  }
}

async function exportAndEmitBoostResult(params: {
  ctx: CommandContext;
  client: CshClient;
  sessionId: string;
  requestId?: string;
  session: Record<string, unknown>;
  localBilling?: Record<string, unknown> | null;
  source?: BoostUploadSource;
  outPath?: string;
  reportOutPath?: string;
}): Promise<void> {
  const {
    ctx,
    client,
    sessionId,
    requestId,
    session,
    localBilling,
    source,
    outPath,
    reportOutPath,
  } = params;
  const overview = (session.overview ?? {}) as Record<string, unknown>;
  const revisedCount = Number(overview.revisedCount ?? 0);
  const boostSummary = extractBoostSummary(session);
  const status = String(session.status ?? "");

  if (status === "error" && revisedCount <= 0) {
    const errMsg =
      typeof session.lastError === "string" && session.lastError.trim()
        ? session.lastError.trim()
        : "增加重复率任务执行失败（零产出，预冻结金额已自动退回）";
    const isBilling = isBillingOrQuotaMessage("BOOST_FAILED", errMsg);
    throw new CliError(errMsg, {
      code: "BOOST_FAILED",
      exitCode: isBilling
        ? EXIT_CODES.BILLING_OR_QUOTA_ERROR
        : EXIT_CODES.GENERAL_ERROR,
      details: {
        sessionId,
        ...(requestId ? { requestId } : {}),
        status,
        localBilling,
        ...(isBilling ? buildRechargeLinks(client.baseUrl) : {}),
      },
    });
  }

  const fileExt: ".docx" | ".txt" =
    session.fileExt === ".txt" || source?.ext === ".txt" ? ".txt" : ".docx";
  const defaultFallbackName =
    fileExt === ".txt" ? "paper_增重版.txt" : "paper_增重版.docx";
  const exported = await client.downloadFile(
    `/api/agent/sessions/${encodeURIComponent(sessionId)}/export`,
    { fallbackFilename: defaultFallbackName, timeoutMs: 120_000 },
  );

  const isTextResult =
    fileExt === ".txt" ||
    /\.txt$/i.test(exported.filename) ||
    exported.contentType.includes("text/plain");
  const finalText = isTextResult ? exported.buffer.toString("utf8") : undefined;

  let savedPath: string | undefined;
  const resolvedOutTarget =
    outPath || (!isTextResult ? buildDefaultBoostDocxOutPath(source?.filePath) : undefined);
  if (resolvedOutTarget) {
    const dest = resolveDownloadDestination(
      resolvedOutTarget,
      exported.filename || defaultFallbackName,
    );
    savedPath = writeOutputFile(dest, exported.buffer);
  }

  let reportSavedPath: string | undefined;
  if (reportOutPath) {
    const reportExport = await client.downloadFile(
      `/api/agent/sessions/${encodeURIComponent(sessionId)}/export/report`,
      { fallbackFilename: "增重对照报告.md", timeoutMs: 60_000 },
    );
    const reportDest = resolveDownloadDestination(
      reportOutPath,
      reportExport.filename || "增重对照报告.md",
    );
    reportSavedPath = writeOutputFile(reportDest, reportExport.buffer);
  }

  const payload: Record<string, unknown> = {
    sessionId,
    ...(requestId ? { requestId } : {}),
    status,
    fileName: session.fileName ?? source?.filename,
    platform: session.platform,
    language: session.language,
    charCount: session.charCount,
    revisedCount,
    overview,
    ...(boostSummary ? { boostSummary } : {}),
    ...(localBilling ? { localBilling } : {}),
    ...(savedPath ? { savedPath } : {}),
    ...(reportSavedPath ? { reportSavedPath } : {}),
    ...(finalText !== undefined ? { text: finalText } : {}),
  };

  if (isTextResult && !savedPath && finalText !== undefined) {
    emitResult(ctx.output, payload, [finalText]);
    return;
  }

  const humanLines: string[] = [
    `增加重复率完成（sessionId: ${sessionId}${requestId ? `, requestId: ${requestId}` : ""}）`,
    `增重段落数: ${String(boostSummary?.boostedParagraphCount ?? revisedCount)} 段`,
  ];
  if (boostSummary) {
    if (boostSummary.fetchedSourcesCount !== undefined) {
      humanLines.push(
        `抓取参考文献来源: ${String(boostSummary.fetchedSourcesCount)} 篇`,
      );
    }
    if (boostSummary.estimatedCnkiIncreasePct !== undefined) {
      humanLines.push(
        `预估知网增幅: +${String(boostSummary.estimatedCnkiIncreasePct)}%（匹配约 ${String(boostSummary.cnkiMatchedChars ?? 0)} 字）`,
      );
    }
    if (boostSummary.estimatedGeneralIncreasePct !== undefined) {
      humanLines.push(
        `预估综合增幅: +${String(boostSummary.estimatedGeneralIncreasePct)}%`,
      );
    }
    const sources = Array.isArray(boostSummary.sourceContributions)
      ? (boostSummary.sourceContributions as Array<Record<string, unknown>>)
      : [];
    if (sources.length > 0) {
      humanLines.push("主要引用文献来源:");
      for (const src of sources.slice(0, 3)) {
        const portal = String(src.portalName ?? "学术库");
        const rawTitle = String(src.title ?? "").trim();
        const shortTitle =
          rawTitle.length > 48 ? `${rawTitle.slice(0, 48)}...` : rawTitle || "参考文献原文";
        const matched = Number(src.matchedChars ?? 0);
        humanLines.push(`  - [${portal}] ${shortTitle}（命中约 ${matched} 字）`);
      }
    }
  }
  if (savedPath) {
    humanLines.push(`最终增重文档已保存至: ${savedPath}`);
  }
  if (reportSavedPath) {
    humanLines.push(`逐段对照报告已保存至: ${reportSavedPath}`);
  }
  emitResult(ctx.output, payload, humanLines);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export function normalizePlatformOrThrow(raw: string): string {
  const normalized = normalizeRewritePlatform(raw);
  if (!isRewritePlatformKey(normalized)) {
    const valid = REWRITE_PLATFORM_OPTIONS.map((item) => item.value).join(", ");
    throw new CliError(`不支持的平台 "${raw}"，可选值：${valid}`, {
      code: "INVALID_PLATFORM",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  return normalized;
}

export function validateUploadDocument(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new CliError(`文件不存在：${resolved}`, {
      code: "FILE_NOT_FOUND",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new CliError(`路径不是有效文件：${resolved}`, {
      code: "INVALID_FILE",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  if (stat.size <= 0) {
    throw new CliError(`文件内容为空：${resolved}`, {
      code: "EMPTY_FILE",
      exitCode: EXIT_CODES.USAGE_ERROR,
    });
  }
  if (stat.size > FILE_UPLOAD_MAX_BYTES) {
    throw new CliError(
      `文件超过 ${FILE_UPLOAD_MAX_MB}MB 上限（当前 ${(stat.size / (1024 * 1024)).toFixed(2)}MB），请压缩后重试`,
      {
        code: "FILE_TOO_LARGE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      },
    );
  }
  const ext = path.extname(resolved).toLowerCase();
  if (ext !== ".docx" && ext !== ".txt") {
    throw new CliError(
      `仅支持 .docx 和 .txt 格式（收到 ${ext || "无扩展名"}）；旧版 .doc 或 PDF 请先转换为 .docx 后再上传`,
      {
        code: "UNSUPPORTED_FILE_FORMAT",
        exitCode: EXIT_CODES.USAGE_ERROR,
      },
    );
  }
  return resolved;
}

export function sanitizeDownloadFilename(
  rawName: string,
  defaultName = "download.bin",
): string {
  const unixified = rawName.replace(/\\/g, "/");
  const base = path.posix
    .basename(unixified)
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();
  if (!base || base === "." || base === "..") {
    return defaultName;
  }
  return base;
}

export function resolveDownloadDestination(
  outFlag: string,
  fallbackFilename: string,
): string {
  const resolved = path.resolve(outFlag);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    const safeName = sanitizeDownloadFilename(fallbackFilename);
    const target = path.resolve(resolved, safeName);
    if (!target.startsWith(`${resolved}${path.sep}`)) {
      throw new CliError("下载文件名包含非法路径片段，已拒绝写入", {
        code: "UNSAFE_DOWNLOAD_PATH",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    return target;
  }
  return resolved;
}

export function rewriteHelpText(sub?: string): string {
  switch (sub) {
    case "platforms":
      return [
        "用法: csh rewrite platforms [--json]",
        "",
        "列出全部 14 个支持的检测/改写平台 Key 与中文别名。",
      ].join("\n");
    case "text":
      return [
        "用法: csh rewrite text [options]",
        "",
        "文本流式降AI / 降重（20–2000 字），支持 --text / --file / --stdin 输入。",
        "",
        "选项:",
        "  --text <string>                            直接传入待改写文本",
        "  --file <path>                              从本地文本文件读取内容",
        "  --stdin                                    从标准输入读取内容",
        "  --type <aigc|dedup|both>                   改写类型（默认 aigc）",
        "  --platform <key|中文名>                    目标检测平台（默认 cnki，运行 `csh rewrite platforms` 看全部 14 个）",
        "  --lang <zh|en>                             语言（默认 zh）",
        "  --strength <default|standard|professional> 改写力度（默认 standard）",
        "  --request-id <id>                          幂等请求编号（可选）",
        "  -o, --out <path>                           将改写结果写入本地文件",
        "  --json                                     输出结构化 JSON",
      ].join("\n");
    case "file-quote":
      return [
        "用法: csh rewrite file-quote --file <path> [--json]",
        "",
        "上传并预解析 .docx / .txt 文档字数，返回扁平计费摘要 billingSummary（是否会员免费、应付金额、余额差额、充值/会员链接）。",
      ].join("\n");
    case "file":
      return [
        "用法: csh rewrite file --file <path> [options]",
        "",
        "提交 .docx / .txt 整篇文档降AI / 降重任务（最大 30MB），支持 --wait 轮询并 --out 自动下载。",
        "",
        "选项:",
        "  -f, --file <path>                          待处理文档路径（.docx 或 .txt）",
        "  --type <aigc|dedup|both>                   改写类型（默认 aigc）",
        "  --platform <key|中文名>                    目标平台（默认 cnki，共 14 个平台可选）",
        "  --lang <zh|en>                             语言（默认 zh）",
        "  --strength <default|standard|professional> 改写力度（默认 standard）",
        "  --request-id <id>                          幂等请求编号（断线恢复时复用）",
        "  --wait                                     阻塞轮询直到任务终态",
        "  --poll-interval <秒>                       轮询间隔（默认 5，最小 2）",
        "  --timeout <秒>                             最大等待超时（默认 900）",
        "  -o, --out <path>                           完成后下载保存路径（文件或目录）",
        "  --json                                     输出结构化 JSON（含 rewriteRecordId / jobId / downloadUrl）",
      ].join("\n");
    case "file-request":
      return [
        "用法: csh rewrite file-request <requestId> [--json]",
        "或:   csh rewrite file-request --request-id <requestId> [--json]",
        "",
        "按原 requestId 查询文档改写任务的最新状态、rewriteRecordId 与 result.downloadUrl（断线/超时恢复首选，绝不重复扣费）。",
      ].join("\n");
    case "request":
      return [
        "用法: csh rewrite request <requestId> [--json]",
        "",
        "按原 requestId 查询/恢复文本改写结果。",
      ].join("\n");
    case "job-status":
      return [
        "用法: csh rewrite job-status --status-url <url> [--json]",
        "或:   csh rewrite job-status --job-id <id> --access-token <token> [--json]",
        "",
        "按 jobId + accessToken 或 statusUrl 轮询文档改写任务进度与结果。",
      ].join("\n");
    case "history":
      return [
        "用法: csh rewrite history [--type all|text|file] [--page 1] [--page-size 10] [--search 关键词] [--json]",
        "",
        "查询改写历史记录（返回每条记录的数字 id，可用于 `csh rewrite download --record-id <id>`）。",
      ].join("\n");
    case "download":
      return [
        "用法: csh rewrite download --record-id <历史记录数字ID> --out <保存路径> [--json]",
        "或:   csh rewrite download --url <downloadUrl> --out <保存路径> [--json]",
        "",
        "下载已完成的文档改写成品。",
        "注意：--record-id 必须是数字型 rewriteRecordId（来自 `rewrite file` 返回值或 `rewrite history`），不是上游 UUID fileId。",
      ].join("\n");
    case "boost-quote":
      return [
        "用法: csh rewrite boost-quote (--file <path> | --text <文本> | --stdin) [--json]",
        "",
        "增加重复率（参考文献增重）前询价：按文档全文字数预估费用与会员免费状态（返回扁平 billingSummary）。",
      ].join("\n");
    case "boost":
      return [
        "用法: csh rewrite boost (--file <path> | --text <文本> | --stdin) [options]",
        "",
        "基于论文参考文献自动联网抓取知网可查期刊/硕博论文原文并精准融入正文，提升查重率。",
        "默认自动等待执行完毕并直接导出/输出最终结果（无需额外手动拉取）。",
        "",
        "选项:",
        "  -f, --file <path>              待增重文档路径（.docx 或 .txt，最大 30MB）",
        "  --text <string>                直接传入待增重文本（含参考文献列表效果更佳）",
        "  --stdin                        从标准输入读取待增重文本",
        "  --target <2-25>                目标重复率增幅百分比（默认 8，别名 --target-increase）",
        "  --mode <blend|quote>           融入风格：blend 自然融合（默认）、quote 规范引述",
        "  --platform <key|中文名>        目标检测平台（默认 cnki，共 14 个平台可选）",
        "  --lang <zh|en>                 语言（默认 zh）",
        "  --prompt <string>              可选附加微调指令",
        "  --request-id <id>              幂等请求编号（超时中断时复用可恢复同一任务，不重复扣费）",
        "  -o, --out <path>               最终文档保存路径（.docx 默认保存到同目录 <原名>_增重版.docx；.txt 未传时直接输出正文）",
        "  --report-out <path>            可选：额外导出逐段对照 Markdown 报告路径",
        "  --no-wait                      仅提交任务并立即返回 sessionId（不等待完成）",
        "  --poll-interval <秒>           轮询间隔（默认 4，最小 2）",
        "  --timeout <秒>                 最大等待超时（默认 900）",
        "  --json                         输出结构化 JSON（含最终 savedPath / text / boostSummary）",
      ].join("\n");
    case "boost-status":
      return [
        "用法: csh rewrite boost-status (--session-id <id> | <sessionId>) [--out <path>] [--report-out <path>] [--json]",
        "",
        "查询增加重复率任务最新状态；如任务已完成，自动导出并输出最终结果。",
      ].join("\n");
    case "active":
      return [
        "用法: csh rewrite active [--json]",
        "",
        "检查当前账号是否存在正在运行中的文档任务锁。",
      ].join("\n");
    default:
      return [
        "用法: csh rewrite <subcommand> [options]   (降AI / 降重 / 增加重复率)",
        "",
        "子命令:",
        "  platforms    列出全部 14 个支持的检测/改写平台",
        "  text         文本降AI / 降重（SSE 流式改写，支持 --text / --file / --stdin）",
        "  request      按 requestId 恢复/查询文本改写结果（避免重复扣费）",
        "  file-quote   文档改写前询价（.docx / .txt，返回提取字数与 billingSummary）",
        "  file         提交文档降AI / 降重任务（支持 --wait 轮询并 --out 自动下载）",
        "  file-request 按 requestId 查询文档改写任务",
        "  job-status   查询文档改写任务状态（需 --job-id 与 --access-token，或 --status-url）",
        "  boost-quote  增加重复率（参考文献增重）前询价（按全文字数，返回 billingSummary）",
        "  boost        增加重复率（默认自动等待完成并直接输出最终增重文档/正文）",
        "  boost-status 查询增加重复率任务状态并导出最终结果（断点恢复用）",
        "  active       查询当前用户是否有正在执行的文档任务锁",
        "  history      查看改写历史记录（含数字型 rewriteRecordId）",
        "  download     下载已完成的改写结果文件（--record-id <数字ID> 或 --url）",
        "",
        "提示: 运行 `csh rewrite <subcommand> --help` 查看具体子命令参数与示例。",
      ].join("\n");
  }
}

export async function runRewriteCommand(ctx: CommandContext): Promise<void> {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${rewriteHelpText(ctx.args.positionals[2])}\n`);
    return;
  }

  if (sub === "platforms") {
    emitResult(
      ctx.output,
      REWRITE_PLATFORM_OPTIONS,
      REWRITE_PLATFORM_OPTIONS.map(
        (item) =>
          `${item.value.padEnd(11)} ${item.label}${item.english ? "（支持英文）" : ""}`,
      ),
    );
    return;
  }

  if (sub === "active") {
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{ data?: unknown }>(
      "/api/rewrite/file/active-task",
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "request") {
    const requestId =
      ctx.args.positionals[2] ||
      requireStringFlag(ctx.args.flags, "request-id", "请求编号");
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{ data?: unknown }>(
      `/api/rewrite/requests/${encodeURIComponent(requestId)}`,
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "file-request") {
    const requestId =
      ctx.args.positionals[2] ||
      requireStringFlag(ctx.args.flags, "request-id", "请求编号");
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{ data?: unknown }>(
      `/api/rewrite/file/requests/${encodeURIComponent(requestId)}`,
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "text") {
    const text = await readTextInput(ctx.args.flags);
    const wordCount = countDocumentWords(text);
    if (wordCount < TEXT_REWRITE_MIN_CHARS) {
      throw new CliError(
        `文本长度至少需要 ${TEXT_REWRITE_MIN_CHARS} 字（当前约 ${wordCount} 字）`,
        { code: "TEXT_TOO_SHORT", exitCode: EXIT_CODES.USAGE_ERROR },
      );
    }
    if (wordCount > TEXT_REWRITE_MAX_CHARS) {
      throw new CliError(
        `单次文本改写最多支持 ${TEXT_REWRITE_MAX_CHARS} 字（当前约 ${wordCount} 字）；长篇文档请改用 \`csh rewrite file --file <path> --wait --out <保存路径>\``,
        { code: "TEXT_TOO_LONG", exitCode: EXIT_CODES.USAGE_ERROR },
      );
    }
    const rewriteType = getStringFlag(ctx.args.flags, "type") || "aigc";
    if (!REWRITE_TYPES.has(rewriteType)) {
      throw new CliError(
        `无效的 --type "${rewriteType}"，可选：aigc（降AI）、dedup（降重）、both（双降）`,
        { code: "INVALID_REWRITE_TYPE", exitCode: EXIT_CODES.USAGE_ERROR },
      );
    }
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki",
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (!REWRITE_LANGUAGES.has(language)) {
      throw new CliError(`无效的 --lang "${language}"，可选：zh、en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    const strength = getStringFlag(ctx.args.flags, "strength") || "standard";
    if (!REWRITE_STRENGTHS.has(strength)) {
      throw new CliError(
        `无效的 --strength "${strength}"，可选：default、standard、professional`,
        { code: "INVALID_STRENGTH", exitCode: EXIT_CODES.USAGE_ERROR },
      );
    }
    const requestId =
      getStringFlag(ctx.args.flags, "request-id") || `cli_${randomUUID()}`;
    const outPath = getStringFlag(ctx.args.flags, "out");
    const client = createAuthedClient(ctx);

    logProgress(
      ctx.output,
      `开始文本改写（type=${rewriteType}, platform=${platform}, lang=${language}, strength=${strength}, requestId=${requestId}）...`,
    );

    let rewrittenText = "";
    let streamError: { code?: string; message?: string; requestId?: string } | null =
      null;

    await client.postSse(
      "/api/rewrite/stream",
      {
        text,
        rewriteType,
        platform,
        language,
        strength,
        requestId,
      },
      (evt) => {
        if (evt.event === "chunk" && evt.data && typeof evt.data === "object") {
          const chunk = (evt.data as { text?: string }).text;
          if (typeof chunk === "string") {
            rewrittenText += chunk;
          }
        } else if (
          evt.event === "progress" &&
          evt.data &&
          typeof evt.data === "object"
        ) {
          const p = evt.data as { current?: number; total?: number };
          logProgress(
            ctx.output,
            `改写分段进度：${p.current ?? 0}/${p.total ?? 0}`,
          );
        } else if (evt.event === "error") {
          streamError =
            evt.data && typeof evt.data === "object"
              ? (evt.data as { code?: string; message?: string; requestId?: string })
              : { message: String(evt.data) };
        }
      },
    );

    if (streamError) {
      const err = streamError as {
        code?: string;
        message?: string;
        requestId?: string;
      };
      const message = err.message || "文本改写失败";
      const code = err.code || "REWRITE_STREAM_ERROR";
      const isBilling = isBillingOrQuotaMessage(code, message);
      throw new CliError(message, {
        code,
        exitCode: isBilling
          ? EXIT_CODES.BILLING_OR_QUOTA_ERROR
          : EXIT_CODES.GENERAL_ERROR,
        details: {
          requestId: err.requestId || requestId,
          ...(isBilling ? buildRechargeLinks(client.baseUrl) : {}),
        },
      });
    }

    let savedPath: string | undefined;
    if (outPath) {
      savedPath = writeOutputFile(outPath, rewrittenText);
    }

    const result = {
      requestId,
      rewriteType,
      platform,
      language,
      strength,
      rewrittenText,
      ...(savedPath ? { savedPath } : {}),
    };
    emitResult(
      ctx.output,
      result,
      savedPath
        ? [`改写完成（requestId: ${requestId}），已保存到：${savedPath}`]
        : [rewrittenText],
    );
    return;
  }

  if (sub === "file-quote") {
    const filePath = validateUploadDocument(
      requireStringFlag(
        ctx.args.flags,
        "file",
        "待改写的 .docx 或 .txt 文件路径",
      ),
    );
    const client = createAuthedClient(ctx);
    const { data } = await client.uploadFileJson<{
      success?: boolean;
      data?: Record<string, unknown>;
    }>("/api/rewrite/file/quote", filePath);
    const rawQuote = (data.data ?? data) as Record<string, unknown>;
    const isMemberFree =
      rawQuote.hasActiveSubscription === true || rawQuote.walletAccess === "member";
    const servicePriceFen = Number(rawQuote.servicePriceFen ?? 0);
    const rechargeUrl = `${client.baseUrl}/payment/wallet`;
    const packagesUrl = `${client.baseUrl}/payment/packages`;
    const billingGuidance = isMemberFree
      ? "当前账号在会员时长有效期内，文本与文档降AI/降重均免费（不扣钱包）。"
      : servicePriceFen > 0
        ? "当前账号不在会员有效期内，本次按非会员钱包计费；如开通会员时长套餐，有效期内文本与文档降AI/降重均免费不扣钱包。"
        : "当前任务免费，无需扣费。";
    const walletAvailableFen =
      typeof rawQuote.walletAvailableFen === "number"
        ? rawQuote.walletAvailableFen
        : null;
    const payableFen = isMemberFree ? 0 : Math.max(0, servicePriceFen);
    const shortfallFen =
      !isMemberFree && walletAvailableFen !== null && payableFen > walletAvailableFen
        ? payableFen - walletAvailableFen
        : 0;
    const billingSummary = {
      mode: isMemberFree
        ? ("member_free" as const)
        : payableFen > 0
          ? ("wallet" as const)
          : ("free" as const),
      isMemberFree,
      payableFen,
      payableYuan: (payableFen / 100).toFixed(2),
      walletAvailableFen,
      shortfallFen,
      shortfallYuan: (shortfallFen / 100).toFixed(2),
      sufficient: Boolean(rawQuote.sufficient),
      advice: billingGuidance,
    };
    const quote: Record<string, unknown> = {
      ...rawQuote,
      isMemberFree,
      billingGuidance,
      billingSummary,
      rechargeUrl,
      packagesUrl,
    };
    emitResult(ctx.output, quote, [
      `文件: ${String(quote.sourceName ?? path.basename(filePath))}`,
      `提取字数: ${String(quote.extractedChars ?? "-")}`,
      `计费方式: ${String(quote.billingLabel ?? quote.chargeKind ?? "-")}`,
      `预估费用: ${isMemberFree ? "¥0.00（会员时长内免费）" : formatFenToYuan(quote.servicePriceFen)}`,
      `计费说明: ${billingGuidance}`,
      ...(quote.walletAvailableFen !== undefined
        ? [`当前钱包余额: ${formatFenToYuan(quote.walletAvailableFen)}`]
        : []),
      `余额/额度是否充足: ${quote.sufficient ? "是" : "否"}`,
      ...(!quote.sufficient
        ? [
            `方案 A（按次充钱包）：${rechargeUrl}`,
            `方案 B（开通会员时长套餐，有效期内文本/文档降AI均免费）：${packagesUrl}`,
          ]
        : !isMemberFree && servicePriceFen > 0
          ? [`提示：开通会员时长套餐后有效期内降AI免费不扣钱包 → ${packagesUrl}`]
          : []),
    ]);
    return;
  }

  if (sub === "file") {
    const filePath = validateUploadDocument(
      requireStringFlag(
        ctx.args.flags,
        "file",
        "待改写的 .docx 或 .txt 文件路径",
      ),
    );
    const rewriteType = getStringFlag(ctx.args.flags, "type") || "aigc";
    if (!REWRITE_TYPES.has(rewriteType)) {
      throw new CliError(
        `无效的 --type "${rewriteType}"，可选：aigc、dedup、both`,
        { code: "INVALID_REWRITE_TYPE", exitCode: EXIT_CODES.USAGE_ERROR },
      );
    }
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki",
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (!REWRITE_LANGUAGES.has(language)) {
      throw new CliError(`无效的 --lang "${language}"，可选：zh、en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    const strength = getStringFlag(ctx.args.flags, "strength") || "standard";
    if (!REWRITE_STRENGTHS.has(strength)) {
      throw new CliError(
        `无效的 --strength "${strength}"，可选：default、standard、professional`,
        { code: "INVALID_STRENGTH", exitCode: EXIT_CODES.USAGE_ERROR },
      );
    }
    const requestId =
      getStringFlag(ctx.args.flags, "request-id") || `cli_${randomUUID()}`;
    const shouldWait = getBooleanFlag(ctx.args.flags, "wait");
    const outPath = getStringFlag(ctx.args.flags, "out");
    const pollIntervalSec = Math.max(
      2,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 5,
    );
    const timeoutSec = Math.max(
      30,
      getNumberFlag(ctx.args.flags, "timeout") ?? 900,
    );
    const client = createAuthedClient(ctx);

    const { data: created } = await client.uploadFileJson<{
      success?: boolean;
      data?: Record<string, unknown>;
    }>("/api/rewrite/file/jobs", filePath, {
      rewriteType,
      platform,
      language,
      strength,
      requestId,
    });

    const jobInfo = (created.data ?? created) as Record<string, unknown>;
    const statusUrl =
      typeof jobInfo.statusUrl === "string" ? jobInfo.statusUrl : undefined;

    if (!shouldWait || !statusUrl) {
      const payload = { requestId, ...jobInfo };
      emitResult(ctx.output, payload, [
        `文档改写任务已提交：jobId=${String(jobInfo.jobId ?? "-")}`,
        `请求编号：${requestId}`,
        `当前状态：${String(jobInfo.status ?? "queued")}`,
        ...(statusUrl ? [`状态查询地址：${statusUrl}`] : []),
      ]);
      return;
    }

    const deadline = Date.now() + timeoutSec * 1000;
    let latest: Record<string, unknown> = jobInfo;
    while (true) {
      const { data: pollRes } = await client.requestJson<{
        success?: boolean;
        data?: Record<string, unknown>;
      }>(statusUrl);
      latest = (pollRes.data ?? pollRes) as Record<string, unknown>;
      const status = String(latest.status ?? "");
      const progress = latest.progress as
        | { current?: number; total?: number }
        | undefined;
      logProgress(
        ctx.output,
        `文档改写状态：${status}${progress?.total ? ` (${progress.current ?? 0}/${progress.total})` : ""}`,
      );
      if (TERMINAL_JOB_STATUSES.has(status)) {
        break;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          `等待文档改写超时（>${timeoutSec}s），请使用 statusUrl 继续轮询`,
          {
            code: "POLL_TIMEOUT",
            exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
            details: { requestId, jobId: jobInfo.jobId, statusUrl, latest },
          },
        );
      }
      await sleep(pollIntervalSec * 1000);
    }

    const finalStatus = String(latest.status ?? "");
    if (finalStatus !== "done" && finalStatus !== "completed") {
      const errMsg =
        (latest.error as { message?: string } | null)?.message ||
        `文档改写未成功，终态：${finalStatus}`;
      const isBilling = isBillingOrQuotaMessage("FILE_REWRITE_FAILED", errMsg);
      throw new CliError(errMsg, {
        code: "FILE_REWRITE_FAILED",
        exitCode: isBilling
          ? EXIT_CODES.BILLING_OR_QUOTA_ERROR
          : EXIT_CODES.GENERAL_ERROR,
        details: {
          requestId,
          jobId: jobInfo.jobId,
          latest,
          ...(isBilling ? buildRechargeLinks(client.baseUrl) : {}),
        },
      });
    }

    const resultObj = latest.result as
      | { downloadUrl?: string; filename?: string }
      | null
      | undefined;
    const resolvedRewriteRecordId =
      latest.rewriteRecordId ?? jobInfo.rewriteRecordId ?? null;
    let savedPath: string | undefined;
    if (outPath && resultObj?.downloadUrl) {
      try {
        const downloaded = await client.downloadFile(resultObj.downloadUrl, {
          fallbackFilename: resultObj.filename || "rewritten.docx",
        });
        const dest = resolveDownloadDestination(outPath, downloaded.filename);
        savedPath = writeOutputFile(dest, downloaded.buffer);
      } catch (downloadErr) {
        const dlMsg =
          downloadErr instanceof Error ? downloadErr.message : String(downloadErr);
        const dlCode =
          downloadErr instanceof CliError ? downloadErr.code : "DOWNLOAD_FAILED";
        const dlExit =
          downloadErr instanceof CliError
            ? downloadErr.exitCode
            : EXIT_CODES.GENERAL_ERROR;
        throw new CliError(
          `文档改写已完成，但下载结果文件失败：${dlMsg}（可使用 --request-id ${requestId} 查询或按 rewriteRecordId/downloadUrl 重试下载）`,
          {
            code: dlCode,
            exitCode: dlExit,
            details: {
              requestId,
              jobId: latest.jobId ?? jobInfo.jobId ?? null,
              rewriteRecordId: resolvedRewriteRecordId,
              downloadUrl: resultObj.downloadUrl,
              filename: resultObj.filename ?? null,
              latest,
            },
          },
        );
      }
    }

    const finalPayload = {
      ...latest,
      requestId,
      rewriteRecordId: resolvedRewriteRecordId,
      ...(savedPath ? { savedPath } : {}),
    };
    emitResult(ctx.output, finalPayload, [
      `文档改写完成：jobId=${String(latest.jobId ?? jobInfo.jobId ?? "-")}`,
      ...(resolvedRewriteRecordId
        ? [`历史记录 ID (rewriteRecordId)：${String(resolvedRewriteRecordId)}`]
        : []),
      ...(resultObj?.downloadUrl ? [`下载地址：${resultObj.downloadUrl}`] : []),
      ...(savedPath ? [`已保存到：${savedPath}`] : []),
    ]);
    return;
  }

  if (sub === "job-status") {
    const statusUrl = getStringFlag(ctx.args.flags, "status-url");
    let targetPath: string;
    if (statusUrl) {
      targetPath = statusUrl;
    } else {
      const jobId = requireStringFlag(ctx.args.flags, "job-id", "任务 ID");
      const accessToken = requireStringFlag(
        ctx.args.flags,
        "access-token",
        "任务访问令牌",
      );
      targetPath = `/api/rewrite/jobs/${encodeURIComponent(jobId)}?accessToken=${encodeURIComponent(accessToken)}`;
    }
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{ data?: unknown }>(targetPath);
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "history") {
    const page = getNumberFlag(ctx.args.flags, "page") ?? 1;
    const pageSize = getNumberFlag(ctx.args.flags, "page-size") ?? 10;
    const recordType = getStringFlag(ctx.args.flags, "type") || "all";
    if (!["all", "text", "file"].includes(recordType)) {
      throw new CliError(
        `无效的 --type "${recordType}"，可选：all、text、file`,
        { code: "INVALID_HISTORY_TYPE", exitCode: EXIT_CODES.USAGE_ERROR },
      );
    }
    const search = getStringFlag(ctx.args.flags, "search");
    const client = createAuthedClient(ctx);
    const { data } = await client.trpcQuery<Record<string, unknown>>(
      "rewrite.history",
      {
        page,
        pageSize,
        recordType,
        ...(search ? { search } : {}),
      },
    );
    emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
    return;
  }

  if (sub === "boost-quote") {
    const source = await resolveBoostInput(ctx.args.flags);
    const client = createAuthedClient(ctx);
    const { data } = await client.uploadBlobJson<{
      success?: boolean;
      data?: Record<string, unknown>;
    }>("/api/agent/quote", source.bytes, source.filename);
    const raw = (data.data ?? data) as Record<string, unknown>;
    const billing = (raw.billing ?? {}) as Record<string, unknown>;
    const isMemberFree = billing.access === "member";
    const payableFen = isMemberFree ? 0 : Math.max(0, Number(billing.amountFen ?? 0));
    const walletAvailableFen =
      typeof billing.walletAvailableFen === "number"
        ? billing.walletAvailableFen
        : null;
    const shortfallFen =
      !isMemberFree && walletAvailableFen !== null && payableFen > walletAvailableFen
        ? payableFen - walletAvailableFen
        : 0;
    const sufficient = billing.sufficient !== false;
    const rechargeUrl = `${client.baseUrl}/payment/wallet`;
    const packagesUrl = `${client.baseUrl}/payment/packages`;
    const billingGuidance = isMemberFree
      ? "当前账号在会员时长有效期内，增加重复率免费（不扣钱包余额，计入滚动字数额度）。"
      : payableFen > 0
        ? "当前账号不在会员有效期内，本次按全文字数从钱包预冻结（零产出失败自动退回）；开通会员时长套餐后有效期内免费不扣钱包。"
        : "当前任务免费，无需扣费。";
    const billingSummary = {
      mode: isMemberFree
        ? ("member_free" as const)
        : payableFen > 0
          ? ("wallet" as const)
          : ("free" as const),
      isMemberFree,
      payableFen,
      payableYuan: (payableFen / 100).toFixed(2),
      walletAvailableFen,
      shortfallFen,
      shortfallYuan: (shortfallFen / 100).toFixed(2),
      sufficient,
      advice: billingGuidance,
    };
    const payload: Record<string, unknown> = {
      ...raw,
      isMemberFree,
      billingGuidance,
      billingSummary,
      rechargeUrl,
      packagesUrl,
    };
    emitResult(ctx.output, payload, [
      `文件: ${String(raw.fileName ?? source.filename)}`,
      `全文字数: ${String(raw.charCount ?? "-")}（可增重段落: ${String(raw.rewritableParagraphs ?? "-")} 段）`,
      `计费方式: ${String(billing.label ?? billing.access ?? "-")}`,
      `预估费用: ${isMemberFree ? "¥0.00（会员时长内免费）" : formatFenToYuan(payableFen)}`,
      `计费说明: ${billingGuidance}`,
      ...(walletAvailableFen !== null
        ? [`当前钱包余额: ${formatFenToYuan(walletAvailableFen)}`]
        : []),
      ...(!sufficient
        ? [
            `钱包余额不足（还差 ${formatFenToYuan(shortfallFen)}），可任选其一：`,
            `  方案 A（按次充钱包）：${rechargeUrl}`,
            `  方案 B（开会员时长免费用）：${packagesUrl}`,
          ]
        : []),
    ]);
    return;
  }

  if (sub === "boost") {
    const source = await resolveBoostInput(ctx.args.flags);
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki",
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (!REWRITE_LANGUAGES.has(language)) {
      throw new CliError(`无效的 --lang "${language}"，可选：zh、en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    const mode = (getStringFlag(ctx.args.flags, "mode") || "blend").toLowerCase();
    if (!BOOST_MODES.has(mode)) {
      throw new CliError(`无效的 --mode "${mode}"，可选：blend（自然融合）、quote（规范引述）`, {
        code: "INVALID_BOOST_MODE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    const rawTarget =
      getNumberFlag(ctx.args.flags, "target") ??
      getNumberFlag(ctx.args.flags, "target-increase") ??
      8;
    const targetIncreasePercent = Math.min(25, Math.max(2, Math.round(rawTarget)));
    const prompt = getStringFlag(ctx.args.flags, "prompt")?.trim();
    const requestId =
      getStringFlag(ctx.args.flags, "request-id") ||
      `cliboost_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const noWait = getBooleanFlag(ctx.args.flags, "no-wait");
    const outPath = getStringFlag(ctx.args.flags, "out");
    const reportOutPath = getStringFlag(ctx.args.flags, "report-out");
    const pollIntervalSec = Math.max(
      2,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 4,
    );
    const timeoutSec = Math.max(
      30,
      getNumberFlag(ctx.args.flags, "timeout") ?? 900,
    );

    const client = createAuthedClient(ctx);
    logProgress(
      ctx.output,
      `正在上传文档并启动参考文献增重（目标 +${targetIncreasePercent}%，${mode === "quote" ? "规范引述" : "自然融合"}）...`,
    );
    const { data: created } = await client.uploadBlobJson<{
      success?: boolean;
      data?: {
        session?: Record<string, unknown>;
        localBilling?: Record<string, unknown>;
      };
    }>(
      "/api/agent/sessions",
      source.bytes,
      source.filename,
      {
        goal: "boost",
        platform,
        language,
        preset: mode === "quote" ? "boost_quote" : "boost_blend",
        autoStart: "true",
        targetIncreasePercent: String(targetIncreasePercent),
        targetRisk: String(targetIncreasePercent),
        requestId,
        ...(prompt ? { prompt } : {}),
      },
      { timeoutMs: 120_000 },
    );

    let session = (created.data?.session ?? {}) as Record<string, unknown>;
    let localBilling = (created.data?.localBilling ?? null) as Record<string, unknown> | null;
    const sessionId = String(session.id ?? "");
    if (!sessionId) {
      throw new CliError("服务端未返回增重任务编号（sessionId）", {
        code: "INVALID_RESPONSE",
        exitCode: EXIT_CODES.GENERAL_ERROR,
      });
    }

    if (noWait) {
      const payload = {
        sessionId,
        requestId,
        status: session.status ?? "diagnosing",
        fileName: session.fileName ?? source.filename,
        platform,
        language,
        targetIncreasePercent,
        mode,
        localBilling,
      };
      emitResult(ctx.output, payload, [
        `增加重复率任务已提交：sessionId=${sessionId}`,
        `请求编号：${requestId}`,
        `当前状态：${formatBoostStatusLabel(String(session.status ?? "diagnosing"))}`,
        `查询与获取最终结果：csh rewrite boost-status --session-id ${sessionId}${outPath ? ` --out ${outPath}` : ""}`,
      ]);
      return;
    }

    const startedAt = Date.now();
    const deadline = startedAt + timeoutSec * 1000;
    let lastProgressLine = "";
    let lastProgressLoggedAt = 0;
    while (!TERMINAL_BOOST_STATUSES.has(String(session.status ?? ""))) {
      const overview = (session.overview ?? {}) as Record<string, unknown>;
      const revised = Number(overview.revisedCount ?? 0);
      const total = Number(overview.rewritableParagraphs ?? 0);
      const statusText = formatBoostStatusLabel(String(session.status ?? ""));
      const progressLine =
        total > 0
          ? `增加重复率进度：${statusText}（已增重 ${revised}/${total} 段）`
          : `增加重复率进度：${statusText}`;
      const now = Date.now();
      if (progressLine !== lastProgressLine) {
        logProgress(ctx.output, progressLine);
        lastProgressLine = progressLine;
        lastProgressLoggedAt = now;
      } else if (now - lastProgressLoggedAt >= 15_000) {
        const elapsedSec = Math.max(1, Math.round((now - startedAt) / 1000));
        logProgress(ctx.output, `${progressLine}（已用时 ${elapsedSec}s）`);
        lastProgressLoggedAt = now;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          `等待增加重复率超时（>${timeoutSec}s），请勿重复提交，可使用 \`csh rewrite boost-status --session-id ${sessionId}\` 或复用 \`--request-id ${requestId}\` 获取最终结果`,
          {
            code: "POLL_TIMEOUT",
            exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
            details: { sessionId, requestId, status: session.status },
          },
        );
      }
      await sleep(pollIntervalSec * 1000);
      const { data: pollRes } = await client.requestJson<{
        success?: boolean;
        data?: {
          session?: Record<string, unknown>;
          localBilling?: Record<string, unknown>;
        };
      }>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
        timeoutMs: 30_000,
      });
      if (pollRes.data?.session) {
        session = pollRes.data.session;
      }
      if (pollRes.data?.localBilling) {
        localBilling = pollRes.data.localBilling;
      }
    }

    await exportAndEmitBoostResult({
      ctx,
      client,
      sessionId,
      requestId,
      session,
      localBilling,
      source,
      outPath,
      reportOutPath,
    });
    return;
  }

  if (sub === "boost-status") {
    const sessionId =
      ctx.args.positionals[2] ||
      requireStringFlag(ctx.args.flags, "session-id", "增加重复率任务 ID");
    const outPath = getStringFlag(ctx.args.flags, "out");
    const reportOutPath = getStringFlag(ctx.args.flags, "report-out");
    const client = createAuthedClient(ctx);
    const { data: res } = await client.requestJson<{
      success?: boolean;
      data?: {
        session?: Record<string, unknown>;
        localBilling?: Record<string, unknown>;
      };
    }>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
      timeoutMs: 30_000,
    });
    const session = (res.data?.session ?? {}) as Record<string, unknown>;
    const localBilling = (res.data?.localBilling ?? null) as Record<string, unknown> | null;
    const status = String(session.status ?? "");

    if (TERMINAL_BOOST_STATUSES.has(status)) {
      await exportAndEmitBoostResult({
        ctx,
        client,
        sessionId,
        session,
        localBilling,
        outPath,
        reportOutPath,
      });
      return;
    }

    const overview = (session.overview ?? {}) as Record<string, unknown>;
    const payload = {
      sessionId,
      status,
      fileName: session.fileName,
      platform: session.platform,
      language: session.language,
      charCount: session.charCount,
      revisedCount: Number(overview.revisedCount ?? 0),
      overview,
      localBilling,
    };
    emitResult(ctx.output, payload, [
      `增加重复率任务状态：${formatBoostStatusLabel(status)}（sessionId: ${sessionId}）`,
      `已增重段落：${String(overview.revisedCount ?? 0)} / ${String(overview.rewritableParagraphs ?? 0)}`,
    ]);
    return;
  }

  if (sub === "download") {
    const recordId = getStringFlag(ctx.args.flags, "record-id")?.trim();
    const rawUrl = getStringFlag(ctx.args.flags, "url")?.trim();
    const outPath = requireStringFlag(ctx.args.flags, "out", "保存路径");
    if (!recordId && !rawUrl) {
      throw new CliError("请提供 --record-id <历史记录数字ID> 或 --url <下载地址>", {
        code: "DOWNLOAD_SOURCE_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    if (recordId && !/^[1-9]\d*$/.test(recordId)) {
      throw new CliError(
        `--record-id 必须是正整数历史记录 ID（收到 "${recordId}"）；请从 \`csh rewrite file\` 返回的 rewriteRecordId 或 \`csh rewrite history --type file\` 获取数字 ID，勿传上游 UUID fileId；也可改用 \`--url <downloadUrl>\``,
        {
          code: "INVALID_RECORD_ID",
          exitCode: EXIT_CODES.USAGE_ERROR,
        },
      );
    }
    const client = createAuthedClient(ctx);
    const targetUrl =
      rawUrl || `/api/rewrite/records/${encodeURIComponent(recordId!)}/download`;
    const downloaded = await client.downloadFile(targetUrl, {
      fallbackFilename: recordId ? `rewrite_${recordId}.docx` : "rewrite.docx",
    });
    const dest = resolveDownloadDestination(outPath, downloaded.filename);
    const savedPath = writeOutputFile(dest, downloaded.buffer);
    emitResult(
      ctx.output,
      {
        savedPath,
        filename: downloaded.filename,
        bytes: downloaded.buffer.length,
      },
      [`已下载至：${savedPath}（${downloaded.buffer.length} 字节）`],
    );
    return;
  }

  throw new CliError(`未知的 rewrite 子命令：${sub}\n\n${rewriteHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR,
  });
}
