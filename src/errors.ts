export const EXIT_CODES = {
  OK: 0,
  GENERAL_ERROR: 1,
  USAGE_ERROR: 2,
  AUTH_ERROR: 3,
  BILLING_OR_QUOTA_ERROR: 4,
  CONFLICT_OR_PENDING: 5,
  NETWORK_OR_TIMEOUT: 6,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export class CliError extends Error {
  readonly code: string;
  readonly exitCode: ExitCode;
  readonly status?: number;
  readonly details?: unknown;

  constructor(
    message: string,
    options: {
      code?: string;
      exitCode?: ExitCode;
      status?: number;
      details?: unknown;
    } = {},
  ) {
    super(message);
    this.name = "CliError";
    this.code = options.code ?? "CLI_ERROR";
    this.exitCode = options.exitCode ?? EXIT_CODES.GENERAL_ERROR;
    this.status = options.status;
    this.details = options.details;
  }
}

export function isBillingOrQuotaMessage(
  code?: string,
  message?: string,
): boolean {
  return /余额不足|可用余额|额度不足|额度已用完|额度超限|请充值|购买时长|开通会员|INSUFFICIENT_BALANCE|QUOTA_EXCEEDED/i.test(
    `${code ?? ""} ${message ?? ""}`,
  );
}

export function buildRechargeLinks(baseUrl: string): {
  rechargeUrl: string;
  packagesUrl: string;
} {
  const clean = baseUrl.replace(/\/+$/, "");
  return {
    rechargeUrl: `${clean}/payment/wallet`,
    packagesUrl: `${clean}/payment/packages`,
  };
}

export function classifyHttpExitCode(status: number, code?: string): ExitCode {
  if (status === 401 || status === 403 || code === "UNAUTHORIZED") {
    return EXIT_CODES.AUTH_ERROR;
  }
  if (
    status === 402 ||
    status === 429 ||
    code === "INSUFFICIENT_BALANCE" ||
    code === "QUOTA_EXCEEDED"
  ) {
    return EXIT_CODES.BILLING_OR_QUOTA_ERROR;
  }
  if (
    status === 409 ||
    code === "REQUEST_IN_PROGRESS" ||
    code === "ORIGINAL_REQUEST_UNKNOWN" ||
    code === "IDEMPOTENCY_CONFLICT"
  ) {
    return EXIT_CODES.CONFLICT_OR_PENDING;
  }
  if (status === 400 || status === 422 || code === "VALIDATION_ERROR") {
    return EXIT_CODES.USAGE_ERROR;
  }
  if (status === 504 || code === "CLIENT_TIMEOUT") {
    return EXIT_CODES.NETWORK_OR_TIMEOUT;
  }
  return EXIT_CODES.GENERAL_ERROR;
}
