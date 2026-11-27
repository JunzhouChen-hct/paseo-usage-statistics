import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const currency = z.enum(["USD", "CNY"]);
export type Currency = z.infer<typeof currency>;
export const exchangeRate = z.number().positive();

export const currencySettings = defineSettings({
  id: "currency",
  scope: "host",
  version: 1,
  schema: z.object({
    usageCurrency: currency.default("USD"),
    cnyPerUsd: exchangeRate.default(6.8),
  }),
});

export function parseDecimal(text: string) {
  const value = text.trim().replace(",", ".");
  return /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : NaN;
}

export function currencyMultiplier(currency: Currency, cnyPerUsd: number) {
  return currency === "CNY" ? cnyPerUsd : 1;
}
