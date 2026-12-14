import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_TABLE_BYTES = 1_048_576;
const PRICE_URLS = [
  "https://raw.githubusercontent.com/zoefix/agent-speed/main/spec/assets/prices-schema-2.json",
  "https://cdn.jsdelivr.net/gh/zoefix/agent-speed@main/spec/assets/prices-schema-2.json",
];
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}Z)?$/)
  .refine((value) => {
    const time = Date.parse(value);
    if (!Number.isFinite(time)) return false;
    const iso = new Date(time).toISOString();
    return value.length === 10 ? iso.slice(0, 10) === value : `${iso.slice(0, 16)}Z` === value;
  });
const amount = z.number().finite().min(0).max(10_000)
  .refine((value) => Math.abs(value * 1_000_000 - Math.round(value * 1_000_000)) < 0.0001);
const prices = z.object({
  input: amount, output: amount, cachedInput: amount.optional(), cacheWrite: amount.optional(), cacheWrite1h: amount.optional(),
}).strict();
const tier = prices.extend({ above: z.number().int().nonnegative().safe() });
const tiers = z.array(tier).max(100).refine((values) => values.every((value, index) => !index || values[index - 1].above < value.above));
const offPeak = z.object({
  peakUtc: z.array(z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/)).max(24),
  peakWeekdays: z.array(z.number().int().min(1).max(7)).max(7),
  offPeakDates: z.array(date).max(500).optional(), prices, tiers: tiers.optional(),
}).strict().refine(({ peakUtc }) => peakUtc.every((window) => {
  const [start, end] = window.split("-");
  return start < end;
}));
const period = z.object({
  from: date.optional(), to: date.optional(), prices, tiers: tiers.optional(), offPeak: offPeak.optional(), note: z.string().optional(),
}).strict().refine(({ from, to }) => Boolean(from || to) && (!from || !to || Date.parse(from) < Date.parse(to)));
const periods = z.array(period).max(100).refine((values) => values.every((value, index) => values.every((other, otherIndex) =>
  index === otherIndex || (value.to ? Date.parse(value.to) : Infinity) <= (other.from ? Date.parse(other.from) : -Infinity) ||
  (other.to ? Date.parse(other.to) : Infinity) <= (value.from ? Date.parse(value.from) : -Infinity))));
const mode = z.object({ prices, tiers: tiers.optional(), periods: periods.optional() }).strict();
const model = z.object({
  id: z.string().trim().min(1).max(200), provider: z.string().trim().min(1).max(160), name: z.string(), status: z.string(),
  source: z.string().url().startsWith("https://"), checked: date, note: z.string().optional(), aliases: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  free: z.literal(true).optional(), prices: prices.optional(), tiers: tiers.optional(), periods: periods.optional(),
  offPeak: offPeak.optional(), fast: mode.optional(), ultrafast: mode.optional(),
}).strict().refine((value) => value.free
  ? !value.prices && !value.tiers && !value.periods && !value.offPeak && !value.fast && !value.ultrafast
  : Boolean(value.prices));
const normalize = z.object({
  dateSuffixPrefixes: z.array(z.string().min(1).max(200)).max(100).default([]),
  dotHyphenPrefixes: z.array(z.string().min(1).max(200)).max(100).default([]),
  fastSuffixes: z.array(z.string().min(1).max(200)).max(100).default([]),
  ultrafastSuffixes: z.array(z.string().min(1).max(200)).max(100).default([]),
});
function validTiers(base: z.infer<typeof prices>, values: z.infer<typeof tier>[] | undefined) {
  const keys = Object.keys(base).sort().join(",");
  return !values || values.every((value) => Object.keys(value).filter((key) => key !== "above").sort().join(",") === keys);
}
function validPeriods(values: z.infer<typeof period>[] | undefined) {
  return !values || values.every((value) => validTiers(value.prices, value.tiers) &&
    (!value.offPeak || validTiers(value.offPeak.prices, value.offPeak.tiers)));
}
const tableSchema = z.object({
  schema: z.literal(2), version: z.number().int().positive().safe(), updated: date,
  currency: z.literal("USD"), unit: z.literal("perMillionTokens"), models: z.array(model).min(1).max(2000), normalize,
}).refine((table) => {
  const keys = new Set<string>();
  for (const item of table.models) {
    if (Date.parse(item.checked) > Date.parse(table.updated) ||
      (item.prices && !validTiers(item.prices, item.tiers)) || !validPeriods(item.periods) ||
      (item.offPeak && !validTiers(item.offPeak.prices, item.offPeak.tiers)) ||
      [item.fast, item.ultrafast].some((value) => value && (!validTiers(value.prices, value.tiers) || !validPeriods(value.periods)))) return false;
    for (const name of [item.id, ...(item.aliases ?? [])]) {
      const key = name.toLowerCase();
      if (keys.has(key)) return false;
      keys.add(key);
    }
  }
  return Date.parse(table.updated) <= Date.now() + 2 * DAY_MS;
});
const cacheSchema = z.object({
  table: tableSchema, syncedAt: z.number().int().nonnegative().safe(), etags: z.record(z.string(), z.string()),
});

