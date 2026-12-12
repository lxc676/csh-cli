import { randomUUID } from "node:crypto";
import path from "node:path";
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
import {
  normalizePlatformOrThrow,
  resolveDownloadDestination,
  validateUploadDocument,
} from "./rewrite";

const TERMINAL_DETECT_STATUSES = new Set([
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

export function detectHelpText(sub?: string): string {
  switch (sub) {
    case "file-quote":
      return [
        "用法: csh detect file-quote --file <path> [--json]",
        "",
        "上传并预解析 .docx / .txt 文档字数与 AIGC 检测费用/额度。",
      ].join("\n");
    case "file":
      return [
        "用法: csh detect file --file <path> [--platform cnki] [--lang zh] [--wait] [--out ./report.zip] [--json]",
        "",
        "提交 .docx / .txt 文档 AIGC 检测任务（最大 30MB），支持 --wait 自动轮询并下载报告压缩包。",
      ].join("\n");
    case "text-quote":
      return [
        "用法: csh detect text-quote (--text <文本> | --file <path> | --stdin) [--json]",
        "",
        "预估 2000 字以内文本 AIGC 检测费用与额度。",
      ].join("\n");
    case "text":
      return [
        "用法: csh detect text (--text <文本> | --file <path> | --stdin) [--platform cnki] [--lang zh] [--json]",
        "",
        "对 2000 字以内文本执行实时 AIGC 检测。",
      ].join("\n");
    default:
      return [
        "用法: csh detect <subcommand> [options]   (查AI / AIGC 检测)",
        "",
        "子命令:",
        "  text-quote   文本 AIGC 检测询价（最多 2000 字）",
    "  text         文本 AIGC 检测（支持 --text / --file / --stdin）",
    "  file-quote   文档 AIGC 检测询价（.docx / .txt）",
    "  file         提交文档 AIGC 检测任务（支持 --wait 轮询并 --out 自动下载报告）",
    "  file-status  查询文档 AIGC 检测任务状态（--task-id）",
    "  request      按 requestId 恢复/查询文本检测结果",
    "  history      查看 AIGC 检测历史（--mode text|file）",
    "  download     下载检测报告（--url <report.url> --out <路径>）",
    "",
    "示例:",
    "  csh detect text-quote --text '待检测段落...' --json",
    "  csh detect text --platform cnki --lang zh --text '待检测段落...' --json",
    "  csh detect file-quote --file ./paper.docx --json",
    "  csh detect file --file ./paper.docx --platform cnki --wait --out ./report.zip",
  ].join("\n");
  }
}

function formatDetectRiskLevel(raw: unknown): string {
  const value = String(raw ?? "").trim().toLowerCase();
  switch (value) {
    case "high":
      return "高风险 (high)";
    case "medium":
      return "中风险 (medium)";
    case "low":
      return "低风险 (low)";
    case "none":
      return "无风险 (none)";
    default:
      return value || "-";
  }
}

function formatRatioPercent(raw: unknown): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) return String(raw ?? "-");
  return `${num}%`;
}

function formatDetectFileStatusLabel(
  status: string,
  progress?: { current?: number; total?: number },
): string {
  if (status === "done" || status === "completed") return "检测完成 (100%)";
  const curr = Number(progress?.current);
  const total = Number(progress?.total);
  const pct =
    Number.isFinite(curr) && Number.isFinite(total) && total > 0
      ? Math.min(100, Math.round((curr / total) * 100))
      : null;
  if (status === "processing" || status === "pending") {
    if (pct !== null && total >= 4 && curr >= 3) {
      return `打包保存报告中 (${pct}%)`;
    }
    return pct !== null ? `云端检测分析中 (${pct}%)` : "云端检测分析中";
  }
  return pct !== null ? `${status} (${pct}%)` : status;
}

