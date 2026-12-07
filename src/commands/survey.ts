import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  getBooleanFlag,
  getNumberFlag,
  getStringFlag,
  readJsonFile,
  requireStringFlag,
  writeOutputFile,
} from "../args";
import { CshClient } from "../client";
import { resolveRuntimeConnection } from "../config";
import { CliError, EXIT_CODES } from "../errors";
import { emitResult, formatFenToYuan } from "../format";
import type { CommandContext } from "./auth";
import { resolveDownloadDestination } from "./rewrite";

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

export function surveyHelpText(): string {
  return [
    "用法: csh survey <subcommand> [options]   (问卷工具)",
    "",
    "元数据与能力查询:",
    "  models              列出可用的 AI 模型列表",
    "  platforms           列出支持的问卷平台能力（问卷星、腾讯问卷等）",
    "  ip-options          查询可用投放代理 IP 选项",
    "  regions             查询可选投放地区（省市）",
    "  capabilities        查询 AI 定制支持的统计指标与分析能力",
    "",
    "问卷解析与管理:",
    "  list                列出已导入/保存的问卷（--limit）",
    "  version             查看指定问卷版本详情（--survey-id --version）",
    "  import-url          通过问卷链接导入并解析（--url [--structure-only]）",
    "  import-html         通过本地 HTML 文件导入问卷（--file [--source-name]）",
    "  import-json         通过本地 JSON 文件导入问卷（--file [--source-name]）",
    "  inspect-url         诊断问卷链接的题型与可做的统计分析（--url [--sample-size]）",
    "",
    "AI 问卷生成与定制对话:",
    "  generate            创建 AI 问卷生成订单（--file <requirements.json> 或快捷参数，仅下单不自动付款）",
    "  ai-session-create   创建 AI 定制对话会话（--survey-id --version --model-id）",
    "  ai-session-list     列出 AI 定制会话（[--drafts-only]）",
    "  ai-session-get      查询 AI 会话当前状态与方案（--session-id）",
    "  ai-session-message  发送 AI 定制需求消息（--session-id --content --model-id --sample-size [--revision]）",
    "  ai-session-pause    暂停 AI 定制会话（--session-id）",
    "  ai-confirm          确认 AI 方案并创建待支付定制订单（--file <payload.json>）",
    "",
    "报价、订单、支付与交付导出:",
    "  quote               普通投放询价（--survey-id --version --count [--delivery-file]）",
    "  orders              列出问卷 AI 订单（[--kind questionnaire|customization|standard]）",
    "  order-get           查看订单详情（--order-id）",
    "  order-cancel        取消未完成订单（--order-id）",
    "  pay                 创建微信/支付宝支付订单并返回付款码/链接（--kind --title --provider）",
    "  pay-status          查询本地支付订单状态（--order-no）",
    "  delivery-list       列出投放交付订单（[--limit]）",
    "  delivery-get        查询投放交付进度（--order-id）",
    "  delivery-cancel     取消投放交付订单（--order-id）",
    "  export              导出真实答卷数据（--order-id [--format csv|json] --out <路径>）",
    "",
    "示例:",
    "  csh survey import-url --url 'https://www.wjx.cn/vm/xxxx.aspx' --json",
    "  csh survey inspect-url --url 'https://www.wjx.cn/vm/xxxx.aspx' --sample-size 200 --json",
    "  csh survey delivery-get --order-id <orderId> --json",
    "  csh survey export --order-id <orderId> --format csv --out ./answers.csv",
  ].join("\n");
}

function buildDefaultDeliverySettings(targetCount: number) {
  return {
    targetCount,
    seed: Math.floor(Math.random() * 1_000_000),
    durationMinSeconds: 45,
    durationMaxSeconds: 180,
    intervalLevel: "2",
    sourceRatios: { mobile: 60, link: 20, wechat: 20 },
    targetConcurrency: 1,
    ipAllocations: [{ kind: "server", ratio: 100 }],
    proxyRegions: [],
    pauseAfterGeneration: false,
  };
}

