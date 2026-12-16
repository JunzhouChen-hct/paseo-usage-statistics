/// <reference types="node" />
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { currencySettings } from "./shared/currency";
import { displaySettings } from "./shared/display-settings";
import { readSubscription, redeemCredit, revealAccountEmail } from "./shared/subscription";
import { modelAliasSettings, priceSettings, readUsage, syncPriceCatalog } from "./shared/usage";
import { trackPriceCatalog } from "./server/price-catalog";
import { subscriptionHandlers } from "./server/subscription";
import { trackTurnUsage } from "./server/turn-usage";
import { usageHandler } from "./server/usage";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(displaySettings);
  const currencies = server.registerSettings(currencySettings);
  const prices = server.registerSettings(priceSettings);
  const aliases = server.registerSettings(modelAliasSettings);
  const lifecycle = new AbortController();
  const catalog = trackPriceCatalog(lifecycle.signal);
  const turns = trackTurnUsage(server, lifecycle.signal);
  const handlers = subscriptionHandlers(lifecycle.signal);
  server.handle(readSubscription, handlers.read);
  server.handle(revealAccountEmail, handlers.revealAccountEmail);
  server.handle(redeemCredit, handlers.redeem);
  server.handle(syncPriceCatalog, () => catalog.refresh());
  server.handle(readUsage, usageHandler(lifecycle.signal, async () => {
    const pricing = await prices.read();
    if (pricing.status !== "ready" || pricing.values.currency === "USD" || pricing.values.prices.length === 0) return pricing;
    const settings = await currencies.read();
    if (settings.status !== "ready") return settings;
    const { cnyPerUsd } = settings.values;
    const usdPrices = pricing.values.prices.map((price) => ({
      ...price,
      input: price.input / cnyPerUsd,
      output: price.output / cnyPerUsd,
      cached: price.cached === undefined ? undefined : price.cached / cnyPerUsd,
      written: price.written === undefined ? undefined : price.written / cnyPerUsd,
    }));
    if (usdPrices.some(({ input, output, cached, written }) => !Number.isFinite(Math.max(input, output, cached ?? 0, written ?? 0)))) {
      return { status: "invalid" };
    }
    return { status: "ready", values: { prices: usdPrices } };
  }, turns, () => aliases.read(), catalog));
  return () => {
    lifecycle.abort();
    return turns.close();
  };
}
