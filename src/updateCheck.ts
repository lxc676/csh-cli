import fs from "node:fs";
import path from "node:path";
import { resolveConfigPath } from "./config";

export const CLI_PACKAGE_NAME = "chuangsanhao-cli";
export const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_UPDATE_REGISTRIES = [
  "https://registry.npmmirror.com",
  "https://registry.npmjs.org",
] as const;

export type UpdateCheckResult = {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  registry: string | null;
  checkedAt: string;
  fromCache: boolean;
  upgradeCommand: string;
};

type CachedUpdateCheck = {
  latestVersion: string;
  registry: string;
  checkedAt: string;
};

export function compareSemver(a: string, b: string): number {
  const parse = (raw: string): [number, number, number] => {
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

export function resolveUpdateCachePath(): string {
  return path.join(path.dirname(resolveConfigPath()), "update-check.json");
}

function readCachedUpdate(cachePath: string): CachedUpdateCheck | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<CachedUpdateCheck>;
    if (
      typeof parsed.latestVersion === "string" &&
      typeof parsed.checkedAt === "string"
    ) {
      return {
        latestVersion: parsed.latestVersion,
        registry:
          typeof parsed.registry === "string"
            ? parsed.registry
            : DEFAULT_UPDATE_REGISTRIES[0],
        checkedAt: parsed.checkedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedUpdate(cachePath: string, data: CachedUpdateCheck): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(cachePath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Non-fatal: update check cache is strictly best-effort.
  }
}

async function fetchLatestFromRegistry(
  registry: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string | null> {
  const cleanRegistry = registry.replace(/\/+$/, "");
  const url = `${cleanRegistry}/${CLI_PACKAGE_NAME}/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown };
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

export async function checkCliUpdate(options: {
  currentVersion: string;
  force?: boolean;
  registry?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  cachePath?: string;
}): Promise<UpdateCheckResult> {
  const cachePath = options.cachePath ?? resolveUpdateCachePath();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 2_500;
  const nowIso = new Date().toISOString();

  if (!options.force && !options.registry) {
    const cached = readCachedUpdate(cachePath);
    if (cached) {
      const ageMs = Date.now() - new Date(cached.checkedAt).getTime();
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < UPDATE_CHECK_INTERVAL_MS) {
        return {
          currentVersion: options.currentVersion,
          latestVersion: cached.latestVersion,
          updateAvailable:
            compareSemver(cached.latestVersion, options.currentVersion) > 0,
          registry: cached.registry,
          checkedAt: cached.checkedAt,
          fromCache: true,
          upgradeCommand: "csh upgrade",
        };
      }
    }
  }

  const registries = options.registry
    ? [options.registry]
    : [...DEFAULT_UPDATE_REGISTRIES];

  for (const registry of registries) {
    const latest = await fetchLatestFromRegistry(registry, fetchImpl, timeoutMs);
    if (latest) {
      writeCachedUpdate(cachePath, {
        latestVersion: latest,
        registry,
        checkedAt: nowIso,
      });
      return {
        currentVersion: options.currentVersion,
        latestVersion: latest,
        updateAvailable: compareSemver(latest, options.currentVersion) > 0,
        registry,
        checkedAt: nowIso,
        fromCache: false,
        upgradeCommand: "csh upgrade",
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
    upgradeCommand: "csh upgrade",
  };
}

export async function maybeNotifyCliUpdate(options: {
  currentVersion: string;
  quiet: boolean;
  commandGroup?: string;
  hasCustomFetch: boolean;
}): Promise<void> {
  if (options.quiet) return;
  if (options.hasCustomFetch) return;
  if (process.env.VITEST || process.env.CSH_NO_UPDATE_NOTIFIER === "1") return;
  if (
    !options.commandGroup ||
    options.commandGroup === "upgrade" ||
    options.commandGroup === "update" ||
    options.commandGroup === "help"
  ) {
    return;
  }

  try {
    const result = await checkCliUpdate({
      currentVersion: options.currentVersion,
      force: false,
      timeoutMs: 1_500,
    });
    if (result.updateAvailable && result.latestVersion) {
      process.stderr.write(
        `\n[csh] 发现新版本 v${result.latestVersion}（当前 v${result.currentVersion}），运行 \`csh upgrade\` 即可一键更新 CLI 与 Skill\n`,
      );
    }
  } catch {
    // Never fail a user command due to update notifications.
  }
}
