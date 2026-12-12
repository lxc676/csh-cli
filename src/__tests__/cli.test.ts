import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../cli";
import { validateSafeBrowserUrl } from "../commands/auth";
import { sanitizeDownloadFilename } from "../commands/rewrite";
import { normalizeBaseUrl } from "../config";
import { EXIT_CODES } from "../errors";
import { compareSemver } from "../updateCheck";

type RecordedRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

function makeJsonResponse(
  body: unknown,
  options: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    ...(options.headers ?? {}),
  });
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  });
}

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

describe("csh CLI end-to-end command flows", () => {
  let tempDir: string;
  let configPath: string;
  let stdoutChunks: string[];
  let stderrChunks: string[];
  let origStdoutWrite: typeof process.stdout.write;
  let origStderrWrite: typeof process.stderr.write;
  let origConfigEnv: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "csh-cli-test-"));
    configPath = path.join(tempDir, "config.json");
    origConfigEnv = process.env.CSH_CONFIG_PATH;
    process.env.CSH_CONFIG_PATH = configPath;

    stdoutChunks = [];
    stderrChunks = [];
    origStdoutWrite = process.stdout.write.bind(process.stdout);
    origStderrWrite = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutChunks.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
      );
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrChunks.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
      );
      return true;
    }) as typeof process.stderr.write;
  });

  afterEach(() => {
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
    if (origConfigEnv === undefined) {
      delete process.env.CSH_CONFIG_PATH;
    } else {
      process.env.CSH_CONFIG_PATH = origConfigEnv;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function readJsonStdout(): Record<string, unknown> {
    return JSON.parse(stdoutChunks.join(""));
  }

  function createMockFetch(
    handler: (req: RecordedRequest) => Response | Promise<Response>,
  ): { fetchImpl: typeof fetch; requests: RecordedRequest[] } {
    const requests: RecordedRequest[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const headers: Record<string, string> = {};
      if (init?.headers) {
        for (const [k, v] of Object.entries(
          init.headers as Record<string, string>,
        )) {
          headers[k.toLowerCase()] = String(v);
        }
      }
      const recorded: RecordedRequest = {
        url,
        method,
        headers,
        body: init?.body,
      };
      requests.push(recorded);
      return handler(recorded);
    };
    return { fetchImpl, requests };
  }

  it("logs in via tRPC auth.login, stores session token, and sends Cookie + Bearer on account wallet", async () => {
    const { fetchImpl, requests } = createMockFetch((req) => {
      if (req.url.endsWith("/api/trpc/auth.login")) {
        return makeJsonResponse(
          {
            result: {
              data: {
                json: {
                  success: true,
                  user: { id: 7, username: "alice", name: "Alice", role: "user" },
                },
              },
            },
          },
          {
            headers: {
              "set-cookie": "app_session_id=jwt-secret-token; Path=/; HttpOnly",
            },
          },
        );
      }
      if (req.url.endsWith("/api/trpc/wallet.overview")) {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                wallet: { availableFen: 2500, frozenFen: 0, status: "active" },
              },
            },
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });

    const loginCode = await runCli(
      [
        "auth",
        "login",
        "--base-url",
        "https://csh.example.com",
        "--account",
        "alice@example.com",
        "--password",
        "pass1234",
        "--json",
      ],
      { fetchImpl },
    );
    expect(loginCode).toBe(EXIT_CODES.OK);
    const savedConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
    expect(savedConfig.token).toBe("jwt-secret-token");
    expect(savedConfig.baseUrl).toBe("https://csh.example.com");

    stdoutChunks = [];
    const walletCode = await runCli(["account", "wallet", "--json"], {
      fetchImpl,
    });
    expect(walletCode).toBe(EXIT_CODES.OK);
    expect(requests[1].headers.authorization).toBe("Bearer jwt-secret-token");
    expect(requests[1].headers.cookie).toBe("app_session_id=jwt-secret-token");
    const out = readJsonStdout();
    expect(out.ok).toBe(true);
    expect((out.data as any).wallet.availableFen).toBe(2500);
  });

  it("streams SSE chunks for text rewrite and writes output file", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        baseUrl: "https://csh.example.com",
        token: "tok-1",
      }),
    );

    const outPath = path.join(tempDir, "rewritten.txt");
    const { fetchImpl, requests } = createMockFetch((req) => {
      expect(req.url).toBe("https://csh.example.com/api/rewrite/stream");
      const parsedBody = JSON.parse(String(req.body));
      expect(parsedBody.rewriteType).toBe("both");
      expect(parsedBody.platform).toBe("cnki");
      expect(parsedBody.language).toBe("zh");
      expect(parsedBody.strength).toBe("professional");
      expect(typeof parsedBody.requestId).toBe("string");
      return makeSseResponse([
        'event: chunk\ndata: {"text":"降重后的"}\n\n',
        'event: progress\ndata: {"current":1,"total":2}\n\n',
        'event: chunk\ndata: {"text":"学术段落。"}\n\n',
        'event: done\ndata: {"success":true}\n\n',
      ]);
    });

    const code = await runCli(
      [
        "rewrite",
        "text",
        "--type",
        "both",
        "--platform",
        "知网",
        "--strength",
        "professional",
        "--text",
        "这是一段用于学术论文降AI与降重测试的完整中文研究背景段落内容。",
        "--out",
        outPath,
        "--json",
      ],
      { fetchImpl },
    );

    expect(code).toBe(EXIT_CODES.OK);
    expect(requests).toHaveLength(1);
    const out = readJsonStdout();
    expect(out.ok).toBe(true);
    expect((out.data as any).rewrittenText).toBe("降重后的学术段落。");
    expect(fs.readFileSync(outPath, "utf8")).toBe("降重后的学术段落。");
  });

  it("handles file AIGC detection upload, polling, and report download", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        baseUrl: "https://csh.example.com",
        token: "tok-2",
      }),
    );
    const sampleDoc = path.join(tempDir, "paper.txt");
    const reportOut = path.join(tempDir, "report.zip");
    fs.writeFileSync(sampleDoc, "示例论文内容");

    const { fetchImpl } = createMockFetch((req) => {
      if (req.url.endsWith("/api/rewrite/detect/aigc/file")) {
        return makeJsonResponse(
          {
            success: true,
            data: { taskId: 88, status: "processing", sourceName: "paper.txt" },
          },
          { status: 202 },
        );
      }
      if (req.url.endsWith("/api/rewrite/detect/aigc/file/jobs/88")) {
        return makeJsonResponse({
          success: true,
          data: {
            taskId: 88,
            workspaceId: "ws_88",
            status: "done",
            report: {
              filename: "AIGC报告.zip",
              url: "/api/private-files/aigc-detection-reports/7/report88.zip",
            },
          },
        });
      }
      if (req.url.includes("/api/private-files/aigc-detection-reports/7/report88.zip")) {
        return new Response(Buffer.from("PK-FAKE-ZIP"), {
          status: 200,
          headers: {
            "content-type": "application/zip",
            "content-disposition": 'attachment; filename="report88.zip"',
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });

    const code = await runCli(
      [
        "detect",
        "file",
        "--file",
        sampleDoc,
        "--platform",
        "cnki",
        "--wait",
        "--out",
        reportOut,
        "--json",
      ],
      { fetchImpl },
    );

    expect(code).toBe(EXIT_CODES.OK);
    const out = readJsonStdout();
    expect(out.ok).toBe(true);
    expect((out.data as any).workspaceId).toBe("ws_88");
    expect(fs.readFileSync(reportOut, "utf8")).toBe("PK-FAKE-ZIP");
  });

  it("supports WeChat QR code login (qr-create + qr-wait) and persists session token", async () => {
    let statusCalls = 0;
    const { fetchImpl } = createMockFetch((req) => {
      if (req.url.endsWith("/api/auth/wechat/qr/create")) {
        return makeJsonResponse({
          success: true,
          loginToken: "qr-tok-999",
          qrCodeUrl: "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=abc",
          expiresAt: "2026-12-05T10:00:00.000Z",
          expireSeconds: 600,
        });
      }
      if (req.url.endsWith("/api/auth/wechat/qr/status?token=qr-tok-999")) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return makeJsonResponse({
            success: true,
            status: "pending",
            expiresAt: "2026-12-05T10:00:00.000Z",
          });
        }
        return makeJsonResponse(
          {
            success: true,
            status: "authenticated",
            user: { id: 19, username: "wx_user", name: "微信用户", role: "user" },
          },
          {
            headers: {
              "set-cookie": "app_session_id=wx-jwt-token; Path=/; HttpOnly",
            },
          },
        );
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });

    const createCode = await runCli(
      [
        "auth",
        "qr-create",
        "--base-url",
        "https://csh.example.com",
        "--json",
      ],
      { fetchImpl },
    );
    expect(createCode).toBe(EXIT_CODES.OK);
    const createOut = readJsonStdout();
    expect((createOut.data as any).loginToken).toBe("qr-tok-999");
    expect((createOut.data as any).qrCodeUrl).toContain("showqrcode");

    stdoutChunks = [];
    const waitCode = await runCli(
      [
        "auth",
        "qr-wait",
        "--token",
        "qr-tok-999",
        "--poll-interval",
        "1",
        "--json",
      ],
      { fetchImpl },
    );
    expect(waitCode).toBe(EXIT_CODES.OK);
    const savedConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
    expect(savedConfig.token).toBe("wx-jwt-token");
    expect(savedConfig.userId).toBe(19);
  });

  it("returns exit code 4 and official recharge URLs when balance is insufficient", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        baseUrl: "https://csh.example.com",
        token: "tok-low-balance",
      }),
    );

    const { fetchImpl } = createMockFetch(() =>
      makeJsonResponse(
        {
          success: false,
          error: {
            code: "INSUFFICIENT_BALANCE",
            message: "钱包可用余额不足，请先充值后再试",
          },
        },
        { status: 402 },
      ),
    );

    const code = await runCli(
      [
        "detect",
        "text",
        "--platform",
        "cnki",
        "--text",
        "测试文本",
        "--json",
      ],
      { fetchImpl },
    );
    expect(code).toBe(EXIT_CODES.BILLING_OR_QUOTA_ERROR);
    const out = readJsonStdout();
    expect(out.ok).toBe(false);
    expect((out.error as any).details.rechargeUrl).toBe(
      "https://csh.example.com/payment/wallet",
    );
    expect((out.error as any).details.packagesUrl).toBe(
      "https://csh.example.com/payment/packages",
    );
  });

  it("supports survey import-url with same-origin header and exports CSV answers", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        baseUrl: "https://csh.example.com",
        token: "tok-3",
      }),
    );
    const csvOut = path.join(tempDir, "answers.csv");

    const { fetchImpl, requests } = createMockFetch((req) => {
      if (req.url.endsWith("/api/v1/surveys/import-url")) {
        return makeJsonResponse({
          survey: { id: "sv_1", version: 1, title: "测试问卷", questions: [] },
        });
      }
      if (req.url.endsWith("/api/v1/delivery/orders/ord_9/data?format=csv")) {
        return new Response("q1,q2\n1,5\n", {
          status: 200,
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": 'attachment; filename="answers.csv"',
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });

    const importCode = await runCli(
      [
        "survey",
        "import-url",
        "--url",
        "https://www.wjx.cn/vm/demo.aspx",
        "--json",
      ],
      { fetchImpl },
    );
    expect(importCode).toBe(EXIT_CODES.OK);
    expect(requests[0].headers.origin).toBe("https://csh.example.com");

    stdoutChunks = [];
    const exportCode = await runCli(
      [
        "survey",
        "export",
        "--order-id",
        "ord_9",
        "--format",
        "csv",
        "--out",
        csvOut,
        "--json",
      ],
      { fetchImpl },
    );
    expect(exportCode).toBe(EXIT_CODES.OK);
    expect(fs.readFileSync(csvOut, "utf8")).toBe("q1,q2\n1,5\n");
  });

  it("installs and removes bundled skill into a custom target directory", async () => {
    const skillsRoot = path.join(tempDir, "my-agent-skills");

    const initCode = await runCli(
      ["skill", "init", "--target", skillsRoot, "--json"],
    );
    expect(initCode).toBe(EXIT_CODES.OK);
    const installedSkillMd = path.join(skillsRoot, "csh-assistant", "SKILL.md");
    const installedRef = path.join(
      skillsRoot,
      "csh-assistant",
      "references",
      "survey.md",
    );
    expect(fs.existsSync(installedSkillMd)).toBe(true);
    expect(fs.existsSync(installedRef)).toBe(true);

    stdoutChunks = [];
    const removeCode = await runCli(
      ["skill", "remove", "--target", skillsRoot, "--json"],
    );
    expect(removeCode).toBe(EXIT_CODES.OK);
    expect(fs.existsSync(installedSkillMd)).toBe(false);
  });

  it("strips Cookie and Authorization headers when download redirects to an external storage origin", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        baseUrl: "https://c.cpaper.top",
        token: "secret-session-jwt",
      }),
    );
    const outFile = path.join(tempDir, "downloaded.docx");

    const { fetchImpl, requests } = createMockFetch((req) => {
      if (req.url === "https://c.cpaper.top/api/rewrite/records/42/download") {
        return new Response(null, {
          status: 302,
          headers: {
            location: "https://cdn.oss-example.com/signed/result42.docx?sig=abc",
          },
        });
      }
      if (
        req.url === "https://cdn.oss-example.com/signed/result42.docx?sig=abc"
      ) {
        return new Response(Buffer.from("DOCX-BYTES"), {
          status: 200,
          headers: {
            "content-type":
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });

    const code = await runCli(
      ["rewrite", "download", "--record-id", "42", "--out", outFile, "--json"],
      { fetchImpl },
    );
    expect(code).toBe(EXIT_CODES.OK);
    expect(requests).toHaveLength(2);
    expect(requests[0].headers.authorization).toBe("Bearer secret-session-jwt");
    expect(requests[0].headers.cookie).toBe("app_session_id=secret-session-jwt");
    expect(requests[1].headers.authorization).toBeUndefined();
    expect(requests[1].headers.cookie).toBeUndefined();
    expect(fs.readFileSync(outFile, "utf8")).toBe("DOCX-BYTES");
  });

  it("supports dash-prefixed text values, subcommand --help, SSE billing errors, and local file preflight", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        token: "tok-default-origin",
      }),
    );

    // 1) Subcommand --help prints help instead of failing
    const helpCode = await runCli(["rewrite", "text", "--help"]);
    expect(helpCode).toBe(EXIT_CODES.OK);
    expect(stdoutChunks.join("")).toContain("csh rewrite");

    // 2) Dash-prefixed --text value & SSE billing error returns exit code 4 + default official rechargeUrl
    stdoutChunks = [];
    const { fetchImpl, requests } = createMockFetch((req) => {
      expect(req.url).toBe("https://c.cpaper.top/api/rewrite/stream");
      const parsed = JSON.parse(String(req.body));
      expect(parsed.text).toBe(
        "- 第一点：研究背景分析与理论框架探讨在当前学术写作中具有重要意义。",
      );
      return makeSseResponse([
        'event: error\ndata: {"code":"QUOTA_EXCEEDED","message":"当前账户余额不足，请先充值"}\n\n',
      ]);
    });
    const sseCode = await runCli(
      [
        "rewrite",
        "text",
        "--type",
        "aigc",
        "--platform",
        "cnki",
        "--text",
        "- 第一点：研究背景分析与理论框架探讨在当前学术写作中具有重要意义。",
        "--json",
      ],
      { fetchImpl },
    );
    expect(sseCode).toBe(EXIT_CODES.BILLING_OR_QUOTA_ERROR);
    expect(requests).toHaveLength(1);
    const sseOut = readJsonStdout();
    expect((sseOut.error as any).details.rechargeUrl).toBe(
      "https://c.cpaper.top/payment/wallet",
    );

    // 3) Unsupported .doc file is rejected locally before any network request
    stdoutChunks = [];
    const badDoc = path.join(tempDir, "legacy.doc");
    fs.writeFileSync(badDoc, "old-doc");
    const preflightCode = await runCli(
      ["detect", "file-quote", "--file", badDoc, "--json"],
      {
        fetchImpl: async () => {
          throw new Error("should not call network for unsupported extension");
        },
      },
    );
    expect(preflightCode).toBe(EXIT_CODES.USAGE_ERROR);
    expect((readJsonStdout().error as any).code).toBe("UNSUPPORTED_FILE_FORMAT");

    // 4) doctor runs against default official origin and unwraps real `{ summary }` wallet.overview shape
    stdoutChunks = [];
    const doctorMock = createMockFetch((req) => {
      if (req.url === "https://c.cpaper.top/api/trpc/auth.me") {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                id: 1,
                name: "Tester",
                subscriptionExpiry: "2099-01-01T00:00:00.000Z",
              },
            },
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/trpc/wallet.overview") {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                summary: {
                  availableFen: 1200,
                  cashFrozenFen: 50,
                  bonusFrozenFen: 25,
                  status: "active",
                },
                transactions: [],
              },
            },
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });
    const doctorCode = await runCli(["doctor", "--json"], {
      fetchImpl: doctorMock.fetchImpl,
    });
    expect(doctorCode).toBe(EXIT_CODES.OK);
    const doctorOut = readJsonStdout();
    expect((doctorOut.data as any).baseUrl).toBe("https://c.cpaper.top");
    expect((doctorOut.data as any).authenticated).toBe(true);
    expect((doctorOut.data as any).hasActiveSubscription).toBe(true);
    expect((doctorOut.data as any).wallet).toMatchObject({
      availableFen: 1200,
      frozenFen: 75,
      status: "active",
    });

    // Also verify human-readable `account wallet` renders ¥12.00 instead of ¥0.00
    stdoutChunks = [];
    const walletHumanCode = await runCli(["account", "wallet"], {
      fetchImpl: doctorMock.fetchImpl,
    });
    expect(walletHumanCode).toBe(EXIT_CODES.OK);
    const walletHumanText = stdoutChunks.join("");
    expect(walletHumanText).toContain("可用余额: 12.00 元");
    expect(walletHumanText).toContain("冻结金额: 0.75 元");
    expect(walletHumanText).toContain("会员状态: 有效");
  });

  it("enforces CLI security guards: safe browser URLs, Windows path sanitization, and HTTPS for non-local hosts", () => {
    // Browser URL validation allows normal HTTPS query/percent-encoding while blocking dangerous schemes & metacharacters
    expect(
      validateSafeBrowserUrl(
        "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=gQ%2Fabc&s=1",
      ),
    ).toBe("https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=gQ%2Fabc&s=1");
    expect(validateSafeBrowserUrl("http://127.0.0.1:3000/login")).toBe(
      "http://127.0.0.1:3000/login",
    );
    expect(validateSafeBrowserUrl("https://example.com/?x=|whoami")).toBeNull();
    expect(validateSafeBrowserUrl("file:///etc/passwd")).toBeNull();
    expect(validateSafeBrowserUrl("javascript:alert(1)")).toBeNull();

    // Windows backslash traversal is stripped on all platforms
    expect(sanitizeDownloadFilename("..\\..\\evil.docx")).toBe("evil.docx");
    expect(sanitizeDownloadFilename("../../.bashrc")).toBe(".bashrc");
    expect(sanitizeDownloadFilename("..")).toBe("download.bin");

    // Non-loopback plain HTTP is rejected by default
    expect(() => normalizeBaseUrl("http://c.cpaper.top")).toThrow(/https/i);
    expect(normalizeBaseUrl("http://localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeBaseUrl("https://c.cpaper.top/")).toBe("https://c.cpaper.top");
  });

  it("checks CLI updates via `upgrade --check`, reports membership guidance on `file-quote`, and exposes membership in `account me`", async () => {
    expect(compareSemver("0.1.3", "0.1.2")).toBe(1);
    expect(compareSemver("0.1.3", "0.1.3")).toBe(0);
    expect(compareSemver("0.1.2", "0.2.0")).toBe(-1);

    fs.writeFileSync(
      configPath,
      JSON.stringify({ baseUrl: "https://c.cpaper.top", token: "tok" }),
      "utf8",
    );

    const mock = createMockFetch((req) => {
      if (req.url.endsWith("/chuangsanhao-cli/latest")) {
        return makeJsonResponse({ version: "0.2.0" });
      }
      if (req.url === "https://c.cpaper.top/api/rewrite/file/quote") {
        return makeJsonResponse({
          success: true,
          data: {
            sourceName: "thesis.txt",
            extractedChars: 36857,
            hasActiveSubscription: false,
            walletAccess: "wallet",
            servicePriceFen: 740,
            walletAvailableFen: 400,
            sufficient: false,
            billingLabel: "¥0.20/千字 · 预计 ¥7.40",
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/trpc/auth.me") {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                id: 9,
                name: "Student",
                email: "stu@example.com",
                role: "user",
                subscriptionExpiry: null,
              },
            },
          },
        });
      }
      return makeJsonResponse({ error: "not found" }, { status: 404 });
    });

    // 1) `csh upgrade --check --json` detects newer npm version
    const checkCode = await runCli(["upgrade", "--check", "--json"], {
      fetchImpl: mock.fetchImpl,
    });
    expect(checkCode).toBe(EXIT_CODES.OK);
    const checkOut = readJsonStdout();
    expect((checkOut.data as any).latestVersion).toBe("0.2.0");
    expect((checkOut.data as any).updateAvailable).toBe(true);
    expect((checkOut.data as any).upgradeCommand).toBe("csh upgrade");

    // 2) `csh rewrite file-quote --json` explains member-free vs wallet billing with both links
    stdoutChunks = [];
    const txtPath = path.join(tempDir, "thesis.txt");
    fs.writeFileSync(txtPath, "这是一篇测试学术论文内容。".repeat(20), "utf8");
    const quoteCode = await runCli(
      ["rewrite", "file-quote", "--file", txtPath, "--json"],
      { fetchImpl: mock.fetchImpl },
    );
    expect(quoteCode).toBe(EXIT_CODES.OK);
    const quoteOut = readJsonStdout();
    expect((quoteOut.data as any).isMemberFree).toBe(false);
    expect((quoteOut.data as any).billingSummary).toMatchObject({
      mode: "wallet",
      isMemberFree: false,
      payableFen: 740,
      payableYuan: "7.40",
      walletAvailableFen: 400,
      shortfallFen: 340,
      sufficient: false,
    });
    expect((quoteOut.data as any).billingGuidance).toContain("会员时长套餐");
    expect((quoteOut.data as any).rechargeUrl).toBe(
      "https://c.cpaper.top/payment/wallet",
    );
    expect((quoteOut.data as any).packagesUrl).toBe(
      "https://c.cpaper.top/payment/packages",
    );

    // 3) `csh account me --json` & `csh account membership --json`
    stdoutChunks = [];
    const meCode = await runCli(["account", "me", "--json"], {
      fetchImpl: mock.fetchImpl,
    });
    expect(meCode).toBe(EXIT_CODES.OK);
    const meOut = readJsonStdout();
    expect((meOut.data as any).hasActiveSubscription).toBe(false);
    expect((meOut.data as any).packagesUrl).toBe(
      "https://c.cpaper.top/payment/packages",
    );

    stdoutChunks = [];
    const subCode = await runCli(["account", "membership", "--json"], {
      fetchImpl: mock.fetchImpl,
    });
    expect(subCode).toBe(EXIT_CODES.OK);
    const subOut = readJsonStdout();
    expect((subOut.data as any).active).toBe(false);
    expect((subOut.data as any).packagesUrl).toBe(
      "https://c.cpaper.top/payment/packages",
    );

    // 4) Subcommand-specific --help prints focused subcommand docs
    stdoutChunks = [];
    const subHelpCode = await runCli(["rewrite", "file-request", "--help"]);
    expect(subHelpCode).toBe(EXIT_CODES.OK);
    const subHelpText = stdoutChunks.join("");
    expect(subHelpText).toContain("csh rewrite file-request <requestId>");
    expect(subHelpText).not.toContain("文本流式改写");

    // 5) `rewrite file --wait --out` preserves jobId/rewriteRecordId/downloadUrl on download failure
    stdoutChunks = [];
    const dlFailMock = createMockFetch((req) => {
      if (req.url === "https://c.cpaper.top/api/rewrite/file/jobs") {
        return makeJsonResponse({
          success: true,
          data: {
            jobId: "job-777",
            rewriteRecordId: 8899,
            status: "queued",
            statusUrl: "/api/rewrite/jobs/job-777?accessToken=t1",
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/rewrite/jobs/job-777?accessToken=t1") {
        return makeJsonResponse({
          success: true,
          data: {
            jobId: "job-777",
            rewriteRecordId: 8899,
            status: "done",
            progress: { current: 100, total: 100 },
            result: {
              fileId: "remote-uuid",
              filename: "论文-降AI.docx",
              downloadUrl: "/api/private-files/rewrite-results/9/result.docx",
            },
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/private-files/rewrite-results/9/result.docx") {
        return new Response("", { status: 404 });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });
    const outDoc = path.join(tempDir, "out.docx");
    const dlFailCode = await runCli(
      [
        "rewrite",
        "file",
        "--file",
        txtPath,
        "--type",
        "aigc",
        "--platform",
        "cnki",
        "--request-id",
        "req-dl-fail",
        "--wait",
        "--out",
        outDoc,
        "--json",
      ],
      { fetchImpl: dlFailMock.fetchImpl },
    );
    expect(dlFailCode).not.toBe(EXIT_CODES.OK);
    const dlFailOut = readJsonStdout();
    expect((dlFailOut.error as any).details).toMatchObject({
      requestId: "req-dl-fail",
      jobId: "job-777",
      rewriteRecordId: 8899,
      downloadUrl: "/api/private-files/rewrite-results/9/result.docx",
    });
  });

  it("validates local inputs before auth, parses Express string error envelopes, and keeps rewriteRecordId on poll completion", async () => {
    // Ensure logged out (no config file)
    if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    const badDoc = path.join(tempDir, "legacy-offline.doc");
    fs.writeFileSync(badDoc, "legacy-doc-bytes");

    // 1) Unsupported .doc fails with exit code 2 even when logged out
    const docRewriteCode = await runCli([
      "rewrite",
      "file-quote",
      "--file",
      badDoc,
      "--json",
    ]);
    expect(docRewriteCode).toBe(EXIT_CODES.USAGE_ERROR);
    expect((readJsonStdout().error as any).code).toBe("UNSUPPORTED_FILE_FORMAT");

    stdoutChunks = [];
    const docDetectCode = await runCli([
      "detect",
      "file-quote",
      "--file",
      badDoc,
      "--json",
    ]);
    expect(docDetectCode).toBe(EXIT_CODES.USAGE_ERROR);
    expect((readJsonStdout().error as any).code).toBe("UNSUPPORTED_FILE_FORMAT");

    // 2) UUID passed to --record-id fails locally with exit code 2
    stdoutChunks = [];
    const uuidCode = await runCli([
      "rewrite",
      "download",
      "--record-id",
      "6582775f-1234-5678-9abc-def012345678",
      "--out",
      path.join(tempDir, "bad.docx"),
      "--json",
    ]);
    expect(uuidCode).toBe(EXIT_CODES.USAGE_ERROR);
    expect((readJsonStdout().error as any).code).toBe("INVALID_RECORD_ID");

    // 3) `rewrite text` enforces 20-2000 word local preflight before login
    stdoutChunks = [];
    const shortCode = await runCli([
      "rewrite",
      "text",
      "--text",
      "太短了不够二十字",
      "--json",
    ]);
    expect(shortCode).toBe(EXIT_CODES.USAGE_ERROR);
    expect((readJsonStdout().error as any).code).toBe("TEXT_TOO_SHORT");

    stdoutChunks = [];
    const longCode = await runCli([
      "rewrite",
      "text",
      "--text",
      "测".repeat(2005),
      "--json",
    ]);
    expect(longCode).toBe(EXIT_CODES.USAGE_ERROR);
    expect((readJsonStdout().error as any).code).toBe("TEXT_TOO_LONG");

    // 4) Unauthenticated error message recommends `csh auth qr-login`
    stdoutChunks = [];
    const unauthCode = await runCli(["account", "me", "--json"]);
    expect(unauthCode).toBe(EXIT_CODES.AUTH_ERROR);
    expect((readJsonStdout().error as any).message).toContain("csh auth qr-login");

    // 5) Express sendJsonError `{ error: "<string>", code: "<CODE>" }` preserves real message & code
    fs.writeFileSync(
      configPath,
      JSON.stringify({ baseUrl: "https://c.cpaper.top", token: "tok-err" }),
      "utf8",
    );
    const txtPath = path.join(tempDir, "active.txt");
    fs.writeFileSync(txtPath, "这是一篇测试文档正文内容。".repeat(10), "utf8");
    stdoutChunks = [];
    const conflictMock = createMockFetch(() =>
      makeJsonResponse(
        {
          error: "当前已有待完成的文件改写任务，请等待完成后再上传下一个文件",
          code: "ACTIVE_TASK_EXISTS",
        },
        { status: 409 },
      ),
    );
    const conflictCode = await runCli(
      ["rewrite", "file", "--file", txtPath, "--json"],
      { fetchImpl: conflictMock.fetchImpl },
    );
    expect(conflictCode).toBe(EXIT_CODES.CONFLICT_OR_PENDING);
    const conflictOut = readJsonStdout();
    expect((conflictOut.error as any).code).toBe("ACTIVE_TASK_EXISTS");
    expect((conflictOut.error as any).message).toContain("当前已有待完成的文件改写任务");

    // 6) `rewrite file --wait` keeps jobInfo.rewriteRecordId even when latest.rewriteRecordId is null
    stdoutChunks = [];
    const spreadMock = createMockFetch((req) => {
      if (req.url === "https://c.cpaper.top/api/rewrite/file/jobs") {
        return makeJsonResponse({
          success: true,
          data: {
            jobId: "job-spread",
            rewriteRecordId: 5566,
            status: "queued",
            statusUrl: "/api/rewrite/jobs/job-spread?accessToken=t2",
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/rewrite/jobs/job-spread?accessToken=t2") {
        return makeJsonResponse({
          success: true,
          data: {
            jobId: "job-spread",
            rewriteRecordId: null,
            status: "done",
            result: {
              filename: "done.docx",
              downloadUrl: "/api/private-files/rewrite-results/1/done.docx",
            },
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });
    const spreadCode = await runCli(
      [
        "rewrite",
        "file",
        "--file",
        txtPath,
        "--request-id",
        "req-spread",
        "--wait",
        "--json",
      ],
      { fetchImpl: spreadMock.fetchImpl },
    );
    expect(spreadCode).toBe(EXIT_CODES.OK);
    const spreadOut = readJsonStdout();
    expect((spreadOut.data as any).rewriteRecordId).toBe(5566);
    expect((spreadOut.data as any).requestId).toBe("req-spread");
  });

  it("supports `rewrite boost-quote` and `rewrite boost` returning final boosted output directly", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({ baseUrl: "https://c.cpaper.top", token: "tok" }),
      "utf8",
    );

    let sessionPollCount = 0;
    let capturedForm: FormData | null = null;
    const mock = createMockFetch((req) => {
      if (req.url === "https://c.cpaper.top/api/agent/quote") {
        return makeJsonResponse({
          success: true,
          data: {
            fileName: "paper.txt",
            charCount: 3200,
            rewritableChars: 2800,
            totalParagraphs: 12,
            rewritableParagraphs: 9,
            billingBasis: "full_document_chars",
            billing: {
              access: "wallet",
              amountFen: 160,
              unitPriceFen: 40,
              billingMode: "per_1000_words",
              quantity: 4,
              unitLabel: "千字",
              wordCount: 3200,
              walletAvailableFen: 500,
              sufficient: true,
              label: "¥0.40/千字 · 预计 ¥1.60",
              description: "按全文 3200 字向上计为 4 千字预冻结",
            },
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/agent/sessions" && req.method === "POST") {
        if (req.body instanceof FormData) {
          capturedForm = req.body;
        }
        return makeJsonResponse(
          {
            success: true,
            data: {
              session: {
                id: "sess_boost_1",
                fileName: "paper.txt",
                fileExt: ".txt",
                platform: "cnki",
                language: "zh",
                goal: "boost",
                status: "running",
                charCount: 3200,
                overview: {
                  totalParagraphs: 12,
                  rewritableParagraphs: 9,
                  revisedCount: 2,
                },
                messages: [],
              },
              localBilling: {
                access: "wallet",
                chargedFen: 160,
                holdState: "held",
                charCount: 3200,
              },
            },
          },
          { status: 201 },
        );
      }
      if (req.url === "https://c.cpaper.top/api/agent/sessions/sess_boost_1") {
        sessionPollCount += 1;
        return makeJsonResponse({
          success: true,
          data: {
            session: {
              id: "sess_boost_1",
              fileName: "paper.txt",
              fileExt: ".txt",
              platform: "cnki",
              language: "zh",
              goal: "boost",
              status: "completed",
              charCount: 3200,
              overview: {
                totalParagraphs: 12,
                rewritableParagraphs: 9,
                revisedCount: 5,
              },
              messages: [
                {
                  id: "m1",
                  role: "assistant",
                  content: "增重完成",
                  card: {
                    kind: "completion_summary",
                    data: {
                      boostSummary: {
                        targetIncreasePercent: 10,
                        citationMode: "quote",
                        fetchedSourcesCount: 4,
                        boostedParagraphCount: 5,
                        cnkiMatchedChars: 340,
                        estimatedCnkiIncreasePct: 10.6,
                        estimatedGeneralIncreasePct: 11.2,
                      },
                    },
                  },
                },
              ],
            },
            localBilling: {
              access: "wallet",
              chargedFen: 160,
              holdState: "settled",
              charCount: 3200,
            },
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/agent/sessions/sess_boost_1/export") {
        return new Response("这是融入知网参考文献原文后的最终增重正文。", {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "content-disposition": "attachment; filename=\"paper_boost.txt\"",
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/agent/sessions/sess_boost_1/export/report") {
        return new Response("# 增重对照报告\n\n- 段落 1 已增重", {
          status: 200,
          headers: {
            "content-type": "text/markdown; charset=utf-8",
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });

    // 1) boost-quote
    stdoutChunks = [];
    const quoteCode = await runCli(
      ["rewrite", "boost-quote", "--text", "论文正文与参考文献列表。", "--json"],
      { fetchImpl: mock.fetchImpl },
    );
    expect(quoteCode).toBe(EXIT_CODES.OK);
    const quoteOut = readJsonStdout();
    expect((quoteOut.data as any).billingSummary).toMatchObject({
      mode: "wallet",
      isMemberFree: false,
      payableFen: 160,
      payableYuan: "1.60",
      sufficient: true,
    });

    // 2) boost (auto-waits & directly returns final boosted text + optional report)
    stdoutChunks = [];
    const reportOutPath = path.join(tempDir, "boost_report.md");
    const boostCode = await runCli(
      [
        "rewrite",
        "boost",
        "--text",
        "论文正文与参考文献列表。",
        "--target",
        "10",
        "--mode",
        "quote",
        "--poll-interval",
        "2",
        "--report-out",
        reportOutPath,
        "--json",
      ],
      { fetchImpl: mock.fetchImpl },
    );
    expect(boostCode).toBe(EXIT_CODES.OK);
    expect(sessionPollCount).toBe(1);
    expect(capturedForm?.get("goal")).toBe("boost");
    expect(capturedForm?.get("preset")).toBe("boost_quote");
    expect(capturedForm?.get("targetIncreasePercent")).toBe("10");
    expect(capturedForm?.get("autoStart")).toBe("true");
    const boostOut = readJsonStdout();
    expect((boostOut.data as any).sessionId).toBe("sess_boost_1");
    expect((boostOut.data as any).text).toBe(
      "这是融入知网参考文献原文后的最终增重正文。",
    );
    expect((boostOut.data as any).boostSummary.estimatedCnkiIncreasePct).toBe(10.6);
    expect((boostOut.data as any).reportSavedPath).toBe(reportOutPath);
    expect(fs.readFileSync(reportOutPath, "utf8")).toContain("增重对照报告");
  });

  it("formats detect text confidence and emits reportPageUrl on detect file completion", async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({ baseUrl: "https://c.cpaper.top", token: "tok" }),
      "utf8",
    );
    const mock = createMockFetch((req) => {
      if (req.url === "https://c.cpaper.top/api/rewrite/detect/aigc/text") {
        return makeJsonResponse({
          success: true,
          data: {
            confidence: 42.5,
            riskLevel: "low",
            charCount: 36,
            descriptions: ["句式较均匀"],
          },
        });
      }
      if (req.url === "https://c.cpaper.top/api/rewrite/detect/aigc/file") {
        return makeJsonResponse(
          {
            success: true,
            data: {
              taskId: 88,
              status: "processing",
              sourceName: "sample.txt",
            },
          },
          { status: 202 },
        );
      }
      if (req.url === "https://c.cpaper.top/api/rewrite/detect/aigc/file/jobs/88") {
        return makeJsonResponse({
          success: true,
          data: {
            taskId: 88,
            workspaceId: "2afaad67-9593-4982-87d6-47a738781062",
            status: "done",
            progress: { current: 4, total: 4 },
            report: {
              filename: "sample-AIGC检测报告.zip",
              url: "/api/private-files/aigc-detection-reports/1/r.zip",
            },
          },
        });
      }
      return makeJsonResponse({ error: "unexpected" }, { status: 404 });
    });

    // Human-readable detect text output shows confidence instead of "-"
    stdoutChunks = [];
    const textCode = await runCli(
      ["detect", "text", "--text", "这是一段用于测试 AIGC 文本检测展示的中文段落。"],
      { fetchImpl: mock.fetchImpl },
    );
    expect(textCode).toBe(EXIT_CODES.OK);
    const humanTextOut = stdoutChunks.join("");
    expect(humanTextOut).toContain("综合 AIGC 参考率: 42.50%");
    expect(humanTextOut).toContain("风险等级: 低风险 (low)");

    // detect file includes reportPageUrl
    stdoutChunks = [];
    const samplePath = path.join(tempDir, "sample.txt");
    fs.writeFileSync(samplePath, "测试文档检测内容。", "utf8");
    const fileCode = await runCli(
      ["detect", "file", "--file", samplePath, "--wait", "--json"],
      { fetchImpl: mock.fetchImpl },
    );
    expect(fileCode).toBe(EXIT_CODES.OK);
    const fileOut = readJsonStdout();
    expect((fileOut.data as any).reportPageUrl).toBe(
      "https://c.cpaper.top/reports/view?reportId=2afaad67-9593-4982-87d6-47a738781062",
    );
  });
});
