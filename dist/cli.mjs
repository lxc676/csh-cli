#!/usr/bin/env node

// packages/cli/src/cli.ts
import fs9 from "node:fs";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// packages/cli/src/args.ts
import fs from "node:fs";
import path from "node:path";

// packages/cli/src/errors.ts
var EXIT_CODES = {
  OK: 0,
  GENERAL_ERROR: 1,
  USAGE_ERROR: 2,
  AUTH_ERROR: 3,
  BILLING_OR_QUOTA_ERROR: 4,
  CONFLICT_OR_PENDING: 5,
  NETWORK_OR_TIMEOUT: 6
};
var CliError = class extends Error {
  code;
  exitCode;
  status;
  details;
  constructor(message, options = {}) {
    super(message);
    this.name = "CliError";
    this.code = options.code ?? "CLI_ERROR";
    this.exitCode = options.exitCode ?? EXIT_CODES.GENERAL_ERROR;
    this.status = options.status;
    this.details = options.details;
  }
};
function isBillingOrQuotaMessage(code, message) {
  return /余额不足|可用余额|额度不足|额度已用完|额度超限|请充值|购买时长|开通会员|INSUFFICIENT_BALANCE|QUOTA_EXCEEDED/i.test(
    `${code ?? ""} ${message ?? ""}`
  );
}
function buildRechargeLinks(baseUrl) {
  const clean = baseUrl.replace(/\/+$/, "");
  return {
    rechargeUrl: `${clean}/payment/wallet`,
    packagesUrl: `${clean}/payment/packages`
  };
}
function classifyHttpExitCode(status, code) {
  if (status === 401 || status === 403 || code === "UNAUTHORIZED") {
    return EXIT_CODES.AUTH_ERROR;
  }
  if (status === 402 || status === 429 || code === "INSUFFICIENT_BALANCE" || code === "QUOTA_EXCEEDED") {
    return EXIT_CODES.BILLING_OR_QUOTA_ERROR;
  }
  if (status === 409 || code === "REQUEST_IN_PROGRESS" || code === "ORIGINAL_REQUEST_UNKNOWN" || code === "IDEMPOTENCY_CONFLICT") {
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

// packages/cli/src/args.ts
var BOOLEAN_FLAGS = /* @__PURE__ */ new Set([
  "help",
  "version",
  "json",
  "quiet",
  "wait",
  "stdin",
  "open",
  "check",
  "force",
  "no-skill-sync",
  "structure-only",
  "drafts-only",
  "no-proposal",
  "no-local-scale"
]);
function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  const recordFlag = (key, value) => {
    const existing = flags[key];
    if (existing === void 0) {
      flags[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(String(value));
    } else {
      flags[key] = [String(existing), String(value)];
    }
  };
  let stopOptions = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (stopOptions) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      stopOptions = true;
      continue;
    }
    if (token.startsWith("--") && token.length > 2) {
      const eqIndex = token.indexOf("=");
      if (eqIndex !== -1) {
        const key = token.slice(2, eqIndex);
        const value = token.slice(eqIndex + 1);
        recordFlag(key, value);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (BOOLEAN_FLAGS.has(key)) {
          recordFlag(key, true);
        } else if (next !== void 0) {
          recordFlag(key, next);
          i += 1;
        } else {
          recordFlag(key, true);
        }
      }
      continue;
    }
    if (token === "-h") {
      recordFlag("help", true);
      continue;
    }
    if (token === "-v") {
      recordFlag("version", true);
      continue;
    }
    if (token === "-o" && argv[i + 1] !== void 0) {
      recordFlag("out", argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === "-f" && argv[i + 1] !== void 0) {
      recordFlag("file", argv[i + 1]);
      i += 1;
      continue;
    }
    positionals.push(token);
  }
  return { positionals, flags };
}
function getStringFlag(flags, ...names) {
  for (const name of names) {
    const value = flags[name];
    if (typeof value === "string") {
      return value;
    }
    if (Array.isArray(value) && value.length > 0) {
      return value[value.length - 1];
    }
  }
  return void 0;
}
function getBooleanFlag(flags, ...names) {
  for (const name of names) {
    const value = flags[name];
    if (value === true) return true;
    if (typeof value === "string") {
      const lowered = value.trim().toLowerCase();
      if (lowered === "true" || lowered === "1" || lowered === "yes") {
        return true;
      }
      if (lowered === "false" || lowered === "0" || lowered === "no") {
        return false;
      }
    }
  }
  return false;
}
function getNumberFlag(flags, ...names) {
  const raw = getStringFlag(flags, ...names);
  if (raw === void 0) return void 0;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new CliError(`\u53C2\u6570 --${names[0]} \u5FC5\u987B\u662F\u6709\u6548\u6570\u5B57\uFF0C\u6536\u5230\uFF1A${raw}`, {
      code: "INVALID_NUMBER",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  return num;
}
function requireStringFlag(flags, name, description, aliases = []) {
  const value = getStringFlag(flags, name, ...aliases)?.trim();
  if (!value) {
    throw new CliError(`\u7F3A\u5C11\u5FC5\u586B\u53C2\u6570 --${name}\uFF08${description}\uFF09`, {
      code: "MISSING_ARGUMENT",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  return value;
}
async function readStdinText() {
  if (process.stdin.isTTY) {
    throw new CliError("\u6807\u51C6\u8F93\u5165\u4E3A\u7A7A\uFF0C\u8BF7\u901A\u8FC7\u7BA1\u9053\u4F20\u5165\u5185\u5BB9\u6216\u4F7F\u7528 --text / --file", {
      code: "EMPTY_STDIN",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function readTextInput(flags) {
  const inlineText = getStringFlag(flags, "text");
  if (inlineText !== void 0) {
    return inlineText;
  }
  const filePath = getStringFlag(flags, "file");
  if (filePath) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new CliError(`\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${resolved}`, {
        code: "FILE_NOT_FOUND",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    return fs.readFileSync(resolved, "utf8");
  }
  if (getBooleanFlag(flags, "stdin")) {
    return readStdinText();
  }
  throw new CliError("\u8BF7\u901A\u8FC7 --text <\u5185\u5BB9>\u3001--file <\u8DEF\u5F84> \u6216 --stdin \u63D0\u4F9B\u6587\u672C\u5185\u5BB9", {
    code: "TEXT_REQUIRED",
    exitCode: EXIT_CODES.USAGE_ERROR
  });
}
function readJsonFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new CliError(`JSON \u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${resolved}`, {
      code: "FILE_NOT_FOUND",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  try {
    return JSON.parse(fs.readFileSync(resolved, "utf8"));
  } catch (error) {
    throw new CliError(
      `\u65E0\u6CD5\u89E3\u6790 JSON \u6587\u4EF6 ${resolved}\uFF1A${error instanceof Error ? error.message : String(error)}`,
      {
        code: "INVALID_JSON_FILE",
        exitCode: EXIT_CODES.USAGE_ERROR
      }
    );
  }
}
function writeOutputFile(filePath, content) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, content);
  return resolved;
}

// packages/cli/src/client.ts
import fs2 from "node:fs";
import path2 from "node:path";
var SESSION_COOKIE_NAME = "app_session_id";
function extractCookieValue(setCookieHeaders, cookieName) {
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
  return void 0;
}
function getResponseSetCookies(response) {
  const headers = response.headers;
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const combined = response.headers.get("set-cookie");
  return combined ? [combined] : [];
}
function guessMimeType(filename) {
  const ext = path2.extname(filename).toLowerCase();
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
function parseFilenameFromDisposition(disposition, fallback) {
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
function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  let event = "message";
  const dataLines = [];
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
  let data = rawData;
  try {
    data = JSON.parse(rawData);
  } catch {
    data = rawData;
  }
  return { event, data, rawData };
}
var CshClient = class {
  baseUrl;
  token;
  fetchImpl;
  origin;
  constructor(options) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.origin = new URL(this.baseUrl).origin;
  }
  resolveUrl(urlOrPath) {
    if (/^https?:\/\//i.test(urlOrPath)) {
      return urlOrPath;
    }
    const normalizedPath = urlOrPath.startsWith("/") ? urlOrPath : `/${urlOrPath}`;
    return `${this.baseUrl}${normalizedPath}`;
  }
  buildHeaders(method, extra = {}, options = {}) {
    const includeAuth = options.includeAuth ?? true;
    const headers = {
      Accept: "application/json",
      "User-Agent": "chuangsanhao-cli/0.1.5",
      ...extra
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
  isSameOrigin(targetUrl) {
    try {
      return new URL(targetUrl).origin === this.origin;
    } catch {
      return false;
    }
  }
  async doFetch(urlOrPath, init = {}, timeoutMs = 3e4, options = {}) {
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
        ...options.redirect ? { redirect: options.redirect } : {},
        headers: this.buildHeaders(
          method,
          init.headers ?? {},
          { includeAuth: sameOrigin }
        ),
        signal: controller.signal
      });
      return response;
    } catch (error) {
      if (timedOut) {
        throw new CliError(`\u8BF7\u6C42\u8D85\u65F6\uFF08>${Math.round(timeoutMs / 1e3)}s\uFF09\uFF1A${urlOrPath}`, {
          code: "CLIENT_TIMEOUT",
          exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT
        });
      }
      throw new CliError(
        `\u65E0\u6CD5\u8FDE\u63A5\u5230\u670D\u52A1 ${this.baseUrl}\uFF1A${error instanceof Error ? error.message : String(error)}`,
        {
          code: "NETWORK_ERROR",
          exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT
        }
      );
    } finally {
      clearTimeout(timer);
    }
  }
  async toHttpError(response) {
    const contentType = response.headers.get("content-type") ?? "";
    const body = /json/i.test(contentType) ? await response.json().catch(() => null) : await response.text().catch(() => "");
    let message = `\u8BF7\u6C42\u5931\u8D25\uFF08HTTP ${response.status}\uFF09`;
    let code = `HTTP_${response.status}`;
    let details = body;
    if (body && typeof body === "object") {
      const rec = body;
      if (rec.error && typeof rec.error === "object") {
        const errObj = rec.error;
        const trpcJson = errObj.json && typeof errObj.json === "object" ? errObj.json : null;
        if (trpcJson) {
          if (typeof trpcJson.message === "string" && trpcJson.message) {
            message = trpcJson.message;
          }
          const trpcData = trpcJson.data && typeof trpcJson.data === "object" ? trpcJson.data : null;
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
    const exitCode = looksLikeBillingError ? EXIT_CODES.BILLING_OR_QUOTA_ERROR : classifyHttpExitCode(response.status, code);
    const enrichedDetails = exitCode === EXIT_CODES.BILLING_OR_QUOTA_ERROR ? {
      ...details && typeof details === "object" && !Array.isArray(details) ? details : details !== void 0 ? { raw: details } : {},
      ...buildRechargeLinks(this.baseUrl)
    } : details;
    return new CliError(message, {
      code,
      status: response.status,
      exitCode,
      details: enrichedDetails
    });
  }
  async requestJson(urlOrPath, options = {}) {
    const method = (options.method ?? "GET").toUpperCase();
    const extraHeaders = { ...options.headers ?? {} };
    let serializedBody;
    if (options.body !== void 0) {
      extraHeaders["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(options.body);
    }
    const response = await this.doFetch(
      urlOrPath,
      {
        method,
        headers: extraHeaders,
        body: serializedBody
      },
      options.timeoutMs ?? 3e4
    );
    if (!response.ok) {
      throw await this.toHttpError(response);
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!/json/i.test(contentType)) {
      throw new CliError(
        `\u63A5\u53E3\u8FD4\u56DE\u683C\u5F0F\u5F02\u5E38\uFF08\u671F\u671B JSON\uFF0C\u5B9E\u9645 ${contentType || "unknown"}\uFF09`,
        {
          code: "INVALID_RESPONSE",
          status: response.status,
          exitCode: EXIT_CODES.GENERAL_ERROR
        }
      );
    }
    const data = await response.json();
    return { data, response };
  }
  async trpcQuery(procedure, input, timeoutMs = 3e4) {
    const querySuffix = input === void 0 ? "" : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`;
    const { data, response } = await this.requestJson(
      `/api/trpc/${procedure}${querySuffix}`,
      { method: "GET", timeoutMs }
    );
    return {
      data: unwrapTrpcResult(data),
      response
    };
  }
  async trpcMutation(procedure, input, timeoutMs = 3e4) {
    const body = input === void 0 ? void 0 : { json: input };
    const { data, response } = await this.requestJson(
      `/api/trpc/${procedure}`,
      { method: "POST", body, timeoutMs }
    );
    return {
      data: unwrapTrpcResult(data),
      response
    };
  }
  async uploadBlobJson(urlOrPath, bytes, filename, fields = {}, options = {}) {
    const form = new FormData();
    form.append(
      options.fieldName ?? "file",
      new Blob([new Uint8Array(bytes)], {
        type: options.mimeType ?? guessMimeType(filename)
      }),
      filename
    );
    for (const [key, value] of Object.entries(fields)) {
      if (value !== void 0) {
        form.append(key, value);
      }
    }
    const response = await this.doFetch(
      urlOrPath,
      {
        method: "POST",
        body: form
      },
      options.timeoutMs ?? 12e4
    );
    if (!response.ok) {
      throw await this.toHttpError(response);
    }
    const data = await response.json();
    return { data, response };
  }
  async uploadFileJson(urlOrPath, filePath, fields = {}, options = {}) {
    const resolved = path2.resolve(filePath);
    if (!fs2.existsSync(resolved)) {
      throw new CliError(`\u4E0A\u4F20\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${resolved}`, {
        code: "FILE_NOT_FOUND",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const bytes = fs2.readFileSync(resolved);
    const filename = path2.basename(resolved);
    return this.uploadBlobJson(urlOrPath, bytes, filename, fields, options);
  }
  async postSse(urlOrPath, body, onEvent, timeoutMs = 36e4) {
    const response = await this.doFetch(
      urlOrPath,
      {
        method: "POST",
        headers: {
          Accept: "text/event-stream",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      },
      timeoutMs
    );
    if (!response.ok) {
      throw await this.toHttpError(response);
    }
    if (!response.body) {
      throw new CliError("\u670D\u52A1\u7AEF\u672A\u8FD4\u56DE\u6D41\u5F0F\u54CD\u5E94\u4F53", {
        code: "EMPTY_STREAM",
        exitCode: EXIT_CODES.GENERAL_ERROR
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
  async downloadFile(urlOrPath, options = {}) {
    const maxRedirects = options.maxRedirects ?? 5;
    let currentUrl = this.resolveUrl(urlOrPath);
    let method = (options.method ?? "GET").toUpperCase();
    let serializedBody = options.body !== void 0 ? JSON.stringify(options.body) : void 0;
    let response = null;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const extraHeaders = { Accept: "*/*" };
      if (serializedBody !== void 0) {
        extraHeaders["Content-Type"] = "application/json";
      }
      response = await this.doFetch(
        currentUrl,
        {
          method,
          headers: extraHeaders,
          body: serializedBody
        },
        options.timeoutMs ?? 12e4,
        { redirect: "manual" }
      );
      if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.get("location")) {
        const location = response.headers.get("location");
        currentUrl = new URL(location, currentUrl).toString();
        if (response.status === 303 || response.status !== 307 && response.status !== 308) {
          method = "GET";
          serializedBody = void 0;
        }
        continue;
      }
      break;
    }
    if (!response) {
      throw new CliError("\u6587\u4EF6\u4E0B\u8F7D\u672A\u6536\u5230\u54CD\u5E94", {
        code: "DOWNLOAD_FAILED",
        exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT
      });
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      throw new CliError(`\u6587\u4EF6\u4E0B\u8F7D\u91CD\u5B9A\u5411\u6B21\u6570\u8FC7\u591A\uFF08>${maxRedirects}\uFF09`, {
        code: "TOO_MANY_REDIRECTS",
        exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT
      });
    }
    if (!response.ok) {
      throw await this.toHttpError(response);
    }
    const arrayBuffer = await response.arrayBuffer();
    const filename = parseFilenameFromDisposition(
      response.headers.get("content-disposition"),
      options.fallbackFilename ?? "download.bin"
    );
    return {
      buffer: Buffer.from(arrayBuffer),
      filename,
      contentType: response.headers.get("content-type") ?? "application/octet-stream"
    };
  }
};
function unwrapTrpcResult(payload) {
  const result = payload.result;
  const data = result?.data;
  if (data && typeof data === "object" && "json" in data) {
    return data.json;
  }
  return data ?? result ?? payload;
}

// packages/cli/src/config.ts
import { randomUUID } from "node:crypto";
import fs3 from "node:fs";
import os from "node:os";
import path3 from "node:path";
var DEFAULT_BASE_URL = "https://c.cpaper.top";
function resolveConfigPath() {
  const customPath = process.env.CSH_CONFIG_PATH?.trim();
  if (customPath) {
    return path3.resolve(customPath);
  }
  return path3.join(os.homedir(), ".csh", "config.json");
}
function isLoopbackHostname(hostname) {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return normalized === "localhost" || normalized === "::1" || /^127(?:\.\d{1,3}){3}$/.test(normalized);
}
function normalizeBaseUrl(rawUrl) {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new CliError(
      `\u670D\u52A1\u5730\u5740\u4E0D\u80FD\u4E3A\u7A7A\uFF0C\u9ED8\u8BA4\u5B98\u7F51\u4E3A ${DEFAULT_BASE_URL}\uFF0C\u4E5F\u53EF\u901A\u8FC7 --base-url \u6216 CSH_BASE_URL \u6307\u5B9A`,
      {
        code: "BASE_URL_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR
      }
    );
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CliError(
      `\u65E0\u6548\u7684\u670D\u52A1\u5730\u5740\uFF1A${rawUrl}\uFF08\u793A\u4F8B\uFF1A${DEFAULT_BASE_URL}\uFF09`,
      {
        code: "INVALID_BASE_URL",
        exitCode: EXIT_CODES.USAGE_ERROR
      }
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CliError("\u670D\u52A1\u5730\u5740\u4EC5\u652F\u6301 http:// \u6216 https://", {
      code: "INVALID_BASE_URL",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  if (parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname) && process.env.CSH_ALLOW_INSECURE_HTTP !== "1") {
    throw new CliError(
      `\u4E3A\u9632\u6B62\u4F1A\u8BDD\u4EE4\u724C\u660E\u6587\u4F20\u8F93\uFF0C\u975E\u672C\u673A\u5730\u5740\u5FC5\u987B\u4F7F\u7528 https://\uFF08\u6536\u5230\uFF1A${rawUrl}\uFF09\u3002\u5982\u786E\u9700\u5185\u7F51 HTTP \u8054\u8C03\uFF0C\u8BF7\u663E\u5F0F\u8BBE\u7F6E CSH_ALLOW_INSECURE_HTTP=1\u3002`,
      {
        code: "INSECURE_BASE_URL",
        exitCode: EXIT_CODES.USAGE_ERROR
      }
    );
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}
function readConfig() {
  const configPath = resolveConfigPath();
  if (!fs3.existsSync(configPath)) {
    return {};
  }
  try {
    const raw = fs3.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}
function writeConfig(next) {
  const configPath = resolveConfigPath();
  const dir = path3.dirname(configPath);
  fs3.mkdirSync(dir, { recursive: true, mode: 448 });
  const payload = {
    ...next,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const serialized = `${JSON.stringify(payload, null, 2)}
`;
  const tempPath = path3.join(
    dir,
    `.${path3.basename(configPath)}.${process.pid}.${randomUUID()}.tmp`
  );
  fs3.writeFileSync(tempPath, serialized, {
    encoding: "utf8",
    mode: 384
  });
  try {
    fs3.chmodSync(tempPath, 384);
  } catch {
  }
  fs3.renameSync(tempPath, configPath);
  return configPath;
}
function clearAuthInConfig() {
  const current = readConfig();
  return writeConfig({
    baseUrl: current.baseUrl
  });
}
function resolveRuntimeConnection(overrides) {
  const stored = readConfig();
  const rawBaseUrl = overrides?.baseUrl?.trim() || process.env.CSH_BASE_URL?.trim() || stored.baseUrl?.trim() || DEFAULT_BASE_URL;
  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const token = overrides?.token?.trim() || process.env.CSH_TOKEN?.trim() || stored.token?.trim() || void 0;
  return {
    baseUrl,
    token,
    configPath: resolveConfigPath()
  };
}

// packages/cli/src/format.ts
function logProgress(ctx, message) {
  if (ctx.quiet) return;
  process.stderr.write(`${message}
`);
}
function emitResult(ctx, data, humanLines) {
  if (ctx.json || humanLines === void 0) {
    process.stdout.write(`${JSON.stringify({ ok: true, data }, null, 2)}
`);
    return;
  }
  const text = Array.isArray(humanLines) ? humanLines.join("\n") : humanLines;
  process.stdout.write(`${text}
`);
}
function emitError(ctx, error) {
  const cliError = error instanceof CliError ? error : new CliError(
    error instanceof Error ? error.message : String(error)
  );
  if (ctx.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: false,
          error: {
            code: cliError.code,
            message: cliError.message,
            ...cliError.status !== void 0 ? { status: cliError.status } : {},
            ...cliError.details !== void 0 ? { details: cliError.details } : {}
          }
        },
        null,
        2
      )}
`
    );
  } else {
    process.stderr.write(`[\u9519\u8BEF:${cliError.code}] ${cliError.message}
`);
    if (cliError.details && typeof cliError.details === "object") {
      const record = cliError.details;
      if (typeof record.requestId === "string" && record.requestId) {
        process.stderr.write(`\u8BF7\u6C42\u7F16\u53F7 requestId: ${record.requestId}
`);
      }
      if (typeof record.rechargeUrl === "string" && record.rechargeUrl) {
        process.stderr.write(`\u5B98\u7F51\u94B1\u5305\u5145\u503C: ${record.rechargeUrl}
`);
      }
      if (typeof record.packagesUrl === "string" && record.packagesUrl) {
        process.stderr.write(`\u5B98\u7F51\u5957\u9910\u8D2D\u4E70: ${record.packagesUrl}
`);
      }
    }
  }
  return cliError.exitCode;
}
function formatFenToYuan(fen) {
  const num = Number(fen);
  if (!Number.isFinite(num)) return "0.00 \u5143";
  return `${(num / 100).toFixed(2)} \u5143`;
}

// packages/cli/src/commands/account.ts
function formatRemainingDuration(totalMinutes) {
  if (totalMinutes <= 0) return "0 \u5206\u949F";
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor(totalMinutes % (24 * 60) / 60);
  const mins = totalMinutes % 60;
  const parts = [];
  if (days > 0) parts.push(`${days} \u5929`);
  if (hours > 0) parts.push(`${hours} \u5C0F\u65F6`);
  if (mins > 0 && days === 0) parts.push(`${mins} \u5206\u949F`);
  return parts.join(" ") || "\u4E0D\u8DB3 1 \u5206\u949F";
}
function buildMembershipSummary(me, baseUrl) {
  const packagesUrl = `${baseUrl}/payment/packages`;
  const expiryRaw = me?.subscriptionExpiry;
  const expiryDate = typeof expiryRaw === "string" || expiryRaw instanceof Date ? new Date(expiryRaw) : null;
  const validExpiry = expiryDate && !Number.isNaN(expiryDate.getTime()) ? expiryDate : null;
  const remainingMs = validExpiry ? validExpiry.getTime() - Date.now() : 0;
  const active = remainingMs > 0;
  const remainingMinutes = active ? Math.ceil(remainingMs / 6e4) : 0;
  const remainingLabel = active ? formatRemainingDuration(remainingMinutes) : "\u5DF2\u8FC7\u671F\u6216\u672A\u5F00\u901A";
  return {
    active,
    expiresAt: validExpiry ? validExpiry.toISOString() : null,
    remainingMinutes,
    remainingLabel,
    label: active ? `\u6709\u6548\uFF08\u5269\u4F59 ${remainingLabel}\uFF0C\u5230\u671F ${validExpiry.toLocaleString("zh-CN")}\uFF09` : "\u672A\u5F00\u901A\u6216\u5DF2\u8FC7\u671F\uFF08\u975E\u4F1A\u5458\u6309\u5343\u5B57\u6263\u94B1\u5305\uFF09",
    benefits: active ? "\u6709\u6548\u671F\u5185\u964DAI\u3001\u964D\u91CD\u3001\u589E\u52A0\u91CD\u590D\u7387\u4E0E AIGC \u68C0\u6D4B\u5747\u514D\u8D39\uFF08\u4E0D\u6263\u94B1\u5305\u4F59\u989D\uFF09" : "\u5F00\u901A\u4F1A\u5458\u65F6\u957F\u5957\u9910\u540E\uFF0C\u6709\u6548\u671F\u5185\u964DAI\u3001\u964D\u91CD\u3001\u589E\u52A0\u91CD\u590D\u7387\u4E0E AIGC \u68C0\u6D4B\u5747\u514D\u8D39\u4E0D\u6263\u94B1\u5305",
    packagesUrl
  };
}
function extractWalletOverviewSummary(data) {
  if (!data || typeof data !== "object") {
    return { availableFen: 0, frozenFen: 0, status: "active" };
  }
  const source = data.summary && typeof data.summary === "object" ? data.summary : data.wallet && typeof data.wallet === "object" ? data.wallet : data;
  const availableFen = Number(source.availableFen ?? data.availableFen ?? 0);
  const directFrozen = source.frozenFen ?? data.frozenFen;
  const frozenFen = directFrozen !== void 0 && directFrozen !== null ? Number(directFrozen) : Number(source.cashFrozenFen ?? 0) + Number(source.bonusFrozenFen ?? 0);
  const status = String(source.status ?? data.status ?? "active");
  return {
    availableFen: Number.isFinite(availableFen) ? availableFen : 0,
    frozenFen: Number.isFinite(frozenFen) ? frozenFen : 0,
    status
  };
}
function accountHelpText(sub) {
  switch (sub) {
    case "me":
      return [
        "\u7528\u6CD5: csh account me [--json]",
        "",
        "\u67E5\u770B\u5F53\u524D\u767B\u5F55\u8D26\u53F7\u57FA\u7840\u4FE1\u606F\u4E0E\u4F1A\u5458\u72B6\u6001\uFF08hasActiveSubscription / membership\uFF09\u3002"
      ].join("\n");
    case "membership":
    case "sub":
    case "subscription":
      return [
        "\u7528\u6CD5: csh account membership [--json]   (\u522B\u540D: csh account sub)",
        "",
        "\u67E5\u8BE2\u5F53\u524D\u8D26\u53F7\u7684\u4F1A\u5458\u65F6\u957F\u662F\u5426\u6709\u6548\u3001\u5230\u671F\u65F6\u95F4\u3001\u5269\u4F59\u65F6\u957F\u4E0E\u514D\u8D39\u6743\u76CA\u3002",
        "\u6CE8\uFF1A\u8D2D\u4E70\u4F1A\u5458\u65F6\u957F\u5361\u4E0D\u4F1A\u6539\u53D8\u94B1\u5305\u73B0\u91D1\u4F59\u989D\uFF0C\u53EF\u901A\u8FC7\u672C\u547D\u4EE4\u6216 `csh account wallet` \u76F4\u63A5\u6838\u9A8C\u3002"
      ].join("\n");
    case "wallet":
      return [
        "\u7528\u6CD5: csh account wallet [--json]",
        "",
        "\u4E00\u6B21\u67E5\u770B\u94B1\u5305\u53EF\u7528\u4F59\u989D\u3001\u51BB\u7ED3\u91D1\u989D\u3001\u4EA4\u6613\u6D41\u6C34\uFF0C\u4EE5\u53CA\u5F53\u524D\u4F1A\u5458\u65F6\u957F\u72B6\u6001\uFF08membership\uFF09\u3002"
      ].join("\n");
    case "quota":
      return [
        "\u7528\u6CD5: csh account quota [--json]",
        "",
        "\u67E5\u770B\u5F53\u524D\u8D26\u53F7\u6539\u5199/\u68C0\u6D4B\u6EDA\u52A8\u7A97\u53E3\u5B57\u6570\u914D\u989D\u4F7F\u7528\u5FEB\u7167\u3002"
      ].join("\n");
    default:
      return [
        "\u7528\u6CD5: csh account <subcommand> [options]",
        "",
        "\u5B50\u547D\u4EE4:",
        "  me           \u67E5\u770B\u5F53\u524D\u8D26\u53F7\u57FA\u7840\u4FE1\u606F\u4E0E\u4F1A\u5458\u5230\u671F\u72B6\u6001",
        "  membership   \u67E5\u770B\u4F1A\u5458\u65F6\u957F\u72B6\u6001\u3001\u5230\u671F\u65F6\u95F4\u3001\u5269\u4F59\u65F6\u957F\u4E0E\u514D\u8D39\u6743\u76CA\uFF08\u522B\u540D: sub\uFF09",
        "  wallet       \u67E5\u770B\u94B1\u5305\u4F59\u989D\u3001\u51BB\u7ED3\u91D1\u989D\u4E0E\u4F1A\u5458\u65F6\u957F\u72B6\u6001\u603B\u89C8",
        "  quota        \u67E5\u770B\u6539\u5199/\u68C0\u6D4B\u6EDA\u52A8\u5B57\u6570\u989D\u5EA6\u4F7F\u7528\u60C5\u51B5",
        "",
        "\u63D0\u793A: \u8FD0\u884C `csh account <subcommand> --help` \u67E5\u770B\u5177\u4F53\u5B50\u547D\u4EE4\u8BF4\u660E\u3002"
      ].join("\n");
  }
}
function createAuthedClient(ctx) {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride
  });
  if (!conn.token) {
    throw new CliError(
      "\u5F53\u524D\u672A\u767B\u5F55\uFF0C\u8BF7\u5148\u8FD0\u884C `csh auth qr-login`\uFF08\u5FAE\u4FE1\u626B\u7801\uFF09\u3001`csh auth login` \u6216 `csh auth set-token`",
      {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR
      }
    );
  }
  return new CshClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: ctx.fetchImpl
  });
}
async function runAccountCommand(ctx) {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${accountHelpText(ctx.args.positionals[2])}
`);
    return;
  }
  const client = createAuthedClient(ctx);
  if (sub === "me") {
    const { data: me } = await client.trpcQuery(
      "auth.me"
    );
    if (!me) {
      throw new CliError("\u767B\u5F55\u72B6\u6001\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55", {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR
      });
    }
    const membership = buildMembershipSummary(me, client.baseUrl);
    emitResult(
      ctx.output,
      {
        ...me,
        hasActiveSubscription: membership.active,
        membership,
        packagesUrl: membership.packagesUrl
      },
      [
        `\u7528\u6237 ID: ${String(me.id ?? "-")}`,
        `\u540D\u79F0: ${String(me.name || me.username || "-")}`,
        `\u90AE\u7BB1: ${String(me.email || "-")}`,
        `\u89D2\u8272: ${String(me.role || "user")}`,
        `\u4F1A\u5458\u72B6\u6001: ${membership.label}`,
        `\u4F1A\u5458\u6743\u76CA: ${membership.benefits}`
      ]
    );
    return;
  }
  if (sub === "membership" || sub === "sub" || sub === "subscription") {
    const { data: me } = await client.trpcQuery(
      "auth.me"
    );
    if (!me) {
      throw new CliError("\u767B\u5F55\u72B6\u6001\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55", {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR
      });
    }
    const membership = buildMembershipSummary(me, client.baseUrl);
    emitResult(
      ctx.output,
      {
        userId: me.id,
        name: me.name || me.username || null,
        ...membership
      },
      [
        `\u8D26\u53F7: ${String(me.name || me.username || me.email || me.id || "-")}`,
        `\u4F1A\u5458\u72B6\u6001: ${membership.label}`,
        `\u6743\u76CA\u8BF4\u660E: ${membership.benefits}`,
        ...!membership.active ? [`\u5F00\u901A\u4F1A\u5458\u5957\u9910: ${membership.packagesUrl}`] : []
      ]
    );
    return;
  }
  if (sub === "wallet") {
    const { data } = await client.trpcQuery(
      "wallet.overview"
    );
    const meRes = await client.trpcQuery("auth.me").catch(() => null);
    const membership = meRes?.data ? buildMembershipSummary(meRes.data, client.baseUrl) : void 0;
    const walletSummary = extractWalletOverviewSummary(data);
    const payload = {
      ...data,
      availableFen: walletSummary.availableFen,
      frozenFen: walletSummary.frozenFen,
      status: walletSummary.status,
      ...membership ? { membership, hasActiveSubscription: membership.active } : {},
      rechargeUrl: `${client.baseUrl}/payment/wallet`,
      packagesUrl: `${client.baseUrl}/payment/packages`
    };
    emitResult(ctx.output, payload, [
      `\u53EF\u7528\u4F59\u989D: ${formatFenToYuan(walletSummary.availableFen)}`,
      `\u51BB\u7ED3\u91D1\u989D: ${formatFenToYuan(walletSummary.frozenFen)}`,
      `\u8D26\u6237\u72B6\u6001: ${walletSummary.status}`,
      ...membership ? [
        `\u4F1A\u5458\u72B6\u6001: ${membership.label}`,
        `\u4F1A\u5458\u6743\u76CA: ${membership.benefits}`
      ] : [],
      `\u5B98\u7F51\u5145\u503C: ${payload.rechargeUrl}`,
      `\u5957\u9910\u8D2D\u4E70: ${payload.packagesUrl}`
    ]);
    return;
  }
  if (sub === "quota") {
    const { data } = await client.requestJson("/api/rewrite/quota");
    const payload = data.data ?? data;
    const enabled = Boolean(payload.enabled);
    const overrideMode = String(payload.overrideMode ?? "normal");
    const exemptReason = String(payload.exemptReason ?? "");
    const exemptLabel = exemptReason === "admin" ? "\u7BA1\u7406\u5458\u514D\u9650" : exemptReason === "wallet" ? "\u94B1\u5305\u4ED8\u8D39\u514D\u9650" : "\u767D\u540D\u5355\u514D\u9650";
    const windows = Array.isArray(payload.windows) ? payload.windows : [];
    const recentRecords = Array.isArray(payload.recentRecords) ? payload.recentRecords : [];
    const lines = [
      `\u6EDA\u52A8\u5B57\u6570\u9650\u989D: ${overrideMode === "exempt" ? `\u5DF2\u8C41\u514D\uFF08${exemptLabel}\uFF09` : enabled ? "\u5DF2\u542F\u7528" : "\u672A\u542F\u7528\uFF08\u4E0D\u9650\uFF09"}`
    ];
    if (overrideMode !== "exempt" && windows.length > 0) {
      for (const win of windows) {
        const label = String(win.label ?? `${String(win.minutes ?? "?")}\u5206\u949F`);
        const used = Number(win.usedChars ?? 0);
        const limit = Number(win.limitChars ?? 0);
        const rem = Number(win.remainingChars ?? Math.max(0, limit - used));
        const pct = limit > 0 ? (used / limit * 100).toFixed(1) : "0.0";
        lines.push(
          `  - ${label}: \u5DF2\u7528 ${used.toLocaleString()} / ${limit.toLocaleString()} \u5B57 (${pct}%)\uFF0C\u5269\u4F59 ${rem.toLocaleString()} \u5B57`
        );
      }
    }
    if (recentRecords.length > 0) {
      const preview = recentRecords.slice(0, 3);
      lines.push(
        `\u6700\u8FD1\u4F7F\u7528\u8BB0\u5F55\uFF08\u663E\u793A\u6700\u65B0 ${preview.length} / \u5171 ${recentRecords.length} \u6761\uFF09:`
      );
      for (const rec of preview) {
        const label = String(rec.sourceLabel ?? rec.recordType ?? "\u5904\u7406");
        const chars = Number(rec.billableChars ?? 0).toLocaleString();
        const st = rec.status === "consumed" ? "\u5DF2\u8BA1\u5165" : rec.status === "reserved" ? "\u5904\u7406\u4E2D" : "\u5DF2\u9000\u56DE";
        const ts = typeof rec.createdAt === "string" && !Number.isNaN(Date.parse(rec.createdAt)) ? new Date(rec.createdAt).toLocaleString("zh-CN") : String(rec.createdAt ?? "-");
        lines.push(`  - ${ts} | ${label} | ${chars} \u5B57 | ${st}`);
      }
    } else {
      lines.push("\u6700\u8FD1\u4F7F\u7528\u8BB0\u5F55: \u6682\u65E0");
    }
    emitResult(ctx.output, payload, lines);
    return;
  }
  throw new CliError(`\u672A\u77E5\u7684 account \u5B50\u547D\u4EE4\uFF1A${sub}

${accountHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR
  });
}

// packages/cli/src/commands/auth.ts
import { spawn } from "node:child_process";
import readline from "node:readline";
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function isLoopbackHost(hostname) {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return normalized === "localhost" || normalized === "::1" || /^127(?:\.\d{1,3}){3}$/.test(normalized);
}
function validateSafeBrowserUrl(rawUrl) {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s|^<>!"'`]/.test(trimmed)) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.protocol === "https:") {
    return parsed.toString();
  }
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
    return parsed.toString();
  }
  return null;
}
function tryOpenInBrowser(url) {
  const safeUrl = validateSafeBrowserUrl(url);
  if (!safeUrl) {
    return false;
  }
  try {
    let command;
    let args;
    if (process.platform === "darwin") {
      command = "open";
      args = [safeUrl];
    } else if (process.platform === "win32") {
      command = "rundll32.exe";
      args = ["url.dll,FileProtocolHandler", safeUrl];
    } else {
      command = "xdg-open";
      args = [safeUrl];
    }
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      shell: false
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
function resolveLoginBaseUrl(ctx) {
  const stored = readConfig();
  const rawBaseUrl = ctx.baseUrlOverride || getStringFlag(ctx.args.flags, "base-url") || process.env.CSH_BASE_URL || stored.baseUrl || DEFAULT_BASE_URL;
  return normalizeBaseUrl(rawBaseUrl);
}
async function promptSecret(promptText) {
  if (!process.stdin.isTTY) {
    throw new CliError(
      "\u975E\u4EA4\u4E92\u7EC8\u7AEF\u4E0B\u8BF7\u901A\u8FC7 --password \u6216\u73AF\u5883\u53D8\u91CF CSH_PASSWORD \u63D0\u4F9B\u5BC6\u7801",
      {
        code: "PASSWORD_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR
      }
    );
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true
    });
    const mutableRl = rl;
    const origWrite = mutableRl._writeToOutput?.bind(rl);
    mutableRl.stdoutMuted = true;
    mutableRl._writeToOutput = (str) => {
      if (mutableRl.stdoutMuted) {
        if (str.includes("\n") || str.includes("\r")) {
          process.stderr.write("\n");
        }
      } else if (origWrite) {
        origWrite(str);
      }
    };
    process.stderr.write(promptText);
    rl.question("", (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}
function authHelpText() {
  return [
    "\u7528\u6CD5: csh auth <subcommand> [options]",
    "",
    "\u5B50\u547D\u4EE4:",
    "  qr-login    \u5FAE\u4FE1\u626B\u7801\u767B\u5F55\uFF08\u9ED8\u8BA4\u8FDE\u5B98\u7F51\uFF0C\u751F\u6210\u4E8C\u7EF4\u7801\u5E76\u81EA\u52A8\u7B49\u5F85\u626B\u7801\u5B8C\u6210\uFF0C\u652F\u6301 --open \u6253\u5F00\u6D4F\u89C8\u5668\uFF09",
    "  qr-create   \u4EC5\u751F\u6210\u5FAE\u4FE1\u767B\u5F55\u4E8C\u7EF4\u7801\u4E0E loginToken\uFF08\u9002\u5408 AI Agent \u5C55\u793A\u7ED9\u7528\u6237\u626B\u7801\uFF09",
    "  qr-wait     \u7B49\u5F85\u6307\u5B9A loginToken \u626B\u7801\u5B8C\u6210\u5E76\u4FDD\u5B58\u672C\u5730\u767B\u5F55\u6001\uFF08--token\uFF09",
    "  login       \u4F7F\u7528\u8D26\u53F7\u5BC6\u7801\u767B\u5F55\u5E76\u4FDD\u5B58\u4F1A\u8BDD\u4EE4\u724C\u5230 ~/.csh/config.json",
    "  set-token   \u76F4\u63A5\u4FDD\u5B58\u5DF2\u6709\u4F1A\u8BDD\u4EE4\u724C",
    "  status      \u68C0\u67E5\u5F53\u524D\u767B\u5F55\u72B6\u6001\u4E0E\u5B98\u7F51\u5730\u5740",
    "  logout      \u9000\u51FA\u767B\u5F55\u5E76\u6E05\u9664\u672C\u5730\u4EE4\u724C",
    "",
    `\u9ED8\u8BA4\u5B98\u7F51\u5730\u5740: ${DEFAULT_BASE_URL}\uFF08\u53EF\u7528 --base-url \u6216 CSH_BASE_URL \u8986\u76D6\uFF09`,
    "",
    "\u793A\u4F8B:",
    "  csh auth qr-login --open",
    "  csh auth qr-create --json",
    "  csh auth qr-wait --token <loginToken> --json",
    "  csh auth login --account user@example.com",
    "  csh auth status --json"
  ].join("\n");
}
async function waitForWechatQrSession(options) {
  const deadline = Date.now() + options.timeoutSec * 1e3;
  while (true) {
    const { data, response } = await options.client.requestJson(
      `/api/auth/wechat/qr/status?token=${encodeURIComponent(options.loginToken)}`
    );
    if (data.status === "authenticated") {
      const sessionToken = extractCookieValue(
        getResponseSetCookies(response),
        SESSION_COOKIE_NAME
      );
      if (!sessionToken) {
        throw new CliError(
          "\u5FAE\u4FE1\u626B\u7801\u5DF2\u786E\u8BA4\uFF0C\u4F46\u672A\u6536\u5230\u4F1A\u8BDD Cookie\uFF08app_session_id\uFF09\uFF0C\u8BF7\u68C0\u67E5\u4EE3\u7406\u914D\u7F6E",
          {
            code: "SESSION_COOKIE_MISSING",
            exitCode: EXIT_CODES.AUTH_ERROR
          }
        );
      }
      const configPath = writeConfig({
        baseUrl: options.baseUrl,
        token: sessionToken,
        userId: data.user?.id,
        userName: data.user?.name || data.user?.username || void 0
      });
      return {
        authenticated: true,
        baseUrl: options.baseUrl,
        configPath,
        user: data.user ?? null
      };
    }
    if (data.status === "expired") {
      throw new CliError(data.message || "\u767B\u5F55\u4E8C\u7EF4\u7801\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u751F\u6210\u626B\u7801", {
        code: "QR_EXPIRED",
        exitCode: EXIT_CODES.AUTH_ERROR
      });
    }
    if (Date.now() >= deadline) {
      throw new CliError(
        `\u7B49\u5F85\u5FAE\u4FE1\u626B\u7801\u8D85\u65F6\uFF08>${options.timeoutSec}s\uFF09\uFF0C\u8BF7\u91CD\u8BD5\u6216\u91CD\u65B0\u751F\u6210\u4E8C\u7EF4\u7801`,
        {
          code: "QR_TIMEOUT",
          exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
          details: { loginToken: options.loginToken }
        }
      );
    }
    logProgress(options.output, "\u7B49\u5F85\u5FAE\u4FE1\u626B\u7801\u786E\u8BA4\u4E2D...");
    await sleep(options.pollIntervalSec * 1e3);
  }
}
async function runAuthCommand(ctx) {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${authHelpText()}
`);
    return;
  }
  if (sub === "qr-create") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const { data } = await client.requestJson("/api/auth/wechat/qr/create", { method: "POST" });
    if (!data.loginToken || !data.qrCodeUrl) {
      throw new CliError(data.message || "\u65E0\u6CD5\u751F\u6210\u5FAE\u4FE1\u767B\u5F55\u4E8C\u7EF4\u7801", {
        code: "QR_CREATE_FAILED",
        exitCode: EXIT_CODES.AUTH_ERROR
      });
    }
    const stored = readConfig();
    writeConfig({ ...stored, baseUrl });
    const payload = {
      baseUrl,
      loginToken: data.loginToken,
      qrCodeUrl: data.qrCodeUrl,
      expiresAt: data.expiresAt ?? null,
      expireSeconds: data.expireSeconds ?? 600,
      loginPageUrl: `${baseUrl}/login`
    };
    emitResult(ctx.output, payload, [
      "\u8BF7\u4F7F\u7528\u5FAE\u4FE1\u626B\u63CF\u4EE5\u4E0B\u4E8C\u7EF4\u7801\u5B8C\u6210\u767B\u5F55\uFF1A",
      `\u4E8C\u7EF4\u7801\u94FE\u63A5: ${payload.qrCodeUrl}`,
      `\u767B\u5F55\u4EE4\u724C: ${payload.loginToken}`,
      `\u6709\u6548\u671F\u81F3: ${payload.expiresAt ?? "-"}`,
      `\u626B\u7801\u540E\u6267\u884C: csh auth qr-wait --token ${payload.loginToken}`
    ]);
    return;
  }
  if (sub === "qr-wait") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const loginToken = requireStringFlag(
      ctx.args.flags,
      "token",
      "\u7531 qr-create \u8FD4\u56DE\u7684 loginToken"
    );
    const pollIntervalSec = Math.max(
      1,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 2
    );
    const timeoutSec = Math.max(
      15,
      getNumberFlag(ctx.args.flags, "timeout") ?? 180
    );
    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const result = await waitForWechatQrSession({
      client,
      baseUrl,
      loginToken,
      pollIntervalSec,
      timeoutSec,
      output: ctx.output
    });
    emitResult(ctx.output, result, [
      `\u5FAE\u4FE1\u626B\u7801\u767B\u5F55\u6210\u529F\uFF1A${result.user?.name || result.user?.username || result.user?.id || "\u5DF2\u767B\u5F55"}`,
      `\u5B98\u7F51\u5730\u5740\uFF1A${result.baseUrl}`,
      `\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF1A${result.configPath}`
    ]);
    return;
  }
  if (sub === "qr-login") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const pollIntervalSec = Math.max(
      1,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 2
    );
    const timeoutSec = Math.max(
      15,
      getNumberFlag(ctx.args.flags, "timeout") ?? 180
    );
    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const { data } = await client.requestJson("/api/auth/wechat/qr/create", { method: "POST" });
    if (!data.loginToken || !data.qrCodeUrl) {
      throw new CliError(data.message || "\u65E0\u6CD5\u751F\u6210\u5FAE\u4FE1\u767B\u5F55\u4E8C\u7EF4\u7801", {
        code: "QR_CREATE_FAILED",
        exitCode: EXIT_CODES.AUTH_ERROR
      });
    }
    logProgress(ctx.output, `\u8BF7\u7528\u5FAE\u4FE1\u6253\u5F00\u6216\u626B\u63CF\u4E8C\u7EF4\u7801\u767B\u5F55\uFF1A${data.qrCodeUrl}`);
    logProgress(ctx.output, `\uFF08\u6216\u8BBF\u95EE\u5B98\u7F51\u767B\u5F55\u9875\uFF1A${baseUrl}/login\uFF09`);
    if (getBooleanFlag(ctx.args.flags, "open")) {
      if (tryOpenInBrowser(data.qrCodeUrl)) {
        logProgress(ctx.output, "\u5DF2\u5C1D\u8BD5\u5728\u9ED8\u8BA4\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00\u4E8C\u7EF4\u7801\u9875\u9762\u3002");
      }
    }
    const result = await waitForWechatQrSession({
      client,
      baseUrl,
      loginToken: data.loginToken,
      pollIntervalSec,
      timeoutSec,
      output: ctx.output
    });
    emitResult(ctx.output, result, [
      `\u5FAE\u4FE1\u626B\u7801\u767B\u5F55\u6210\u529F\uFF1A${result.user?.name || result.user?.username || result.user?.id || "\u5DF2\u767B\u5F55"}`,
      `\u5B98\u7F51\u5730\u5740\uFF1A${result.baseUrl}`,
      `\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF1A${result.configPath}`
    ]);
    return;
  }
  if (sub === "login") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const account = requireStringFlag(ctx.args.flags, "account", "\u90AE\u7BB1\u6216\u7528\u6237\u540D");
    const cliPasswordFlag = getStringFlag(ctx.args.flags, "password");
    if (cliPasswordFlag !== void 0) {
      logProgress(
        ctx.output,
        "[\u5B89\u5168\u63D0\u793A] \u901A\u8FC7 --password \u4F20\u53C2\u53EF\u80FD\u88AB\u8BB0\u5F55\u5230\u7EC8\u7AEF\u5386\u53F2\uFF0C\u5EFA\u8BAE\u6539\u7528\u4EA4\u4E92\u8F93\u5165\u3001CSH_PASSWORD \u73AF\u5883\u53D8\u91CF\u6216\u5FAE\u4FE1\u626B\u7801\u767B\u5F55\u3002"
      );
    }
    const password = cliPasswordFlag ?? process.env.CSH_PASSWORD ?? await promptSecret("\u8BF7\u8F93\u5165\u5BC6\u7801: ");
    if (!password) {
      throw new CliError("\u5BC6\u7801\u4E0D\u80FD\u4E3A\u7A7A", {
        code: "PASSWORD_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const client = new CshClient({ baseUrl, fetchImpl: ctx.fetchImpl });
    const { data, response } = await client.trpcMutation("auth.login", { account, password });
    const token = extractCookieValue(
      getResponseSetCookies(response),
      SESSION_COOKIE_NAME
    );
    if (!token) {
      throw new CliError(
        "\u767B\u5F55\u63A5\u53E3\u5DF2\u8FD4\u56DE\u6210\u529F\uFF0C\u4F46\u54CD\u5E94\u5934\u4E2D\u672A\u5305\u542B\u4F1A\u8BDD Cookie\uFF08app_session_id\uFF09\uFF0C\u8BF7\u68C0\u67E5\u4EE3\u7406\u914D\u7F6E",
        {
          code: "SESSION_COOKIE_MISSING",
          exitCode: EXIT_CODES.AUTH_ERROR
        }
      );
    }
    const configPath = writeConfig({
      baseUrl,
      token,
      account,
      userId: data.user?.id,
      userName: data.user?.name || data.user?.username || account
    });
    const result = {
      baseUrl,
      configPath,
      user: data.user ?? null
    };
    emitResult(ctx.output, result, [
      `\u767B\u5F55\u6210\u529F\uFF1A${data.user?.name || data.user?.username || account}\uFF08ID: ${data.user?.id ?? "-"}\uFF09`,
      `\u670D\u52A1\u5730\u5740\uFF1A${baseUrl}`,
      `\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF1A${configPath}`
    ]);
    return;
  }
  if (sub === "set-token") {
    const baseUrl = resolveLoginBaseUrl(ctx);
    const token = requireStringFlag(ctx.args.flags, "token", "\u4F1A\u8BDD\u4EE4\u724C");
    const client = new CshClient({ baseUrl, token, fetchImpl: ctx.fetchImpl });
    const { data: me } = await client.trpcQuery(
      "auth.me"
    );
    if (!me) {
      throw new CliError("\u63D0\u4F9B\u7684\u4EE4\u724C\u65E0\u6548\u6216\u5DF2\u8FC7\u671F", {
        code: "INVALID_TOKEN",
        exitCode: EXIT_CODES.AUTH_ERROR
      });
    }
    const configPath = writeConfig({
      baseUrl,
      token,
      userId: typeof me.id === "number" ? me.id : void 0,
      userName: typeof me.name === "string" ? me.name : typeof me.username === "string" ? me.username : void 0
    });
    emitResult(ctx.output, { baseUrl, configPath, user: me }, [
      `\u4EE4\u724C\u9A8C\u8BC1\u901A\u8FC7\u5E76\u5DF2\u4FDD\u5B58\u81F3\uFF1A${configPath}`,
      `\u5F53\u524D\u7528\u6237\uFF1A${String(me.name || me.username || me.email || me.id || "\u672A\u77E5")}`
    ]);
    return;
  }
  if (sub === "status") {
    const stored = readConfig();
    const configPath = resolveConfigPath();
    let conn;
    try {
      conn = resolveRuntimeConnection({
        baseUrl: ctx.baseUrlOverride,
        token: ctx.tokenOverride
      });
    } catch {
      emitResult(
        ctx.output,
        { authenticated: false, baseUrl: stored.baseUrl ?? null, configPath },
        [`\u672A\u767B\u5F55\uFF08\u914D\u7F6E\u6587\u4EF6\uFF1A${configPath}\uFF09`]
      );
      return;
    }
    if (!conn.token) {
      emitResult(
        ctx.output,
        { authenticated: false, baseUrl: conn.baseUrl, configPath },
        [`\u672A\u767B\u5F55\uFF0C\u670D\u52A1\u5730\u5740\uFF1A${conn.baseUrl}`]
      );
      return;
    }
    const client = new CshClient({
      baseUrl: conn.baseUrl,
      token: conn.token,
      fetchImpl: ctx.fetchImpl
    });
    const { data: me } = await client.trpcQuery(
      "auth.me"
    );
    const authenticated = Boolean(me);
    emitResult(
      ctx.output,
      {
        authenticated,
        baseUrl: conn.baseUrl,
        configPath,
        user: me
      },
      authenticated ? [
        `\u5DF2\u767B\u5F55\uFF1A${String(me?.name || me?.username || me?.email || me?.id)}`,
        `\u670D\u52A1\u5730\u5740\uFF1A${conn.baseUrl}`
      ] : [`\u4F1A\u8BDD\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u8FD0\u884C csh auth login\uFF08\u670D\u52A1\u5730\u5740\uFF1A${conn.baseUrl}\uFF09`]
    );
    return;
  }
  if (sub === "logout") {
    try {
      const conn = resolveRuntimeConnection({
        baseUrl: ctx.baseUrlOverride,
        token: ctx.tokenOverride
      });
      if (conn.token) {
        const client = new CshClient({
          baseUrl: conn.baseUrl,
          token: conn.token,
          fetchImpl: ctx.fetchImpl
        });
        await client.trpcMutation("auth.logout").catch(() => {
        });
      }
    } catch {
    }
    const configPath = clearAuthInConfig();
    emitResult(ctx.output, { loggedOut: true, configPath }, [
      `\u5DF2\u9000\u51FA\u767B\u5F55\u5E76\u6E05\u9664\u672C\u5730\u4EE4\u724C\uFF08${configPath}\uFF09`
    ]);
    return;
  }
  throw new CliError(`\u672A\u77E5\u7684 auth \u5B50\u547D\u4EE4\uFF1A${sub}

${authHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR
  });
}

// packages/cli/src/commands/detect.ts
import { randomUUID as randomUUID3 } from "node:crypto";
import path5 from "node:path";

// packages/cli/src/commands/rewrite.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";

// packages/cli/src/constants.ts
var FILE_UPLOAD_MAX_MB = 30;
var FILE_UPLOAD_MAX_BYTES = FILE_UPLOAD_MAX_MB * 1024 * 1024;
var TEXT_REWRITE_MIN_CHARS = 20;
var TEXT_REWRITE_MAX_CHARS = 2e3;
var REWRITE_PLATFORM_KEYS = [
  "cnki",
  "cqvip",
  "wanfang",
  "paperyy",
  "paperpass",
  "turnitin",
  "zerogpt",
  "zhuque",
  "gezida",
  "bigan",
  "daya",
  "huachen",
  "paperred",
  "generic"
];
var REWRITE_PLATFORM_OPTIONS = [
  { value: "cnki", label: "\u77E5\u7F51", english: true, aliases: ["\u77E5\u7F51", "cnki"] },
  { value: "cqvip", label: "\u7EF4\u666E", english: true, aliases: ["\u7EF4\u666E", "cqvip"] },
  { value: "wanfang", label: "\u4E07\u65B9", english: false, aliases: ["\u4E07\u65B9", "wanfang"] },
  { value: "paperyy", label: "PaperYY", english: false, aliases: ["PaperYY", "paperyy"] },
  { value: "paperpass", label: "PaperPass", english: false, aliases: ["PaperPass", "paperpass"] },
  { value: "turnitin", label: "Turnitin", english: true, aliases: ["Turnitin", "turnitin"] },
  { value: "zerogpt", label: "ZeroGPT", english: true, aliases: ["ZeroGPT", "zerogpt"] },
  { value: "zhuque", label: "\u6731\u96C0", english: false, aliases: ["\u6731\u96C0", "zhuque"] },
  { value: "gezida", label: "\u683C\u5B50\u8FBE", english: false, aliases: ["\u683C\u5B50\u8FBE", "gezida"] },
  { value: "bigan", label: "\u7B14\u6746\u7F51", english: false, aliases: ["\u7B14\u6746\u7F51", "bigan"] },
  { value: "daya", label: "\u5927\u96C5", english: false, aliases: ["\u5927\u96C5", "daya"] },
  { value: "huachen", label: "\u534E\u5BB8", english: false, aliases: ["\u534E\u5BB8", "huachen"] },
  { value: "paperred", label: "Paperred", english: false, aliases: ["Paperred", "paperred"] },
  { value: "generic", label: "\u901A\u7528", english: true, aliases: ["\u901A\u7528", "\u5176\u4ED6", "generic"] }
];
var PLATFORM_ALIAS_MAP = /* @__PURE__ */ new Map();
for (const option of REWRITE_PLATFORM_OPTIONS) {
  PLATFORM_ALIAS_MAP.set(option.value.toLowerCase(), option.value);
  PLATFORM_ALIAS_MAP.set(option.label.toLowerCase(), option.value);
  for (const alias of option.aliases) {
    PLATFORM_ALIAS_MAP.set(alias.toLowerCase(), option.value);
  }
}
function isRewritePlatformKey(value) {
  return REWRITE_PLATFORM_KEYS.includes(value);
}
function normalizeRewritePlatform(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return PLATFORM_ALIAS_MAP.get(trimmed.toLowerCase()) ?? trimmed.toLowerCase();
}
var FULLWIDTH_ASCII_REGEX = /[\uFF01-\uFF5E]/g;
var WORD_TOKEN_REGEX = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]|[A-Za-z0-9]+(?:[._:/@+'’~-][A-Za-z0-9]+)*/g;
function countDocumentWords(value) {
  if (typeof value !== "string") {
    return 0;
  }
  const normalized = value.replace(/\u3000/g, " ").replace(
    FULLWIDTH_ASCII_REGEX,
    (char) => String.fromCharCode(char.charCodeAt(0) - 65248)
  ).trim();
  if (!normalized) {
    return 0;
  }
  const matches = normalized.match(WORD_TOKEN_REGEX);
  if (!matches?.length) {
    return 0;
  }
  return matches.reduce((total, token) => {
    if (/^\d+$/.test(token)) {
      return total + token.length;
    }
    if (!/[A-Za-z]/.test(token) && /\d/.test(token)) {
      const digitCount = (token.match(/\d/g) ?? []).length;
      return total + (digitCount || 1);
    }
    return total + 1;
  }, 0);
}

// packages/cli/src/commands/rewrite.ts
var REWRITE_TYPES = /* @__PURE__ */ new Set(["aigc", "dedup", "both"]);
var REWRITE_STRENGTHS = /* @__PURE__ */ new Set(["default", "standard", "professional"]);
var REWRITE_LANGUAGES = /* @__PURE__ */ new Set(["zh", "en"]);
var BOOST_MODES = /* @__PURE__ */ new Set(["blend", "quote"]);
var TERMINAL_BOOST_STATUSES = /* @__PURE__ */ new Set(["completed", "stopped", "error"]);
var TERMINAL_JOB_STATUSES = /* @__PURE__ */ new Set([
  "done",
  "completed",
  "error",
  "failed",
  "cancelled",
  "timed_out",
  "expired",
  "unknown"
]);
async function resolveBoostInput(flags) {
  const fileFlag = getStringFlag(flags, "file");
  const textFlag = getStringFlag(flags, "text");
  const useStdin = getBooleanFlag(flags, "stdin");
  if (fileFlag) {
    const resolved = validateUploadDocument(fileFlag);
    const ext = path4.extname(resolved).toLowerCase() === ".docx" ? ".docx" : ".txt";
    return {
      kind: "file",
      filePath: resolved,
      bytes: fs4.readFileSync(resolved),
      filename: path4.basename(resolved),
      ext
    };
  }
  if (textFlag !== void 0 || useStdin) {
    const text = await readTextInput(flags);
    if (!text.trim()) {
      throw new CliError("\u5F85\u589E\u91CD\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A", {
        code: "EMPTY_INPUT",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    return {
      kind: "text",
      bytes: Buffer.from(text, "utf8"),
      filename: "paper.txt",
      ext: ".txt"
    };
  }
  throw new CliError(
    "\u8BF7\u901A\u8FC7 --file <path>\uFF08.docx/.txt\uFF09\u3001--text <\u6587\u672C> \u6216 --stdin \u63D0\u4F9B\u5F85\u589E\u91CD\u8BBA\u6587\u5185\u5BB9",
    {
      code: "MISSING_INPUT",
      exitCode: EXIT_CODES.USAGE_ERROR
    }
  );
}
function buildDefaultBoostDocxOutPath(sourcePath) {
  if (!sourcePath) {
    return path4.resolve("paper_\u589E\u91CD\u7248.docx");
  }
  const dir = path4.dirname(sourcePath);
  const ext = path4.extname(sourcePath) || ".docx";
  const base = path4.basename(sourcePath, ext);
  return path4.join(dir, `${base}_\u589E\u91CD\u7248${ext}`);
}
function extractBoostSummary(session) {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const card = messages[i]?.card;
    const cardData = card?.data;
    if (card?.kind === "completion_summary" && cardData?.boostSummary && typeof cardData.boostSummary === "object") {
      return cardData.boostSummary;
    }
  }
  return null;
}
function formatBoostStatusLabel(status) {
  switch (status) {
    case "diagnosing":
      return "\u89E3\u6790\u53C2\u8003\u6587\u732E\u4E0E\u68C0\u7D22\u77E5\u7F51\u539F\u6587\u4E2D";
    case "ready":
      return "\u6587\u732E\u51C6\u5907\u5C31\u7EEA\uFF0C\u5373\u5C06\u5F00\u59CB\u589E\u91CD";
    case "running":
      return "\u6B63\u5728\u5C06\u53C2\u8003\u6587\u732E\u539F\u6587\u878D\u5165\u6B63\u6587";
    case "completed":
      return "\u589E\u91CD\u5B8C\u6210";
    case "stopped":
      return "\u5DF2\u505C\u6B62";
    case "error":
      return "\u6267\u884C\u5931\u8D25";
    default:
      return status || "\u5904\u7406\u4E2D";
  }
}
async function exportAndEmitBoostResult(params) {
  const {
    ctx,
    client,
    sessionId,
    requestId,
    session,
    localBilling,
    source,
    outPath,
    reportOutPath
  } = params;
  const overview = session.overview ?? {};
  const revisedCount = Number(overview.revisedCount ?? 0);
  const boostSummary = extractBoostSummary(session);
  const status = String(session.status ?? "");
  if (status === "error" && revisedCount <= 0) {
    const errMsg = typeof session.lastError === "string" && session.lastError.trim() ? session.lastError.trim() : "\u589E\u52A0\u91CD\u590D\u7387\u4EFB\u52A1\u6267\u884C\u5931\u8D25\uFF08\u96F6\u4EA7\u51FA\uFF0C\u9884\u51BB\u7ED3\u91D1\u989D\u5DF2\u81EA\u52A8\u9000\u56DE\uFF09";
    const isBilling = isBillingOrQuotaMessage("BOOST_FAILED", errMsg);
    throw new CliError(errMsg, {
      code: "BOOST_FAILED",
      exitCode: isBilling ? EXIT_CODES.BILLING_OR_QUOTA_ERROR : EXIT_CODES.GENERAL_ERROR,
      details: {
        sessionId,
        ...requestId ? { requestId } : {},
        status,
        localBilling,
        ...isBilling ? buildRechargeLinks(client.baseUrl) : {}
      }
    });
  }
  const fileExt = session.fileExt === ".txt" || source?.ext === ".txt" ? ".txt" : ".docx";
  const defaultFallbackName = fileExt === ".txt" ? "paper_\u589E\u91CD\u7248.txt" : "paper_\u589E\u91CD\u7248.docx";
  const exported = await client.downloadFile(
    `/api/agent/sessions/${encodeURIComponent(sessionId)}/export`,
    { fallbackFilename: defaultFallbackName, timeoutMs: 12e4 }
  );
  const isTextResult = fileExt === ".txt" || /\.txt$/i.test(exported.filename) || exported.contentType.includes("text/plain");
  const finalText = isTextResult ? exported.buffer.toString("utf8") : void 0;
  let savedPath;
  const resolvedOutTarget = outPath || (!isTextResult ? buildDefaultBoostDocxOutPath(source?.filePath) : void 0);
  if (resolvedOutTarget) {
    const dest = resolveDownloadDestination(
      resolvedOutTarget,
      exported.filename || defaultFallbackName
    );
    savedPath = writeOutputFile(dest, exported.buffer);
  }
  let reportSavedPath;
  if (reportOutPath) {
    const reportExport = await client.downloadFile(
      `/api/agent/sessions/${encodeURIComponent(sessionId)}/export/report`,
      { fallbackFilename: "\u589E\u91CD\u5BF9\u7167\u62A5\u544A.md", timeoutMs: 6e4 }
    );
    const reportDest = resolveDownloadDestination(
      reportOutPath,
      reportExport.filename || "\u589E\u91CD\u5BF9\u7167\u62A5\u544A.md"
    );
    reportSavedPath = writeOutputFile(reportDest, reportExport.buffer);
  }
  const payload = {
    sessionId,
    ...requestId ? { requestId } : {},
    status,
    fileName: session.fileName ?? source?.filename,
    platform: session.platform,
    language: session.language,
    charCount: session.charCount,
    revisedCount,
    overview,
    ...boostSummary ? { boostSummary } : {},
    ...localBilling ? { localBilling } : {},
    ...savedPath ? { savedPath } : {},
    ...reportSavedPath ? { reportSavedPath } : {},
    ...finalText !== void 0 ? { text: finalText } : {}
  };
  if (isTextResult && !savedPath && finalText !== void 0) {
    emitResult(ctx.output, payload, [finalText]);
    return;
  }
  const humanLines = [
    `\u589E\u52A0\u91CD\u590D\u7387\u5B8C\u6210\uFF08sessionId: ${sessionId}${requestId ? `, requestId: ${requestId}` : ""}\uFF09`,
    `\u589E\u91CD\u6BB5\u843D\u6570: ${String(boostSummary?.boostedParagraphCount ?? revisedCount)} \u6BB5`
  ];
  if (boostSummary) {
    if (boostSummary.fetchedSourcesCount !== void 0) {
      humanLines.push(
        `\u6293\u53D6\u53C2\u8003\u6587\u732E\u6765\u6E90: ${String(boostSummary.fetchedSourcesCount)} \u7BC7`
      );
    }
    if (boostSummary.estimatedCnkiIncreasePct !== void 0) {
      humanLines.push(
        `\u9884\u4F30\u77E5\u7F51\u589E\u5E45: +${String(boostSummary.estimatedCnkiIncreasePct)}%\uFF08\u5339\u914D\u7EA6 ${String(boostSummary.cnkiMatchedChars ?? 0)} \u5B57\uFF09`
      );
    }
    if (boostSummary.estimatedGeneralIncreasePct !== void 0) {
      humanLines.push(
        `\u9884\u4F30\u7EFC\u5408\u589E\u5E45: +${String(boostSummary.estimatedGeneralIncreasePct)}%`
      );
    }
    const sources = Array.isArray(boostSummary.sourceContributions) ? boostSummary.sourceContributions : [];
    if (sources.length > 0) {
      humanLines.push("\u4E3B\u8981\u5F15\u7528\u6587\u732E\u6765\u6E90:");
      for (const src of sources.slice(0, 3)) {
        const portal = String(src.portalName ?? "\u5B66\u672F\u5E93");
        const rawTitle = String(src.title ?? "").trim();
        const shortTitle = rawTitle.length > 48 ? `${rawTitle.slice(0, 48)}...` : rawTitle || "\u53C2\u8003\u6587\u732E\u539F\u6587";
        const matched = Number(src.matchedChars ?? 0);
        humanLines.push(`  - [${portal}] ${shortTitle}\uFF08\u547D\u4E2D\u7EA6 ${matched} \u5B57\uFF09`);
      }
    }
  }
  if (savedPath) {
    humanLines.push(`\u6700\u7EC8\u589E\u91CD\u6587\u6863\u5DF2\u4FDD\u5B58\u81F3: ${savedPath}`);
  }
  if (reportSavedPath) {
    humanLines.push(`\u9010\u6BB5\u5BF9\u7167\u62A5\u544A\u5DF2\u4FDD\u5B58\u81F3: ${reportSavedPath}`);
  }
  emitResult(ctx.output, payload, humanLines);
}
function sleep2(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function createAuthedClient2(ctx) {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride
  });
  if (!conn.token) {
    throw new CliError(
      "\u5F53\u524D\u672A\u767B\u5F55\uFF0C\u8BF7\u5148\u8FD0\u884C `csh auth qr-login`\uFF08\u5FAE\u4FE1\u626B\u7801\uFF09\u3001`csh auth login` \u6216 `csh auth set-token`",
      {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR
      }
    );
  }
  return new CshClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: ctx.fetchImpl
  });
}
function normalizePlatformOrThrow(raw) {
  const normalized = normalizeRewritePlatform(raw);
  if (!isRewritePlatformKey(normalized)) {
    const valid = REWRITE_PLATFORM_OPTIONS.map((item) => item.value).join(", ");
    throw new CliError(`\u4E0D\u652F\u6301\u7684\u5E73\u53F0 "${raw}"\uFF0C\u53EF\u9009\u503C\uFF1A${valid}`, {
      code: "INVALID_PLATFORM",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  return normalized;
}
function validateUploadDocument(filePath) {
  const resolved = path4.resolve(filePath);
  if (!fs4.existsSync(resolved)) {
    throw new CliError(`\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${resolved}`, {
      code: "FILE_NOT_FOUND",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  const stat = fs4.statSync(resolved);
  if (!stat.isFile()) {
    throw new CliError(`\u8DEF\u5F84\u4E0D\u662F\u6709\u6548\u6587\u4EF6\uFF1A${resolved}`, {
      code: "INVALID_FILE",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  if (stat.size <= 0) {
    throw new CliError(`\u6587\u4EF6\u5185\u5BB9\u4E3A\u7A7A\uFF1A${resolved}`, {
      code: "EMPTY_FILE",
      exitCode: EXIT_CODES.USAGE_ERROR
    });
  }
  if (stat.size > FILE_UPLOAD_MAX_BYTES) {
    throw new CliError(
      `\u6587\u4EF6\u8D85\u8FC7 ${FILE_UPLOAD_MAX_MB}MB \u4E0A\u9650\uFF08\u5F53\u524D ${(stat.size / (1024 * 1024)).toFixed(2)}MB\uFF09\uFF0C\u8BF7\u538B\u7F29\u540E\u91CD\u8BD5`,
      {
        code: "FILE_TOO_LARGE",
        exitCode: EXIT_CODES.USAGE_ERROR
      }
    );
  }
  const ext = path4.extname(resolved).toLowerCase();
  if (ext !== ".docx" && ext !== ".txt") {
    throw new CliError(
      `\u4EC5\u652F\u6301 .docx \u548C .txt \u683C\u5F0F\uFF08\u6536\u5230 ${ext || "\u65E0\u6269\u5C55\u540D"}\uFF09\uFF1B\u65E7\u7248 .doc \u6216 PDF \u8BF7\u5148\u8F6C\u6362\u4E3A .docx \u540E\u518D\u4E0A\u4F20`,
      {
        code: "UNSUPPORTED_FILE_FORMAT",
        exitCode: EXIT_CODES.USAGE_ERROR
      }
    );
  }
  return resolved;
}
function sanitizeDownloadFilename(rawName, defaultName = "download.bin") {
  const unixified = rawName.replace(/\\/g, "/");
  const base = path4.posix.basename(unixified).replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!base || base === "." || base === "..") {
    return defaultName;
  }
  return base;
}
function resolveDownloadDestination(outFlag, fallbackFilename) {
  const resolved = path4.resolve(outFlag);
  if (fs4.existsSync(resolved) && fs4.statSync(resolved).isDirectory()) {
    const safeName = sanitizeDownloadFilename(fallbackFilename);
    const target = path4.resolve(resolved, safeName);
    if (!target.startsWith(`${resolved}${path4.sep}`)) {
      throw new CliError("\u4E0B\u8F7D\u6587\u4EF6\u540D\u5305\u542B\u975E\u6CD5\u8DEF\u5F84\u7247\u6BB5\uFF0C\u5DF2\u62D2\u7EDD\u5199\u5165", {
        code: "UNSAFE_DOWNLOAD_PATH",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    return target;
  }
  return resolved;
}
function rewriteHelpText(sub) {
  switch (sub) {
    case "platforms":
      return [
        "\u7528\u6CD5: csh rewrite platforms [--json]",
        "",
        "\u5217\u51FA\u5168\u90E8 14 \u4E2A\u652F\u6301\u7684\u68C0\u6D4B/\u6539\u5199\u5E73\u53F0 Key \u4E0E\u4E2D\u6587\u522B\u540D\u3002"
      ].join("\n");
    case "text":
      return [
        "\u7528\u6CD5: csh rewrite text [options]",
        "",
        "\u6587\u672C\u6D41\u5F0F\u964DAI / \u964D\u91CD\uFF0820\u20132000 \u5B57\uFF09\uFF0C\u652F\u6301 --text / --file / --stdin \u8F93\u5165\u3002",
        "",
        "\u9009\u9879:",
        "  --text <string>                            \u76F4\u63A5\u4F20\u5165\u5F85\u6539\u5199\u6587\u672C",
        "  --file <path>                              \u4ECE\u672C\u5730\u6587\u672C\u6587\u4EF6\u8BFB\u53D6\u5185\u5BB9",
        "  --stdin                                    \u4ECE\u6807\u51C6\u8F93\u5165\u8BFB\u53D6\u5185\u5BB9",
        "  --type <aigc|dedup|both>                   \u6539\u5199\u7C7B\u578B\uFF08\u9ED8\u8BA4 aigc\uFF09",
        "  --platform <key|\u4E2D\u6587\u540D>                    \u76EE\u6807\u68C0\u6D4B\u5E73\u53F0\uFF08\u9ED8\u8BA4 cnki\uFF0C\u8FD0\u884C `csh rewrite platforms` \u770B\u5168\u90E8 14 \u4E2A\uFF09",
        "  --lang <zh|en>                             \u8BED\u8A00\uFF08\u9ED8\u8BA4 zh\uFF09",
        "  --strength <default|standard|professional> \u6539\u5199\u529B\u5EA6\uFF08\u9ED8\u8BA4 standard\uFF09",
        "  --request-id <id>                          \u5E42\u7B49\u8BF7\u6C42\u7F16\u53F7\uFF08\u53EF\u9009\uFF09",
        "  -o, --out <path>                           \u5C06\u6539\u5199\u7ED3\u679C\u5199\u5165\u672C\u5730\u6587\u4EF6",
        "  --json                                     \u8F93\u51FA\u7ED3\u6784\u5316 JSON"
      ].join("\n");
    case "file-quote":
      return [
        "\u7528\u6CD5: csh rewrite file-quote --file <path> [--json]",
        "",
        "\u4E0A\u4F20\u5E76\u9884\u89E3\u6790 .docx / .txt \u6587\u6863\u5B57\u6570\uFF0C\u8FD4\u56DE\u6241\u5E73\u8BA1\u8D39\u6458\u8981 billingSummary\uFF08\u662F\u5426\u4F1A\u5458\u514D\u8D39\u3001\u5E94\u4ED8\u91D1\u989D\u3001\u4F59\u989D\u5DEE\u989D\u3001\u5145\u503C/\u4F1A\u5458\u94FE\u63A5\uFF09\u3002"
      ].join("\n");
    case "file":
      return [
        "\u7528\u6CD5: csh rewrite file --file <path> [options]",
        "",
        "\u63D0\u4EA4 .docx / .txt \u6574\u7BC7\u6587\u6863\u964DAI / \u964D\u91CD\u4EFB\u52A1\uFF08\u6700\u5927 30MB\uFF09\uFF0C\u652F\u6301 --wait \u8F6E\u8BE2\u5E76 --out \u81EA\u52A8\u4E0B\u8F7D\u3002",
        "",
        "\u9009\u9879:",
        "  -f, --file <path>                          \u5F85\u5904\u7406\u6587\u6863\u8DEF\u5F84\uFF08.docx \u6216 .txt\uFF09",
        "  --type <aigc|dedup|both>                   \u6539\u5199\u7C7B\u578B\uFF08\u9ED8\u8BA4 aigc\uFF09",
        "  --platform <key|\u4E2D\u6587\u540D>                    \u76EE\u6807\u5E73\u53F0\uFF08\u9ED8\u8BA4 cnki\uFF0C\u5171 14 \u4E2A\u5E73\u53F0\u53EF\u9009\uFF09",
        "  --lang <zh|en>                             \u8BED\u8A00\uFF08\u9ED8\u8BA4 zh\uFF09",
        "  --strength <default|standard|professional> \u6539\u5199\u529B\u5EA6\uFF08\u9ED8\u8BA4 standard\uFF09",
        "  --request-id <id>                          \u5E42\u7B49\u8BF7\u6C42\u7F16\u53F7\uFF08\u65AD\u7EBF\u6062\u590D\u65F6\u590D\u7528\uFF09",
        "  --wait                                     \u963B\u585E\u8F6E\u8BE2\u76F4\u5230\u4EFB\u52A1\u7EC8\u6001",
        "  --poll-interval <\u79D2>                       \u8F6E\u8BE2\u95F4\u9694\uFF08\u9ED8\u8BA4 5\uFF0C\u6700\u5C0F 2\uFF09",
        "  --timeout <\u79D2>                             \u6700\u5927\u7B49\u5F85\u8D85\u65F6\uFF08\u9ED8\u8BA4 900\uFF09",
        "  -o, --out <path>                           \u5B8C\u6210\u540E\u4E0B\u8F7D\u4FDD\u5B58\u8DEF\u5F84\uFF08\u6587\u4EF6\u6216\u76EE\u5F55\uFF09",
        "  --json                                     \u8F93\u51FA\u7ED3\u6784\u5316 JSON\uFF08\u542B rewriteRecordId / jobId / downloadUrl\uFF09"
      ].join("\n");
    case "file-request":
      return [
        "\u7528\u6CD5: csh rewrite file-request <requestId> [--json]",
        "\u6216:   csh rewrite file-request --request-id <requestId> [--json]",
        "",
        "\u6309\u539F requestId \u67E5\u8BE2\u6587\u6863\u6539\u5199\u4EFB\u52A1\u7684\u6700\u65B0\u72B6\u6001\u3001rewriteRecordId \u4E0E result.downloadUrl\uFF08\u65AD\u7EBF/\u8D85\u65F6\u6062\u590D\u9996\u9009\uFF0C\u7EDD\u4E0D\u91CD\u590D\u6263\u8D39\uFF09\u3002"
      ].join("\n");
    case "request":
      return [
        "\u7528\u6CD5: csh rewrite request <requestId> [--json]",
        "",
        "\u6309\u539F requestId \u67E5\u8BE2/\u6062\u590D\u6587\u672C\u6539\u5199\u7ED3\u679C\u3002"
      ].join("\n");
    case "job-status":
      return [
        "\u7528\u6CD5: csh rewrite job-status --status-url <url> [--json]",
        "\u6216:   csh rewrite job-status --job-id <id> --access-token <token> [--json]",
        "",
        "\u6309 jobId + accessToken \u6216 statusUrl \u8F6E\u8BE2\u6587\u6863\u6539\u5199\u4EFB\u52A1\u8FDB\u5EA6\u4E0E\u7ED3\u679C\u3002"
      ].join("\n");
    case "history":
      return [
        "\u7528\u6CD5: csh rewrite history [--type all|text|file] [--page 1] [--page-size 10] [--search \u5173\u952E\u8BCD] [--json]",
        "",
        "\u67E5\u8BE2\u6539\u5199\u5386\u53F2\u8BB0\u5F55\uFF08\u8FD4\u56DE\u6BCF\u6761\u8BB0\u5F55\u7684\u6570\u5B57 id\uFF0C\u53EF\u7528\u4E8E `csh rewrite download --record-id <id>`\uFF09\u3002"
      ].join("\n");
    case "download":
      return [
        "\u7528\u6CD5: csh rewrite download --record-id <\u5386\u53F2\u8BB0\u5F55\u6570\u5B57ID> --out <\u4FDD\u5B58\u8DEF\u5F84> [--json]",
        "\u6216:   csh rewrite download --url <downloadUrl> --out <\u4FDD\u5B58\u8DEF\u5F84> [--json]",
        "",
        "\u4E0B\u8F7D\u5DF2\u5B8C\u6210\u7684\u6587\u6863\u6539\u5199\u6210\u54C1\u3002",
        "\u6CE8\u610F\uFF1A--record-id \u5FC5\u987B\u662F\u6570\u5B57\u578B rewriteRecordId\uFF08\u6765\u81EA `rewrite file` \u8FD4\u56DE\u503C\u6216 `rewrite history`\uFF09\uFF0C\u4E0D\u662F\u4E0A\u6E38 UUID fileId\u3002"
      ].join("\n");
    case "boost-quote":
      return [
        "\u7528\u6CD5: csh rewrite boost-quote (--file <path> | --text <\u6587\u672C> | --stdin) [--json]",
        "",
        "\u589E\u52A0\u91CD\u590D\u7387\uFF08\u53C2\u8003\u6587\u732E\u589E\u91CD\uFF09\u524D\u8BE2\u4EF7\uFF1A\u6309\u6587\u6863\u5168\u6587\u5B57\u6570\u9884\u4F30\u8D39\u7528\u4E0E\u4F1A\u5458\u514D\u8D39\u72B6\u6001\uFF08\u8FD4\u56DE\u6241\u5E73 billingSummary\uFF09\u3002"
      ].join("\n");
    case "boost":
      return [
        "\u7528\u6CD5: csh rewrite boost (--file <path> | --text <\u6587\u672C> | --stdin) [options]",
        "",
        "\u57FA\u4E8E\u8BBA\u6587\u53C2\u8003\u6587\u732E\u81EA\u52A8\u8054\u7F51\u6293\u53D6\u77E5\u7F51\u53EF\u67E5\u671F\u520A/\u7855\u535A\u8BBA\u6587\u539F\u6587\u5E76\u7CBE\u51C6\u878D\u5165\u6B63\u6587\uFF0C\u63D0\u5347\u67E5\u91CD\u7387\u3002",
        "\u9ED8\u8BA4\u81EA\u52A8\u7B49\u5F85\u6267\u884C\u5B8C\u6BD5\u5E76\u76F4\u63A5\u5BFC\u51FA/\u8F93\u51FA\u6700\u7EC8\u7ED3\u679C\uFF08\u65E0\u9700\u989D\u5916\u624B\u52A8\u62C9\u53D6\uFF09\u3002",
        "",
        "\u9009\u9879:",
        "  -f, --file <path>              \u5F85\u589E\u91CD\u6587\u6863\u8DEF\u5F84\uFF08.docx \u6216 .txt\uFF0C\u6700\u5927 30MB\uFF09",
        "  --text <string>                \u76F4\u63A5\u4F20\u5165\u5F85\u589E\u91CD\u6587\u672C\uFF08\u542B\u53C2\u8003\u6587\u732E\u5217\u8868\u6548\u679C\u66F4\u4F73\uFF09",
        "  --stdin                        \u4ECE\u6807\u51C6\u8F93\u5165\u8BFB\u53D6\u5F85\u589E\u91CD\u6587\u672C",
        "  --target <2-25>                \u76EE\u6807\u91CD\u590D\u7387\u589E\u5E45\u767E\u5206\u6BD4\uFF08\u9ED8\u8BA4 8\uFF0C\u522B\u540D --target-increase\uFF09",
        "  --mode <blend|quote>           \u878D\u5165\u98CE\u683C\uFF1Ablend \u81EA\u7136\u878D\u5408\uFF08\u9ED8\u8BA4\uFF09\u3001quote \u89C4\u8303\u5F15\u8FF0",
        "  --platform <key|\u4E2D\u6587\u540D>        \u76EE\u6807\u68C0\u6D4B\u5E73\u53F0\uFF08\u9ED8\u8BA4 cnki\uFF0C\u5171 14 \u4E2A\u5E73\u53F0\u53EF\u9009\uFF09",
        "  --lang <zh|en>                 \u8BED\u8A00\uFF08\u9ED8\u8BA4 zh\uFF09",
        "  --prompt <string>              \u53EF\u9009\u9644\u52A0\u5FAE\u8C03\u6307\u4EE4",
        "  --request-id <id>              \u5E42\u7B49\u8BF7\u6C42\u7F16\u53F7\uFF08\u8D85\u65F6\u4E2D\u65AD\u65F6\u590D\u7528\u53EF\u6062\u590D\u540C\u4E00\u4EFB\u52A1\uFF0C\u4E0D\u91CD\u590D\u6263\u8D39\uFF09",
        "  -o, --out <path>               \u6700\u7EC8\u6587\u6863\u4FDD\u5B58\u8DEF\u5F84\uFF08.docx \u9ED8\u8BA4\u4FDD\u5B58\u5230\u540C\u76EE\u5F55 <\u539F\u540D>_\u589E\u91CD\u7248.docx\uFF1B.txt \u672A\u4F20\u65F6\u76F4\u63A5\u8F93\u51FA\u6B63\u6587\uFF09",
        "  --report-out <path>            \u53EF\u9009\uFF1A\u989D\u5916\u5BFC\u51FA\u9010\u6BB5\u5BF9\u7167 Markdown \u62A5\u544A\u8DEF\u5F84",
        "  --no-wait                      \u4EC5\u63D0\u4EA4\u4EFB\u52A1\u5E76\u7ACB\u5373\u8FD4\u56DE sessionId\uFF08\u4E0D\u7B49\u5F85\u5B8C\u6210\uFF09",
        "  --poll-interval <\u79D2>           \u8F6E\u8BE2\u95F4\u9694\uFF08\u9ED8\u8BA4 4\uFF0C\u6700\u5C0F 2\uFF09",
        "  --timeout <\u79D2>                 \u6700\u5927\u7B49\u5F85\u8D85\u65F6\uFF08\u9ED8\u8BA4 900\uFF09",
        "  --json                         \u8F93\u51FA\u7ED3\u6784\u5316 JSON\uFF08\u542B\u6700\u7EC8 savedPath / text / boostSummary\uFF09"
      ].join("\n");
    case "boost-status":
      return [
        "\u7528\u6CD5: csh rewrite boost-status (--session-id <id> | <sessionId>) [--out <path>] [--report-out <path>] [--json]",
        "",
        "\u67E5\u8BE2\u589E\u52A0\u91CD\u590D\u7387\u4EFB\u52A1\u6700\u65B0\u72B6\u6001\uFF1B\u5982\u4EFB\u52A1\u5DF2\u5B8C\u6210\uFF0C\u81EA\u52A8\u5BFC\u51FA\u5E76\u8F93\u51FA\u6700\u7EC8\u7ED3\u679C\u3002"
      ].join("\n");
    case "active":
      return [
        "\u7528\u6CD5: csh rewrite active [--json]",
        "",
        "\u68C0\u67E5\u5F53\u524D\u8D26\u53F7\u662F\u5426\u5B58\u5728\u6B63\u5728\u8FD0\u884C\u4E2D\u7684\u6587\u6863\u4EFB\u52A1\u9501\u3002"
      ].join("\n");
    default:
      return [
        "\u7528\u6CD5: csh rewrite <subcommand> [options]   (\u964DAI / \u964D\u91CD / \u589E\u52A0\u91CD\u590D\u7387)",
        "",
        "\u5B50\u547D\u4EE4:",
        "  platforms    \u5217\u51FA\u5168\u90E8 14 \u4E2A\u652F\u6301\u7684\u68C0\u6D4B/\u6539\u5199\u5E73\u53F0",
        "  text         \u6587\u672C\u964DAI / \u964D\u91CD\uFF08SSE \u6D41\u5F0F\u6539\u5199\uFF0C\u652F\u6301 --text / --file / --stdin\uFF09",
        "  request      \u6309 requestId \u6062\u590D/\u67E5\u8BE2\u6587\u672C\u6539\u5199\u7ED3\u679C\uFF08\u907F\u514D\u91CD\u590D\u6263\u8D39\uFF09",
        "  file-quote   \u6587\u6863\u6539\u5199\u524D\u8BE2\u4EF7\uFF08.docx / .txt\uFF0C\u8FD4\u56DE\u63D0\u53D6\u5B57\u6570\u4E0E billingSummary\uFF09",
        "  file         \u63D0\u4EA4\u6587\u6863\u964DAI / \u964D\u91CD\u4EFB\u52A1\uFF08\u652F\u6301 --wait \u8F6E\u8BE2\u5E76 --out \u81EA\u52A8\u4E0B\u8F7D\uFF09",
        "  file-request \u6309 requestId \u67E5\u8BE2\u6587\u6863\u6539\u5199\u4EFB\u52A1",
        "  job-status   \u67E5\u8BE2\u6587\u6863\u6539\u5199\u4EFB\u52A1\u72B6\u6001\uFF08\u9700 --job-id \u4E0E --access-token\uFF0C\u6216 --status-url\uFF09",
        "  boost-quote  \u589E\u52A0\u91CD\u590D\u7387\uFF08\u53C2\u8003\u6587\u732E\u589E\u91CD\uFF09\u524D\u8BE2\u4EF7\uFF08\u6309\u5168\u6587\u5B57\u6570\uFF0C\u8FD4\u56DE billingSummary\uFF09",
        "  boost        \u589E\u52A0\u91CD\u590D\u7387\uFF08\u9ED8\u8BA4\u81EA\u52A8\u7B49\u5F85\u5B8C\u6210\u5E76\u76F4\u63A5\u8F93\u51FA\u6700\u7EC8\u589E\u91CD\u6587\u6863/\u6B63\u6587\uFF09",
        "  boost-status \u67E5\u8BE2\u589E\u52A0\u91CD\u590D\u7387\u4EFB\u52A1\u72B6\u6001\u5E76\u5BFC\u51FA\u6700\u7EC8\u7ED3\u679C\uFF08\u65AD\u70B9\u6062\u590D\u7528\uFF09",
        "  active       \u67E5\u8BE2\u5F53\u524D\u7528\u6237\u662F\u5426\u6709\u6B63\u5728\u6267\u884C\u7684\u6587\u6863\u4EFB\u52A1\u9501",
        "  history      \u67E5\u770B\u6539\u5199\u5386\u53F2\u8BB0\u5F55\uFF08\u542B\u6570\u5B57\u578B rewriteRecordId\uFF09",
        "  download     \u4E0B\u8F7D\u5DF2\u5B8C\u6210\u7684\u6539\u5199\u7ED3\u679C\u6587\u4EF6\uFF08--record-id <\u6570\u5B57ID> \u6216 --url\uFF09",
        "",
        "\u63D0\u793A: \u8FD0\u884C `csh rewrite <subcommand> --help` \u67E5\u770B\u5177\u4F53\u5B50\u547D\u4EE4\u53C2\u6570\u4E0E\u793A\u4F8B\u3002"
      ].join("\n");
  }
}
async function runRewriteCommand(ctx) {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${rewriteHelpText(ctx.args.positionals[2])}
`);
    return;
  }
  if (sub === "platforms") {
    emitResult(
      ctx.output,
      REWRITE_PLATFORM_OPTIONS,
      REWRITE_PLATFORM_OPTIONS.map(
        (item) => `${item.value.padEnd(11)} ${item.label}${item.english ? "\uFF08\u652F\u6301\u82F1\u6587\uFF09" : ""}`
      )
    );
    return;
  }
  if (sub === "active") {
    const client = createAuthedClient2(ctx);
    const { data } = await client.requestJson(
      "/api/rewrite/file/active-task"
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }
  if (sub === "request") {
    const requestId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "request-id", "\u8BF7\u6C42\u7F16\u53F7");
    const client = createAuthedClient2(ctx);
    const { data } = await client.requestJson(
      `/api/rewrite/requests/${encodeURIComponent(requestId)}`
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }
  if (sub === "file-request") {
    const requestId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "request-id", "\u8BF7\u6C42\u7F16\u53F7");
    const client = createAuthedClient2(ctx);
    const { data } = await client.requestJson(
      `/api/rewrite/file/requests/${encodeURIComponent(requestId)}`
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
        `\u6587\u672C\u957F\u5EA6\u81F3\u5C11\u9700\u8981 ${TEXT_REWRITE_MIN_CHARS} \u5B57\uFF08\u5F53\u524D\u7EA6 ${wordCount} \u5B57\uFF09`,
        { code: "TEXT_TOO_SHORT", exitCode: EXIT_CODES.USAGE_ERROR }
      );
    }
    if (wordCount > TEXT_REWRITE_MAX_CHARS) {
      throw new CliError(
        `\u5355\u6B21\u6587\u672C\u6539\u5199\u6700\u591A\u652F\u6301 ${TEXT_REWRITE_MAX_CHARS} \u5B57\uFF08\u5F53\u524D\u7EA6 ${wordCount} \u5B57\uFF09\uFF1B\u957F\u7BC7\u6587\u6863\u8BF7\u6539\u7528 \`csh rewrite file --file <path> --wait --out <\u4FDD\u5B58\u8DEF\u5F84>\``,
        { code: "TEXT_TOO_LONG", exitCode: EXIT_CODES.USAGE_ERROR }
      );
    }
    const rewriteType = getStringFlag(ctx.args.flags, "type") || "aigc";
    if (!REWRITE_TYPES.has(rewriteType)) {
      throw new CliError(
        `\u65E0\u6548\u7684 --type "${rewriteType}"\uFF0C\u53EF\u9009\uFF1Aaigc\uFF08\u964DAI\uFF09\u3001dedup\uFF08\u964D\u91CD\uFF09\u3001both\uFF08\u53CC\u964D\uFF09`,
        { code: "INVALID_REWRITE_TYPE", exitCode: EXIT_CODES.USAGE_ERROR }
      );
    }
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki"
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (!REWRITE_LANGUAGES.has(language)) {
      throw new CliError(`\u65E0\u6548\u7684 --lang "${language}"\uFF0C\u53EF\u9009\uFF1Azh\u3001en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const strength = getStringFlag(ctx.args.flags, "strength") || "standard";
    if (!REWRITE_STRENGTHS.has(strength)) {
      throw new CliError(
        `\u65E0\u6548\u7684 --strength "${strength}"\uFF0C\u53EF\u9009\uFF1Adefault\u3001standard\u3001professional`,
        { code: "INVALID_STRENGTH", exitCode: EXIT_CODES.USAGE_ERROR }
      );
    }
    const requestId = getStringFlag(ctx.args.flags, "request-id") || `cli_${randomUUID2()}`;
    const outPath = getStringFlag(ctx.args.flags, "out");
    const client = createAuthedClient2(ctx);
    logProgress(
      ctx.output,
      `\u5F00\u59CB\u6587\u672C\u6539\u5199\uFF08type=${rewriteType}, platform=${platform}, lang=${language}, strength=${strength}, requestId=${requestId}\uFF09...`
    );
    let rewrittenText = "";
    let streamError = null;
    await client.postSse(
      "/api/rewrite/stream",
      {
        text,
        rewriteType,
        platform,
        language,
        strength,
        requestId
      },
      (evt) => {
        if (evt.event === "chunk" && evt.data && typeof evt.data === "object") {
          const chunk = evt.data.text;
          if (typeof chunk === "string") {
            rewrittenText += chunk;
          }
        } else if (evt.event === "progress" && evt.data && typeof evt.data === "object") {
          const p = evt.data;
          logProgress(
            ctx.output,
            `\u6539\u5199\u5206\u6BB5\u8FDB\u5EA6\uFF1A${p.current ?? 0}/${p.total ?? 0}`
          );
        } else if (evt.event === "error") {
          streamError = evt.data && typeof evt.data === "object" ? evt.data : { message: String(evt.data) };
        }
      }
    );
    if (streamError) {
      const err = streamError;
      const message = err.message || "\u6587\u672C\u6539\u5199\u5931\u8D25";
      const code = err.code || "REWRITE_STREAM_ERROR";
      const isBilling = isBillingOrQuotaMessage(code, message);
      throw new CliError(message, {
        code,
        exitCode: isBilling ? EXIT_CODES.BILLING_OR_QUOTA_ERROR : EXIT_CODES.GENERAL_ERROR,
        details: {
          requestId: err.requestId || requestId,
          ...isBilling ? buildRechargeLinks(client.baseUrl) : {}
        }
      });
    }
    let savedPath;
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
      ...savedPath ? { savedPath } : {}
    };
    emitResult(
      ctx.output,
      result,
      savedPath ? [`\u6539\u5199\u5B8C\u6210\uFF08requestId: ${requestId}\uFF09\uFF0C\u5DF2\u4FDD\u5B58\u5230\uFF1A${savedPath}`] : [rewrittenText]
    );
    return;
  }
  if (sub === "file-quote") {
    const filePath = validateUploadDocument(
      requireStringFlag(
        ctx.args.flags,
        "file",
        "\u5F85\u6539\u5199\u7684 .docx \u6216 .txt \u6587\u4EF6\u8DEF\u5F84"
      )
    );
    const client = createAuthedClient2(ctx);
    const { data } = await client.uploadFileJson("/api/rewrite/file/quote", filePath);
    const rawQuote = data.data ?? data;
    const isMemberFree = rawQuote.hasActiveSubscription === true || rawQuote.walletAccess === "member";
    const servicePriceFen = Number(rawQuote.servicePriceFen ?? 0);
    const rechargeUrl = `${client.baseUrl}/payment/wallet`;
    const packagesUrl = `${client.baseUrl}/payment/packages`;
    const billingGuidance = isMemberFree ? "\u5F53\u524D\u8D26\u53F7\u5728\u4F1A\u5458\u65F6\u957F\u6709\u6548\u671F\u5185\uFF0C\u6587\u672C\u4E0E\u6587\u6863\u964DAI/\u964D\u91CD\u5747\u514D\u8D39\uFF08\u4E0D\u6263\u94B1\u5305\uFF09\u3002" : servicePriceFen > 0 ? "\u5F53\u524D\u8D26\u53F7\u4E0D\u5728\u4F1A\u5458\u6709\u6548\u671F\u5185\uFF0C\u672C\u6B21\u6309\u975E\u4F1A\u5458\u94B1\u5305\u8BA1\u8D39\uFF1B\u5982\u5F00\u901A\u4F1A\u5458\u65F6\u957F\u5957\u9910\uFF0C\u6709\u6548\u671F\u5185\u6587\u672C\u4E0E\u6587\u6863\u964DAI/\u964D\u91CD\u5747\u514D\u8D39\u4E0D\u6263\u94B1\u5305\u3002" : "\u5F53\u524D\u4EFB\u52A1\u514D\u8D39\uFF0C\u65E0\u9700\u6263\u8D39\u3002";
    const walletAvailableFen = typeof rawQuote.walletAvailableFen === "number" ? rawQuote.walletAvailableFen : null;
    const payableFen = isMemberFree ? 0 : Math.max(0, servicePriceFen);
    const shortfallFen = !isMemberFree && walletAvailableFen !== null && payableFen > walletAvailableFen ? payableFen - walletAvailableFen : 0;
    const billingSummary = {
      mode: isMemberFree ? "member_free" : payableFen > 0 ? "wallet" : "free",
      isMemberFree,
      payableFen,
      payableYuan: (payableFen / 100).toFixed(2),
      walletAvailableFen,
      shortfallFen,
      shortfallYuan: (shortfallFen / 100).toFixed(2),
      sufficient: Boolean(rawQuote.sufficient),
      advice: billingGuidance
    };
    const quote = {
      ...rawQuote,
      isMemberFree,
      billingGuidance,
      billingSummary,
      rechargeUrl,
      packagesUrl
    };
    emitResult(ctx.output, quote, [
      `\u6587\u4EF6: ${String(quote.sourceName ?? path4.basename(filePath))}`,
      `\u63D0\u53D6\u5B57\u6570: ${String(quote.extractedChars ?? "-")}`,
      `\u8BA1\u8D39\u65B9\u5F0F: ${String(quote.billingLabel ?? quote.chargeKind ?? "-")}`,
      `\u9884\u4F30\u8D39\u7528: ${isMemberFree ? "\xA50.00\uFF08\u4F1A\u5458\u65F6\u957F\u5185\u514D\u8D39\uFF09" : formatFenToYuan(quote.servicePriceFen)}`,
      `\u8BA1\u8D39\u8BF4\u660E: ${billingGuidance}`,
      ...quote.walletAvailableFen !== void 0 ? [`\u5F53\u524D\u94B1\u5305\u4F59\u989D: ${formatFenToYuan(quote.walletAvailableFen)}`] : [],
      `\u4F59\u989D/\u989D\u5EA6\u662F\u5426\u5145\u8DB3: ${quote.sufficient ? "\u662F" : "\u5426"}`,
      ...!quote.sufficient ? [
        `\u65B9\u6848 A\uFF08\u6309\u6B21\u5145\u94B1\u5305\uFF09\uFF1A${rechargeUrl}`,
        `\u65B9\u6848 B\uFF08\u5F00\u901A\u4F1A\u5458\u65F6\u957F\u5957\u9910\uFF0C\u6709\u6548\u671F\u5185\u6587\u672C/\u6587\u6863\u964DAI\u5747\u514D\u8D39\uFF09\uFF1A${packagesUrl}`
      ] : !isMemberFree && servicePriceFen > 0 ? [`\u63D0\u793A\uFF1A\u5F00\u901A\u4F1A\u5458\u65F6\u957F\u5957\u9910\u540E\u6709\u6548\u671F\u5185\u964DAI\u514D\u8D39\u4E0D\u6263\u94B1\u5305 \u2192 ${packagesUrl}`] : []
    ]);
    return;
  }
  if (sub === "file") {
    const filePath = validateUploadDocument(
      requireStringFlag(
        ctx.args.flags,
        "file",
        "\u5F85\u6539\u5199\u7684 .docx \u6216 .txt \u6587\u4EF6\u8DEF\u5F84"
      )
    );
    const rewriteType = getStringFlag(ctx.args.flags, "type") || "aigc";
    if (!REWRITE_TYPES.has(rewriteType)) {
      throw new CliError(
        `\u65E0\u6548\u7684 --type "${rewriteType}"\uFF0C\u53EF\u9009\uFF1Aaigc\u3001dedup\u3001both`,
        { code: "INVALID_REWRITE_TYPE", exitCode: EXIT_CODES.USAGE_ERROR }
      );
    }
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki"
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (!REWRITE_LANGUAGES.has(language)) {
      throw new CliError(`\u65E0\u6548\u7684 --lang "${language}"\uFF0C\u53EF\u9009\uFF1Azh\u3001en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const strength = getStringFlag(ctx.args.flags, "strength") || "standard";
    if (!REWRITE_STRENGTHS.has(strength)) {
      throw new CliError(
        `\u65E0\u6548\u7684 --strength "${strength}"\uFF0C\u53EF\u9009\uFF1Adefault\u3001standard\u3001professional`,
        { code: "INVALID_STRENGTH", exitCode: EXIT_CODES.USAGE_ERROR }
      );
    }
    const requestId = getStringFlag(ctx.args.flags, "request-id") || `cli_${randomUUID2()}`;
    const shouldWait = getBooleanFlag(ctx.args.flags, "wait");
    const outPath = getStringFlag(ctx.args.flags, "out");
    const pollIntervalSec = Math.max(
      2,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 5
    );
    const timeoutSec = Math.max(
      30,
      getNumberFlag(ctx.args.flags, "timeout") ?? 900
    );
    const client = createAuthedClient2(ctx);
    const { data: created } = await client.uploadFileJson("/api/rewrite/file/jobs", filePath, {
      rewriteType,
      platform,
      language,
      strength,
      requestId
    });
    const jobInfo = created.data ?? created;
    const statusUrl = typeof jobInfo.statusUrl === "string" ? jobInfo.statusUrl : void 0;
    if (!shouldWait || !statusUrl) {
      const payload = { requestId, ...jobInfo };
      emitResult(ctx.output, payload, [
        `\u6587\u6863\u6539\u5199\u4EFB\u52A1\u5DF2\u63D0\u4EA4\uFF1AjobId=${String(jobInfo.jobId ?? "-")}`,
        `\u8BF7\u6C42\u7F16\u53F7\uFF1A${requestId}`,
        `\u5F53\u524D\u72B6\u6001\uFF1A${String(jobInfo.status ?? "queued")}`,
        ...statusUrl ? [`\u72B6\u6001\u67E5\u8BE2\u5730\u5740\uFF1A${statusUrl}`] : []
      ]);
      return;
    }
    const deadline = Date.now() + timeoutSec * 1e3;
    let latest = jobInfo;
    while (true) {
      const { data: pollRes } = await client.requestJson(statusUrl);
      latest = pollRes.data ?? pollRes;
      const status = String(latest.status ?? "");
      const progress = latest.progress;
      logProgress(
        ctx.output,
        `\u6587\u6863\u6539\u5199\u72B6\u6001\uFF1A${status}${progress?.total ? ` (${progress.current ?? 0}/${progress.total})` : ""}`
      );
      if (TERMINAL_JOB_STATUSES.has(status)) {
        break;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          `\u7B49\u5F85\u6587\u6863\u6539\u5199\u8D85\u65F6\uFF08>${timeoutSec}s\uFF09\uFF0C\u8BF7\u4F7F\u7528 statusUrl \u7EE7\u7EED\u8F6E\u8BE2`,
          {
            code: "POLL_TIMEOUT",
            exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
            details: { requestId, jobId: jobInfo.jobId, statusUrl, latest }
          }
        );
      }
      await sleep2(pollIntervalSec * 1e3);
    }
    const finalStatus = String(latest.status ?? "");
    if (finalStatus !== "done" && finalStatus !== "completed") {
      const errMsg = latest.error?.message || `\u6587\u6863\u6539\u5199\u672A\u6210\u529F\uFF0C\u7EC8\u6001\uFF1A${finalStatus}`;
      const isBilling = isBillingOrQuotaMessage("FILE_REWRITE_FAILED", errMsg);
      throw new CliError(errMsg, {
        code: "FILE_REWRITE_FAILED",
        exitCode: isBilling ? EXIT_CODES.BILLING_OR_QUOTA_ERROR : EXIT_CODES.GENERAL_ERROR,
        details: {
          requestId,
          jobId: jobInfo.jobId,
          latest,
          ...isBilling ? buildRechargeLinks(client.baseUrl) : {}
        }
      });
    }
    const resultObj = latest.result;
    const resolvedRewriteRecordId = latest.rewriteRecordId ?? jobInfo.rewriteRecordId ?? null;
    let savedPath;
    if (outPath && resultObj?.downloadUrl) {
      try {
        const downloaded = await client.downloadFile(resultObj.downloadUrl, {
          fallbackFilename: resultObj.filename || "rewritten.docx"
        });
        const dest = resolveDownloadDestination(outPath, downloaded.filename);
        savedPath = writeOutputFile(dest, downloaded.buffer);
      } catch (downloadErr) {
        const dlMsg = downloadErr instanceof Error ? downloadErr.message : String(downloadErr);
        const dlCode = downloadErr instanceof CliError ? downloadErr.code : "DOWNLOAD_FAILED";
        const dlExit = downloadErr instanceof CliError ? downloadErr.exitCode : EXIT_CODES.GENERAL_ERROR;
        throw new CliError(
          `\u6587\u6863\u6539\u5199\u5DF2\u5B8C\u6210\uFF0C\u4F46\u4E0B\u8F7D\u7ED3\u679C\u6587\u4EF6\u5931\u8D25\uFF1A${dlMsg}\uFF08\u53EF\u4F7F\u7528 --request-id ${requestId} \u67E5\u8BE2\u6216\u6309 rewriteRecordId/downloadUrl \u91CD\u8BD5\u4E0B\u8F7D\uFF09`,
          {
            code: dlCode,
            exitCode: dlExit,
            details: {
              requestId,
              jobId: latest.jobId ?? jobInfo.jobId ?? null,
              rewriteRecordId: resolvedRewriteRecordId,
              downloadUrl: resultObj.downloadUrl,
              filename: resultObj.filename ?? null,
              latest
            }
          }
        );
      }
    }
    const finalPayload = {
      ...latest,
      requestId,
      rewriteRecordId: resolvedRewriteRecordId,
      ...savedPath ? { savedPath } : {}
    };
    emitResult(ctx.output, finalPayload, [
      `\u6587\u6863\u6539\u5199\u5B8C\u6210\uFF1AjobId=${String(latest.jobId ?? jobInfo.jobId ?? "-")}`,
      ...resolvedRewriteRecordId ? [`\u5386\u53F2\u8BB0\u5F55 ID (rewriteRecordId)\uFF1A${String(resolvedRewriteRecordId)}`] : [],
      ...resultObj?.downloadUrl ? [`\u4E0B\u8F7D\u5730\u5740\uFF1A${resultObj.downloadUrl}`] : [],
      ...savedPath ? [`\u5DF2\u4FDD\u5B58\u5230\uFF1A${savedPath}`] : []
    ]);
    return;
  }
  if (sub === "job-status") {
    const statusUrl = getStringFlag(ctx.args.flags, "status-url");
    let targetPath;
    if (statusUrl) {
      targetPath = statusUrl;
    } else {
      const jobId = requireStringFlag(ctx.args.flags, "job-id", "\u4EFB\u52A1 ID");
      const accessToken = requireStringFlag(
        ctx.args.flags,
        "access-token",
        "\u4EFB\u52A1\u8BBF\u95EE\u4EE4\u724C"
      );
      targetPath = `/api/rewrite/jobs/${encodeURIComponent(jobId)}?accessToken=${encodeURIComponent(accessToken)}`;
    }
    const client = createAuthedClient2(ctx);
    const { data } = await client.requestJson(targetPath);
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
        `\u65E0\u6548\u7684 --type "${recordType}"\uFF0C\u53EF\u9009\uFF1Aall\u3001text\u3001file`,
        { code: "INVALID_HISTORY_TYPE", exitCode: EXIT_CODES.USAGE_ERROR }
      );
    }
    const search = getStringFlag(ctx.args.flags, "search");
    const client = createAuthedClient2(ctx);
    const { data } = await client.trpcQuery(
      "rewrite.history",
      {
        page,
        pageSize,
        recordType,
        ...search ? { search } : {}
      }
    );
    emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
    return;
  }
  if (sub === "boost-quote") {
    const source = await resolveBoostInput(ctx.args.flags);
    const client = createAuthedClient2(ctx);
    const { data } = await client.uploadBlobJson("/api/agent/quote", source.bytes, source.filename);
    const raw = data.data ?? data;
    const billing = raw.billing ?? {};
    const isMemberFree = billing.access === "member";
    const payableFen = isMemberFree ? 0 : Math.max(0, Number(billing.amountFen ?? 0));
    const walletAvailableFen = typeof billing.walletAvailableFen === "number" ? billing.walletAvailableFen : null;
    const shortfallFen = !isMemberFree && walletAvailableFen !== null && payableFen > walletAvailableFen ? payableFen - walletAvailableFen : 0;
    const sufficient = billing.sufficient !== false;
    const rechargeUrl = `${client.baseUrl}/payment/wallet`;
    const packagesUrl = `${client.baseUrl}/payment/packages`;
    const billingGuidance = isMemberFree ? "\u5F53\u524D\u8D26\u53F7\u5728\u4F1A\u5458\u65F6\u957F\u6709\u6548\u671F\u5185\uFF0C\u589E\u52A0\u91CD\u590D\u7387\u514D\u8D39\uFF08\u4E0D\u6263\u94B1\u5305\u4F59\u989D\uFF0C\u8BA1\u5165\u6EDA\u52A8\u5B57\u6570\u989D\u5EA6\uFF09\u3002" : payableFen > 0 ? "\u5F53\u524D\u8D26\u53F7\u4E0D\u5728\u4F1A\u5458\u6709\u6548\u671F\u5185\uFF0C\u672C\u6B21\u6309\u5168\u6587\u5B57\u6570\u4ECE\u94B1\u5305\u9884\u51BB\u7ED3\uFF08\u96F6\u4EA7\u51FA\u5931\u8D25\u81EA\u52A8\u9000\u56DE\uFF09\uFF1B\u5F00\u901A\u4F1A\u5458\u65F6\u957F\u5957\u9910\u540E\u6709\u6548\u671F\u5185\u514D\u8D39\u4E0D\u6263\u94B1\u5305\u3002" : "\u5F53\u524D\u4EFB\u52A1\u514D\u8D39\uFF0C\u65E0\u9700\u6263\u8D39\u3002";
    const billingSummary = {
      mode: isMemberFree ? "member_free" : payableFen > 0 ? "wallet" : "free",
      isMemberFree,
      payableFen,
      payableYuan: (payableFen / 100).toFixed(2),
      walletAvailableFen,
      shortfallFen,
      shortfallYuan: (shortfallFen / 100).toFixed(2),
      sufficient,
      advice: billingGuidance
    };
    const payload = {
      ...raw,
      isMemberFree,
      billingGuidance,
      billingSummary,
      rechargeUrl,
      packagesUrl
    };
    emitResult(ctx.output, payload, [
      `\u6587\u4EF6: ${String(raw.fileName ?? source.filename)}`,
      `\u5168\u6587\u5B57\u6570: ${String(raw.charCount ?? "-")}\uFF08\u53EF\u589E\u91CD\u6BB5\u843D: ${String(raw.rewritableParagraphs ?? "-")} \u6BB5\uFF09`,
      `\u8BA1\u8D39\u65B9\u5F0F: ${String(billing.label ?? billing.access ?? "-")}`,
      `\u9884\u4F30\u8D39\u7528: ${isMemberFree ? "\xA50.00\uFF08\u4F1A\u5458\u65F6\u957F\u5185\u514D\u8D39\uFF09" : formatFenToYuan(payableFen)}`,
      `\u8BA1\u8D39\u8BF4\u660E: ${billingGuidance}`,
      ...walletAvailableFen !== null ? [`\u5F53\u524D\u94B1\u5305\u4F59\u989D: ${formatFenToYuan(walletAvailableFen)}`] : [],
      ...!sufficient ? [
        `\u94B1\u5305\u4F59\u989D\u4E0D\u8DB3\uFF08\u8FD8\u5DEE ${formatFenToYuan(shortfallFen)}\uFF09\uFF0C\u53EF\u4EFB\u9009\u5176\u4E00\uFF1A`,
        `  \u65B9\u6848 A\uFF08\u6309\u6B21\u5145\u94B1\u5305\uFF09\uFF1A${rechargeUrl}`,
        `  \u65B9\u6848 B\uFF08\u5F00\u4F1A\u5458\u65F6\u957F\u514D\u8D39\u7528\uFF09\uFF1A${packagesUrl}`
      ] : []
    ]);
    return;
  }
  if (sub === "boost") {
    const source = await resolveBoostInput(ctx.args.flags);
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki"
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (!REWRITE_LANGUAGES.has(language)) {
      throw new CliError(`\u65E0\u6548\u7684 --lang "${language}"\uFF0C\u53EF\u9009\uFF1Azh\u3001en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const mode = (getStringFlag(ctx.args.flags, "mode") || "blend").toLowerCase();
    if (!BOOST_MODES.has(mode)) {
      throw new CliError(`\u65E0\u6548\u7684 --mode "${mode}"\uFF0C\u53EF\u9009\uFF1Ablend\uFF08\u81EA\u7136\u878D\u5408\uFF09\u3001quote\uFF08\u89C4\u8303\u5F15\u8FF0\uFF09`, {
        code: "INVALID_BOOST_MODE",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const rawTarget = getNumberFlag(ctx.args.flags, "target") ?? getNumberFlag(ctx.args.flags, "target-increase") ?? 8;
    const targetIncreasePercent = Math.min(25, Math.max(2, Math.round(rawTarget)));
    const prompt = getStringFlag(ctx.args.flags, "prompt")?.trim();
    const requestId = getStringFlag(ctx.args.flags, "request-id") || `cliboost_${randomUUID2().replace(/-/g, "").slice(0, 24)}`;
    const noWait = getBooleanFlag(ctx.args.flags, "no-wait");
    const outPath = getStringFlag(ctx.args.flags, "out");
    const reportOutPath = getStringFlag(ctx.args.flags, "report-out");
    const pollIntervalSec = Math.max(
      2,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 4
    );
    const timeoutSec = Math.max(
      30,
      getNumberFlag(ctx.args.flags, "timeout") ?? 900
    );
    const client = createAuthedClient2(ctx);
    logProgress(
      ctx.output,
      `\u6B63\u5728\u4E0A\u4F20\u6587\u6863\u5E76\u542F\u52A8\u53C2\u8003\u6587\u732E\u589E\u91CD\uFF08\u76EE\u6807 +${targetIncreasePercent}%\uFF0C${mode === "quote" ? "\u89C4\u8303\u5F15\u8FF0" : "\u81EA\u7136\u878D\u5408"}\uFF09...`
    );
    const { data: created } = await client.uploadBlobJson(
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
        ...prompt ? { prompt } : {}
      },
      { timeoutMs: 12e4 }
    );
    let session = created.data?.session ?? {};
    let localBilling = created.data?.localBilling ?? null;
    const sessionId = String(session.id ?? "");
    if (!sessionId) {
      throw new CliError("\u670D\u52A1\u7AEF\u672A\u8FD4\u56DE\u589E\u91CD\u4EFB\u52A1\u7F16\u53F7\uFF08sessionId\uFF09", {
        code: "INVALID_RESPONSE",
        exitCode: EXIT_CODES.GENERAL_ERROR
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
        localBilling
      };
      emitResult(ctx.output, payload, [
        `\u589E\u52A0\u91CD\u590D\u7387\u4EFB\u52A1\u5DF2\u63D0\u4EA4\uFF1AsessionId=${sessionId}`,
        `\u8BF7\u6C42\u7F16\u53F7\uFF1A${requestId}`,
        `\u5F53\u524D\u72B6\u6001\uFF1A${formatBoostStatusLabel(String(session.status ?? "diagnosing"))}`,
        `\u67E5\u8BE2\u4E0E\u83B7\u53D6\u6700\u7EC8\u7ED3\u679C\uFF1Acsh rewrite boost-status --session-id ${sessionId}${outPath ? ` --out ${outPath}` : ""}`
      ]);
      return;
    }
    const startedAt = Date.now();
    const deadline = startedAt + timeoutSec * 1e3;
    let lastProgressLine = "";
    let lastProgressLoggedAt = 0;
    while (!TERMINAL_BOOST_STATUSES.has(String(session.status ?? ""))) {
      const overview = session.overview ?? {};
      const revised = Number(overview.revisedCount ?? 0);
      const total = Number(overview.rewritableParagraphs ?? 0);
      const statusText = formatBoostStatusLabel(String(session.status ?? ""));
      const progressLine = total > 0 ? `\u589E\u52A0\u91CD\u590D\u7387\u8FDB\u5EA6\uFF1A${statusText}\uFF08\u5DF2\u589E\u91CD ${revised}/${total} \u6BB5\uFF09` : `\u589E\u52A0\u91CD\u590D\u7387\u8FDB\u5EA6\uFF1A${statusText}`;
      const now = Date.now();
      if (progressLine !== lastProgressLine) {
        logProgress(ctx.output, progressLine);
        lastProgressLine = progressLine;
        lastProgressLoggedAt = now;
      } else if (now - lastProgressLoggedAt >= 15e3) {
        const elapsedSec = Math.max(1, Math.round((now - startedAt) / 1e3));
        logProgress(ctx.output, `${progressLine}\uFF08\u5DF2\u7528\u65F6 ${elapsedSec}s\uFF09`);
        lastProgressLoggedAt = now;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          `\u7B49\u5F85\u589E\u52A0\u91CD\u590D\u7387\u8D85\u65F6\uFF08>${timeoutSec}s\uFF09\uFF0C\u8BF7\u52FF\u91CD\u590D\u63D0\u4EA4\uFF0C\u53EF\u4F7F\u7528 \`csh rewrite boost-status --session-id ${sessionId}\` \u6216\u590D\u7528 \`--request-id ${requestId}\` \u83B7\u53D6\u6700\u7EC8\u7ED3\u679C`,
          {
            code: "POLL_TIMEOUT",
            exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
            details: { sessionId, requestId, status: session.status }
          }
        );
      }
      await sleep2(pollIntervalSec * 1e3);
      const { data: pollRes } = await client.requestJson(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
        timeoutMs: 3e4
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
      reportOutPath
    });
    return;
  }
  if (sub === "boost-status") {
    const sessionId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "session-id", "\u589E\u52A0\u91CD\u590D\u7387\u4EFB\u52A1 ID");
    const outPath = getStringFlag(ctx.args.flags, "out");
    const reportOutPath = getStringFlag(ctx.args.flags, "report-out");
    const client = createAuthedClient2(ctx);
    const { data: res } = await client.requestJson(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
      timeoutMs: 3e4
    });
    const session = res.data?.session ?? {};
    const localBilling = res.data?.localBilling ?? null;
    const status = String(session.status ?? "");
    if (TERMINAL_BOOST_STATUSES.has(status)) {
      await exportAndEmitBoostResult({
        ctx,
        client,
        sessionId,
        session,
        localBilling,
        outPath,
        reportOutPath
      });
      return;
    }
    const overview = session.overview ?? {};
    const payload = {
      sessionId,
      status,
      fileName: session.fileName,
      platform: session.platform,
      language: session.language,
      charCount: session.charCount,
      revisedCount: Number(overview.revisedCount ?? 0),
      overview,
      localBilling
    };
    emitResult(ctx.output, payload, [
      `\u589E\u52A0\u91CD\u590D\u7387\u4EFB\u52A1\u72B6\u6001\uFF1A${formatBoostStatusLabel(status)}\uFF08sessionId: ${sessionId}\uFF09`,
      `\u5DF2\u589E\u91CD\u6BB5\u843D\uFF1A${String(overview.revisedCount ?? 0)} / ${String(overview.rewritableParagraphs ?? 0)}`
    ]);
    return;
  }
  if (sub === "download") {
    const recordId = getStringFlag(ctx.args.flags, "record-id")?.trim();
    const rawUrl = getStringFlag(ctx.args.flags, "url")?.trim();
    const outPath = requireStringFlag(ctx.args.flags, "out", "\u4FDD\u5B58\u8DEF\u5F84");
    if (!recordId && !rawUrl) {
      throw new CliError("\u8BF7\u63D0\u4F9B --record-id <\u5386\u53F2\u8BB0\u5F55\u6570\u5B57ID> \u6216 --url <\u4E0B\u8F7D\u5730\u5740>", {
        code: "DOWNLOAD_SOURCE_REQUIRED",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    if (recordId && !/^[1-9]\d*$/.test(recordId)) {
      throw new CliError(
        `--record-id \u5FC5\u987B\u662F\u6B63\u6574\u6570\u5386\u53F2\u8BB0\u5F55 ID\uFF08\u6536\u5230 "${recordId}"\uFF09\uFF1B\u8BF7\u4ECE \`csh rewrite file\` \u8FD4\u56DE\u7684 rewriteRecordId \u6216 \`csh rewrite history --type file\` \u83B7\u53D6\u6570\u5B57 ID\uFF0C\u52FF\u4F20\u4E0A\u6E38 UUID fileId\uFF1B\u4E5F\u53EF\u6539\u7528 \`--url <downloadUrl>\``,
        {
          code: "INVALID_RECORD_ID",
          exitCode: EXIT_CODES.USAGE_ERROR
        }
      );
    }
    const client = createAuthedClient2(ctx);
    const targetUrl = rawUrl || `/api/rewrite/records/${encodeURIComponent(recordId)}/download`;
    const downloaded = await client.downloadFile(targetUrl, {
      fallbackFilename: recordId ? `rewrite_${recordId}.docx` : "rewrite.docx"
    });
    const dest = resolveDownloadDestination(outPath, downloaded.filename);
    const savedPath = writeOutputFile(dest, downloaded.buffer);
    emitResult(
      ctx.output,
      {
        savedPath,
        filename: downloaded.filename,
        bytes: downloaded.buffer.length
      },
      [`\u5DF2\u4E0B\u8F7D\u81F3\uFF1A${savedPath}\uFF08${downloaded.buffer.length} \u5B57\u8282\uFF09`]
    );
    return;
  }
  throw new CliError(`\u672A\u77E5\u7684 rewrite \u5B50\u547D\u4EE4\uFF1A${sub}

${rewriteHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR
  });
}

// packages/cli/src/commands/detect.ts
var TERMINAL_DETECT_STATUSES = /* @__PURE__ */ new Set([
  "done",
  "completed",
  "error",
  "failed",
  "cancelled",
  "timed_out",
  "expired",
  "unknown"
]);
function sleep3(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function createAuthedClient3(ctx) {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride
  });
  if (!conn.token) {
    throw new CliError(
      "\u5F53\u524D\u672A\u767B\u5F55\uFF0C\u8BF7\u5148\u8FD0\u884C `csh auth qr-login`\uFF08\u5FAE\u4FE1\u626B\u7801\uFF09\u3001`csh auth login` \u6216 `csh auth set-token`",
      {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR
      }
    );
  }
  return new CshClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: ctx.fetchImpl
  });
}
function detectHelpText(sub) {
  switch (sub) {
    case "file-quote":
      return [
        "\u7528\u6CD5: csh detect file-quote --file <path> [--json]",
        "",
        "\u4E0A\u4F20\u5E76\u9884\u89E3\u6790 .docx / .txt \u6587\u6863\u5B57\u6570\u4E0E AIGC \u68C0\u6D4B\u8D39\u7528/\u989D\u5EA6\u3002"
      ].join("\n");
    case "file":
      return [
        "\u7528\u6CD5: csh detect file --file <path> [--platform cnki] [--lang zh] [--wait] [--out ./report.zip] [--json]",
        "",
        "\u63D0\u4EA4 .docx / .txt \u6587\u6863 AIGC \u68C0\u6D4B\u4EFB\u52A1\uFF08\u6700\u5927 30MB\uFF09\uFF0C\u652F\u6301 --wait \u81EA\u52A8\u8F6E\u8BE2\u5E76\u4E0B\u8F7D\u62A5\u544A\u538B\u7F29\u5305\u3002"
      ].join("\n");
    case "text-quote":
      return [
        "\u7528\u6CD5: csh detect text-quote (--text <\u6587\u672C> | --file <path> | --stdin) [--json]",
        "",
        "\u9884\u4F30 2000 \u5B57\u4EE5\u5185\u6587\u672C AIGC \u68C0\u6D4B\u8D39\u7528\u4E0E\u989D\u5EA6\u3002"
      ].join("\n");
    case "text":
      return [
        "\u7528\u6CD5: csh detect text (--text <\u6587\u672C> | --file <path> | --stdin) [--platform cnki] [--lang zh] [--json]",
        "",
        "\u5BF9 2000 \u5B57\u4EE5\u5185\u6587\u672C\u6267\u884C\u5B9E\u65F6 AIGC \u68C0\u6D4B\u3002"
      ].join("\n");
    default:
      return [
        "\u7528\u6CD5: csh detect <subcommand> [options]   (\u67E5AI / AIGC \u68C0\u6D4B)",
        "",
        "\u5B50\u547D\u4EE4:",
        "  text-quote   \u6587\u672C AIGC \u68C0\u6D4B\u8BE2\u4EF7\uFF08\u6700\u591A 2000 \u5B57\uFF09",
        "  text         \u6587\u672C AIGC \u68C0\u6D4B\uFF08\u652F\u6301 --text / --file / --stdin\uFF09",
        "  file-quote   \u6587\u6863 AIGC \u68C0\u6D4B\u8BE2\u4EF7\uFF08.docx / .txt\uFF09",
        "  file         \u63D0\u4EA4\u6587\u6863 AIGC \u68C0\u6D4B\u4EFB\u52A1\uFF08\u652F\u6301 --wait \u8F6E\u8BE2\u5E76 --out \u81EA\u52A8\u4E0B\u8F7D\u62A5\u544A\uFF09",
        "  file-status  \u67E5\u8BE2\u6587\u6863 AIGC \u68C0\u6D4B\u4EFB\u52A1\u72B6\u6001\uFF08--task-id\uFF09",
        "  request      \u6309 requestId \u6062\u590D/\u67E5\u8BE2\u6587\u672C\u68C0\u6D4B\u7ED3\u679C",
        "  history      \u67E5\u770B AIGC \u68C0\u6D4B\u5386\u53F2\uFF08--mode text|file\uFF09",
        "  download     \u4E0B\u8F7D\u68C0\u6D4B\u62A5\u544A\uFF08--url <report.url> --out <\u8DEF\u5F84>\uFF09",
        "",
        "\u793A\u4F8B:",
        "  csh detect text-quote --text '\u5F85\u68C0\u6D4B\u6BB5\u843D...' --json",
        "  csh detect text --platform cnki --lang zh --text '\u5F85\u68C0\u6D4B\u6BB5\u843D...' --json",
        "  csh detect file-quote --file ./paper.docx --json",
        "  csh detect file --file ./paper.docx --platform cnki --wait --out ./report.zip"
      ].join("\n");
  }
}
function formatDetectRiskLevel(raw) {
  const value = String(raw ?? "").trim().toLowerCase();
  switch (value) {
    case "high":
      return "\u9AD8\u98CE\u9669 (high)";
    case "medium":
      return "\u4E2D\u98CE\u9669 (medium)";
    case "low":
      return "\u4F4E\u98CE\u9669 (low)";
    case "none":
      return "\u65E0\u98CE\u9669 (none)";
    default:
      return value || "-";
  }
}
function formatRatioPercent(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return String(raw ?? "-");
  return `${num}%`;
}
function formatDetectFileStatusLabel(status, progress) {
  if (status === "done" || status === "completed") return "\u68C0\u6D4B\u5B8C\u6210 (100%)";
  const curr = Number(progress?.current);
  const total = Number(progress?.total);
  const pct = Number.isFinite(curr) && Number.isFinite(total) && total > 0 ? Math.min(100, Math.round(curr / total * 100)) : null;
  if (status === "processing" || status === "pending") {
    if (pct !== null && total >= 4 && curr >= 3) {
      return `\u6253\u5305\u4FDD\u5B58\u62A5\u544A\u4E2D (${pct}%)`;
    }
    return pct !== null ? `\u4E91\u7AEF\u68C0\u6D4B\u5206\u6790\u4E2D (${pct}%)` : "\u4E91\u7AEF\u68C0\u6D4B\u5206\u6790\u4E2D";
  }
  return pct !== null ? `${status} (${pct}%)` : status;
}
function buildDetectBillingSummary(rawQuote, baseUrl) {
  const isMemberFree = rawQuote.hasActiveSubscription === true || rawQuote.walletAccess === "member" || rawQuote.chargeKind === "membership";
  const servicePriceFen = Number(rawQuote.servicePriceFen ?? 0);
  const payableFen = isMemberFree ? 0 : Math.max(0, servicePriceFen);
  const walletAvailableFen = typeof rawQuote.walletAvailableFen === "number" ? rawQuote.walletAvailableFen : null;
  const shortfallFen = !isMemberFree && walletAvailableFen !== null && payableFen > walletAvailableFen ? payableFen - walletAvailableFen : 0;
  const rechargeUrl = `${baseUrl}/payment/wallet`;
  const packagesUrl = `${baseUrl}/payment/packages`;
  const billingGuidance = isMemberFree ? "\u5F53\u524D\u8D26\u53F7\u5728\u4F1A\u5458\u65F6\u957F\u6709\u6548\u671F\u5185\uFF0CAIGC \u68C0\u6D4B\u514D\u8D39\uFF08\u4E0D\u6263\u94B1\u5305\u4F59\u989D\uFF09\u3002" : payableFen > 0 ? "\u5F53\u524D\u8D26\u53F7\u4E0D\u5728\u4F1A\u5458\u6709\u6548\u671F\u5185\uFF0C\u672C\u6B21\u6309\u540E\u53F0\u4EF7\u683C\u4ECE\u94B1\u5305\u6263\u8D39\uFF1B\u5F00\u901A\u4F1A\u5458\u65F6\u957F\u5957\u9910\u540E\u6709\u6548\u671F\u5185\u68C0\u6D4B\u514D\u8D39\u4E0D\u6263\u94B1\u5305\u3002" : "\u5F53\u524D\u68C0\u6D4B\u514D\u8D39\uFF0C\u65E0\u9700\u6263\u8D39\u3002";
  return {
    isMemberFree,
    billingGuidance,
    rechargeUrl,
    packagesUrl,
    billingSummary: {
      mode: isMemberFree ? "member_free" : payableFen > 0 ? "wallet" : "free",
      isMemberFree,
      payableFen,
      payableYuan: (payableFen / 100).toFixed(2),
      walletAvailableFen,
      shortfallFen,
      shortfallYuan: (shortfallFen / 100).toFixed(2),
      sufficient: rawQuote.sufficient !== false,
      advice: billingGuidance
    }
  };
}
async function runDetectCommand(ctx) {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${detectHelpText(ctx.args.positionals[2])}
`);
    return;
  }
  if (sub === "text-quote") {
    const text = await readTextInput(ctx.args.flags);
    const client = createAuthedClient3(ctx);
    const { data } = await client.requestJson("/api/rewrite/detect/aigc/text/quote", {
      method: "POST",
      body: { text }
    });
    const rawQuote = data.data ?? data;
    const summary = buildDetectBillingSummary(rawQuote, client.baseUrl);
    const quote = {
      ...rawQuote,
      ...summary
    };
    emitResult(ctx.output, quote, [
      `\u68C0\u6D4B\u5B57\u6570: ${String(quote.charCount ?? "-")}`,
      `\u8BA1\u8D39\u65B9\u5F0F: ${String(quote.billingLabel ?? quote.chargeKind ?? "-")}`,
      `\u9884\u4F30\u8D39\u7528: ${summary.isMemberFree ? "\xA50.00\uFF08\u4F1A\u5458\u65F6\u957F\u5185\u514D\u8D39\uFF09" : formatFenToYuan(quote.servicePriceFen)}`,
      `\u8BA1\u8D39\u8BF4\u660E: ${summary.billingGuidance}`,
      ...quote.sufficient === false ? [
        `\u4F59\u989D\u6216\u989D\u5EA6\u4E0D\u8DB3\uFF0C\u53EF\u4EFB\u9009\u5176\u4E00\uFF1A`,
        `  \u65B9\u6848 A\uFF08\u6309\u6B21\u5145\u94B1\u5305\uFF09\uFF1A${summary.rechargeUrl}`,
        `  \u65B9\u6848 B\uFF08\u5F00\u4F1A\u5458\u65F6\u957F\u514D\u8D39\u7528\uFF09\uFF1A${summary.packagesUrl}`
      ] : []
    ]);
    return;
  }
  if (sub === "text") {
    const text = await readTextInput(ctx.args.flags);
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki"
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (language !== "zh" && language !== "en") {
      throw new CliError(`\u65E0\u6548\u7684 --lang "${language}"\uFF0C\u53EF\u9009\uFF1Azh\u3001en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const requestId = getStringFlag(ctx.args.flags, "request-id") || `cli_${randomUUID3()}`;
    const client = createAuthedClient3(ctx);
    const { data } = await client.requestJson("/api/rewrite/detect/aigc/text", {
      method: "POST",
      body: { text, platform, language, requestId },
      timeoutMs: 12e4
    });
    const payload = {
      requestId,
      ...data.data ?? data
    };
    const confidenceNum = Number(payload.confidence);
    const hasConfidence = Number.isFinite(confidenceNum);
    const descriptions = Array.isArray(payload.descriptions) ? payload.descriptions.filter(
      (item) => typeof item === "string" && Boolean(item.trim())
    ) : [];
    emitResult(ctx.output, payload, [
      `\u68C0\u6D4B\u5B8C\u6210\uFF08requestId: ${requestId}\uFF09`,
      ...hasConfidence ? [`\u7EFC\u5408 AIGC \u53C2\u8003\u7387: ${confidenceNum.toFixed(2)}%`] : [],
      ...payload.charCount !== void 0 ? [`\u68C0\u6D4B\u5B57\u6570: ${String(payload.charCount)}`] : [],
      ...payload.aiFeatureRatio !== void 0 ? [`AI \u7279\u5F81\u5360\u6BD4: ${formatRatioPercent(payload.aiFeatureRatio)}`] : [],
      ...payload.suspectRatio !== void 0 ? [`\u7591\u4F3C AI \u5360\u6BD4: ${formatRatioPercent(payload.suspectRatio)}`] : [],
      ...payload.humanRatio !== void 0 ? [`\u4EBA\u5DE5\u5360\u6BD4: ${formatRatioPercent(payload.humanRatio)}`] : [],
      `\u98CE\u9669\u7B49\u7EA7: ${formatDetectRiskLevel(payload.riskLevel ?? payload.label)}`,
      ...descriptions.length > 0 ? [`\u68C0\u6D4B\u6458\u8981: ${descriptions.join("\uFF1B")}`] : []
    ]);
    return;
  }
  if (sub === "request") {
    const requestId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "request-id", "\u8BF7\u6C42\u7F16\u53F7");
    const client = createAuthedClient3(ctx);
    const { data } = await client.requestJson(
      `/api/rewrite/detect/requests/${encodeURIComponent(requestId)}`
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
        "\u5F85\u68C0\u6D4B\u7684 .docx \u6216 .txt \u6587\u4EF6\u8DEF\u5F84"
      )
    );
    const client = createAuthedClient3(ctx);
    const { data } = await client.uploadFileJson("/api/rewrite/detect/aigc/file/quote", filePath);
    const rawQuote = data.data ?? data;
    const summary = buildDetectBillingSummary(rawQuote, client.baseUrl);
    const quote = {
      ...rawQuote,
      ...summary
    };
    emitResult(ctx.output, quote, [
      `\u6587\u4EF6: ${String(quote.sourceName ?? path5.basename(filePath))}`,
      `\u63D0\u53D6\u5B57\u6570: ${String(quote.extractedChars ?? "-")}`,
      `\u8BA1\u8D39\u65B9\u5F0F: ${String(quote.billingLabel ?? quote.chargeKind ?? "-")}`,
      `\u9884\u4F30\u8D39\u7528: ${summary.isMemberFree ? "\xA50.00\uFF08\u4F1A\u5458\u65F6\u957F\u5185\u514D\u8D39\uFF09" : formatFenToYuan(quote.servicePriceFen)}`,
      `\u8BA1\u8D39\u8BF4\u660E: ${summary.billingGuidance}`,
      ...quote.sufficient === false ? [
        `\u4F59\u989D\u6216\u989D\u5EA6\u4E0D\u8DB3\uFF0C\u53EF\u4EFB\u9009\u5176\u4E00\uFF1A`,
        `  \u65B9\u6848 A\uFF08\u6309\u6B21\u5145\u94B1\u5305\uFF09\uFF1A${summary.rechargeUrl}`,
        `  \u65B9\u6848 B\uFF08\u5F00\u4F1A\u5458\u65F6\u957F\u514D\u8D39\u7528\uFF09\uFF1A${summary.packagesUrl}`
      ] : []
    ]);
    return;
  }
  if (sub === "file") {
    const filePath = validateUploadDocument(
      requireStringFlag(
        ctx.args.flags,
        "file",
        "\u5F85\u68C0\u6D4B\u7684 .docx \u6216 .txt \u6587\u4EF6\u8DEF\u5F84"
      )
    );
    const platform = normalizePlatformOrThrow(
      getStringFlag(ctx.args.flags, "platform") || "cnki"
    );
    const language = getStringFlag(ctx.args.flags, "lang", "language") || "zh";
    if (language !== "zh" && language !== "en") {
      throw new CliError(`\u65E0\u6548\u7684 --lang "${language}"\uFF0C\u53EF\u9009\uFF1Azh\u3001en`, {
        code: "INVALID_LANGUAGE",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const requestId = getStringFlag(ctx.args.flags, "request-id") || `cli_${randomUUID3()}`;
    const shouldWait = getBooleanFlag(ctx.args.flags, "wait");
    const outPath = getStringFlag(ctx.args.flags, "out");
    const pollIntervalSec = Math.max(
      2,
      getNumberFlag(ctx.args.flags, "poll-interval") ?? 5
    );
    const timeoutSec = Math.max(
      30,
      getNumberFlag(ctx.args.flags, "timeout") ?? 900
    );
    const client = createAuthedClient3(ctx);
    const { data: created } = await client.uploadFileJson("/api/rewrite/detect/aigc/file", filePath, {
      platform,
      language,
      requestId
    });
    const taskInfo = created.data ?? created;
    const taskId = taskInfo.taskId;
    if (!shouldWait || !taskId) {
      const payload2 = { requestId, ...taskInfo };
      emitResult(ctx.output, payload2, [
        `\u6587\u6863 AIGC \u68C0\u6D4B\u4EFB\u52A1\u5DF2\u63D0\u4EA4\uFF1AtaskId=${String(taskId ?? "-")}`,
        `\u8BF7\u6C42\u7F16\u53F7\uFF1A${requestId}`,
        `\u5F53\u524D\u72B6\u6001\uFF1A${String(taskInfo.status ?? "processing")}`
      ]);
      return;
    }
    const deadline = Date.now() + timeoutSec * 1e3;
    let latest = taskInfo;
    while (true) {
      const { data: pollRes } = await client.requestJson(`/api/rewrite/detect/aigc/file/jobs/${encodeURIComponent(String(taskId))}`);
      latest = pollRes.data ?? pollRes;
      const status = String(latest.status ?? "");
      const progress = latest.progress;
      logProgress(
        ctx.output,
        `\u6587\u6863\u68C0\u6D4B\u8FDB\u5EA6\uFF1A${formatDetectFileStatusLabel(status, progress)}`
      );
      if (TERMINAL_DETECT_STATUSES.has(status)) {
        break;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          `\u7B49\u5F85\u6587\u6863\u68C0\u6D4B\u8D85\u65F6\uFF08>${timeoutSec}s\uFF09\uFF0C\u53EF\u4F7F\u7528 \`csh detect file-status --task-id ${taskId}\` \u7EE7\u7EED\u67E5\u8BE2`,
          {
            code: "POLL_TIMEOUT",
            exitCode: EXIT_CODES.NETWORK_OR_TIMEOUT,
            details: { requestId, taskId, latest }
          }
        );
      }
      await sleep3(pollIntervalSec * 1e3);
    }
    const finalStatus = String(latest.status ?? "");
    if (finalStatus !== "done" && finalStatus !== "completed") {
      const errMsg = latest.error?.message || `\u6587\u6863\u68C0\u6D4B\u672A\u6210\u529F\uFF0C\u7EC8\u6001\uFF1A${finalStatus}`;
      const isBilling = isBillingOrQuotaMessage("FILE_DETECT_FAILED", errMsg);
      throw new CliError(errMsg, {
        code: "FILE_DETECT_FAILED",
        exitCode: isBilling ? EXIT_CODES.BILLING_OR_QUOTA_ERROR : EXIT_CODES.GENERAL_ERROR,
        details: {
          requestId,
          taskId,
          latest,
          ...isBilling ? buildRechargeLinks(client.baseUrl) : {}
        }
      });
    }
    const reportObj = latest.report;
    let savedPath;
    if (outPath && reportObj?.url) {
      const downloaded = await client.downloadFile(reportObj.url, {
        fallbackFilename: reportObj.filename || "AIGC\u68C0\u6D4B\u62A5\u544A.zip"
      });
      const dest = resolveDownloadDestination(outPath, downloaded.filename);
      savedPath = writeOutputFile(dest, downloaded.buffer);
    }
    const reportPageUrl = latest.workspaceId ? `${client.baseUrl}/reports/view?reportId=${encodeURIComponent(String(latest.workspaceId))}` : void 0;
    const absoluteDownloadUrl = reportObj?.url ? client.resolveUrl(reportObj.url) : void 0;
    const payload = {
      requestId,
      ...latest,
      ...reportPageUrl ? { reportPageUrl } : {},
      ...absoluteDownloadUrl ? { downloadUrl: absoluteDownloadUrl } : {},
      ...savedPath ? { savedPath } : {}
    };
    emitResult(ctx.output, payload, [
      `\u6587\u6863 AIGC \u68C0\u6D4B\u5B8C\u6210\uFF1AtaskId=${String(taskId)}`,
      ...reportPageUrl ? [`\u5728\u7EBF\u4EA4\u4E92\u62A5\u544A\u4E0E\u964DAI\uFF1A${reportPageUrl}`] : [],
      ...absoluteDownloadUrl ? [`ZIP \u62A5\u544A\u4E0B\u8F7D\u5730\u5740\uFF1A${absoluteDownloadUrl}`] : [],
      ...savedPath ? [`\u62A5\u544A\u5DF2\u4FDD\u5B58\u5230\uFF1A${savedPath}`] : []
    ]);
    return;
  }
  if (sub === "file-status") {
    const taskId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "task-id", "\u6587\u4EF6\u68C0\u6D4B\u4EFB\u52A1 ID");
    const client = createAuthedClient3(ctx);
    const { data } = await client.requestJson(
      `/api/rewrite/detect/aigc/file/jobs/${encodeURIComponent(taskId)}`
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }
  if (sub === "history") {
    const mode = getStringFlag(ctx.args.flags, "mode") || "text";
    if (mode !== "text" && mode !== "file") {
      throw new CliError(`\u65E0\u6548\u7684 --mode "${mode}"\uFF0C\u53EF\u9009\uFF1Atext\u3001file`, {
        code: "INVALID_MODE",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
    }
    const limit = getNumberFlag(ctx.args.flags, "limit") ?? 10;
    const client = createAuthedClient3(ctx);
    const { data } = await client.requestJson(
      `/api/rewrite/detect/history?mode=${encodeURIComponent(mode)}&limit=${encodeURIComponent(String(limit))}`
    );
    const payload = data.data ?? data;
    emitResult(ctx.output, payload, [JSON.stringify(payload, null, 2)]);
    return;
  }
  if (sub === "download") {
    const reportUrl = requireStringFlag(
      ctx.args.flags,
      "url",
      "\u68C0\u6D4B\u62A5\u544A\u4E0B\u8F7D\u5730\u5740\uFF08report.url\uFF09"
    );
    const outPath = requireStringFlag(ctx.args.flags, "out", "\u672C\u5730\u4FDD\u5B58\u8DEF\u5F84");
    const client = createAuthedClient3(ctx);
    const downloaded = await client.downloadFile(reportUrl, {
      fallbackFilename: "AIGC\u68C0\u6D4B\u62A5\u544A.zip"
    });
    const dest = resolveDownloadDestination(outPath, downloaded.filename);
    const savedPath = writeOutputFile(dest, downloaded.buffer);
    emitResult(
      ctx.output,
      {
        savedPath,
        filename: downloaded.filename,
        bytes: downloaded.buffer.length
      },
      [`\u68C0\u6D4B\u62A5\u544A\u5DF2\u4E0B\u8F7D\u81F3\uFF1A${savedPath}\uFF08${downloaded.buffer.length} \u5B57\u8282\uFF09`]
    );
    return;
  }
  throw new CliError(`\u672A\u77E5\u7684 detect \u5B50\u547D\u4EE4\uFF1A${sub}

${detectHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR
  });
}

// packages/cli/src/commands/doctor.ts
import fs7 from "node:fs";
import os3 from "node:os";
import path8 from "node:path";

// packages/cli/src/updateCheck.ts
import fs5 from "node:fs";
import path6 from "node:path";
var CLI_PACKAGE_NAME = "chuangsanhao-cli";
var UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1e3;
var DEFAULT_UPDATE_REGISTRIES = [
  "https://registry.npmmirror.com",
  "https://registry.npmjs.org"
];
function compareSemver(a, b) {
  const parse = (raw) => {
    const clean = raw.trim().replace(/^v/i, "").split("-")[0] ?? "";
    const parts = clean.split(".").map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  };
  const [aMaj, aMin, aPat] = parse(a);
  const [bMaj, bMin, bPat] = parse(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}
function resolveUpdateCachePath() {
  return path6.join(path6.dirname(resolveConfigPath()), "update-check.json");
}
function readCachedUpdate(cachePath) {
  try {
    if (!fs5.existsSync(cachePath)) return null;
    const raw = fs5.readFileSync(cachePath, "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed.latestVersion === "string" && typeof parsed.checkedAt === "string") {
      return {
        latestVersion: parsed.latestVersion,
        registry: typeof parsed.registry === "string" ? parsed.registry : DEFAULT_UPDATE_REGISTRIES[0],
        checkedAt: parsed.checkedAt
      };
    }
    return null;
  } catch {
    return null;
  }
}
function writeCachedUpdate(cachePath, data) {
  try {
    fs5.mkdirSync(path6.dirname(cachePath), { recursive: true, mode: 448 });
    fs5.writeFileSync(cachePath, `${JSON.stringify(data, null, 2)}
`, {
      encoding: "utf8",
      mode: 384
    });
  } catch {
  }
}
async function fetchLatestFromRegistry(registry, fetchImpl, timeoutMs) {
  const cleanRegistry = registry.replace(/\/+$/, "");
  const url = `${cleanRegistry}/${CLI_PACKAGE_NAME}/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (typeof body?.version === "string" && body.version.trim()) {
      return body.version.trim();
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
async function checkCliUpdate(options) {
  const cachePath = options.cachePath ?? resolveUpdateCachePath();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 2500;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  if (!options.force && !options.registry) {
    const cached = readCachedUpdate(cachePath);
    if (cached) {
      const ageMs = Date.now() - new Date(cached.checkedAt).getTime();
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < UPDATE_CHECK_INTERVAL_MS) {
        return {
          currentVersion: options.currentVersion,
          latestVersion: cached.latestVersion,
          updateAvailable: compareSemver(cached.latestVersion, options.currentVersion) > 0,
          registry: cached.registry,
          checkedAt: cached.checkedAt,
          fromCache: true,
          upgradeCommand: "csh upgrade"
        };
      }
    }
  }
  const registries = options.registry ? [options.registry] : [...DEFAULT_UPDATE_REGISTRIES];
  for (const registry of registries) {
    const latest = await fetchLatestFromRegistry(registry, fetchImpl, timeoutMs);
    if (latest) {
      writeCachedUpdate(cachePath, {
        latestVersion: latest,
        registry,
        checkedAt: nowIso
      });
      return {
        currentVersion: options.currentVersion,
        latestVersion: latest,
        updateAvailable: compareSemver(latest, options.currentVersion) > 0,
        registry,
        checkedAt: nowIso,
        fromCache: false,
        upgradeCommand: "csh upgrade"
      };
    }
  }
  return {
    currentVersion: options.currentVersion,
    latestVersion: null,
    updateAvailable: false,
    registry: null,
    checkedAt: nowIso,
    fromCache: false,
    upgradeCommand: "csh upgrade"
  };
}
async function maybeNotifyCliUpdate(options) {
  if (options.quiet) return;
  if (options.hasCustomFetch) return;
  if (process.env.VITEST || process.env.CSH_NO_UPDATE_NOTIFIER === "1") return;
  if (!options.commandGroup || options.commandGroup === "upgrade" || options.commandGroup === "update" || options.commandGroup === "help") {
    return;
  }
  try {
    const result = await checkCliUpdate({
      currentVersion: options.currentVersion,
      force: false,
      timeoutMs: 1500
    });
    if (result.updateAvailable && result.latestVersion) {
      process.stderr.write(
        `
[csh] \u53D1\u73B0\u65B0\u7248\u672C v${result.latestVersion}\uFF08\u5F53\u524D v${result.currentVersion}\uFF09\uFF0C\u8FD0\u884C \`csh upgrade\` \u5373\u53EF\u4E00\u952E\u66F4\u65B0 CLI \u4E0E Skill
`
      );
    }
  } catch {
  }
}

// packages/cli/src/commands/skill.ts
import fs6 from "node:fs";
import os2 from "node:os";
import path7 from "node:path";
import { fileURLToPath } from "node:url";
var BUNDLED_SKILL_NAME = "csh-assistant";
var TARGET_DIRS = {
  agents: () => path7.join(os2.homedir(), ".agents", "skills"),
  claude: () => path7.join(os2.homedir(), ".claude", "skills"),
  cursor: () => path7.join(os2.homedir(), ".cursor", "skills"),
  codex: () => path7.join(os2.homedir(), ".codex", "skills")
};
function resolveAutoDetectedSkillRoots() {
  const roots = /* @__PURE__ */ new Set([TARGET_DIRS.agents()]);
  for (const key of ["claude", "cursor", "codex"]) {
    const skillRoot = TARGET_DIRS[key]();
    const agentHome = path7.dirname(skillRoot);
    if (fs6.existsSync(agentHome)) {
      roots.add(skillRoot);
    }
  }
  return Array.from(roots);
}
function resolveBundledSkillDir() {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path7.dirname(currentFile);
  const candidates = [
    path7.resolve(currentDir, "..", "skills", BUNDLED_SKILL_NAME),
    path7.resolve(currentDir, "..", "..", "skills", BUNDLED_SKILL_NAME),
    path7.resolve(process.cwd(), "packages", "cli", "skills", BUNDLED_SKILL_NAME)
  ];
  for (const candidate of candidates) {
    if (fs6.existsSync(path7.join(candidate, "SKILL.md"))) {
      return candidate;
    }
  }
  throw new CliError(
    `\u672A\u627E\u5230\u5185\u7F6E Skill \u76EE\u5F55\uFF08\u9884\u671F\u5305\u542B ${BUNDLED_SKILL_NAME}/SKILL.md\uFF09`,
    {
      code: "BUNDLED_SKILL_NOT_FOUND",
      exitCode: EXIT_CODES.GENERAL_ERROR
    }
  );
}
function resolveTargetSkillRoots(target) {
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
  return [path7.resolve(target)];
}
function copyDirectoryRecursive(src, dest) {
  fs6.mkdirSync(dest, { recursive: true });
  for (const entry of fs6.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path7.join(src, entry.name);
    const destPath = path7.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs6.copyFileSync(srcPath, destPath);
    }
  }
}
function skillHelpText() {
  return [
    "\u7528\u6CD5: csh skill <subcommand> [options]   (\u7BA1\u7406\u5185\u7F6E AI Agent Skill)",
    "",
    "\u5B50\u547D\u4EE4:",
    "  init     \u5C06\u5185\u7F6E\u7684 csh-assistant Skill \u5B89\u88C5\u5230\u672C\u673A AI Agent \u6280\u80FD\u76EE\u5F55",
    "  status   \u68C0\u67E5\u5404\u5E38\u7528 Agent \u76EE\u5F55\u4E0B\u7684 Skill \u5B89\u88C5\u72B6\u6001",
    "  path     \u6253\u5370\u5185\u7F6E SKILL.md \u8DEF\u5F84",
    "  remove   \u5378\u8F7D\u6307\u5B9A\u76EE\u6807\u76EE\u5F55\u4E2D\u7684 csh-assistant Skill",
    "",
    "\u53C2\u6570:",
    "  --target <auto|agents|claude|cursor|codex|all|\u81EA\u5B9A\u4E49\u76EE\u5F55>  \u9ED8\u8BA4 auto\uFF08\u81EA\u52A8\u540C\u6B65\u5230\u5DF2\u5B89\u88C5\u7684 Agent \u76EE\u5F55\uFF09",
    "",
    "\u793A\u4F8B:",
    "  csh skill init",
    "  csh skill init --target all",
    "  csh skill status"
  ].join("\n");
}
async function runSkillCommand(ctx) {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${skillHelpText()}
`);
    return;
  }
  if (sub === "path") {
    const sourceDir = resolveBundledSkillDir();
    const skillMdPath = path7.join(sourceDir, "SKILL.md");
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, dir: sourceDir, skillMdPath },
      [skillMdPath]
    );
    return;
  }
  if (sub === "init") {
    const sourceDir = resolveBundledSkillDir();
    const target = getStringFlag(ctx.args.flags, "target") || "auto";
    const roots = resolveTargetSkillRoots(target);
    const installed = [];
    for (const root of roots) {
      const dest = path7.join(root, BUNDLED_SKILL_NAME);
      fs6.rmSync(dest, { recursive: true, force: true });
      copyDirectoryRecursive(sourceDir, dest);
      installed.push(dest);
    }
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, sourceDir, installed },
      [
        `\u5DF2\u5B89\u88C5 Skill "${BUNDLED_SKILL_NAME}" \u5230\u4EE5\u4E0B\u76EE\u5F55\uFF1A`,
        ...installed.map((dir) => `  - ${dir}`),
        "\u91CD\u542F\u6216\u5237\u65B0\u4F60\u7684 AI Agent \u5373\u53EF\u81EA\u52A8\u8BC6\u522B\u5E76\u4F7F\u7528 `csh` \u547D\u4EE4\u3002"
      ]
    );
    return;
  }
  if (sub === "status") {
    const checks = Object.entries(TARGET_DIRS).map(([name, getRoot]) => {
      const dir = path7.join(getRoot(), BUNDLED_SKILL_NAME);
      const installed = fs6.existsSync(path7.join(dir, "SKILL.md"));
      return { target: name, dir, installed };
    });
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, targets: checks },
      checks.map(
        (item) => `${item.target.padEnd(8)} ${item.installed ? "[\u5DF2\u5B89\u88C5]" : "[\u672A\u5B89\u88C5]"} ${item.dir}`
      )
    );
    return;
  }
  if (sub === "remove") {
    const target = getStringFlag(ctx.args.flags, "target") || "agents";
    const roots = resolveTargetSkillRoots(target);
    const removed = [];
    for (const root of roots) {
      const dest = path7.join(root, BUNDLED_SKILL_NAME);
      if (fs6.existsSync(dest)) {
        fs6.rmSync(dest, { recursive: true, force: true });
        removed.push(dest);
      }
    }
    emitResult(
      ctx.output,
      { skillName: BUNDLED_SKILL_NAME, removed },
      removed.length > 0 ? [`\u5DF2\u5378\u8F7D\uFF1A`, ...removed.map((dir) => `  - ${dir}`)] : ["\u76EE\u6807\u76EE\u5F55\u672A\u53D1\u73B0\u5DF2\u5B89\u88C5\u7684 Skill"]
    );
    return;
  }
  throw new CliError(`\u672A\u77E5\u7684 skill \u5B50\u547D\u4EE4\uFF1A${sub}

${skillHelpText()}`, {
    code: "UNKNOWN_SUBCOMMAND",
    exitCode: EXIT_CODES.USAGE_ERROR
  });
}

// packages/cli/src/commands/doctor.ts
function doctorHelpText() {
  return [
    "\u7528\u6CD5: csh doctor [options]",
    "",
    "\u4E00\u952E\u8BCA\u65AD CLI \u7248\u672C\u3001\u5B98\u7F51\u8FDE\u901A\u6027\u3001\u767B\u5F55\u6001\u3001\u4F1A\u5458\u65F6\u957F\u3001\u94B1\u5305\u4F59\u989D\u4E0E\u672C\u673A Skill \u5B89\u88C5\u72B6\u6001\u3002"
  ].join("\n");
}
async function runDoctorCommand(ctx, cliVersion) {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride
  });
  const configPath = resolveConfigPath();
  const configExists = fs7.existsSync(configPath);
  const links = buildRechargeLinks(conn.baseUrl);
  const client = new CshClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: ctx.fetchImpl
  });
  let reachable = false;
  let authenticated = false;
  let user = null;
  let membership = null;
  let walletSummary = null;
  let connectivityError = null;
  try {
    const { data: me } = await client.trpcQuery(
      "auth.me",
      void 0,
      1e4
    );
    reachable = true;
    if (me) {
      authenticated = true;
      user = me;
      membership = buildMembershipSummary(me, conn.baseUrl);
      const walletRes = await client.trpcQuery("wallet.overview", void 0, 1e4).catch(() => null);
      if (walletRes?.data) {
        walletSummary = extractWalletOverviewSummary(walletRes.data);
      }
    }
  } catch (error) {
    connectivityError = error instanceof Error ? error.message : String(error);
  }
  let bundledSkillDir = null;
  try {
    bundledSkillDir = resolveBundledSkillDir();
  } catch {
    bundledSkillDir = null;
  }
  const skillTargets = [
    { name: "agents", dir: path8.join(os3.homedir(), ".agents", "skills", BUNDLED_SKILL_NAME) },
    { name: "claude", dir: path8.join(os3.homedir(), ".claude", "skills", BUNDLED_SKILL_NAME) },
    { name: "cursor", dir: path8.join(os3.homedir(), ".cursor", "skills", BUNDLED_SKILL_NAME) },
    { name: "codex", dir: path8.join(os3.homedir(), ".codex", "skills", BUNDLED_SKILL_NAME) }
  ].map((item) => ({
    ...item,
    installed: fs7.existsSync(path8.join(item.dir, "SKILL.md"))
  }));
  const updateInfo = await checkCliUpdate({
    currentVersion: cliVersion,
    force: true,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: 3e3
  });
  const report = {
    cliVersion,
    latestVersion: updateInfo.latestVersion,
    updateAvailable: updateInfo.updateAvailable,
    upgradeCommand: updateInfo.upgradeCommand,
    nodeVersion: process.version,
    defaultBaseUrl: DEFAULT_BASE_URL,
    baseUrl: conn.baseUrl,
    configPath,
    configExists,
    hasToken: Boolean(conn.token),
    reachable,
    connectivityError,
    authenticated,
    user,
    hasActiveSubscription: membership?.active ?? false,
    membership,
    wallet: walletSummary,
    ...links,
    bundledSkillDir,
    skillTargets
  };
  const lines = [
    `CLI \u7248\u672C: v${cliVersion} (Node ${process.version})${updateInfo.updateAvailable && updateInfo.latestVersion ? ` \u2192 \u53D1\u73B0\u65B0\u7248\u672C v${updateInfo.latestVersion}\uFF08\u8FD0\u884C \`csh upgrade\` \u4E00\u952E\u66F4\u65B0\uFF09` : updateInfo.latestVersion ? "\uFF08\u5DF2\u662F\u6700\u65B0\uFF09" : ""}`,
    `\u76EE\u6807\u5B98\u7F51: ${conn.baseUrl}`,
    `\u914D\u7F6E\u6587\u4EF6: ${configPath}\uFF08${configExists ? "\u5DF2\u5B58\u5728" : "\u672A\u521B\u5EFA"}\uFF09`,
    `\u5B98\u7F51\u8FDE\u901A\u6027: ${reachable ? "\u6B63\u5E38" : `\u5931\u8D25\uFF08${connectivityError ?? "\u4E0D\u53EF\u8FBE"}\uFF09`}`,
    `\u767B\u5F55\u72B6\u6001: ${authenticated ? `\u5DF2\u767B\u5F55\uFF08${String(user?.name || user?.username || user?.id || "")}\uFF09` : "\u672A\u767B\u5F55 \u2192 \u8BF7\u8FD0\u884C csh auth qr-login"}`,
    ...membership ? [`\u4F1A\u5458\u72B6\u6001: ${membership.label}`] : [],
    ...walletSummary ? [
      `\u94B1\u5305\u4F59\u989D: ${formatFenToYuan(walletSummary.availableFen)}\uFF08\u5145\u503C\uFF1A${links.rechargeUrl}\uFF09`
    ] : [],
    `Skill \u5B89\u88C5\u72B6\u6001: ${skillTargets.filter((s) => s.installed).map((s) => s.name).join(", ") || "\u5C1A\u672A\u5B89\u88C5 \u2192 \u8BF7\u8FD0\u884C csh skill init"}`
  ];
  emitResult(ctx.output, report, lines);
}

// packages/cli/src/commands/survey.ts
import { randomUUID as randomUUID4 } from "node:crypto";
import fs8 from "node:fs";
import path9 from "node:path";
function createAuthedClient4(ctx) {
  const conn = resolveRuntimeConnection({
    baseUrl: ctx.baseUrlOverride,
    token: ctx.tokenOverride
  });
  if (!conn.token) {
    throw new CliError(
      "\u5F53\u524D\u672A\u767B\u5F55\uFF0C\u8BF7\u5148\u8FD0\u884C `csh auth qr-login`\uFF08\u5FAE\u4FE1\u626B\u7801\uFF09\u3001`csh auth login` \u6216 `csh auth set-token`",
      {
        code: "UNAUTHORIZED",
        exitCode: EXIT_CODES.AUTH_ERROR
      }
    );
  }
  return new CshClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    fetchImpl: ctx.fetchImpl
  });
}
function surveyHelpText() {
  return [
    "\u7528\u6CD5: csh survey <subcommand> [options]   (\u95EE\u5377\u5DE5\u5177)",
    "",
    "\u5143\u6570\u636E\u4E0E\u80FD\u529B\u67E5\u8BE2:",
    "  models              \u5217\u51FA\u53EF\u7528\u7684 AI \u6A21\u578B\u5217\u8868",
    "  platforms           \u5217\u51FA\u652F\u6301\u7684\u95EE\u5377\u5E73\u53F0\u80FD\u529B\uFF08\u95EE\u5377\u661F\u3001\u817E\u8BAF\u95EE\u5377\u7B49\uFF09",
    "  ip-options          \u67E5\u8BE2\u53EF\u7528\u6295\u653E\u4EE3\u7406 IP \u9009\u9879",
    "  regions             \u67E5\u8BE2\u53EF\u9009\u6295\u653E\u5730\u533A\uFF08\u7701\u5E02\uFF09",
    "  capabilities        \u67E5\u8BE2 AI \u5B9A\u5236\u652F\u6301\u7684\u7EDF\u8BA1\u6307\u6807\u4E0E\u5206\u6790\u80FD\u529B",
    "",
    "\u95EE\u5377\u89E3\u6790\u4E0E\u7BA1\u7406:",
    "  list                \u5217\u51FA\u5DF2\u5BFC\u5165/\u4FDD\u5B58\u7684\u95EE\u5377\uFF08--limit\uFF09",
    "  version             \u67E5\u770B\u6307\u5B9A\u95EE\u5377\u7248\u672C\u8BE6\u60C5\uFF08--survey-id --version\uFF09",
    "  import-url          \u901A\u8FC7\u95EE\u5377\u94FE\u63A5\u5BFC\u5165\u5E76\u89E3\u6790\uFF08--url [--structure-only]\uFF09",
    "  import-html         \u901A\u8FC7\u672C\u5730 HTML \u6587\u4EF6\u5BFC\u5165\u95EE\u5377\uFF08--file [--source-name]\uFF09",
    "  import-json         \u901A\u8FC7\u672C\u5730 JSON \u6587\u4EF6\u5BFC\u5165\u95EE\u5377\uFF08--file [--source-name]\uFF09",
    "  inspect-url         \u8BCA\u65AD\u95EE\u5377\u94FE\u63A5\u7684\u9898\u578B\u4E0E\u53EF\u505A\u7684\u7EDF\u8BA1\u5206\u6790\uFF08--url [--sample-size]\uFF09",
    "",
    "AI \u95EE\u5377\u751F\u6210\u4E0E\u5B9A\u5236\u5BF9\u8BDD:",
    "  generate            \u521B\u5EFA AI \u95EE\u5377\u751F\u6210\u8BA2\u5355\uFF08--file <requirements.json> \u6216\u5FEB\u6377\u53C2\u6570\uFF0C\u4EC5\u4E0B\u5355\u4E0D\u81EA\u52A8\u4ED8\u6B3E\uFF09",
    "  ai-session-create   \u521B\u5EFA AI \u5B9A\u5236\u5BF9\u8BDD\u4F1A\u8BDD\uFF08--survey-id --version --model-id\uFF09",
    "  ai-session-list     \u5217\u51FA AI \u5B9A\u5236\u4F1A\u8BDD\uFF08[--drafts-only]\uFF09",
    "  ai-session-get      \u67E5\u8BE2 AI \u4F1A\u8BDD\u5F53\u524D\u72B6\u6001\u4E0E\u65B9\u6848\uFF08--session-id\uFF09",
    "  ai-session-message  \u53D1\u9001 AI \u5B9A\u5236\u9700\u6C42\u6D88\u606F\uFF08--session-id --content --model-id --sample-size [--revision]\uFF09",
    "  ai-session-pause    \u6682\u505C AI \u5B9A\u5236\u4F1A\u8BDD\uFF08--session-id\uFF09",
    "  ai-confirm          \u786E\u8BA4 AI \u65B9\u6848\u5E76\u521B\u5EFA\u5F85\u652F\u4ED8\u5B9A\u5236\u8BA2\u5355\uFF08--file <payload.json>\uFF09",
    "",
    "\u62A5\u4EF7\u3001\u8BA2\u5355\u3001\u652F\u4ED8\u4E0E\u4EA4\u4ED8\u5BFC\u51FA:",
    "  quote               \u666E\u901A\u6295\u653E\u8BE2\u4EF7\uFF08--survey-id --version --count [--delivery-file]\uFF09",
    "  orders              \u5217\u51FA\u95EE\u5377 AI \u8BA2\u5355\uFF08[--kind questionnaire|customization|standard]\uFF09",
    "  order-get           \u67E5\u770B\u8BA2\u5355\u8BE6\u60C5\uFF08--order-id\uFF09",
    "  order-cancel        \u53D6\u6D88\u672A\u5B8C\u6210\u8BA2\u5355\uFF08--order-id\uFF09",
    "  pay                 \u521B\u5EFA\u5FAE\u4FE1/\u652F\u4ED8\u5B9D\u652F\u4ED8\u8BA2\u5355\u5E76\u8FD4\u56DE\u4ED8\u6B3E\u7801/\u94FE\u63A5\uFF08--kind --title --provider\uFF09",
    "  pay-status          \u67E5\u8BE2\u672C\u5730\u652F\u4ED8\u8BA2\u5355\u72B6\u6001\uFF08--order-no\uFF09",
    "  delivery-list       \u5217\u51FA\u6295\u653E\u4EA4\u4ED8\u8BA2\u5355\uFF08[--limit]\uFF09",
    "  delivery-get        \u67E5\u8BE2\u6295\u653E\u4EA4\u4ED8\u8FDB\u5EA6\uFF08--order-id\uFF09",
    "  delivery-cancel     \u53D6\u6D88\u6295\u653E\u4EA4\u4ED8\u8BA2\u5355\uFF08--order-id\uFF09",
    "  export              \u5BFC\u51FA\u771F\u5B9E\u7B54\u5377\u6570\u636E\uFF08--order-id [--format csv|json] --out <\u8DEF\u5F84>\uFF09",
    "",
    "\u793A\u4F8B:",
    "  csh survey import-url --url 'https://www.wjx.cn/vm/xxxx.aspx' --json",
    "  csh survey inspect-url --url 'https://www.wjx.cn/vm/xxxx.aspx' --sample-size 200 --json",
    "  csh survey delivery-get --order-id <orderId> --json",
    "  csh survey export --order-id <orderId> --format csv --out ./answers.csv"
  ].join("\n");
}
function buildDefaultDeliverySettings(targetCount) {
  return {
    targetCount,
    seed: Math.floor(Math.random() * 1e6),
    durationMinSeconds: 45,
    durationMaxSeconds: 180,
    intervalLevel: "2",
    sourceRatios: { mobile: 60, link: 20, wechat: 20 },
    targetConcurrency: 1,
    ipAllocations: [{ kind: "server", ratio: 100 }],
    proxyRegions: [],
    pauseAfterGeneration: false
  };
}
async function runSurveyCommand(ctx) {
  const sub = ctx.args.positionals[1];
  if (!sub || sub === "help") {
    process.stdout.write(`${surveyHelpText()}
`);
    return;
  }
  const client = createAuthedClient4(ctx);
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
        `/api/v1/surveys?limit=${encodeURIComponent(String(limit))}`
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "version": {
      const surveyId = requireStringFlag(ctx.args.flags, "survey-id", "\u95EE\u5377 ID");
      const version = getNumberFlag(ctx.args.flags, "version") ?? 1;
      const { data } = await client.requestJson(
        `/api/v1/surveys/${encodeURIComponent(surveyId)}/versions/${encodeURIComponent(String(version))}`
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "import-url": {
      const url = requireStringFlag(ctx.args.flags, "url", "\u95EE\u5377\u94FE\u63A5");
      const structureOnly = getBooleanFlag(ctx.args.flags, "structure-only");
      const { data } = await client.requestJson("/api/v1/surveys/import-url", {
        method: "POST",
        body: {
          url,
          ...structureOnly ? { structureOnly: true } : {}
        },
        timeoutMs: 6e4
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "import-html": {
      const filePath = requireStringFlag(ctx.args.flags, "file", "HTML \u6587\u4EF6\u8DEF\u5F84");
      const resolved = path9.resolve(filePath);
      if (!fs8.existsSync(resolved)) {
        throw new CliError(`HTML \u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${resolved}`, {
          code: "FILE_NOT_FOUND",
          exitCode: EXIT_CODES.USAGE_ERROR
        });
      }
      const html = fs8.readFileSync(resolved, "utf8");
      const sourceName = getStringFlag(ctx.args.flags, "source-name") || path9.basename(resolved);
      const { data } = await client.requestJson("/api/v1/surveys/import-html", {
        method: "POST",
        body: { html, sourceName },
        timeoutMs: 6e4
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "import-json": {
      const filePath = requireStringFlag(ctx.args.flags, "file", "JSON \u6587\u4EF6\u8DEF\u5F84");
      const payload = readJsonFile(filePath);
      const sourceName = getStringFlag(ctx.args.flags, "source-name");
      const suffix = sourceName ? `?source_name=${encodeURIComponent(sourceName)}` : "";
      const { data } = await client.requestJson(
        `/api/v1/surveys/import-json${suffix}`,
        {
          method: "POST",
          body: payload,
          timeoutMs: 6e4
        }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "inspect-url": {
      const url = requireStringFlag(ctx.args.flags, "url", "\u95EE\u5377\u94FE\u63A5");
      const sampleSize = getNumberFlag(ctx.args.flags, "sample-size");
      const { data } = await client.requestJson("/api/v1/surveys/inspect-url", {
        method: "POST",
        body: {
          url,
          ...sampleSize !== void 0 ? { sampleSize } : {}
        },
        timeoutMs: 6e4
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "generate": {
      const filePath = getStringFlag(ctx.args.flags, "file");
      const requestId = getStringFlag(ctx.args.flags, "request-id") || randomUUID4();
      let body;
      if (filePath) {
        const raw = readJsonFile(filePath);
        body = "requirements" in raw ? { requestId, ...raw } : { requestId, requirements: raw };
      } else {
        const modelId = requireStringFlag(ctx.args.flags, "model-id", "\u6A21\u578B ID");
        const researchTopic = requireStringFlag(
          ctx.args.flags,
          "topic",
          "\u7814\u7A76\u4E3B\u9898"
        );
        const researchGoal = getStringFlag(ctx.args.flags, "goal") || researchTopic;
        const targetAudience = getStringFlag(ctx.args.flags, "audience") || "\u901A\u7528\u53D7\u8BBF\u7FA4\u4F53";
        const questionCount = getNumberFlag(ctx.args.flags, "count") ?? 20;
        const scalePoints = getNumberFlag(ctx.args.flags, "scale") ?? 5;
        if (![3, 5, 7].includes(scalePoints)) {
          throw new CliError("--scale \u4EC5\u652F\u6301 3\u30015 \u6216 7", {
            code: "INVALID_SCALE_POINTS",
            exitCode: EXIT_CODES.USAGE_ERROR
          });
        }
        const reverseCount = getNumberFlag(ctx.args.flags, "reverse-count") ?? 0;
        const rawTypes = getStringFlag(ctx.args.flags, "question-types") || "single,scale";
        const rawMethods = getStringFlag(ctx.args.flags, "analysis-methods") || "descriptive,reliability";
        body = {
          requestId,
          requirements: {
            modelId,
            researchTopic,
            researchGoal,
            targetAudience,
            questionCount,
            scalePoints,
            questionTypes: rawTypes.split(",").map((s) => s.trim()).filter(Boolean),
            reverseCount,
            dimensions: [],
            requiredQuestions: getStringFlag(ctx.args.flags, "required-questions") || "",
            analysisMethods: rawMethods.split(",").map((s) => s.trim()).filter(Boolean),
            additionalRequirements: getStringFlag(ctx.args.flags, "extra") || ""
          }
        };
      }
      const { data } = await client.requestJson(
        "/api/v1/ai/orders/questionnaire",
        {
          method: "POST",
          body,
          timeoutMs: 6e4
        }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "ai-session-create": {
      const surveyId = requireStringFlag(ctx.args.flags, "survey-id", "\u95EE\u5377 ID");
      const surveyVersion = getNumberFlag(ctx.args.flags, "version") ?? 1;
      const modelId = requireStringFlag(ctx.args.flags, "model-id", "\u6A21\u578B ID");
      const { data } = await client.requestJson("/api/v1/ai/sessions", {
        method: "POST",
        body: { surveyId, surveyVersion, modelId }
      });
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "ai-session-list": {
      const draftsOnly = getBooleanFlag(ctx.args.flags, "drafts-only");
      const { data } = await client.requestJson(
        `/api/v1/ai/sessions${draftsOnly ? "?draftsOnly=true" : ""}`
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "ai-session-get": {
      const sessionId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "session-id", "\u4F1A\u8BDD ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/sessions/${encodeURIComponent(sessionId)}`
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "ai-session-message": {
      const sessionId = requireStringFlag(
        ctx.args.flags,
        "session-id",
        "AI \u5B9A\u5236\u4F1A\u8BDD ID"
      );
      const content = requireStringFlag(ctx.args.flags, "content", "\u5B9A\u5236\u9700\u6C42\u5185\u5BB9");
      const modelId = requireStringFlag(ctx.args.flags, "model-id", "\u6A21\u578B ID");
      const sampleSize = getNumberFlag(ctx.args.flags, "sample-size") ?? 200;
      const revision = getNumberFlag(ctx.args.flags, "revision") ?? 1;
      const messageId = getStringFlag(ctx.args.flags, "message-id") || randomUUID4();
      const rawMetrics = getStringFlag(ctx.args.flags, "metrics") || "";
      const selectedStatisticalMetrics = rawMetrics ? rawMetrics.split(",").map((s) => s.trim()).filter(Boolean) : [];
      const buildModelProposal = !getBooleanFlag(ctx.args.flags, "no-proposal");
      const localScaleGeneration = !getBooleanFlag(
        ctx.args.flags,
        "no-local-scale"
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
            selectedStatisticalMetrics
          },
          timeoutMs: 31e4
        }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "ai-session-pause": {
      const sessionId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "session-id", "\u4F1A\u8BDD ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/sessions/${encodeURIComponent(sessionId)}/pause`,
        { method: "POST" }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "ai-confirm": {
      const filePath = requireStringFlag(
        ctx.args.flags,
        "file",
        "AI \u65B9\u6848\u786E\u8BA4\u8BF7\u6C42 JSON \u6587\u4EF6\u8DEF\u5F84"
      );
      const payload = readJsonFile(filePath);
      const requestId = typeof payload.requestId === "string" && payload.requestId ? payload.requestId : randomUUID4();
      const { data } = await client.requestJson(
        "/api/v1/ai/orders/customization/confirmed",
        {
          method: "POST",
          body: {
            ...payload,
            requestId,
            localScaleGeneration: true
          },
          timeoutMs: 6e4
        }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "quote": {
      const surveyId = requireStringFlag(ctx.args.flags, "survey-id", "\u95EE\u5377 ID");
      const surveyVersion = getNumberFlag(ctx.args.flags, "version") ?? 1;
      const count = getNumberFlag(ctx.args.flags, "count");
      if (!count || count < 1) {
        throw new CliError("\u8BF7\u901A\u8FC7 --count \u63D0\u4F9B\u6709\u6548\u7684\u76EE\u6807\u6837\u672C\u91CF\uFF08\u6B63\u6574\u6570\uFF09", {
          code: "INVALID_COUNT",
          exitCode: EXIT_CODES.USAGE_ERROR
        });
      }
      const deliveryFile = getStringFlag(ctx.args.flags, "delivery-file");
      const deliverySettings = deliveryFile ? readJsonFile(deliveryFile) : buildDefaultDeliverySettings(count);
      const { data } = await client.requestJson("/api/v1/commerce/task-quote", {
        method: "POST",
        body: {
          kind: "standard",
          count,
          surveyId,
          surveyVersion,
          deliverySettings
        }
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
      const orderId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "order-id", "\u8BA2\u5355 ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/orders/${encodeURIComponent(orderId)}`
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "order-cancel": {
      const orderId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "order-id", "\u8BA2\u5355 ID");
      const { data } = await client.requestJson(
        `/api/v1/ai/orders/${encodeURIComponent(orderId)}/cancel`,
        { method: "POST" }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "pay": {
      const kind = requireStringFlag(
        ctx.args.flags,
        "kind",
        "\u8BA2\u5355\u7C7B\u578B\uFF08questionnaire | customization | standard | excel_backfill\uFF09"
      );
      if (!["questionnaire", "customization", "standard", "excel_backfill"].includes(
        kind
      )) {
        throw new CliError(`\u65E0\u6548\u7684 --kind "${kind}"`, {
          code: "INVALID_ORDER_KIND",
          exitCode: EXIT_CODES.USAGE_ERROR
        });
      }
      const title = requireStringFlag(ctx.args.flags, "title", "\u8BA2\u5355\u6807\u9898");
      const provider = requireStringFlag(
        ctx.args.flags,
        "provider",
        "\u652F\u4ED8\u6E20\u9053\uFF08wechat | alipay\uFF09"
      );
      if (provider !== "wechat" && provider !== "alipay") {
        throw new CliError("--provider \u4EC5\u652F\u6301 wechat \u6216 alipay", {
          code: "INVALID_PROVIDER",
          exitCode: EXIT_CODES.USAGE_ERROR
        });
      }
      const upstreamOrderId = getStringFlag(ctx.args.flags, "upstream-order-id");
      const payloadFile = getStringFlag(ctx.args.flags, "payload-file");
      const input = {
        kind,
        title,
        provider,
        ...upstreamOrderId ? { upstreamOrderId } : {}
      };
      if (payloadFile) {
        const extraPayload = readJsonFile(payloadFile);
        if (kind === "standard") {
          input.standardPayload = {
            idempotencyKey: randomUUID4(),
            ...extraPayload
          };
        } else if (kind === "excel_backfill") {
          input.excelBackfillPayload = {
            idempotencyKey: randomUUID4(),
            ...extraPayload
          };
        }
      }
      const { data } = await client.trpcMutation(
        "payment.createSurveyOrder",
        input
      );
      const orderNo = String(data.orderNo ?? "-");
      const amountFen = data.amountFen ?? data.amount;
      const codeUrl = typeof data.codeUrl === "string" ? data.codeUrl : void 0;
      const payUrl = typeof data.payUrl === "string" ? data.payUrl : typeof data.paymentUrl === "string" ? data.paymentUrl : void 0;
      emitResult(ctx.output, data, [
        `\u652F\u4ED8\u8BA2\u5355\u5DF2\u521B\u5EFA\uFF1AorderNo=${orderNo}`,
        `\u652F\u4ED8\u6E20\u9053\uFF1A${provider === "wechat" ? "\u5FAE\u4FE1\u652F\u4ED8" : "\u652F\u4ED8\u5B9D"}`,
        ...amountFen !== void 0 ? [`\u5E94\u4ED8\u91D1\u989D\uFF1A${formatFenToYuan(amountFen)}`] : [],
        ...codeUrl ? [`\u652F\u4ED8\u4E8C\u7EF4\u7801\u94FE\u63A5\uFF1A${codeUrl}`] : [],
        ...payUrl ? [`\u652F\u4ED8\u94FE\u63A5\uFF1A${payUrl}`] : [],
        `\u67E5\u8BE2\u72B6\u6001\uFF1Acsh survey pay-status --order-no ${orderNo}`
      ]);
      return;
    }
    case "pay-status": {
      const orderNo = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "order-no", "\u672C\u5730\u652F\u4ED8\u8BA2\u5355\u53F7");
      const { data } = await client.trpcQuery(
        "payment.surveyOrderStatus",
        { orderNo }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "delivery-list": {
      const limit = getNumberFlag(ctx.args.flags, "limit") ?? 50;
      const { data } = await client.requestJson(
        `/api/v1/delivery/orders?limit=${encodeURIComponent(String(limit))}`
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "delivery-get": {
      const orderId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "order-id", "\u4EA4\u4ED8\u8BA2\u5355 ID");
      const { data } = await client.requestJson(
        `/api/v1/delivery/orders/${encodeURIComponent(orderId)}`
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "delivery-cancel": {
      const orderId = ctx.args.positionals[2] || requireStringFlag(ctx.args.flags, "order-id", "\u4EA4\u4ED8\u8BA2\u5355 ID");
      const { data } = await client.requestJson(
        `/api/v1/delivery/orders/${encodeURIComponent(orderId)}/cancel`,
        { method: "POST" }
      );
      emitResult(ctx.output, data, [JSON.stringify(data, null, 2)]);
      return;
    }
    case "export": {
      const orderId = requireStringFlag(
        ctx.args.flags,
        "order-id",
        "\u4EA4\u4ED8\u8BA2\u5355 ID"
      );
      const format = getStringFlag(ctx.args.flags, "format") || "csv";
      if (format !== "csv" && format !== "json") {
        throw new CliError("--format \u4EC5\u652F\u6301 csv \u6216 json", {
          code: "INVALID_FORMAT",
          exitCode: EXIT_CODES.USAGE_ERROR
        });
      }
      const outPath = requireStringFlag(ctx.args.flags, "out", "\u5BFC\u51FA\u6587\u4EF6\u8DEF\u5F84");
      const downloaded = await client.downloadFile(
        `/api/v1/delivery/orders/${encodeURIComponent(orderId)}/data?format=${format}`,
        { fallbackFilename: `survey_${orderId}.${format}` }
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
          bytes: downloaded.buffer.length
        },
        [`\u7B54\u5377\u6570\u636E\u5DF2\u5BFC\u51FA\u81F3\uFF1A${savedPath}\uFF08${downloaded.buffer.length} \u5B57\u8282\uFF09`]
      );
      return;
    }
    default:
      throw new CliError(`\u672A\u77E5\u7684 survey \u5B50\u547D\u4EE4\uFF1A${sub}

${surveyHelpText()}`, {
        code: "UNKNOWN_SUBCOMMAND",
        exitCode: EXIT_CODES.USAGE_ERROR
      });
  }
}

// packages/cli/src/commands/upgrade.ts
import { spawnSync } from "node:child_process";
function upgradeHelpText() {
  return [
    "\u7528\u6CD5: csh upgrade [options]   (\u522B\u540D: csh update)",
    "",
    "\u68C0\u67E5\u5E76\u4E00\u952E\u5347\u7EA7 chuangsanhao-cli \u5230\u6700\u65B0\u7248\u672C\uFF0C\u540C\u65F6\u81EA\u52A8\u540C\u6B65\u5185\u7F6E csh-assistant Skill\u3002",
    "",
    "\u9009\u9879:",
    "  --check               \u4EC5\u68C0\u67E5\u662F\u5426\u6709\u65B0\u7248\u672C\uFF0C\u4E0D\u6267\u884C\u5B89\u88C5",
    "  --force               \u5373\u4F7F\u5F53\u524D\u5DF2\u662F\u6700\u65B0\u7248\uFF0C\u4E5F\u5F3A\u5236\u91CD\u65B0\u5B89\u88C5\u5E76\u540C\u6B65 Skill",
    "  --registry <url>      \u6307\u5B9A npm \u955C\u50CF\u6E90\uFF08\u9ED8\u8BA4\u4F18\u5148\u56FD\u5185 npmmirror\uFF0C\u5931\u8D25\u81EA\u52A8\u56DE\u9000 npmjs\uFF09",
    "  --no-skill-sync       \u4EC5\u5347\u7EA7 CLI\uFF0C\u4E0D\u81EA\u52A8\u5237\u65B0\u672C\u673A Agent Skill \u76EE\u5F55",
    "  --json                \u8F93\u51FA\u7ED3\u6784\u5316 JSON",
    "",
    "\u793A\u4F8B:",
    "  csh upgrade --check --json",
    "  csh upgrade",
    "  csh upgrade --registry https://registry.npmjs.org"
  ].join("\n");
}
function runNpmGlobalInstall(registry) {
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(
    npmBin,
    ["install", "-g", `${CLI_PACKAGE_NAME}@latest`, `--registry=${registry}`],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }
  );
  return {
    ok: res.status === 0,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? ""
  };
}
function runPostUpgradeSkillSync() {
  const cshBin = process.platform === "win32" ? "csh.cmd" : "csh";
  const res = spawnSync(cshBin, ["skill", "init", "--target", "auto", "--quiet"], {
    encoding: "utf8",
    stdio: "ignore"
  });
  return res.status === 0;
}
async function runUpgradeCommand(ctx, cliVersion) {
  const checkOnly = getBooleanFlag(ctx.args.flags, "check");
  const force = getBooleanFlag(ctx.args.flags, "force");
  const skipSkillSync = getBooleanFlag(ctx.args.flags, "no-skill-sync");
  const customRegistry = getStringFlag(ctx.args.flags, "registry");
  logProgress(ctx.output, "\u6B63\u5728\u68C0\u67E5 chuangsanhao-cli \u6700\u65B0\u7248\u672C...");
  const status = await checkCliUpdate({
    currentVersion: cliVersion,
    force: true,
    registry: customRegistry,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: 6e3
  });
  if (checkOnly) {
    const lines = status.latestVersion ? status.updateAvailable ? [
      `\u53D1\u73B0\u65B0\u7248\u672C: v${status.latestVersion}\uFF08\u5F53\u524D v${status.currentVersion}\uFF09`,
      `\u66F4\u65B0\u6E90: ${status.registry ?? "-"}`,
      "\u6267\u884C `csh upgrade` \u5373\u53EF\u4E00\u952E\u5347\u7EA7 CLI \u5E76\u540C\u6B65\u6700\u65B0 Skill\u3002"
    ] : [
      `\u5F53\u524D\u5DF2\u662F\u6700\u65B0\u7248\u672C: v${status.currentVersion}\uFF08\u8FDC\u7AEF v${status.latestVersion}\uFF09`
    ] : [
      `\u5F53\u524D\u7248\u672C: v${status.currentVersion}`,
      "\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5 npm \u6E90\u83B7\u53D6\u6700\u65B0\u7248\u672C\u53F7\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u624B\u52A8\u6307\u5B9A --registry\u3002"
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
        skillSynced: false
      },
      [
        `\u5F53\u524D\u5DF2\u662F\u6700\u65B0\u7248\u672C v${status.currentVersion}\uFF0C\u65E0\u9700\u5347\u7EA7\u3002`,
        "\u5982\u9700\u91CD\u65B0\u540C\u6B65\u5185\u7F6E Skill\uFF0C\u53EF\u8FD0\u884C `csh skill init` \u6216 `csh upgrade --force`\u3002"
      ]
    );
    return;
  }
  const registriesToTry = customRegistry ? [customRegistry] : status.registry ? [
    status.registry,
    ...DEFAULT_UPDATE_REGISTRIES.filter((r) => r !== status.registry)
  ] : [...DEFAULT_UPDATE_REGISTRIES];
  let installedRegistry = null;
  let lastError = "";
  for (const registry of registriesToTry) {
    logProgress(ctx.output, `\u6B63\u5728\u901A\u8FC7 ${registry} \u5B89\u88C5 ${CLI_PACKAGE_NAME}@latest ...`);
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
      `\u81EA\u52A8\u5347\u7EA7\u5931\u8D25\uFF0C\u53EF\u80FD\u662F\u5168\u5C40\u76EE\u5F55\u6743\u9650\u4E0D\u8DB3\u6216\u7F51\u7EDC\u6CE2\u52A8\u3002\u8BF7\u624B\u52A8\u6267\u884C\uFF1A
  ${manualCmd}${lastError ? `

\u9519\u8BEF\u8BE6\u60C5\uFF1A${lastError.slice(0, 400)}` : ""}`,
      {
        code: "UPGRADE_FAILED",
        exitCode: EXIT_CODES.GENERAL_ERROR,
        details: {
          currentVersion: cliVersion,
          latestVersion: status.latestVersion,
          manualCommand: manualCmd
        }
      }
    );
  }
  let skillSynced = false;
  if (!skipSkillSync) {
    logProgress(ctx.output, "\u6B63\u5728\u540C\u6B65\u6700\u65B0\u5185\u7F6E Skill \u5230\u5DF2\u5B89\u88C5\u7684 AI Agent \u76EE\u5F55...");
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
      skillSynced
    },
    [
      `\u5347\u7EA7\u5B8C\u6210\uFF1Av${cliVersion} -> v${targetVersion}\uFF08\u6765\u6E90\uFF1A${installedRegistry}\uFF09`,
      skillSynced ? "\u5185\u7F6E Skill (csh-assistant) \u5DF2\u540C\u6B65\u66F4\u65B0\u5230\u672C\u673A AI Agent \u76EE\u5F55\u3002" : "\u63D0\u793A\uFF1A\u53EF\u8FD0\u884C `csh skill init` \u786E\u8BA4\u672C\u673A AI Agent Skill \u5DF2\u540C\u6B65\u3002"
    ]
  );
}

// packages/cli/src/cli.ts
var CLI_VERSION = "0.1.5";
function rootHelpText() {
  return [
    `\u521B\u4E09\u597D CLI (csh / chuangsanhao-cli v${CLI_VERSION}) \u2014 \u964DAI / \u964D\u91CD / \u589E\u52A0\u91CD\u590D\u7387 / \u67E5AI / \u95EE\u5377\u5DE5\u5177`,
    "",
    "\u7528\u6CD5: csh <group> <subcommand> [options]",
    "",
    "\u547D\u4EE4\u7EC4:",
    "  auth       \u5FAE\u4FE1\u626B\u7801\u767B\u5F55\u3001\u8D26\u53F7\u5BC6\u7801\u767B\u5F55\u4E0E\u4EE4\u724C\u7BA1\u7406",
    "  account    \u67E5\u770B\u5F53\u524D\u7528\u6237\u4FE1\u606F\u3001\u94B1\u5305\u4F59\u989D\u4E0E\u989D\u5EA6",
    "  rewrite    \u964DAI / \u964D\u91CD / \u589E\u52A0\u91CD\u590D\u7387\uFF08\u6587\u672C\u6D41\u5F0F\u6539\u5199\u3001\u6587\u6863\u6539\u5199\u4E0E\u53C2\u8003\u6587\u732E\u589E\u91CD\uFF09",
    "  detect     \u67E5AI / AIGC \u68C0\u6D4B\uFF08\u6587\u672C\u4E0E\u6587\u6863\u68C0\u6D4B\u3001\u62A5\u544A\u4E0B\u8F7D\uFF09",
    "  survey     \u95EE\u5377\u5DE5\u5177\uFF08\u5BFC\u5165\u89E3\u6790\u3001\u8BCA\u65AD\u3001AI\u751F\u6210/\u5B9A\u5236\u3001\u62A5\u4EF7\u4E0B\u5355\u3001\u7B54\u5377\u5BFC\u51FA\uFF09",
    "  skill      \u4E00\u952E\u5B89\u88C5\u6216\u7BA1\u7406\u5185\u7F6E AI Agent Skill\uFF08csh-assistant\uFF09",
    "  doctor     \u4E00\u952E\u8BCA\u65AD\u7F51\u7EDC\u8FDE\u901A\u6027\u3001\u767B\u5F55\u6001\u3001\u4F59\u989D\u3001\u7248\u672C\u4E0E Skill \u72B6\u6001",
    "  upgrade    \u68C0\u67E5\u5E76\u4E00\u952E\u5347\u7EA7 CLI \u5230\u6700\u65B0\u7248\u672C\uFF08\u540C\u65F6\u540C\u6B65\u5185\u7F6E Skill\uFF09",
    "",
    "\u5168\u5C40\u9009\u9879:",
    "  --json                 \u4EE5\u7ED3\u6784\u5316 JSON \u8F93\u51FA\u5230 stdout\uFF08\u63A8\u8350 AI Agent \u4F7F\u7528\uFF09",
    "  --quiet                \u9759\u9ED8\u8FDB\u5EA6\u65E5\u5FD7\uFF08\u4E0D\u5411 stderr \u8F93\u51FA\u8FDB\u5EA6\uFF09",
    `  --base-url <url>       \u8986\u76D6\u9ED8\u8BA4\u5B98\u7F51\u5730\u5740\uFF08\u9ED8\u8BA4 ${DEFAULT_BASE_URL}\uFF0C\u6216\u7528 CSH_BASE_URL\uFF09`,
    "  --token <token>        \u8986\u76D6\u672C\u5730\u4F1A\u8BDD\u4EE4\u724C\uFF08\u4E5F\u53EF\u7528\u73AF\u5883\u53D8\u91CF CSH_TOKEN\uFF09",
    "  -h, --help             \u67E5\u770B\u5E2E\u52A9",
    "  -v, --version          \u67E5\u770B\u7248\u672C\u53F7",
    "",
    "\u5FEB\u901F\u4E0A\u624B:",
    "  csh auth qr-login --open",
    "  csh skill init",
    "  csh doctor",
    "  csh rewrite --help",
    "  csh detect --help",
    "  csh survey --help"
  ].join("\n");
}
async function runCli(argv, options = {}) {
  const args = parseArgv(argv);
  const output = {
    json: getBooleanFlag(args.flags, "json"),
    quiet: getBooleanFlag(args.flags, "quiet")
  };
  try {
    if (getBooleanFlag(args.flags, "version")) {
      process.stdout.write(`${CLI_VERSION}
`);
      return EXIT_CODES.OK;
    }
    const group = args.positionals[0];
    const wantsHelp = getBooleanFlag(args.flags, "help");
    if (!group || group === "help" || wantsHelp) {
      const helpByGroup = {
        auth: authHelpText,
        account: accountHelpText,
        rewrite: rewriteHelpText,
        detect: detectHelpText,
        survey: surveyHelpText,
        skill: skillHelpText,
        doctor: doctorHelpText,
        upgrade: upgradeHelpText,
        update: upgradeHelpText
      };
      const targetGroup = group === "help" ? args.positionals[1] : group;
      const targetSub = group === "help" ? args.positionals[2] : args.positionals[1];
      const text = targetGroup && targetGroup in helpByGroup ? helpByGroup[targetGroup](targetSub) : rootHelpText();
      process.stdout.write(`${text}
`);
      return EXIT_CODES.OK;
    }
    const ctx = {
      args,
      output,
      baseUrlOverride: getStringFlag(args.flags, "base-url"),
      tokenOverride: getStringFlag(args.flags, "token"),
      fetchImpl: options.fetchImpl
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
        throw new CliError(`\u672A\u77E5\u547D\u4EE4\u7EC4 "${group}"\uFF0C\u8BF7\u8FD0\u884C \`csh --help\` \u67E5\u770B\u7528\u6CD5`, {
          code: "UNKNOWN_COMMAND",
          exitCode: EXIT_CODES.USAGE_ERROR
        });
    }
    await maybeNotifyCliUpdate({
      currentVersion: CLI_VERSION,
      quiet: output.quiet,
      commandGroup: group,
      hasCustomFetch: Boolean(options.fetchImpl)
    });
    return exitCode;
  } catch (error) {
    return emitError(output, error);
  }
}
function isDirectCliExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs9.realpathSync(fileURLToPath2(import.meta.url)) === fs9.realpathSync(process.argv[1]);
  } catch {
    return fileURLToPath2(import.meta.url) === process.argv[1];
  }
}
if (isDirectCliExecution()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
export {
  CLI_VERSION,
  rootHelpText,
  runCli
};