function buildDetectBillingSummary(
  rawQuote: Record<string, unknown>,
  baseUrl: string,
) {
  const isMemberFree =
    rawQuote.hasActiveSubscription === true ||
    rawQuote.walletAccess === "member" ||
    rawQuote.chargeKind === "membership";
  const servicePriceFen = Number(rawQuote.servicePriceFen ?? 0);
  const payableFen = isMemberFree ? 0 : Math.max(0, servicePriceFen);
  const walletAvailableFen =
    typeof rawQuote.walletAvailableFen === "number"
      ? rawQuote.walletAvailableFen
      : null;
  const shortfallFen =
    !isMemberFree && walletAvailableFen !== null && payableFen > walletAvailableFen
      ? payableFen - walletAvailableFen
      : 0;
  const rechargeUrl = `${baseUrl}/payment/wallet`;
  const packagesUrl = `${baseUrl}/payment/packages`;
  const billingGuidance = isMemberFree
    ? "当前账号在会员时长有效期内，AIGC 检测免费（不扣钱包余额）。"
    : payableFen > 0
      ? "当前账号不在会员有效期内，本次按后台价格从钱包扣费；开通会员时长套餐后有效期内检测免费不扣钱包。"
      : "当前检测免费，无需扣费。";
  return {
    isMemberFree,
    billingGuidance,
    rechargeUrl,
    packagesUrl,
    billingSummary: {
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
      sufficient: rawQuote.sufficient !== false,
      advice: billingGuidance,
    },
  };
}

