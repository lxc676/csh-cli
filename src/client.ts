import fs from "node:fs";
import path from "node:path";
import {
  buildRechargeLinks,
  classifyHttpExitCode,
  CliError,
  EXIT_CODES,
  isBillingOrQuotaMessage,
} from "./errors";

export const SESSION_COOKIE_NAME = "app_session_id";

export type ClientOptions = {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
};

export type SseEvent = {
  event: string;
  data: unknown;
  rawData: string;
};

export function extractCookieValue(
  setCookieHeaders: string[],
  cookieName: string,
): string | undefined {
  for (const header of setCookieHeaders) {
    const firstPart = header.split(";")[0]?.trim();
    if (!firstPart) continue;
    const eqIndex = firstPart.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = firstPart.slice(0, eqIndex).trim();
    const value = firstPart.slice(eqIndex + 1).trim();
    if (name === cookieName && value) {
      return decodeURIComponent(value);
    }
  }
  return undefined;
}

export function getResponseSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const combined = response.headers.get("set-cookie");
  return combined ? [combined] : [];
}

function guessMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".txt":
      return "text/plain; charset=utf-8";
    case ".json":
      return "application/json";
    case ".csv":
      return "text/csv; charset=utf-8";
    case ".html":
    case ".htm":
      return "text/html; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

export function parseFilenameFromDisposition(
  disposition: string | null,
  fallback: string,
): string {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const basicMatch = disposition.match(/filename="?([^";]+)"?/i);
  return basicMatch?.[1]?.trim() || fallback;
}

export function parseSseBlock(block: string): SseEvent | null {
  const lines = block.split(/\r?\n/);
  let event = "message";
  const dataLines: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim() || "message";
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  const rawData = dataLines.join("\n");
  let data: unknown = rawData;
  try {
    data = JSON.parse(rawData);
  } catch {
    data = rawData;
  }
  return { event, data, rawData };
}

