import type { CostParts, ModelPrice, PriceBasis, PriceSource, UnpricedReason } from "../shared/usage";
import type { PriceCatalog, PriceOffPeak, PricePeriod, PriceSet, PriceTier } from "./price-catalog";
import type { UsageRecord } from "./usage-records";

export type UsageSpeed = "standard" | "fast" | "ultrafast" | "unknown";
export type PriceResult = { cost: CostParts; source: Exclude<PriceSource, "catalog"> } |
  { cost: CostParts; source: "catalog"; model: string; priceSource: string; checked: string; basis: PriceBasis } |
  { cost: null; reason: UnpricedReason };

interface Rate {
  input: number;
  cached: number;
  output: number;
  long?: boolean;
  fast?: number;
  ultrafast?: number;
  write?: number;
  write1h?: number;
}

// OpenAI 公开 API 文本价格，单位为美元 / 百万 Token。
const RATES = new Map<string, Rate>([
  ["gpt-6.2-astra", { input: 8, cached: 0.4, output: 40, write: 10, long: true, fast: 2, ultrafast: 3 }],
  ["gpt-6.2-sol", { input: 2, cached: 0.1, output: 10, write: 2.5, long: true, fast: 2, ultrafast: 3 }],
  ["gpt-6-astra", { input: 10, cached: 1, output: 50, write: 12.5, long: true, fast: 2, ultrafast: 6 }],
  ["gpt-6.1-sol", { input: 2, cached: 0.1, output: 10, write: 2.5, long: true, fast: 2, ultrafast: 6 }],
  ["gpt-6.1-terra", { input: 1, cached: 0.05, output: 5, write: 1.25, long: true, fast: 2 }],
  ["gpt-6-luna", { input: 0.1, cached: 0.01, output: 0.5, write: 0.125, long: true, fast: 2 }],
  ["gpt-5.6-sol", { input: 4, cached: 0.4, output: 20, write: 5, long: true, fast: 2 }],
  ["gpt-5.6-terra", { input: 2, cached: 0.2, output: 12, write: 2.5, long: true, fast: 2 }],
  ["gpt-5.4", { input: 2.5, cached: 0.25, output: 15, long: true, fast: 2 }],
  ["gpt-5.4-mini", { input: 0.75, cached: 0.075, output: 4.5, fast: 2 }],
  ["gpt-5.3-codex", { input: 1.75, cached: 0.175, output: 14, fast: 2 }],
]);

// Anthropic 公开 API 文本价格，单位为美元 / 百万 Token。
const CLAUDE_RATES = new Map<string, Rate>([
  ["claude-opus-5-5", { input: 4, output: 20, cached: 0.2, write: 5, write1h: 8, fast: 2 }],
  ["claude-sonnet-5-5", { input: 2, output: 10, cached: 0.1, write: 2.5, write1h: 4 }],
  ["claude-haiku-5-5", { input: 0.1, output: 0.5, cached: 0.01, write: 0.125, write1h: 0.2 }],
  ["claude-fable-5-2", { input: 8, output: 40, cached: 0.2, write: 10, write1h: 16, fast: 2 }],
  ["claude-opus-5", { input: 5, output: 25, cached: 0.5, write: 6.25, write1h: 10, fast: 2 }],
  ["claude-opus-4-8", { input: 5, output: 25, cached: 0.5, write: 6.25, write1h: 10, fast: 2 }],
  ["claude-opus-4-7", { input: 5, output: 25, cached: 0.5, write: 6.25, write1h: 10 }],
  ["claude-opus-4-6", { input: 5, output: 25, cached: 0.5, write: 6.25, write1h: 10 }],
  ["claude-sonnet-4-6", { input: 3, output: 15, cached: 0.3, write: 3.75, write1h: 6 }],
]);

const LONG_INPUT_TOKENS = 272_000;
const GPT62_ULTRAFAST_PROMOTION_END = Date.parse("2027-03-01T08:00:00Z");
const GPT56_SOL_PROMOTION_END = Date.parse("2026-12-01T08:00:00Z");

