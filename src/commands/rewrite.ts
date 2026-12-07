import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  FILE_UPLOAD_MAX_BYTES,
  FILE_UPLOAD_MAX_MB,
  isRewritePlatformKey,
  normalizeRewritePlatform,
  REWRITE_PLATFORM_OPTIONS,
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export function rewriteHelpText(): string {
  return [
    "用法: csh rewrite <subcommand> [options]   (降AI / 降重)",
    "",
    "子命令:",
    "  platforms    列出支持的检测/改写平台（知网、维普、万方、Turnitin 等）",
    "  text         文本降AI / 降重（SSE 流式改写，支持 --text / --file / --stdin）",
    "  request      按 requestId 恢复/查询文本改写结果（避免重复扣费）",
    "  file-quote   文档改写前询价（.docx / .txt，返回提取字数、费用与余额校验）",
    "  file         提交文档降AI / 降重任务（支持 --wait 轮询并 --out 自动下载）",
    "  file-request 按 requestId 查询文档改写任务",
    "  job-status   查询文档改写任务状态（需 --job-id 与 --access-token，或 --status-url）",
    "  active       查询当前用户是否有正在执行的文档任务锁",
    "  history      查看改写历史记录",
    "  download     下载已完成的改写结果文件（--record-id 或 --url）",
    "",
    "常用参数:",
    "  --type <aigc|dedup|both>               改写类型：aigc=降AI，dedup=降重，both=双降",
    "  --platform <cnki|cqvip|wanfang|...>    目标平台（支持中文别名如 知网/维普）",
    "  --lang <zh|en>                         语言（默认 zh）",
    "  --strength <default|standard|professional> 改写强度（默认 standard）",
    "  --request-id <id>                      幂等请求编号（不传则自动生成）",
    "",
    "示例:",
    "  csh rewrite file-quote --file ./paper.docx --json",
    "  csh rewrite file --file ./paper.docx --type aigc --platform cnki --wait --out ./paper_rewritten.docx",
    "  csh rewrite text --type both --platform cnki --text '待改写学术段落...' --json",
  ].join("\n");
}

export async function runRewriteCommand(ctx: CommandContext): Promise<void> {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${rewriteHelpText()}\n`);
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

  const client = createAuthedClient(ctx);

  if (sub === "active") {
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
    const { data } = await client.requestJson<{ data?: unknown }>(
      `/api/rewrite/file/requests/${encodeURIComponent(requestId)}`,
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "text") {
    const text = await readTextInput(ctx.args.flags);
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
    const quote: Record<string, unknown> = {
      ...rawQuote,
      isMemberFree,
      billingGuidance,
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
    let savedPath: string | undefined;
    if (outPath && resultObj?.downloadUrl) {
      const downloaded = await client.downloadFile(resultObj.downloadUrl, {
        fallbackFilename: resultObj.filename || "rewritten.docx",
      });
      const dest = resolveDownloadDestination(outPath, downloaded.filename);
      savedPath = writeOutputFile(dest, downloaded.buffer);
    }

    const finalPayload = {
      requestId,
      ...latest,
      ...(savedPath ? { savedPath } : {}),
    };
    emitResult(ctx.output, finalPayload, [
      `文档改写完成：jobId=${String(latest.jobId ?? jobInfo.jobId ?? "-")}`,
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
    const { data } = await client.requestJson<{ data?: unknown }>(targetPath);
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "history") {
    const page = getNumberFlag(ctx.args.flags, "page") ?? 1;
    const pageSize = getNumberFlag(ctx.args.flags, "page-size") ?? 10;
    const recordType = getStringFlag(ctx.args.flags, "type") || "all";
    const search = getStringFlag(ctx.args.flags, "search");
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

  if (sub === "download") {
    const recordId = getStringFlag(ctx.args.flags, "record-id");
    const rawUrl = getStringFlag(ctx.args.flags, "url");
    const outPath = requireStringFlag(ctx.args.flags, "out", "保存路径");
    if (!recordId && !rawUrl) {
      throw new CliError("请提供 --record-id <记录ID> 或 --url <下载地址>", {
        code: "DOWNLOAD_SOURCE_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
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