export class CshClient {
  readonly baseUrl: string;
  readonly token?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly origin: string;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.origin = new URL(this.baseUrl).origin;
  }

  resolveUrl(urlOrPath: string): string {
    if (/^https?:\/\//i.test(urlOrPath)) {
      return urlOrPath;
    }
    const normalizedPath = urlOrPath.startsWith("/")
      ? urlOrPath
      : `/${urlOrPath}`;
    return `${this.baseUrl}${normalizedPath}`;
  }

  private buildHeaders(
    method: string,
    extra: Record<string, string> = {},
    options: { includeAuth?: boolean } = {},
  ): Record<string, string> {
    const includeAuth = options.includeAuth ?? true;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "chuangsanhao-cli/0.1.5",
      ...extra,
    };
    if (includeAuth && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
      headers.Cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(this.token)}`;
    }
    if (includeAuth && !["GET", "HEAD"].includes(method.toUpperCase())) {
      headers.Origin = this.origin;
    }
    return headers;
  }

  private isSameOrigin(targetUrl: string): boolean {
    try {
      return new URL(targetUrl).origin === this.origin;
    } catch {
      return false;
    }
  }

  private async doFetch(
    urlOrPath: string,
    init: RequestInit = {},
    timeoutMs = 30_000,
    options: { redirect?: RequestRedirect } = {},
  ): Promise<Response> {
    const resolvedUrl = this.resolveUrl(urlOrPath);
    const sameOrigin = this.isSameOrigin(resolvedUrl);
    const method = (init.method ?? "GET").toUpperCase();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const response = await this.fetchImpl(resolvedUrl, {
        ...init,
        method,
        ...(options.redirect ? { redirect: options.redirect } : {}),
        headers: this.buildHeaders(
          method,
          (init.headers as Record<string, string>) ?? {},
          { includeAuth: sameOrigin },
        ),
        signal: controller.signal,
      });
      return response;
    } catch (error) {
      if (timedOut) {
        throw new CliError(`请求超时（>${Math.round(timeoutMs / 1000)}s）：${urlOrPath}`, {
          code: "CLIENT_TIMEOUT",
          exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
        });
      }
      throw new CliError(
        `无法连接到服务 ${this.baseUrl}：${error instanceof Error ? error.message : String(error)}`,
        {
          code: "NETWORK_ERROR",
          exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
        },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async toHttpError(response: Response): Promise<CliError> {
    const contentType = response.headers.get("content-type") ?? "";
    const body = /json/i.test(contentType)
      ? await response.json().catch(() => null)
      : await response.text().catch(() => "");

    let message = `请求失败（HTTP ${response.status}）`;
    let code = `HTTP_${response.status}`;
    let details: unknown = body;

    if (body && typeof body === "object") {
      const rec = body as Record<string, unknown>;
      // Standard rewrite/report error envelope: { success: false, error: { code, message } }
      if (rec.error && typeof rec.error === "object") {
        const errObj = rec.error as Record<string, unknown>;
        // tRPC error envelope: { error: { json: { message, data: { code } } } }
        const trpcJson =
          errObj.json && typeof errObj.json === "object"
            ? (errObj.json as Record<string, unknown>)
            : null;
        if (trpcJson) {
          if (typeof trpcJson.message === "string" && trpcJson.message) {
            message = trpcJson.message;
          }
          const trpcData =
            trpcJson.data && typeof trpcJson.data === "object"
              ? (trpcJson.data as Record<string, unknown>)
              : null;
          if (typeof trpcData?.code === "string" && trpcData.code) {
            code = trpcData.code;
          }
          details = trpcJson;
        } else {
          if (typeof errObj.message === "string" && errObj.message) {
            message = errObj.message;
          }
          if (typeof errObj.code === "string" && errObj.code) {
            code = errObj.code;
          }
          details = errObj;
        }
      } else if (typeof rec.error === "string" && rec.error) {
        // Express sendJsonError envelope: { error: "中文消息", code?: "..." }
        message = rec.error;
        if (typeof rec.code === "string" && rec.code) code = rec.code;
      } else if (typeof rec.detail === "string" && rec.detail) {
        message = rec.detail;
        if (typeof rec.code === "string" && rec.code) code = rec.code;
      } else if (typeof rec.message === "string" && rec.message) {
        message = rec.message;
        if (typeof rec.code === "string" && rec.code) code = rec.code;
      }
    } else if (typeof body === "string" && body.trim()) {
      message = body.trim().slice(0, 300);
    }

    const looksLikeBillingError = isBillingOrQuotaMessage(code, message);
    const exitCode = looksLikeBillingError
      ? EXIT_CODES.BILLING_OR_QUOTA_ERROR
      : classifyHttpExitCode(response.status, code);

    const enrichedDetails =
      exitCode === EXIT_CODES.BILLING_OR_QUOTA_ERROR
        ? {
            ...(details && typeof details === "object" && !Array.isArray(details)
              ? (details as Record<string, unknown>)
              : details !== undefined
                ? { raw: details }
                : {}),
            ...buildRechargeLinks(this.baseUrl),
          }
        : details;

    return new CliError(message, {
      code,
      status: response.status,
      exitCode,
      details: enrichedDetails,
    });
  }

  async requestJson<T = unknown>(
    urlOrPath: string,
    options: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<{ data: T; response: Response }> {
    const method = (options.method ?? "GET").toUpperCase();
    const extraHeaders: Record<string, string> = { ...(options.headers ?? {}) };
    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      extraHeaders["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(options.body);
    }

    const response = await this.doFetch(
      urlOrPath,
      {
        method,
        headers: extraHeaders,
        body: serializedBody,
      },
      options.timeoutMs ?? 30_000,
    );

    if (!response.ok) {
      throw await this.toHttpError(response);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!/json/i.test(contentType)) {
      throw new CliError(
        `接口返回格式异常（期望 JSON，实际 ${contentType || "unknown"}）`,
        {
          code: "INVALID_RESPONSE",
          status: response.status,
          exitCode: EXIT_CODES.GENERAL_ERROR,
        },
      );
    }

    const data = (await response.json()) as T;
    return { data, response };
  }

  async trpcQuery<T = unknown>(
    procedure: string,
    input?: unknown,
    timeoutMs = 30_000,
  ): Promise<{ data: T; response: Response }> {
    const querySuffix =
      input === undefined
        ? ""
        : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`;
    const { data, response } = await this.requestJson<Record<string, unknown>>(
      `/api/trpc/${procedure}${querySuffix}`,
      { method: "GET", timeoutMs },
    );
    return {
      data: unwrapTrpcResult<T>(data),
      response,
    };
  }

  async trpcMutation<T = unknown>(
    procedure: string,
    input?: unknown,
    timeoutMs = 30_000,
  ): Promise<{ data: T; response: Response }> {
    const body = input === undefined ? undefined : { json: input };
    const { data, response } = await this.requestJson<Record<string, unknown>>(
      `/api/trpc/${procedure}`,
      { method: "POST", body, timeoutMs },
    );
    return {
      data: unwrapTrpcResult<T>(data),
      response,
    };
  }

  async uploadBlobJson<T = unknown>(
    urlOrPath: string,
    bytes: Uint8Array | Buffer,
    filename: string,
    fields: Record<string, string | undefined> = {},
    options: { fieldName?: string; mimeType?: string; timeoutMs?: number } = {},
  ): Promise<{ data: T; response: Response }> {
    const form = new FormData();
    form.append(
      options.fieldName ?? "file",
      new Blob([new Uint8Array(bytes)], {
        type: options.mimeType ?? guessMimeType(filename),
      }),
      filename,
    );
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) {
        form.append(key, value);
      }
    }

    const response = await this.doFetch(
      urlOrPath,
      {
        method: "POST",
        body: form,
      },
      options.timeoutMs ?? 120_000,
    );

    if (!response.ok) {
      throw await this.toHttpError(response);
    }

    const data = (await response.json()) as T;
    return { data, response };
  }

  async uploadFileJson<T = unknown>(
    urlOrPath: string,
    filePath: string,
    fields: Record<string, string | undefined> = {},
    options: { fieldName?: string; timeoutMs?: number } = {},
  ): Promise<{ data: T; response: Response }> {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new CliError(`上传文件不存在：${resolved}`, {
        code: "FILE_NOT_FOUND",
        exitCode: EXIT_CODES.USAGE_ERROR,
      });
    }
    const bytes = fs.readFileSync(resolved);
    const filename = path.basename(resolved);
    return this.uploadBlobJson<T>(urlOrPath, bytes, filename, fields, options);
  }

  async postSse(
    urlOrPath: string,
    body: unknown,
    onEvent: (event: SseEvent) => void,
    timeoutMs = 360_000,
  ): Promise<void> {
    const response = await this.doFetch(
      urlOrPath,
      {
        method: "POST",
        headers: {
          Accept: "text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );

    if (!response.ok) {
      throw await this.toHttpError(response);
    }

    if (!response.body) {
      throw new CliError("服务端未返回流式响应体", {
        code: "EMPTY_STREAM",
        exitCode: EXIT_CODES.GENERAL_ERROR,
      });
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: !done });
        let boundaryIndex = buffer.search(/\r?\n\r?\n/);
        while (boundaryIndex !== -1) {
          const block = buffer.slice(0, boundaryIndex);
          const sepMatch = buffer.slice(boundaryIndex).match(/^\r?\n\r?\n/);
          const sepLen = sepMatch ? sepMatch[0].length : 2;
          buffer = buffer.slice(boundaryIndex + sepLen);
          const parsed = parseSseBlock(block);
          if (parsed) onEvent(parsed);
          boundaryIndex = buffer.search(/\r?\n\r?\n/);
        }
      }
      if (done) break;
    }

    const tail = buffer.trim();
    if (tail) {
      const parsed = parseSseBlock(tail);
      if (parsed) onEvent(parsed);
    }
  }

  async downloadFile(
    urlOrPath: string,
    options: {
      method?: string;
      body?: unknown;
      fallbackFilename?: string;
      timeoutMs?: number;
      maxRedirects?: number;
    } = {},
  ): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
    const maxRedirects = options.maxRedirects ?? 5;
    let currentUrl = this.resolveUrl(urlOrPath);
    let method = (options.method ?? "GET").toUpperCase();
    let serializedBody: string | undefined =
      options.body !== undefined ? JSON.stringify(options.body) : undefined;
    let response: Response | null = null;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const extraHeaders: Record<string, string> = { Accept: "*/*" };
      if (serializedBody !== undefined) {
        extraHeaders["Content-Type"] = "application/json";
      }
      response = await this.doFetch(
        currentUrl,
        {
          method,
          headers: extraHeaders,
          body: serializedBody,
        },
        options.timeoutMs ?? 120_000,
        { redirect: "manual" },
      );

      if (
        [301, 302, 303, 307, 308].includes(response.status) &&
        response.headers.get("location")
      ) {
        const location = response.headers.get("location")!;
        currentUrl = new URL(location, currentUrl).toString();
        if (response.status === 303 || (response.status !== 307 && response.status !== 308)) {
          method = "GET";
          serializedBody = undefined;
        }
        continue;
      }
      break;
    }

    if (!response) {
      throw new CliError("文件下载未收到响应", {
        code: "DOWNLOAD_FAILED",
        exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
      });
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      throw new CliError(`文件下载重定向次数过多（>${maxRedirects}）`, {
        code: "TOO_MANY_REDIRECTS",
        exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
      });
    }
    if (!response.ok) {
      throw await this.toHttpError(response);
    }

    const arrayBuffer = await response.arrayBuffer();
    const filename = parseFilenameFromDisposition(
      response.headers.get("content-disposition"),
      options.fallbackFilename ?? "download.bin",
    );
    return {
      buffer: Buffer.from(arrayBuffer),
      filename,
      contentType:
        response.headers.get("content-type") ?? "application/octet-stream",
    };
  }
}

export function unwrapTrpcResult<T>(payload: Record<string, unknown>): T {
  const result = payload.result as Record<string, unknown> | undefined;
  const data = result?.data as Record<string, unknown> | undefined;
  if (data && typeof data === "object" && "json" in data) {
    return data.json as T;
  }
  return (data ?? result ?? payload) as T;
}
