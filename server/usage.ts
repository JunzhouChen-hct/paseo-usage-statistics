import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { modelKey, totalTokens, USAGE_DAYS, type CostParts, type ModelAlias, type ModelPrice, type PricingSummary, type UsageDays, type UsageTotals } from "../shared/usage";
import { usageCost } from "./usage-prices";
import type { trackPriceCatalog } from "./price-catalog";
import type { UsageRecord } from "./usage-records";
import type { trackTurnUsage } from "./turn-usage";
import { enabledUsageSources, type UsageSource } from "./usage-sources";

const HOUR_MS = 3_600_000;
const DAY_MS = HOUR_MS * 24;
interface LogFile { path: string; size: number; mtime: number; inode: number }
interface FileUsage { file: LogFile; rows: UsageRecord[]; skipped: number[] }
type PriceState = { status: "ready"; values: { prices: ModelPrice[] } } | { status: "invalid" };
type AliasState = { status: "ready"; values: { aliases: ModelAlias[] } } | { status: "invalid" };

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw new Error("用量统计已取消。");
}

async function findLogs(folders: ReadonlySet<string>, source: UsageSource, since: number, signal: AbortSignal) {
  const files = new Map<string, LogFile>();
  const visited = new Set<string>();
  let skippedFiles = 0;
  async function walk(directory: string) {
    if (visited.has(directory)) return;
    visited.add(directory);
    checkActive(signal);
    const entries = await readdir(directory, { withFileTypes: true }).catch((e: unknown) => {
      if (!missing(e)) skippedFiles++;
      return [];
    });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      if (!entry.isFile() || !source.accepts(entry.name)) continue;
      const info = await stat(path).catch((e: unknown) => {
        if (!missing(e)) skippedFiles++;
        return null;
      });
      if (!info || info.size === 0 || info.mtimeMs < since) continue;
      const id = source.fileSessionId?.(entry.name) ?? path;
      const old = files.get(id);
      if (!old || info.mtimeMs > old.mtime || (info.mtimeMs === old.mtime && info.size > old.size)) {
        files.set(id, { path, size: info.size, mtime: info.mtimeMs, inode: info.ino });
      }
    }
  }
  for (const folder of folders) await walk(source.transcriptFolder?.(folder) ?? folder);
  return { files, skippedFiles };
}

const empty = (): UsageTotals => ({
  uncached: 0, cached: 0, written: 0, output: 0, reasoning: 0, requests: 0, turns: 0, priced: 0, usd: 0,
  cost: { input: 0, cached: 0, written: 0, output: 0, other: 0 },
});
const emptyPricing = (): PricingSummary => ({
  sources: { custom: 0, reported: 0, catalog: 0, builtin: 0 },
  reasons: { missingModel: 0, missingUsage: 0, unknownMode: 0, missingModeRate: 0, missingRate: 0, ambiguousRate: 0 },
  catalog: [],
});

function accumulate(total: UsageTotals, { usage, turn }: UsageRecord, cost: CostParts | null) {
  total.uncached += usage.input - usage.cached - usage.written;
  total.cached += usage.cached;
  total.written += usage.written;
  total.output += usage.output;
  total.reasoning += usage.reasoning;
  if (turn) total.turns++;
  else total.requests++;
  if (cost !== null) {
    total.priced++;
    for (const key of Object.keys(cost) as (keyof CostParts)[]) {
      total.cost[key] += cost[key];
      total.usd += cost[key];
    }
  }
}

function group(map: Map<string, UsageTotals>, key: string) {
  const existing = map.get(key);
  if (existing) return existing;
  const totals = empty();
  map.set(key, totals);
  return totals;
}

function bucketFormat(days: UsageDays, timeZone: string) {
  try {
    const format = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      ...(days === 1 ? { hour: "2-digit", hourCycle: "h23" } : {}),
    });
    return (at: number) => format.format(at);
  } catch {
    throw new Error("无法识别用量统计的时区。");
  }
}

