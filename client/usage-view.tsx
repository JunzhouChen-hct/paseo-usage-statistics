import { useRpc, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { currencySettings, type Currency } from "../shared/currency";
import { modelKey, priceSettings, readUsage, syncPriceCatalog, totalRecords, totalTokens, USAGE_DAYS, type PricingSummary, type UsageDays, type UsageTotals } from "../shared/usage";
import { timeLabel } from "./quota-display";
import { CurrencyPicker, formatMoney } from "./usage-currency";
import { UsageMenu } from "./usage-menu";
import { PricingModal, type ModelTarget } from "./usage-pricing";
import { baselineRow, controlRow, UsageButton, UsageControls, type RenderUsageToolbar, type Theme } from "./usage-ui";

export type UsageMetric = "cost" | "tokens";
const HISTORY_REFRESH_MS = 5 * 60_000;
const USAGE_QUERY = "usage-with-model-pricing";
const MODEL_HISTORY_DAYS = USAGE_DAYS[USAGE_DAYS.length - 1];
const rangeLabel = (days: UsageDays) => days === 1 ? "24 小时" : `${days} 天`;
const BREAKDOWNS = [{ value: "model", label: "按模型" }, { value: "time", label: "按时间" }] as const;
const PROVIDER_COLORS = new Map([["codex", "#2da44e"], ["claude", "#d97757"], ["opencode", "#5b9bbd"], ["pi", "#4d9f8a"]]);
const TOKEN_UNITS = ["", "K", "M", "B", "T"];
const counts = new Intl.NumberFormat("zh-CN");
const percentages = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
type FormatCost = (usd: number) => string;
const reasonLabels = {
  missingModel: "缺少模型", missingUsage: "缺少输入或输出用量", unknownMode: "未知服务模式",
  missingModeRate: "缺少当前模式费率", missingRate: "未找到模型费率", ambiguousRate: "模型名称对应多个费率",
} as const;

function pricingReasons(pricing: PricingSummary) {
  const reasons = Object.entries(reasonLabels).flatMap(([key, label]) => {
    const count = pricing.reasons[key as keyof PricingSummary["reasons"]];
    return count ? [`${label} ${counts.format(count)} 条`] : [];
  });
  return reasons.join(" · ");
}

export function formatTokens(value: number) {
  let scaled = value;
  for (const unit of TOKEN_UNITS) {
    const digits = unit === "" || scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
    const rounded = Number(scaled.toFixed(digits));
    if (rounded < 1000 || unit === "T") return `${rounded}${unit}`;
    scaled /= 1000;
  }
  return counts.format(value);
}

function metricValue(totals: UsageTotals, metric: UsageMetric) {
  return metric === "cost" ? totals.usd : totalTokens(totals);
}

function metricLabel(totals: UsageTotals, metric: UsageMetric, formatCost: FormatCost) {
  if (metric === "tokens") return formatTokens(totalTokens(totals));
  return totals.priced > 0 || totalRecords(totals) === 0 ? formatCost(totals.usd) : "未计价";
}

function trendLabel(value: string, days: UsageDays) {
  return days === 1 ? value.slice(5).replace(", ", " ") + ":00" : value.slice(5);
}

function UsageSummary({ totals, metric, currency, formatCost, theme, hostLabel }: {
  totals: UsageTotals; metric: UsageMetric; currency: Currency; formatCost: FormatCost; theme: Theme; hostLabel: string;
}) {
  const colors = theme.colors;
  const muted = { color: colors.foregroundMuted, fontSize: 13 };
  const labels = metric === "tokens" ? [
    ["未缓存输入", totals.uncached], ["缓存读取", totals.cached], ["缓存写入", totals.written],
    ["输出", totals.output], ["其中推理", totals.reasoning],
  ] as const : [
    ["未缓存输入", totals.cost.input], ["缓存读取", totals.cost.cached], ["缓存写入", totals.cost.written],
    ["输出", totals.cost.output], ["其他", totals.cost.other],
  ] as const;
  const values = metric === "cost" && totals.cost.other === 0 ? labels.slice(0, 4) : labels;
  const unpriced = totalRecords(totals) - totals.priced;
  const activityCount = [
    totals.requests > 0 || !totals.turns ? `${counts.format(totals.requests)} 次请求` : null,
    totals.turns ? `${counts.format(totals.turns)} 个回合` : null,
  ].filter(Boolean).join(" · ");
  return (
    <>
      <Text style={muted}>{metric === "cost" ? `API 等价费用（${currency}）` : "总 Token"}</Text>
      <Text style={[styles.total, { color: colors.foreground }]}
        accessibilityLabel={metric === "tokens" ? `${counts.format(totalTokens(totals))} Token` : undefined}>
        {metricLabel(totals, metric, formatCost)}
      </Text>
      <Text style={muted}>{activityCount} · {hostLabel}</Text>
      {metric === "cost" && unpriced > 0 && (
        <Text style={muted}>{counts.format(unpriced)} {totals.turns ? "条记录缺少计价数据或适用费率" : "次请求缺少适用费率"}，未计入金额。</Text>
      )}
      {totals.turns > 0 && (
        <Text style={muted}>
          {metric === "tokens"
            ? "回合 Token 按 Paseo 上报统计。输入与缓存读取可能重叠，合计时取较大值。"
            : "回合费用采用上报金额或按可用的 Token 与自定义费率估算。"}
        </Text>
      )}
      {(metric === "tokens" || totals.priced > 0) && (
        <View style={controlRow}>
          {values.map(([label, value]) => (
            <View key={label} style={styles.stat}>
              <Text style={muted}>{label}</Text>
              <Text style={{ color: colors.foreground, fontVariant: ["tabular-nums"] }}
                accessibilityLabel={metric === "tokens" ? `${label} ${counts.format(value)} Token` : undefined}>
                {metric === "cost" ? formatCost(value) : formatTokens(value)}
              </Text>
            </View>
          ))}
        </View>
      )}
    </>
  );
}

export function UsageView({ host, theme, layout, metric, hostLabel, renderToolbar }: PluginScreenProps & {
  metric: UsageMetric;
  hostLabel: string;
  renderToolbar: RenderUsageToolbar;
}) {
  const [days, setDays] = useState<UsageDays>(7);
  const [hidden, setHidden] = useState<string[]>([]);
  const [breakdown, setBreakdown] = useState<"model" | "time">("model");
  const [selectedBucket, setSelectedBucket] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ target: ModelTarget | null } | null>(null);
  const currencyPreferences = useSettings(currencySettings);
  const pricePreferences = useSettings(priceSettings);
  const currency = currencyPreferences.status === "ready" ? currencyPreferences.values.usageCurrency : "USD";
  const cnyPerUsd = currencyPreferences.status === "ready" ? currencyPreferences.values.cnyPerUsd : 1;
  const formatCost = (usd: number) => formatMoney(usd, currency, cnyPerUsd);
  const labelForMetric = (totals: UsageTotals, selectedMetric = metric) => metricLabel(totals, selectedMetric, formatCost);
  const read = useRpc(readUsage);
  const syncCatalog = useRpc(syncPriceCatalog);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const settingsReady = pricePreferences.status !== "loading" && currencyPreferences.status !== "loading";
  const priceRevision = pricePreferences.status === "ready" ? pricePreferences.revision : pricePreferences.status;
  const rateKey = currencyPreferences.status === "ready" ? cnyPerUsd : currencyPreferences.status;
  const query = useQuery({
    queryKey: [USAGE_QUERY, host.id, days, timeZone, hidden, priceRevision, rateKey],
    queryFn: () => read({ days, timeZone, hiddenProviders: hidden }),
    enabled: settingsReady,
    staleTime: HISTORY_REFRESH_MS,
    refetchInterval: HISTORY_REFRESH_MS,
    placeholderData: keepPreviousData,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const modelHistory = useQuery({
    queryKey: [USAGE_QUERY, host.id, MODEL_HISTORY_DAYS, timeZone, [], priceRevision, rateKey],
    queryFn: () => read({ days: MODEL_HISTORY_DAYS, timeZone }),
    select: (usage) => usage.models,
    enabled: settingsReady && editor?.target === null,
    staleTime: HISTORY_REFRESH_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const sync = useMutation({
    mutationFn: () => syncCatalog({}),
    onSuccess: () => query.refetch(),
  });
  const report = query.data;
  const colors = theme.colors;
  const card = [styles.card, { borderColor: colors.border, backgroundColor: colors.surface1 }];
  const muted = { color: colors.foregroundMuted, fontSize: 13 };
  const heading = { color: colors.foreground, fontWeight: "600" as const };
  const providers = report?.providers ?? [];
  const supported = providers.filter(({ supported }) => supported);
  const unsupported = providers.filter(({ supported }) => !supported);
  const providerLabel = (id: string) => providers.find((provider) => provider.id === id)?.label ?? id;
  const providerColor = (id: string) => PROVIDER_COLORS.get(id) ?? colors.foreground;
  const visibleProviders = supported.filter(({ id }) => !hidden.includes(id));
  const allProvidersVisible = visibleProviders.length === supported.length;
  const providerMenuLabel = allProvidersVisible ? "全部供应商"
    : visibleProviders.length === 1 ? visibleProviders[0].label
    : visibleProviders.length > 1 ? `${visibleProviders.length} 个供应商` : "未选供应商";
  const ranked = [...(report?.models ?? [])].sort((a, b) =>
    metricValue(b.totals, metric) - metricValue(a.totals, metric) || totalTokens(b.totals) - totalTokens(a.totals));
  const peak = Math.max(1e-9, ...(report?.buckets.map(({ totals }) => metricValue(totals, metric)) ?? []));
  const active = report?.buckets.find(({ label }) => label === selectedBucket);
  const toggle = (id: string) => {
    setHidden((value) => value.includes(id) ? value.filter((other) => other !== id) : [...value, id].sort());
    setSelectedBucket(null);
  };

  return (
    <>
      {renderToolbar({ refreshing: query.isFetching, onRefresh: () => { void query.refetch(); } })}
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 28 }}>
        <View style={styles.page}>
          <View style={styles.filters}>
            <UsageMenu title="统计区间" label={rangeLabel(days)}
              icon="CalendarDays" theme={theme} items={USAGE_DAYS.map((value) => ({
                key: value, label: rangeLabel(value), checked: days === value,
                onSelect: () => { setDays(value); setSelectedBucket(null); },
              }))} />
            {supported.length > 0 && (
              <UsageMenu title="供应商筛选" label={providerMenuLabel} theme={theme} multiple items={[
                {
                  key: "all", label: "全部供应商", checked: allProvidersVisible,
                  onSelect: () => { setHidden(allProvidersVisible ? supported.map(({ id }) => id).sort() : []); setSelectedBucket(null); },
                },
                ...supported.map(({ id, label }, index) => ({
                  key: id, label, checked: !hidden.includes(id), color: providerColor(id), divider: index === 0,
                  onSelect: () => toggle(id),
                })),
              ]} />
            )}
            <View style={[controlRow, styles.pricing]}>
              <CurrencyPicker settings={currencyPreferences} theme={theme} />
              {metric === "cost" && (
                <UsageButton label="模型费率" theme={theme} quiet disabled={!report} onPress={() => setEditor({ target: null })} />
              )}
            </View>
          </View>
          {unsupported.length > 0 && (
            <Text style={muted}>{unsupported.map(({ label }) => label).join("、")} 已启用，等待 Paseo 回合上报可统计的用量。</Text>
          )}
          {query.isPending && <Text style={muted}>正在读取当前主机的会话用量…</Text>}
          {query.isError && <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>用量读取失败，请重试。</Text>}
          {report && !query.isPlaceholderData && (
            <>
              <View style={card}>
                <UsageSummary totals={report.totals} metric={metric} currency={currency} formatCost={formatCost} theme={theme} hostLabel={hostLabel} />
              </View>
              {totalRecords(report.totals) > 0 ? (
                <>
                  <View style={card}>
                    <Text style={heading}>{days === 1 ? "每小时" : "每日"}{metric === "cost" ? "费用" : " Token"}</Text>
                    <View style={[styles.chart, { borderColor: colors.border, gap: report.buckets.length > 40 ? 1 : 2 }]}>
                      {report.buckets.map(({ label, totals, byProvider }) => (
                        <Pressable key={label} accessibilityRole="button"
                          accessibilityLabel={`${trendLabel(label, days)} ${labelForMetric(totals)}`}
                          accessibilityState={{ selected: selectedBucket === label }}
                          onHoverIn={() => setSelectedBucket(label)}
                          onFocus={() => setSelectedBucket(label)}
                          onPress={() => setSelectedBucket(label)}
                          style={[styles.bucket, {
                            backgroundColor: selectedBucket === label ? colors.surface2 : "transparent",
                          }]}
                        >
                          {report.byProvider.map(({ id }) => {
                            const part = byProvider.find((item) => item.id === id);
                            const value = metric === "cost" ? part?.usd : part?.tokens;
                            return value ? <View key={id} style={{
                              height: `${100 * value / peak}%`, backgroundColor: providerColor(id),
                            }} /> : null;
                          })}
                        </Pressable>
                      ))}
                    </View>
                    <View style={[styles.between, baselineRow]}>
                      <Text style={muted}>{trendLabel(report.buckets[0]?.label ?? "", days)}</Text>
                      <Text style={muted}>{trendLabel(report.buckets[report.buckets.length - 1]?.label ?? "", days)}</Text>
                    </View>
                    {active && (
                      <View style={[styles.between, baselineRow]}>
                        <Text style={muted}>{active.label}{days === 1 ? ":00" : ""}</Text>
                        <Text style={heading}>{labelForMetric(active.totals)}</Text>
                      </View>
                    )}
                  </View>
                  <View style={card}>
                    <Text style={heading}>供应商</Text>
                    {report.byProvider.filter(({ totals }) => totalRecords(totals) > 0).map(({ id, totals }) => {
                      const overall = metricValue(report.totals, metric);
                      const ratio = overall > 0 ? metricValue(totals, metric) / overall : 0;
                      return (
                        <View key={id} style={[styles.provider, styles.rule, { borderColor: colors.border }]}>
                          <View style={styles.between}>
                            <View style={controlRow}>
                              <View style={[styles.dot, { backgroundColor: providerColor(id) }]} />
                              <Text style={heading}>{providerLabel(id)}</Text>
                            </View>
                            <Text style={heading}>{labelForMetric(totals)}</Text>
                          </View>
                          <View style={[styles.share, { backgroundColor: colors.surface2 }]}>
                            <View style={{ width: `${100 * Math.min(1, ratio)}%`, backgroundColor: providerColor(id) }} />
                          </View>
                          <Text style={muted}>
                            {overall > 0 && `占 ${percentages.format(ratio)} · `}
                            {labelForMetric(totals, metric === "cost" ? "tokens" : "cost")}{metric === "cost" && " Token"}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                  <View style={card}>
                    <View style={styles.between}>
                      <Text style={heading}>明细</Text>
                      <UsageControls options={BREAKDOWNS} value={breakdown} onSelect={setBreakdown} theme={theme} label="明细分组" />
                    </View>
                    {breakdown === "model" ? ranked.map(({ provider, model, label, totals, pricing }) => (
                      <View key={modelKey(provider, model)} style={[styles.between, baselineRow, styles.rule, { borderColor: colors.border }]}>
                        <View style={styles.model}>
                          <Text selectable style={{ color: colors.foreground }}>{label || model}</Text>
                          <Text style={muted}>{providerLabel(provider)} · {labelForMetric(totals, metric === "cost" ? "tokens" : "cost")}</Text>
                          {metric === "cost" && pricingReasons(pricing) !== "" && (
                            <Text style={muted}>未计价：{pricingReasons(pricing)}</Text>
                          )}
                        </View>
                        <View style={styles.figures}>
                          <Text style={[heading, styles.figure]}>{labelForMetric(totals)}</Text>
                          {metric === "cost" && totals.priced < totalRecords(totals) && (
                            <UsageButton label={totals.priced ? "部分未计价 · 设置" : "设置费率"} theme={theme} quiet
                              onPress={() => setEditor({ target: { provider, model, label } })} />
                          )}
                        </View>
                      </View>
                    )) : [...report.buckets].reverse().filter(({ totals }) => totalRecords(totals) > 0).map(({ label, totals }) => (
                      <View key={label} style={[styles.between, baselineRow, styles.rule, { borderColor: colors.border }]}>
                        <Text style={heading}>{label}{days === 1 ? ":00" : ""}</Text>
                        <View style={styles.figures}>
                          <Text style={[heading, styles.figure]}>{labelForMetric(totals)}</Text>
                          <Text style={[muted, styles.figure]}>{labelForMetric(totals, metric === "cost" ? "tokens" : "cost")}</Text>
                        </View>
                      </View>
                    ))}
                  </View>
                </>
              ) : <Text style={muted}>{report.byProvider.length ? "这个区间没有可统计的用量记录。" : "请选择有统计来源的供应商。"}</Text>}
              {report.skippedFiles + report.skippedRecords > 0 && (
                <Text style={muted}>有 {report.skippedFiles} 个文件读取失败、{report.skippedRecords} 条计数无法核对。统计可能不完整。</Text>
              )}
              {metric === "cost" && report.invalidPrices && (
                <Text style={{ color: colors.statusDanger }}>自定义费率无法读取，当前按自动费率估算。</Text>
              )}
              {metric === "cost" && (
                <View style={controlRow}>
                  <Text style={muted}>
                    {report.priceCatalog.version === null ? "自动费率：尚未同步，使用内置费率"
                      : `自动费率：Agent Speed v${report.priceCatalog.version} · 价格表 ${report.priceCatalog.updated} · 同步 ${timeLabel(report.priceCatalog.syncedAt!)}`}
                    {report.priceCatalog.error ? ` · ${report.priceCatalog.error}` : ""}
                    {sync.isError ? " · 同步请求失败" : ""}
                  </Text>
                  <UsageButton label={sync.isPending ? "正在同步" : "同步费率"} theme={theme} quiet disabled={sync.isPending}
                    onPress={() => sync.mutate()} />
                </View>
              )}
              {metric === "cost" && <Text style={muted}>按会话记录及 API 费率估算。订阅或网关收费以对应账单为准。</Text>}
              <Text style={muted}>最近统计 {timeLabel(report.observedAt)}</Text>
            </>
          )}
        </View>
      </ScrollView>
      {editor && (
        <PricingModal target={editor.target} providers={providers} settings={pricePreferences} currencySettings={currencyPreferences} theme={theme}
          catalog={{
            models: modelHistory.data ?? report?.models ?? [],
            loading: modelHistory.isFetching,
            failed: modelHistory.isError,
            retry: () => { void modelHistory.refetch(); },
          }}
          onClose={() => setEditor(null)} />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 900, alignSelf: "center", gap: 16 },
  filters: { ...controlRow, gap: 10 },
  pricing: { marginLeft: "auto" },
  between: { ...controlRow, justifyContent: "space-between", gap: 10 },
  card: { gap: 10, borderRadius: 12, borderWidth: 1, padding: 15 },
  total: { fontSize: 29, fontWeight: "700", fontVariant: ["tabular-nums"] },
  stat: { flexGrow: 1, minWidth: 85, paddingTop: 8, gap: 3 },
  chart: { flexDirection: "row", height: 125, borderBottomWidth: 1 },
  bucket: { flex: 1, minWidth: 0, justifyContent: "flex-end", overflow: "hidden" },
  model: { flex: 1, minWidth: 105, gap: 3 },
  provider: { gap: 6 },
  share: { height: 4, flexDirection: "row", borderRadius: 4, overflow: "hidden" },
  rule: { borderTopWidth: 1, paddingTop: 9 },
  figures: { alignItems: "flex-end", gap: 4 },
  figure: { textAlign: "right" },
  dot: { width: 9, height: 9, borderRadius: 9 },
});