const MILLION_TOKENS = 1_000_000;
const HAIKU_LONG_INPUT_TOKENS = 100_000;

function categoryCost(record: UsageRecord, rate: Rate, inputMultiple = 1, outputMultiple = 1): CostParts {
  const { usage } = record;
  const written1h = Math.min(usage.written, record.written1h ?? 0);
  return {
    input: (usage.input - usage.cached - usage.written) * rate.input * inputMultiple / MILLION_TOKENS,
    cached: usage.cached * rate.cached * inputMultiple / MILLION_TOKENS,
    written: ((usage.written - written1h) * (rate.write ?? 0) + written1h * (rate.write1h ?? rate.write ?? 0)) *
      inputMultiple / MILLION_TOKENS,
    output: usage.output * rate.output * outputMultiple / MILLION_TOKENS,
    other: 0,
  };
}

function codexCost(family: string, record: UsageRecord) {
  const { at, speed, usage } = record;
  const rate = RATES.get(family);
  if (!rate || (usage.written > 0 && rate.write === undefined)) return null;
  if (family === "gpt-5.6-sol" && at >= GPT56_SOL_PROMOTION_END) return null;
  const multiplier = speed === "standard" ? 1 : speed === "unknown" ? undefined : rate[speed];
  if (multiplier === undefined) return null;
  const speedMultiplier = speed === "ultrafast" && family.startsWith("gpt-6.2-") && at >= GPT62_ULTRAFAST_PROMOTION_END
    ? 6 : multiplier;
  const long = rate.long && usage.input > LONG_INPUT_TOKENS;
  return categoryCost(record, rate, speedMultiplier * (long ? 2 : 1), speedMultiplier * (long ? 1.5 : 1));
}

function claudeCost(family: string, record: UsageRecord) {
  const rate = CLAUDE_RATES.get(family);
  const speedMultiplier = record.speed === "standard" ? 1 : record.speed === "fast" ? rate?.fast : undefined;
  if (!rate || speedMultiplier === undefined) return null;
  const multiplier = family === "claude-haiku-5-5" && record.usage.input > HAIKU_LONG_INPUT_TOKENS ? 5 : speedMultiplier;
  return categoryCost(record, rate, multiplier, multiplier);
}

function periodAt(periods: PricePeriod[] | undefined, at: number) {
  return periods?.find(({ from, to }) => (!from || at >= Date.parse(from)) && (!to || at < Date.parse(to)));
}

function isOffPeak(schedule: PriceOffPeak, at: number) {
  const date = new Date(at);
  const day = date.getUTCDay() || 7;
  if (!schedule.peakWeekdays.includes(day) || schedule.offPeakDates?.includes(date.toISOString().slice(0, 10))) return true;
  const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  return !schedule.peakUtc.some((window) => {
    const [start, end] = window.split("-").map((time) => {
      const [hour, minutes] = time.split(":").map(Number);
      return hour * 60 + minutes;
    });
    return minute >= start && minute < end;
  });
}

function catalogRate(base: PriceSet, tiers: PriceTier[] | undefined, input: number): Rate {
  const selected = tiers?.filter(({ above }) => input > above).at(-1) ?? base;
  return {
    input: selected.input, output: selected.output, cached: selected.cachedInput ?? selected.input,
    write: selected.cacheWrite ?? selected.input, write1h: selected.cacheWrite1h ?? selected.cacheWrite ?? selected.input,
  };
}