export async function runSurveyCommand(ctx: CommandContext): Promise<void> {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${surveyHelpText()}\n`);
    return;
  }

  const client = createAuthedClient(ctx);

  switch (sub) {
    case "models": {
      const { data } = await client.requestJson("/api/v1/ai/models");
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "platforms": {
      const { data } = await client.requestJson("/api/v1/survey-platforms");
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "ip-options": {
      const { data } = await client.requestJson("/api/v1/submission-ip-options");
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "regions": {
      const { data } = await client.requestJson("/api/v1/submission-regions");
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "capabilities": {
      const { data } = await client.requestJson("/api/v1/ai/orders/capabilities");
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "list": {
      const limit = getNumberFlag(ctx.args.flags, "limit") ?? 50;
      const { data } = await client.requestJson(
        `/api/v1/surveys?limit=${encodeURIComponent(String(limit))}`,
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "version": {
      const surveyId = requireStringFlag(ctx.args.flags, "survey-id", "问卷 ID");
      const version = getNumberFlag(ctx.args.flags, "version") ?? 1;
      const { data } = await client.requestJson(
        `/api/v1/surveys/${encodeURIComponent(surveyId)}/versions/${encodeURIComponent(String(version))}`,
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "import-url": {
      const url = requireStringFlag(ctx.args.flags, "url", "问卷链接");
      const structureOnly = getBooleanFlag(ctx.args.flags, "structure-only");
      const { data } = await client.requestJson("/api/v1/surveys/import-url", {
        method: "POST",
        body: {
          url,
          ...(structureOnly ? { structureOnly: true } : {}),
        },
        timeoutMs: 60_000,
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "import-html": {
      const filePath = requireStringFlag(ctx.args.flags, "file", "HTML 文件路径");
      const resolved = path.resolve(filePath);
      if (!fs.existsSync(resolved)) {
        throw new CliError(`HTML 文件不存在：${resolved}`, {
          code: "FILE_NOT_FOUND",
          exitCode: EXIT_CODES.USAGE_ERROR,
        });
      }
      const html = fs.readFileSync(resolved, "utf8");
      const sourceName =
        getStringFlag(ctx.args.flags, "source-name") || path.basename(resolved);
      const { data } = await client.requestJson("/api/v1/surveys/import-html", {
        method: "POST",
        body: { html, sourceName },
        timeoutMs: 60_000,
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "import-json": {
      const filePath = requireStringFlag(ctx.args.flags, "file", "JSON 文件路径");
      const payload = readJsonFile<Record<string, unknown>>(filePath);
      const sourceName = getStringFlag(ctx.args.flags, "source-name");
      const suffix = sourceName
        ? `?source_name=${encodeURIComponent(sourceName)}`
        : "";
      const { data } = await client.requestJson(
        `/api/v1/surveys/import-json${suffix}`,
        {
          method: "POST",
          body: payload,
          timeoutMs: 60_000,
        },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "inspect-url": {
      const url = requireStringFlag(ctx.args.flags, "url", "问卷链接");
      const sampleSize = getNumberFlag(ctx.args.flags, "sample-size");
      const { data } = await client.requestJson("/api/v1/surveys/inspect-url", {
        method: "POST",
        body: {
          url,
          ...(sampleSize !== undefined ? { sampleSize } : {}),
        },
        timeoutMs: 60_000,
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "generate": {
      const filePath = getStringFlag(ctx.args.flags, "file");
      const requestId =
        getStringFlag(ctx.args.flags, "request-id") || randomUUID();
      let body: Record<string, unknown>;
      if (filePath) {
        const raw = readJsonFile<Record<string, unknown>>(filePath);
        body =
          "requirements" in raw
            ? { requestId, ...raw }
            : { requestId, requirements: raw };
      } else {
        const modelId = requireStringFlag(ctx.args.flags, "model-id", "模型 ID");
        const researchTopic = requireStringFlag(
          ctx.args.flags,
          "topic",
          "研究主题",
        );
        const researchGoal =
          getStringFlag(ctx.args.flags, "goal") || researchTopic;
        const targetAudience =
          getStringFlag(ctx.args.flags, "audience") || "通用受访群体";
        const questionCount = getNumberFlag(ctx.args.flags, "count") ?? 20;
        const scalePoints = getNumberFlag(ctx.args.flags, "scale") ?? 5;
        if (![3, 5, 7].includes(scalePoints)) {
          throw new CliError("--scale 仅支持 3、5 或 7", {
            code: "INVALID_SCALE_POINTS",
            exitCode: EXIT_CODES.USAGE_ERROR,
          });
        }
        const reverseCount = getNumberFlag(ctx.args.flags, "reverse-count") ?? 0;
        const rawTypes =
          getStringFlag(ctx.args.flags, "question-types") || "single,scale";
        const rawMethods =
          getStringFlag(ctx.args.flags, "analysis-methods") ||
          "descriptive,reliability";
        body = {
          requestId,
          requirements: {
            modelId,
            researchTopic,
            researchGoal,
            targetAudience,
            questionCount,
            scalePoints,
            questionTypes: rawTypes
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            reverseCount,
            dimensions: [],
            requiredQuestions:
              getStringFlag(ctx.args.flags, "required-questions") || "",
            analysisMethods: rawMethods
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            additionalRequirements:
              getStringFlag(ctx.args.flags, "extra") || "",
          },
        };
      }
      const { data } = await client.requestJson(
        "/api/v1/ai/orders/questionnaire",
        {
          method: "POST",
          body,
          timeoutMs: 60_000,
        },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "ai-session-create": {
      const surveyId = requireStringFlag(ctx.args.flags, "survey-id", "问卷 ID");
      const surveyVersion = getNumberFlag(ctx.args.flags, "version") ?? 1;
      const modelId = requireStringFlag(ctx.args.flags, "model-id", "模型 ID");
      const { data } = await client.requestJson("/api/v1/ai/sessions", {
        method: "POST",
        body: { surveyId, surveyVersion, modelId },
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "ai-session-list": {
      const draftsOnly = getBooleanFlag(ctx.args.flags, "drafts-only");
      const { data } = await client.requestJson(
        `/api/v1/ai/sessions${draftsOnly ? "?draftsOnly=true" : ""}`,
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "ai-session-get": {
      const sessionId =
        ctx.args.positionals[2] ||
        requireStringFlag(ctx.args.flags, "session-id", "会话 ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/sessions/${encodeURIComponent(sessionId)}`,
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "ai-session-message": {
      const sessionId = requireStringFlag(
        ctx.args.flags,
        "session-id",
        "AI 定制会话 ID",
      );
      const content = requireStringFlag(ctx.args.flags, "content", "定制需求内容");
      const modelId = requireStringFlag(ctx.args.flags, "model-id", "模型 ID");
      const sampleSize = getNumberFlag(ctx.args.flags, "sample-size") ?? 200;
      const revision = getNumberFlag(ctx.args.flags, "revision") ?? 1;
      const messageId =
        getStringFlag(ctx.args.flags, "message-id") || randomUUID();
      const rawMetrics = getStringFlag(ctx.args.flags, "metrics") || "";
      const selectedStatisticalMetrics = rawMetrics
        ? rawMetrics
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const buildModelProposal = !getBooleanFlag(ctx.args.flags, "no-proposal");
      const localScaleGeneration = !getBooleanFlag(
        ctx.args.flags,
        "no-local-scale",
      );

      const { data } = await client.requestJson(
        `/api/v1/ai/sessions/${encodeURIComponent(sessionId)}/messages`,
        {
          method: "POST",
          body: {
            content,
            revision,
            messageId,
            modelId,
            sampleSize,
            localScaleGeneration,
            buildModelProposal,
            selectedStatisticalMetrics,
          },
          timeoutMs: 310_000,
        },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "ai-session-pause": {
      const sessionId =
        ctx.args.positionals[2] ||
        requireStringFlag(ctx.args.flags, "session-id", "会话 ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/sessions/${encodeURIComponent(sessionId)}/pause`,
        { method: "POST" },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "ai-confirm": {
      const filePath = requireStringFlag(
        ctx.args.flags,
        "file",
        "AI 方案确认请求 JSON 文件路径",
      );
      const payload = readJsonFile<Record<string, unknown>>(filePath);
      const requestId =
        typeof payload.requestId === "string" && payload.requestId
          ? payload.requestId
          : randomUUID();
      const { data } = await client.requestJson(
        "/api/v1/ai/orders/customization/confirmed",
        {
          method: "POST",
          body: {
            ...payload,
            requestId,
            localScaleGeneration: true,
          },
          timeoutMs: 60_000,
        },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "quote": {
      const surveyId = requireStringFlag(ctx.args.flags, "survey-id", "问卷 ID");
      const surveyVersion = getNumberFlag(ctx.args.flags, "version") ?? 1;
      const count = getNumberFlag(ctx.args.flags, "count");
      if (!count || count < 1) {
        throw new CliError("请通过 --count 提供有效的目标样本量（正整数）", {
          code: "INVALID_COUNT",
          exitCode: EXIT_CODES.USAGE_ERROR,
        });
      }
      const deliveryFile = getStringFlag(ctx.args.flags, "delivery-file");
      const deliverySettings = deliveryFile
        ? readJsonFile<Record<string, unknown>>(deliveryFile)
        : buildDefaultDeliverySettings(count);
      const { data } = await client.requestJson("/api/v1/commerce/task-quote", {
        method: "POST",
        body: {
          kind: "standard",
          count,
          surveyId,
          surveyVersion,
          deliverySettings,
        },
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "orders": {
      const kind = getStringFlag(ctx.args.flags, "kind");
      const suffix = kind ? `?kind=${encodeURIComponent(kind)}` : "";
      const { data } = await client.requestJson(`/api/v1/ai/orders${suffix}`);
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "order-get": {
      const orderId =
        ctx.args.positionals[2] ||
        requireStringFlag(ctx.args.flags, "order-id", "订单 ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/orders/${encodeURIComponent(orderId)}`,
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "order-cancel": {
      const orderId =
        ctx.args.positionals[2] ||
        requireStringFlag(ctx.args.flags, "order-id", "订单 ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/orders/${encodeURIComponent(orderId)}/cancel`,
        { method: "POST" },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "pay": {
      const kind = requireStringFlag(
        ctx.args.flags,
        "kind",
        "订单类型（questionnaire | customization | standard | excel_backfill）",
      );
      if (
        !["questionnaire", "customization", "standard", "excel_backfill"].includes(
          kind,
        )
      ) {
        throw new CliError(`无效的 --kind "${kind}"`, {
          code: "INVALID_ORDER_KIND",
          exitCode: EXIT_CODES.USAGE_ERROR,
        });
      }
      const title = requireStringFlag(ctx.args.flags, "title", "订单标题");
      const provider = requireStringFlag(
        ctx.args.flags,
        "provider",
        "支付渠道（wechat | alipay）",
      );
      if (provider !== "wechat" && provider !== "alipay") {
        throw new CliError("--provider 仅支持 wechat 或 alipay", {
          code: "INVALID_PROVIDER",
          exitCode: EXIT_CODES.USAGE_ERROR,
        });
      }
      const upstreamOrderId = getStringFlag(ctx.args.flags, "upstream-order-id");
      const payloadFile = getStringFlag(ctx.args.flags, "payload-file");
      const input: Record<string, unknown> = {
        kind,
        title,
        provider,
        ...(upstreamOrderId ? { upstreamOrderId } : {}),
      };
      if (payloadFile) {
        const extraPayload = readJsonFile<Record<string, unknown>>(payloadFile);
        if (kind === "standard") {
          input.standardPayload = {
            idempotencyKey: randomUUID(),
            ...extraPayload,
          };
        } else if (kind === "excel_backfill") {
          input.excelBackfillPayload = {
            idempotencyKey: randomUUID(),
            ...extraPayload,
          };
        }
      }
      const { data } = await client.trpcMutation<Record<string, unknown>>(
        "payment.createSurveyOrder",
        input,
      );
      const orderNo = String(data.orderNo ?? "-");
      const amountFen = data.amountFen ?? data.amount;
      const codeUrl =
        typeof data.codeUrl === "string" ? data.codeUrl : undefined;
      const payUrl =
        typeof data.payUrl === "string"
          ? data.payUrl
          : typeof data.paymentUrl === "string"
            ? data.paymentUrl
            : undefined;
      emitResult(ctx.output, data, [
        `支付订单已创建：orderNo=${orderNo}`,
        `支付渠道：${provider === "wechat" ? "微信支付" : "支付宝"}`,
        ...(amountFen !== undefined ? [`应付金额：${formatFenToYuan(amountFen)}`] : []),
        ...(codeUrl ? [`支付二维码链接：${codeUrl}`] : []),
        ...(payUrl ? [`支付链接：${payUrl}`] : []),
        `查询状态：csh survey pay-status --order-no ${orderNo}`,
      ]);
      return;
    }

    case "pay-status": {
      const orderNo =
        ctx.args.positionals[2] ||
        requireStringFlag(ctx.args.flags, "order-no", "本地支付订单号");
      const { data } = await client.trpcQuery<Record<string, unknown>>(
        "payment.surveyOrderStatus",
        { orderNo },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "delivery-list": {
      const limit = getNumberFlag(ctx.args.flags, "limit") ?? 50;
      const { data } = await client.requestJson(
        `/api/v1/delivery/orders?limit=${encodeURIComponent(String(limit))}`,
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "delivery-get": {
      const orderId =
        ctx.args.positionals[2] ||
        requireStringFlag(ctx.args.flags, "order-id", "交付订单 ID");
      const { data } = await client.requestJson(
        `/api/v1/delivery/orders/${encodeURIComponent(orderId)}`,
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "delivery-cancel": {
      const orderId =
        ctx.args.positionals[2] ||
        requireStringFlag(ctx.args.flags, "order-id", "交付订单 ID");
      const { data } = await client.requestJson(
        `/api/v1/delivery/orders/${encodeURIComponent(orderId)}/cancel`,
        { method: "POST" },
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }

    case "export": {
      const orderId = requireStringFlag(
        ctx.args.flags,
        "order-id",
        "交付订单 ID",
      );
      const format = getStringFlag(ctx.args.flags, "format") || "csv";
      if (format !== "csv" && format !== "json") {
        throw new CliError("--format 仅支持 csv 或 json", {
          code: "INVALID_FORMAT",
          exitCode: EXIT_CODES.USAGE_ERROR,
        });
      }
      const outPath = requireStringFlag(ctx.args.flags, "out", "导出文件路径");
      const downloaded = await client.downloadFile(
        `/api/v1/delivery/orders/${encodeURIComponent(orderId)}/data?format=${format}`,
        { fallbackFilename: `survey_${orderId}.${format}` },
      );
      const dest = resolveDownloadDestination(outPath, downloaded.filename);
      const savedPath = writeOutputFile(dest, downloaded.buffer);
      emitResult(
        ctx.output,
        {
          orderId,
          format,
          savedPath,
          filename: downloaded.filename,
          bytes: downloaded.buffer.length,
        },
        [`答卷数据已导出至：${savedPath}（${downloaded.buffer.length} 字节）`],
      );
      return;
    }

    default:
      throw new CliError(`未知的 survey 子命令：${sub}\n\n${surveyHelpText()}`, {
        code: "UNKNOWN_SUBCOMMAND",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
  }
}
