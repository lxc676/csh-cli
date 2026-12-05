import { CliError } from "./errors";

export type OutputContext = {
  json: boolean;
  quiet: boolean;
};

export function logProgress(ctx: OutputContext, message: string): void {
  if (ctx.quiet) return;
  process.stderr.write(`${message}\n`);
}

export function emitResult(
  ctx: OutputContext,
  data: unknown,
  humanLines?: string | string[],
): void {
  if (ctx.json || humanLines === undefined) {
    process.stdout.write(`${JSON.stringify({ ok: true, data }, null, 2)}\n`);
    return;
  }
  const text = Array.isArray(humanLines) ? humanLines.join("\n") : humanLines;
  process.stdout.write(`${text}\n`);
}

export function emitError(ctx: OutputContext, error: unknown): number {
  const cliError =
    error instanceof CliError
      ? error
      : new CliError(
          error instanceof Error ? error.message : String(error),
        );

  if (ctx.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: false,
          error: {
            code: cliError.code,
            message: cliError.message,
            ...(cliError.status !== undefined ? { status: cliError.status } : {}),
            ...(cliError.details !== undefined ? { details: cliError.details } : {}),
          },
        },
        null,
        2,
      )}\n`,
    );
  } else {
    process.stderr.write(`[错误:${cliError.code}] ${cliError.message}\n`);
    if (cliError.details && typeof cliError.details === "object") {
      const record = cliError.details as Record<string, unknown>;
      if (typeof record.requestId === "string" && record.requestId) {
        process.stderr.write(`请求编号 requestId: ${record.requestId}\n`);
      }
      if (typeof record.rechargeUrl === "string" && record.rechargeUrl) {
        process.stderr.write(`官网钱包充值: ${record.rechargeUrl}\n`);
      }
      if (typeof record.packagesUrl === "string" && record.packagesUrl) {
        process.stderr.write(`官网套餐购买: ${record.packagesUrl}\n`);
      }
    }
  }
  return cliError.exitCode;
}

export function formatFenToYuan(fen: unknown): string {
  const num = Number(fen);
  if (!Number.isFinite(num)) return "0.00 元";
  return `${(num / 100).toFixed(2)} 元`;
}
