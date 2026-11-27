import type { SettingsState } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { currencyMultiplier, type Currency, type currencySettings } from "../shared/currency";
import { controlRow, UsageButton, UsageControls, type Theme } from "./usage-ui";

export type CurrencySettings = SettingsState<typeof currencySettings.schema>;

export const currencyNames = { USD: "美元", CNY: "人民币" } satisfies Record<Currency, string>;
export const currencyOptions = [
  { value: "USD", label: currencyNames.USD },
  { value: "CNY", label: currencyNames.CNY },
] as const;

const costFormats = {
  USD: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }),
  CNY: new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" }),
};

export function formatMoney(usd: number, currency: Currency, cnyPerUsd: number) {
  const amount = usd * currencyMultiplier(currency, cnyPerUsd);
  const formatter = costFormats[currency];
  return usd > 0 && amount < 0.01 ? `<${formatter.format(0.01)}` : formatter.format(amount);
}

export function CurrencyPicker({ settings, theme }: {
  settings: CurrencySettings; theme: Theme;
}) {
  if (settings.status === "loading") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>正在读取币种设置…</Text>;
  }
  if (settings.status !== "ready") {
    return (
      <View style={controlRow}>
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>无法读取币种设置。</Text>
        <UsageButton label="重试" theme={theme} quiet onPress={() => { void settings.reload(); }} />
      </View>
    );
  }
  return (
    <View style={controlRow}>
      <UsageControls options={currencyOptions} value={settings.values.usageCurrency} theme={theme} label="费用显示币种"
        disabled={settings.saving} onSelect={(usageCurrency) => {
          if (usageCurrency !== settings.values.usageCurrency) {
            void settings.save({ ...settings.values, usageCurrency }, settings.revision);
          }
        }} />
      {settings.saveError && (
        <UsageButton label="币种设置保存失败 · 重新读取" theme={theme} quiet disabled={settings.saving}
          onPress={() => { void settings.reload(); }} />
      )}
    </View>
  );
}
