export const FILE_UPLOAD_MAX_MB = 30;
export const FILE_UPLOAD_MAX_BYTES = FILE_UPLOAD_MAX_MB * 1024 * 1024;
export const TEXT_REWRITE_MIN_CHARS = 20;
export const TEXT_REWRITE_MAX_CHARS = 2000;
export const TEXT_DETECT_MAX_CHARS = 2000;

export const REWRITE_PLATFORM_KEYS = [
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
  "generic",
] as const;

export type RewritePlatformKey = (typeof REWRITE_PLATFORM_KEYS)[number];

export type RewritePlatformOption = {
  value: RewritePlatformKey;
  label: string;
  english: boolean;
  aliases: readonly string[];
};

export const REWRITE_PLATFORM_OPTIONS: readonly RewritePlatformOption[] = [
  { value: "cnki", label: "知网", english: true, aliases: ["知网", "cnki"] },
  { value: "cqvip", label: "维普", english: true, aliases: ["维普", "cqvip"] },
  { value: "wanfang", label: "万方", english: false, aliases: ["万方", "wanfang"] },
  { value: "paperyy", label: "PaperYY", english: false, aliases: ["PaperYY", "paperyy"] },
  { value: "paperpass", label: "PaperPass", english: false, aliases: ["PaperPass", "paperpass"] },
  { value: "turnitin", label: "Turnitin", english: true, aliases: ["Turnitin", "turnitin"] },
  { value: "zerogpt", label: "ZeroGPT", english: true, aliases: ["ZeroGPT", "zerogpt"] },
  { value: "zhuque", label: "朱雀", english: false, aliases: ["朱雀", "zhuque"] },
  { value: "gezida", label: "格子达", english: false, aliases: ["格子达", "gezida"] },
  { value: "bigan", label: "笔杆网", english: false, aliases: ["笔杆网", "bigan"] },
  { value: "daya", label: "大雅", english: false, aliases: ["大雅", "daya"] },
  { value: "huachen", label: "华宸", english: false, aliases: ["华宸", "huachen"] },
  { value: "paperred", label: "Paperred", english: false, aliases: ["Paperred", "paperred"] },
  { value: "generic", label: "通用", english: true, aliases: ["通用", "其他", "generic"] },
];

const PLATFORM_ALIAS_MAP = new Map<string, RewritePlatformKey>();
for (const option of REWRITE_PLATFORM_OPTIONS) {
  PLATFORM_ALIAS_MAP.set(option.value.toLowerCase(), option.value);
  PLATFORM_ALIAS_MAP.set(option.label.toLowerCase(), option.value);
  for (const alias of option.aliases) {
    PLATFORM_ALIAS_MAP.set(alias.toLowerCase(), option.value);
  }
}

export function isRewritePlatformKey(value: string): value is RewritePlatformKey {
  return (REWRITE_PLATFORM_KEYS as readonly string[]).includes(value);
}

export function normalizeRewritePlatform(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return PLATFORM_ALIAS_MAP.get(trimmed.toLowerCase()) ?? trimmed.toLowerCase();
}

const FULLWIDTH_ASCII_REGEX = /[\uFF01-\uFF5E]/g;
const WORD_TOKEN_REGEX =
  /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]|[A-Za-z0-9]+(?:[._:/@+'’~-][A-Za-z0-9]+)*/g;

export function countDocumentWords(value: string | null | undefined): number {
  if (typeof value !== "string") {
    return 0;
  }
  const normalized = value
    .replace(/\u3000/g, " ")
    .replace(FULLWIDTH_ASCII_REGEX, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 0xfee0),
    )
    .trim();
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