function catalogMatch(modelName: string, catalog: PriceCatalog) {
  const normalize = catalog.table.normalize;
  const resolve = (key: string) => {
    const exact = catalog.models.get(key);
    if (exact) return exact;
    const dated = normalize.dateSuffixPrefixes.some((prefix) => key.startsWith(prefix)) ? key.replace(/-\d{8}$/, "") : key;
    const dateMatch = catalog.models.get(dated);
    if (dateMatch) return dateMatch;
    return normalize.dotHyphenPrefixes.some((prefix) => dated.startsWith(prefix)) ? catalog.models.get(dated.replace(/\./g, "-")) : undefined;
  };
  const find = (key: string) => {
    const model = resolve(key);
    if (model) return { model, mode: undefined };
    for (const [mode, suffixes] of [["fast", normalize.fastSuffixes], ["ultrafast", normalize.ultrafastSuffixes]] as const) {
      for (const suffix of suffixes) {
        if (!suffix || !key.endsWith(suffix)) continue;
        const model = resolve(key.slice(0, -suffix.length));
        if (model) return { model, mode };
      }
    }
    return undefined;
  };
  const key = modelName.trim().toLowerCase();
  const direct = find(key);
  if (direct) return direct;
  const slash = key.indexOf("/");
  if (slash < 1) return undefined;
  const routed = find(key.slice(slash + 1));
  return routed?.model.provider.toLowerCase() === key.slice(0, slash) ? routed : undefined;
}

function catalogCost(record: UsageRecord, matched: NonNullable<ReturnType<typeof catalogMatch>>, basis: PriceBasis): PriceResult {
  const { model, mode } = matched;
  const origin = { source: "catalog" as const, model: model.id, priceSource: model.source, checked: model.checked, basis };
  if (model.free) return { cost: { input: 0, cached: 0, written: 0, output: 0, other: 0 }, ...origin };
  if (record.speed === "unknown" || (mode && record.speed !== "standard" && mode !== record.speed)) {
    return { cost: null, reason: "unknownMode" };
  }
  const speed = mode ?? record.speed;
  const selected = speed === "standard" ? model : model[speed];
  if (!selected?.prices) return { cost: null, reason: "missingModeRate" };
  const active = periodAt(selected.periods, record.at) ?? selected;
  const schedule = "offPeak" in active ? active.offPeak : undefined;
  const rate = schedule && isOffPeak(schedule, record.at) ? schedule : active;
  return { cost: categoryCost(record, catalogRate(rate.prices!, rate.tiers, record.usage.input)), ...origin };
}

export function usageCost(
  provider: string, record: UsageRecord, override: ModelPrice | undefined, catalog: PriceCatalog | null, modelLabel?: string,
): PriceResult {
  if (override) {
    return { cost: categoryCost(record, {
      input: override.input, output: override.output,
      cached: override.cached ?? override.input, write: override.written ?? override.input,
    }), source: "custom" };
  }
  if (record.reportedUsd !== undefined) {
    return { cost: { input: 0, cached: 0, written: 0, output: 0, other: record.reportedUsd }, source: "reported" };
  }
  if (record.turn && !record.turn.hasInputAndOutput) return { cost: null, reason: "missingUsage" };
  if ((!record.model && !record.requestedModel) || record.model === "未知模型" || record.model === "Tools/summaries") {
    return { cost: null, reason: "missingModel" };
  }
  const response = catalog && catalogMatch(record.model, catalog);
  if (response) return catalogCost(record, response, "response");
  const responseNames = catalog?.findByLabel(record.model) ?? [];
  if (responseNames.length === 1) return catalogCost(record, { model: responseNames[0], mode: undefined }, "response");
  if (record.speed === "unknown") return { cost: null, reason: "unknownMode" };
  const family = record.model.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, "");
  const builtin = provider === "codex" ? codexCost(family, record) : provider === "claude" ? claudeCost(family, record) : null;
  if (builtin) return { cost: builtin, source: "builtin" };
  const known = provider === "codex" ? RATES.has(family) : provider === "claude" && CLAUDE_RATES.has(family);
  if (known) return { cost: null, reason: record.speed !== "standard" ? "missingModeRate" : "missingRate" };
  if (catalog && modelLabel) {
    const matches = catalog.findByLabel(modelLabel);
    if (matches.length === 1) return catalogCost(record, { model: matches[0], mode: undefined }, "label");
    if (matches.length > 1) return { cost: null, reason: "ambiguousRate" };
  }
  return { cost: null, reason: responseNames.length > 1 ? "ambiguousRate" : "missingRate" };
}
