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
        "这是一段需要降AI和降重的论文原文。",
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
      expect(parsed.text).toBe("- 第一点：研究背景分析");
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
        "- 第一点：研究背景分析",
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

    // 4) doctor runs against default official origin
    stdoutChunks = [];
    const doctorMock = createMockFetch((req) => {
      if (req.url === "https://c.cpaper.top/api/trpc/auth.me") {
        return makeJsonResponse({
          result: { data: { json: { id: 1, name: "Tester" } } },
        });
      }
      if (req.url === "https://c.cpaper.top/api/trpc/wallet.overview") {
        return makeJsonResponse({
          result: { data: { json: { wallet: { availableFen: 1200, status: "active" } } } },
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
    expect((doctorOut.data as any).wallet.availableFen).toBe(1200);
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
    expect((quoteOut.data as any).billingGuidance).toContain("会员时长套餐");
    expect((quoteOut.data as any).rechargeUrl).toBe(
      "https://c.cpaper.top/payment/wallet",
    );
    expect((quoteOut.data as any).packagesUrl).toBe(
      "https://c.cpaper.top/payment/packages",
    );

    // 3) `csh account me --json` surfaces membership status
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
  });
});