export function usageHandler(
  signal: AbortSignal,
  readPrices: () => Promise<PriceState>,
  turns: Pick<ReturnType<typeof trackTurnUsage>, "warm" | "read">,
  readAliases: () => Promise<AliasState>,
  priceCatalog: Pick<ReturnType<typeof trackPriceCatalog>, "read">,
) {
  const cache = new Map<string, FileUsage>();
  const reads = new Map<string, Promise<FileUsage>>();

  async function scan(provider: string, source: UsageSource, file: LogFile) {
    const cacheKey = JSON.stringify([provider, file.path]);
    const previous = cache.get(cacheKey);
    if (previous && previous.file.size === file.size && previous.file.mtime === file.mtime && previous.file.inode === file.inode) {
      return previous;
    }
    const key = JSON.stringify([provider, file]);
    const pending = reads.get(key);
    if (pending) return pending;
    const operation = (async () => {
      const scanner = source.scanner(file.path);
      const stream = createReadStream(file.path, { encoding: "utf8", end: file.size - 1, signal });
      const lines = createInterface({ input: stream, crlfDelay: Infinity });
      try {
        for await (const line of lines) scanner.read(line);
        scanner.finish?.();
      } finally {
        lines.close();
        stream.destroy();
      }
      const result = { file, rows: scanner.records, skipped: scanner.skipped };
      cache.set(cacheKey, result);
      return result;
    })().finally(() => reads.delete(key));
    reads.set(key, operation);
    return operation;
  }

  return async ({ days, timeZone, hiddenProviders }: { days: UsageDays; timeZone: string; hiddenProviders?: string[] },
    { paseo }: PluginHandlerContext) => {
    const bucketOf = bucketFormat(days, timeZone);
    const observedAt = Date.now();
    const since = observedAt - days * DAY_MS;
    const recentCutoff = observedAt - USAGE_DAYS[USAGE_DAYS.length - 1] * DAY_MS;
    for (const [path, snapshot] of cache) {
      if (snapshot.file.mtime < recentCutoff) cache.delete(path);
    }
    turns.warm(paseo);
    const [sources, pricing, eventHistory, aliasSettings, syncedPrices] = await Promise.all([
      enabledUsageSources(paseo), readPrices(), turns.read(recentCutoff), readAliases(), priceCatalog.read(),
    ]);
    checkActive(signal);
    if (aliasSettings.status !== "ready") throw new Error("无法读取模型关联配置。");
    const prices = new Map((pricing.status === "ready" ? pricing.values.prices : [])
      .map((price) => [modelKey(price.provider, price.model), price]));
    let skippedFiles = eventHistory.skippedFiles;
    let skippedRecords = eventHistory.skippedRecords;
    const totals = empty();
    const models = new Map<string, { provider: string; model: string; label: string; totals: UsageTotals; pricing: PricingSummary }>();
    const byProvider: { id: string; totals: UsageTotals }[] = [];
    const buckets = new Map<string, UsageTotals>();
    const bucketProviders = new Map<string, Map<string, UsageTotals>>();
    const step = days === 1 ? HOUR_MS : DAY_MS / 2;
    for (let at = since; at <= observedAt; at += step) group(buckets, bucketOf(at));

    for (const { info, source, folders, models: catalog } of sources) {
      const { id } = info;
      const aliases = aliasSettings.values.aliases.filter(({ provider }) => provider === id);
      const eventRows = source ? undefined : eventHistory.rows.get(id);
      info.supported ||= Boolean(eventRows?.length);
      if (!info.supported || hiddenProviders?.includes(id)) continue;
      const subtotal = empty();
      byProvider.push({ id, totals: subtotal });

      function configuredModel(model: string) {
        const exact = catalog.find(({ id }) => id === model);
        const matching = exact ? [] : catalog.filter(({ id }) => id.toLowerCase() === model.toLowerCase());
        return exact ?? (matching.length === 1 ? matching[0] : undefined);
      }

      function add(record: UsageRecord) {
        if (record.at < since || record.at > observedAt) return;
        const requested = record.requestedModel || record.model || "未知模型";
        const exactAliases = aliases.filter(({ alias }) => alias === requested);
        const matchingAliases = exactAliases.length ? exactAliases
          : aliases.filter(({ alias }) => alias.toLowerCase() === requested.toLowerCase());
        const canonical = matchingAliases.length === 1 ? matchingAliases[0].model : requested;
        const configured = configuredModel(canonical);
        const model = configured?.id ?? canonical;
        const key = modelKey(id, model);
        let entry = models.get(key);
        if (!entry) {
          const normalized = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");
          const labels = configured ? [] : catalog.filter(({ label }) => normalized(label) === normalized(model));
          const label = configured?.label || (labels.length === 1 ? `${labels[0].label} (${model})` : model);
          entry = { provider: id, model, label, totals: empty(), pricing: emptyPricing() };
          models.set(key, entry);
        }
        const rate = !record.turn || record.turn.hasInputAndOutput
          ? prices.get(key) ?? prices.get(modelKey(id, record.model)) : undefined;
        const priceModel = canonical === requested ? configured : configuredModel(requested) ?? configured;
        const result = usageCost(id, record, rate, syncedPrices.catalog, priceModel?.label);
        if (result.cost === null) entry.pricing.reasons[result.reason]++;
        else {
          entry.pricing.sources[result.source]++;
          if (result.source === "catalog") {
            let item = entry.pricing.catalog.find(({ model, source, checked, basis }) =>
              model === result.model && source === result.priceSource && checked === result.checked && basis === result.basis);
            if (!item) {
              item = { model: result.model, source: result.priceSource, checked: result.checked, basis: result.basis, count: 0 };
              entry.pricing.catalog.push(item);
            }
            item.count++;
          }
        }
        const cost = result.cost;
        const label = bucketOf(record.at);
        accumulate(totals, record, cost);
        accumulate(subtotal, record, cost);
        accumulate(entry.totals, record, cost);
        accumulate(group(buckets, label), record, cost);
        let slices = bucketProviders.get(label);
        if (!slices) {
          slices = new Map();
          bucketProviders.set(label, slices);
        }
        accumulate(group(slices, id), record, cost);
      }

      if (!source) {
        for (const row of eventRows ?? []) add(row);
        continue;
      }

      const records = new Map<string, UsageRecord>();
      const logs = await findLogs(folders, source, since, signal);
      skippedFiles += logs.skippedFiles;

      function remember(record: UsageRecord) {
        if (!record.responseId) {
          add(record);
          return;
        }
        const previous = records.get(record.responseId);
        if (!previous) records.set(record.responseId, record);
        else if (source?.merge) records.set(record.responseId, source.merge(previous, record));
      }

      if (source.readDatabases) {
        const scanned = await source.readDatabases(folders, since, signal);
        skippedFiles += scanned.skippedFiles;
        for (const record of scanned.rows) remember(record);
      }
      for (const file of logs.files.values()) {
        checkActive(signal);
        const snapshot = await scan(id, source, file).catch(() => {
          checkActive(signal);
          skippedFiles++;
          return null;
        });
        if (!snapshot) continue;
        skippedRecords += snapshot.skipped.filter((at) => at >= since && at <= observedAt).length;
        for (const record of snapshot.rows) remember(record);
      }
      for (const record of records.values()) add(record);
    }

    return {
      observedAt, totals, skippedFiles, skippedRecords,
      providers: sources.map(({ info }) => info),
      invalidPrices: pricing.status === "invalid",
      priceCatalog: syncedPrices.status,
      byProvider,
      models: [...models.values()].sort((a, b) => totalTokens(b.totals) - totalTokens(a.totals)),
      buckets: [...buckets].sort(([a], [b]) => a.localeCompare(b))
        .map(([label, value]) => ({
          label, totals: value,
          byProvider: [...(bucketProviders.get(label) ?? [])]
            .map(([id, total]) => ({ id, usd: total.usd, tokens: totalTokens(total) })),
        })),
    };
  };
}