type Table = z.infer<typeof tableSchema>;
export type PriceModel = z.infer<typeof model>;
export type PriceSet = z.infer<typeof prices>;
export type PriceTier = z.infer<typeof tier>;
export type PricePeriod = z.infer<typeof period>;
export type PriceOffPeak = z.infer<typeof offPeak>;

export interface PriceCatalog {
  table: Table;
  models: Map<string, PriceModel>;
  findByLabel(label: string): PriceModel[];
}

function catalogOf(table: Table): PriceCatalog {
  const models = new Map<string, PriceModel>();
  const labels = new Map<string, PriceModel[]>();
  const labelKey = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");
  for (const item of table.models) {
    for (const key of [item.id, ...(item.aliases ?? [])]) models.set(key.toLowerCase(), item);
    for (const label of [item.id, item.name, ...(item.aliases ?? [])]) {
      const key = labelKey(label);
      if (!key) continue;
      const matches = labels.get(key) ?? [];
      if (!matches.includes(item)) matches.push(item);
      labels.set(key, matches);
    }
  }
  return { table, models, findByLabel: (label) => labels.get(labelKey(label)) ?? [] };
}

async function responseBody(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("价格表为空");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_TABLE_BYTES) throw new Error("价格表过大");
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function trackPriceCatalog(signal: AbortSignal) {
  const directory = join(process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo"), "plugin-data", "codex-subscription");
  const path = join(directory, "price-catalog.json");
  let current: PriceCatalog | null = null;
  let syncedAt: number | null = null;
  let etags: Record<string, string> = {};
  let error: string | null = null;
  let lastAttempt = 0;
  let pending: Promise<void> | undefined;

  const ready = (async () => {
    try {
      const text = await readFile(path, "utf8");
      if (Buffer.byteLength(text) > MAX_TABLE_BYTES * 2) return;
      const cache = cacheSchema.safeParse(JSON.parse(text));
      if (!cache.success) return;
      current = catalogOf(cache.data.table);
      syncedAt = cache.data.syncedAt;
      etags = cache.data.etags;
    } catch { /* 使用可用的内置费率。 */ }
  })();

  const status = () => ({
    version: current?.table.version ?? null, updated: current?.table.updated ?? null, syncedAt, error,
  });

  async function save() {
    if (!current || syncedAt === null) return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    const file = await open(temporary, "wx", 0o600);
    try {
      try { await file.writeFile(JSON.stringify({ table: current.table, syncedAt, etags })); } finally { await file.close(); }
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
    }
  }

  async function refresh(force = false) {
    await ready;
    if (pending) return pending;
    const now = Date.now();
    if (signal.aborted || (!force && ((error === null && syncedAt !== null && now - syncedAt < DAY_MS) || now - lastAttempt < HOUR_MS))) return;
    lastAttempt = now;
    pending = (async () => {
      let failure = "无法连接价格表";
      for (const url of PRICE_URLS) {
        try {
          const response = await fetch(url, {
            headers: etags[url] && current ? { "If-None-Match": etags[url] } : {},
            redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) as NonNullable<Parameters<typeof fetch>[1]>["signal"],
          });
          if (response.status !== 304 || !current) {
            if (!response.ok) throw new Error("价格表请求失败");
            let data: unknown;
            try { data = JSON.parse(await responseBody(response)); } catch { throw new Error("价格表格式或内容不受支持"); }
            const parsed = tableSchema.safeParse(data);
            if (!parsed.success) throw new Error("价格表格式或内容不受支持");
            if (!current || parsed.data.version > current.table.version) current = catalogOf(parsed.data);
          }
          const etag = response.headers.get("etag");
          if (etag) etags[url] = etag;
          syncedAt = Date.now();
          error = null;
          try { await save(); } catch { error = "价格表已更新，但无法保存本地缓存"; }
          return;
        } catch (e) {
          if (signal.aborted) return;
          if (e instanceof Error && e.message === "价格表格式或内容不受支持") failure = e.message;
        }
      }
      error = failure;
    })().finally(() => { pending = undefined; });
    return pending;
  }

  const timer = setInterval(() => { void refresh(); }, HOUR_MS);
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  void refresh();
  return {
    async read() {
      await ready;
      if (!current) await refresh();
      return { catalog: current, status: status() };
    },
    async refresh() { await refresh(true); return status(); },
  };
}