export async function runDetectCommand(ctx: CommandContext): Promise<void> {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${detectHelpText(ctx.args.positionals[2])}\n`);
    return;
  }

  if (sub === "text-quote") {
    const text = await readTextInput(ctx.args.flags);
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{
      success?: boolean;
      data?: Record<string, unknown>;
    }>("/api/rewrite/detect/aigc/text/quote", {
      method: "POST",
      body: { text },
    });
    const rawQuote = (data.data ?? data) as Record<string, unknown>;
    const summary = buildDetectBillingSummary(rawQuote, client.baseUrl);
    const quote: Record<string, unknown> = {
      ...rawQuote,
      ...summary,
    };
    emitResult(ctx.output, quote, [
      `检测字数: ${String(quote.charCount ?? "-")}`,
      `计费方式: ${String(quote.billingLabel ?? quote.chargeKind ?? "-")}`,
      `预估费用: ${summary.isMemberFree ? "¥0.00（会员时长内免费）" : formatFenToYuan(quote.servicePriceFen)}`,
      `计费说明: ${summary.billingGuidance}`,
      ...(quote.sufficient === false
        ? [
            `余额或额度不足，可任选其一：`,
            `  方案 A（按次充钱包）：${summary.rechargeUrl}`,
            `  方案 B（开会员时长免费用）：${summary.packagesUrl}`,
          ]
        : []),
    ]);
    return;
  }

  if (sub === "text") {
    const text = await readTextInput(ctx.args.flags);
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki",
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (language !== "zh" && language !== "en") {
      throw new CliError(`无效的 --lang "${language}"，可选：zh、en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    const requestId =
      getStringFlag(ctx.args.flags, "request-id") || `cli_${randomUUID()}`;
    const client = createAuthedClient(ctx);

    const { data } = await client.requestJson<{
      success?: boolean;
      data?: Record<string, unknown>;
    }>("/api/rewrite/detect/aigc/text", {
      method: "POST",
      body: { text, platform, language, requestId },
      timeoutMs: 120_000,
    });
    const payload: Record<string, unknown> = {
      requestId,
      ...((data.data ?? data) as Record<string, unknown>),
    };
    const confidenceNum = Number(payload.confidence);
    const hasConfidence = Number.isFinite(confidenceNum);
    const descriptions = Array.isArray(payload.descriptions)
      ? payload.descriptions.filter(
          (item): item is string => typeof item === "string" && Boolean(item.trim()),
        )
      : [];
    emitResult(ctx.output, payload, [
      `检测完成（requestId: ${requestId}）`,
      ...(hasConfidence
        ? [`综合 AIGC 参考率: ${confidenceNum.toFixed(2)}%`]
        : []),
      ...(payload.charCount !== undefined
        ? [`检测字数: ${String(payload.charCount)}`]
        : []),
      ...(payload.aiFeatureRatio !== undefined
        ? [`AI 特征占比: ${formatRatioPercent(payload.aiFeatureRatio)}`]
        : []),
      ...(payload.suspectRatio !== undefined
        ? [`疑似 AI 占比: ${formatRatioPercent(payload.suspectRatio)}`]
        : []),
      ...(payload.humanRatio !== undefined
        ? [`人工占比: ${formatRatioPercent(payload.humanRatio)}`]
        : []),
      `风险等级: ${formatDetectRiskLevel(payload.riskLevel ?? payload.label)}`,
      ...(descriptions.length > 0
        ? [`检测摘要: ${descriptions.join("；")}`]
        : []),
    ]);
    return;
  }

  if (sub === "request") {
    const requestId =
      ctx.args.positionals[2] ||
      requireStringFlag(ctx.args.flags, "request-id", "请求编号");
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{ data?: unknown }>(
      `/api/rewrite/detect/requests/${encodeURIComponent(requestId)}`,
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "file-quote") {
    const filePath = validateUploadDocument(
      requireStringFlag(
        ctx.args.flags,
        "file",
        "待检测的 .docx 或 .txt 文件路径",
      ),
    );
    const client = createAuthedClient(ctx);
    const { data } = await client.uploadFileJson<{
      success?: boolean;
      data?: Record<string, unknown>;
    }>("/api/rewrite/detect/aigc/file/quote", filePath);
    const rawQuote = (data.data ?? data) as Record<string, unknown>;
    const summary = buildDetectBillingSummary(rawQuote, client.baseUrl);
    const quote: Record<string, unknown> = {
      ...rawQuote,
      ...summary,
    };
    emitResult(ctx.output, quote, [
      `文件: ${String(quote.sourceName ?? path.basename(filePath))}`,
      `提取字数: ${String(quote.extractedChars ?? "-")}`,
      `计费方式: ${String(quote.billingLabel ?? quote.chargeKind ?? "-")}`,
      `预估费用: ${summary.isMemberFree ? "¥0.00（会员时长内免费）" : formatFenToYuan(quote.servicePriceFen)}`,
      `计费说明: ${summary.billingGuidance}`,
      ...(quote.sufficient === false
        ? [
            `余额或额度不足，可任选其一：`,
            `  方案 A（按次充钱包）：${summary.rechargeUrl}`,
            `  方案 B（开会员时长免费用）：${summary.packagesUrl}`,
          ]
        : []),
    ]);
    return;
  }

  if (sub === "file") {
    const filePath = validateUploadDocument(
      requireStringFlag(
        ctx.args.flags,
        "file",
        "待检测的 .docx 或 .txt 文件路径",
      ),
    );
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki",
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (language !== "zh" && language !== "en") {
      throw new CliError(`无效的 --lang "${language}"，可选：zh、en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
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
    }>("/api/rewrite/detect/aigc/file", filePath, {
      platform,
      language,
      requestId,
    });
    const taskInfo = (created.data ?? created) as Record<string, unknown>;
    const taskId = taskInfo.taskId;

    if (!shouldWait || !taskId) {
      const payload = { requestId, ...taskInfo };
      emitResult(ctx.output, payload, [
        `文档 AIGC 检测任务已提交：taskId=${String(taskId ?? "-")}`,
        `请求编号：${requestId}`,
        `当前状态：${String(taskInfo.status ?? "processing")}`,
      ]);
      return;
    }

    const deadline = Date.now() + timeoutSec * 1000;
    let latest: Record<string, unknown> = taskInfo;
    while (true) {
      const { data: pollRes } = await client.requestJson<{
        success?: boolean;
        data?: Record<string, unknown>;
      }>(`/api/rewrite/detect/aigc/file/jobs/${encodeURIComponent(String(taskId))}`);
      latest = (pollRes.data ?? pollRes) as Record<string, unknown>;
      const status = String(latest.status ?? "");
      const progress = latest.progress as
        | { current?: number; total?: number }
        | undefined;
      logProgress(
        ctx.output,
        `文档检测进度：${formatDetectFileStatusLabel(status, progress)}`,
      );
      if (TERMINAL_DETECT_STATUSES.has(status)) {
        break;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          `等待文档检测超时（>${timeoutSec}s），可使用 \`csh detect file-status --task-id ${taskId}\` 继续查询`,
          {
            code: "POLL_TIMEOUT",
            exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
            details: { requestId, taskId, latest },
          },
        );
      }
      await sleep(pollIntervalSec * 1000);
    }

    const finalStatus = String(latest.status ?? "");
    if (finalStatus !== "done" && finalStatus !== "completed") {
      const errMsg =
        (latest.error as { message?: string } | null)?.message ||
        `文档检测未成功，终态：${finalStatus}`;
      const isBilling = isBillingOrQuotaMessage("FILE_DETECT_FAILED", errMsg);
      throw new CliError(errMsg, {
        code: "FILE_DETECT_FAILED",
        exitCode: isBilling
          ? EXIT_CODES.BILLING_OR_QUOTA_ERROR
          : EXIT_CODES.GENERAL_ERROR,
        details: {
          requestId,
          taskId,
          latest,
          ...(isBilling ? buildRechargeLinks(client.baseUrl) : {}),
        },
      });
    }

    const reportObj = latest.report as
      | { url?: string; filename?: string }
      | null
      | undefined;
    let savedPath: string | undefined;
    if (outPath && reportObj?.url) {
      const downloaded = await client.downloadFile(reportObj.url, {
        fallbackFilename: reportObj.filename || "AIGC检测报告.zip",
      });
      const dest = resolveDownloadDestination(outPath, downloaded.filename);
      savedPath = writeOutputFile(dest, downloaded.buffer);
    }

    const reportPageUrl = latest.workspaceId
      ? `${client.baseUrl}/reports/view?reportId=${encodeURIComponent(String(latest.workspaceId))}`
      : undefined;
    const absoluteDownloadUrl = reportObj?.url
      ? client.resolveUrl(reportObj.url)
      : undefined;
    const payload = {
      requestId,
      ...latest,
      ...(reportPageUrl ? { reportPageUrl } : {}),
      ...(absoluteDownloadUrl ? { downloadUrl: absoluteDownloadUrl } : {}),
      ...(savedPath ? { savedPath } : {}),
    };
    emitResult(ctx.output, payload, [
      `文档 AIGC 检测完成：taskId=${String(taskId)}`,
      ...(reportPageUrl ? [`在线交互报告与降AI：${reportPageUrl}`] : []),
      ...(absoluteDownloadUrl ? [`ZIP 报告下载地址：${absoluteDownloadUrl}`] : []),
      ...(savedPath ? [`报告已保存到：${savedPath}`] : []),
    ]);
    return;
  }

  if (sub === "file-status") {
    const taskId =
      ctx.args.positionals[2] ||
      requireStringFlag(ctx.args.flags, "task-id", "文件检测任务 ID");
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{ data?: unknown }>(
      `/api/rewrite/detect/aigc/file/jobs/${encodeURIComponent(taskId)}`,
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "history") {
    const mode = getStringFlag(ctx.args.flags, "mode") || "text";
    if (mode !== "text" && mode !== "file") {
      throw new CliError(`无效的 --mode "${mode}"，可选：text、file`, {
        code: "INVALID_MODE",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    const limit = getNumberFlag(ctx.args.flags, "limit") ?? 10;
    const client = createAuthedClient(ctx);
    const { data } = await client.requestJson<{ data?: unknown }>(
      `/api/rewrite/detect/history?mode=${encodeURIComponent(mode)}&limit=${encodeURIComponent(String(limit))}`,
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }

  if (sub === "download") {
    const reportUrl = requireStringFlag(
      ctx.args.flags,
      "url",
      "检测报告下载地址（report.url）",
    );
    const outPath = requireStringFlag(ctx.args.flags, "out", "本地保存路径");
    const client = createAuthedClient(ctx);
    const downloaded = await client.downloadFile(reportUrl, {
      fallbackFilename: "AIGC检测报告.zip",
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
      [`检测报告已下载至：${savedPath}（${downloaded.buffer.length} 字节）`],
    );
    return;
  }

  throw new CliError(`未知的 detect 子命令：${sub}\n\n${detectHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR,
  });
}
