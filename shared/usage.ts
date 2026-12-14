import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { currency } from "./currency";

export const USAGE_DAYS = [1, 7, 30, 90] as const;
export type UsageDays = typeof USAGE_DAYS[number];

const count = z.number().int().nonnegative();
const dollars = z.number().nonnegative();
const costParts = z.object({ input: dollars, cached: dollars, written: dollars, output: dollars, other: dollars });
export type CostParts = z.infer<typeof costParts>;
const summary = z.object({
  uncached: count,
  cached: count,
  written: count,
  output: count,
  reasoning: count,
  requests: count,
  turns: count.default(0),
  priced: count,
  usd: dollars,
  cost: costParts,
});

export type UsageTotals = z.infer<typeof summary>;
export const totalTokens = ({ uncached, cached, written, output }: UsageTotals) => uncached + cached + written + output;
export const totalRecords = ({ requests, turns }: UsageTotals) => requests + turns;

const providerId = z.string().min(1).max(160);
const modelId = z.string().trim().min(1).max(200);
const usageProvider = z.object({ id: providerId, label: z.string(), supported: z.boolean() });
export type UsageProvider = z.infer<typeof usageProvider>;

export const PRICE_SOURCES = ["custom", "reported", "catalog", "builtin"] as const;
export const UNPRICED_REASONS = ["missingModel", "missingUsage", "unknownMode", "missingModeRate", "missingRate", "ambiguousRate"] as const;
export type PriceSource = typeof PRICE_SOURCES[number];
export type UnpricedReason = typeof UNPRICED_REASONS[number];
export type PriceBasis = "response" | "label";
const pricingSummary = z.object({
  sources: z.object({ custom: count, reported: count, catalog: count, builtin: count }),
  reasons: z.object({ missingModel: count, missingUsage: count, unknownMode: count, missingModeRate: count, missingRate: count, ambiguousRate: count }),
  catalog: z.array(z.object({ model: z.string(), source: z.string(), checked: z.string(), basis: z.enum(["response", "label"]), count })),
});
export type PricingSummary = z.infer<typeof pricingSummary>;
const catalogStatus = z.object({
  version: count.nullable(), updated: z.string().nullable(), syncedAt: count.nullable(), error: z.string().nullable(),
});

const modelAlias = z.object({ provider: providerId, model: modelId, alias: modelId }).strict();
export type ModelAlias = z.infer<typeof modelAlias>;
export const modelAliasSettings = defineSettings({
  id: "model-aliases",
  scope: "host",
  version: 1,
  schema: z.object({ aliases: z.array(modelAlias).default([]) }),
});

const rate = z.number().nonnegative().max(1_000_000);
export const modelPrice = z.object({
  provider: providerId,
  model: modelId,
  input: rate,
  output: rate,
  cached: rate.optional(),
  written: rate.optional(),
}).strict();
export type ModelPrice = z.infer<typeof modelPrice>;
export const modelKey = (provider: string, model: string) => JSON.stringify([provider, model]);

const pricing = z.object({ currency: currency.default("USD"), prices: z.array(modelPrice).default([]) });
export const priceSettings = defineSettings({
  id: "pricing",
  scope: "host",
  version: 2,
  schema: pricing,
  migrate: (values) => pricing.parse(values),
});

export const syncPriceCatalog = defineRpc({
  name: "pricing.sync",
  input: z.object({}).strict(),
  output: catalogStatus,
});

export const readUsage = defineRpc({
  name: "usage.read",
  input: z.object({
    days: z.literal(USAGE_DAYS),
    timeZone: z.string().min(1).max(100),
    hiddenProviders: z.array(providerId).max(128).optional(),
  }).strict(),
  output: z.object({
    observedAt: z.number().positive(),
    totals: summary,
    providers: z.array(usageProvider),
    byProvider: z.array(z.object({ id: providerId, totals: summary })),
    models: z.array(z.object({ provider: providerId, model: z.string(), label: z.string(), totals: summary, pricing: pricingSummary })),
    buckets: z.array(z.object({
      label: z.string(), totals: summary,
      byProvider: z.array(z.object({ id: providerId, usd: dollars, tokens: count })),
    })),
    skippedFiles: count,
    skippedRecords: count,
    invalidPrices: z.boolean(),
    priceCatalog: catalogStatus,
  }),
});
