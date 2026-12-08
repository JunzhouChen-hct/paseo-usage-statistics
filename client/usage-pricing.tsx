import type { SettingsState } from "@getpaseo/plugin/client";
import { Modal, SettingsInput, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { exchangeRate, parseDecimal, type Currency } from "../shared/currency";
import { modelKey, modelPrice, type priceSettings, type ModelPrice, type UsageProvider } from "../shared/usage";
import { currencyNames, currencyOptions, type CurrencySettings } from "./usage-currency";
import { centeredRow, controlRow, UsageButton, UsageControls, type Theme } from "./usage-ui";

export type ModelTarget = Pick<ModelPrice, "provider" | "model"> & { label?: string };
type PricingSettings = SettingsState<typeof priceSettings.schema>;
type ReadySettings = Extract<PricingSettings, { status: "ready" }>;
type ReadyCurrencySettings = Extract<CurrencySettings, { status: "ready" }>;
type ModelCatalog = { models: readonly ModelTarget[]; loading: boolean; failed: boolean; retry: () => void };
const unrecognizedModels = new Set(["未知模型", "Tools/summaries"]);
const rateFields = [
  { key: "input", label: "未缓存输入", optional: false },
  { key: "output", label: "输出", optional: false },
  { key: "cached", label: "缓存读取", optional: true },
  { key: "written", label: "缓存写入", optional: true },
] as const;
type RateField = typeof rateFields[number]["key"];

export function PricingModal({ providers, catalog, settings, currencySettings, theme, target, onClose }: {
  providers: UsageProvider[];
  catalog: ModelCatalog;
  settings: PricingSettings;
  currencySettings: CurrencySettings;
  theme: Theme;
  target: ModelTarget | null;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState<{ target: ModelTarget; selecting: boolean } | null>(
    target ? { target, selecting: false } : null,
  );
  const [editingExchangeRate, setEditingExchangeRate] = useState(false);
  const [draftCurrency, setDraftCurrency] = useState<Currency | null>(null);
  const currency = draftCurrency ?? (settings.status === "ready" ? settings.values.currency : "USD");
  const symbol = currency === "CNY" ? "¥" : "$";
  const cnyPerUsd = currencySettings.status === "ready" ? currencySettings.values.cnyPerUsd : 1;
  const labelFor = (id: string) => providers.find((provider) => provider.id === id)?.label ?? id;
  const options = providers.filter(({ supported }) => supported);
  const models = catalog.models.filter(({ model }) => !unrecognizedModels.has(model));
  const firstProvider = options.find(({ id }) => models.some(({ provider }) => provider === id)) ?? options[0];

  function finishEditing() {
    setDraftCurrency(null);
    if (target) onClose();
    else setEditing(null);
  }

  function selectCurrency(next: Currency) {
    if (settings.status !== "ready" || settings.saving || currency === next) return;
    if (editing) setDraftCurrency(next);
    else void settings.save({ ...settings.values, currency: next }, settings.revision);
  }

  const selection = editing?.selecting ? editing.target : null;
  const modelOptions = selection ? models.filter(({ provider }) => provider === selection.provider)
    .map(({ model, label }) => ({ value: model, label: label || model }))
    .sort((left, right) => left.label.localeCompare(right.label)) : [];
  const placeholder = modelOptions.length > 0 ? "选择已识别的模型"
    : catalog.loading ? "正在读取模型…" : catalog.failed ? "模型列表读取失败" : "未识别到模型";
  const picker = selection && settings.status === "ready" && (
    <>
      <UsageControls label="供应商" theme={theme} value={selection.provider}
        onSelect={(provider) => {
          if (!settings.saving && provider !== selection.provider) {
            setEditing({ selecting: true, target: { provider, model: "" } });
          }
        }}
        options={options.map(({ id, label }) => ({ value: id, label }))} />
      <SettingsSelect label="模型" value={selection.model}
        options={[{ value: "", label: placeholder }, ...modelOptions]}
        disabled={settings.saving || !modelOptions.length}
        onValueChange={(model) => setEditing({ selecting: true, target: {
          provider: selection.provider, model, label: models.find((item) => item.provider === selection.provider && item.model === model)?.label,
        } })} />
      {catalog.failed && (
        <View style={controlRow}>
          <Text style={{ color: theme.colors.foregroundMuted }}>无法读取完整模型列表。</Text>
          <UsageButton label="重试" theme={theme} quiet disabled={catalog.loading || settings.saving} onPress={catalog.retry} />
        </View>
      )}
    </>
  );

  return (
    <Modal title="模型费率" open onOpenChange={(open) => { if (!open && !settings.saving && !currencySettings.saving) onClose(); }}>
      <Modal.Content>
        <View style={styles.currency}>
          <View style={controlRow}>
            {settings.status === "ready" && (
              <UsageControls options={currencyOptions} value={currency} label="模型费率币种" theme={theme}
                disabled={settings.saving} onSelect={selectCurrency} />
            )}
            {currencySettings.status === "ready" && !editingExchangeRate && (
              <UsageButton label={`汇率 ${cnyPerUsd}`} theme={theme} quiet disabled={settings.saving || currencySettings.saving}
                onPress={() => setEditingExchangeRate(true)} />
            )}
          </View>
          {settings.status === "ready" && (
            <Text style={{ color: theme.colors.foregroundMuted }}>币种适用于全部自定义费率。{editing && "保存后生效。"}</Text>
          )}
          {currencySettings.status === "ready" && editingExchangeRate && (
            <ExchangeRateEditor settings={currencySettings} theme={theme} disabled={settings.saving}
              onClose={() => setEditingExchangeRate(false)} />
          )}
        </View>
        {settings.status === "ready" ? editing ? (
          <PriceForm key={modelKey(editing.target.provider, editing.target.model)} theme={theme} target={editing.target}
            settings={settings} currency={currency} picker={picker} labelFor={labelFor} onBack={finishEditing} />
        ) : (
          <View style={styles.form}>
            <Text style={{ color: theme.colors.foregroundMuted }}>{currencyNames[currency]} / 百万 Token · {settings.values.prices.length} 个自定义模型</Text>
            {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
            {firstProvider && (
              <View style={controlRow}>
                <UsageButton label="添加模型费率" theme={theme}
                  onPress={() => setEditing({ selecting: true, target: { provider: firstProvider.id, model: "" } })} />
              </View>
            )}
            {settings.values.prices.map((price) => (
              <View key={modelKey(price.provider, price.model)} style={[styles.saved, { borderColor: theme.colors.border }]}>
                <View style={styles.name}>
                  <Text style={{ color: theme.colors.foreground }}>
                    {models.find((item) => item.provider === price.provider && item.model === price.model)?.label || price.model}
                  </Text>
                  <Text style={{ color: theme.colors.foregroundMuted }}>
                    {labelFor(price.provider)} · 输入 {symbol}{price.input} / 输出 {symbol}{price.output}
                  </Text>
                </View>
                <UsageButton label="编辑" theme={theme} onPress={() => setEditing({ selecting: false, target: {
                  ...price, label: models.find((item) => item.provider === price.provider && item.model === price.model)?.label,
                } })} />
              </View>
            ))}
          </View>
        ) : (
          <View style={styles.form}>
            <Text style={{ color: settings.status === "loading" ? theme.colors.foregroundMuted : theme.colors.statusDanger }}>
              {settings.status === "loading" ? "正在读取模型费率…" : "无法读取模型费率。"}
            </Text>
            {settings.status !== "loading" && <UsageButton label="重新读取" theme={theme} onPress={() => { void settings.reload(); }} />}
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}

function ExchangeRateEditor({ settings, theme, disabled, onClose }: {
  settings: ReadyCurrencySettings; theme: Theme; disabled: boolean; onClose: () => void;
}) {
  const [original] = useState(settings.values.cnyPerUsd);
  const [draft, setDraft] = useState(String(original));
  const [error, setError] = useState<string | null>(null);
  const locked = disabled || settings.saving;

  async function save() {
    const parsed = exchangeRate.safeParse(parseDecimal(draft));
    if (!parsed.success) {
      setError("请输入大于 0 的汇率。");
      return;
    }
    if (original !== settings.values.cnyPerUsd) {
      setError("汇率已更新，请取消后重新编辑。");
      return;
    }
    setError(null);
    if (await settings.save({ ...settings.values, cnyPerUsd: parsed.data }, settings.revision)) {
      onClose();
    } else {
      setError("汇率保存失败，请重试。");
      await settings.reload();
    }
  }

  return (
    <View style={styles.form}>
      <SettingsInput label="人民币汇率" hint="1 美元折合多少元人民币" initialValue={draft} disabled={locked}
        onChangeText={setDraft} />
      {error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{error}</Text>}
      <View style={controlRow}>
        <UsageButton label="保存汇率" theme={theme} selected disabled={locked} onPress={() => { void save(); }} />
        <UsageButton label="取消" theme={theme} quiet disabled={locked} onPress={onClose} />
      </View>
    </View>
  );
}

function PriceForm({ target, picker, settings, currency, theme, labelFor, onBack }: {
  target: ModelTarget;
  picker: ReactNode;
  settings: ReadySettings;
  currency: Currency;
  theme: Theme;
  labelFor: (id: string) => string;
  onBack: () => void;
}) {
  const { provider, model } = target;
  const sameModel = (price: ModelTarget) => price.provider === provider && price.model === model;
  const existing = settings.values.prices.find(sameModel);
  const [revision] = useState(settings.revision);
  const [rates, setRates] = useState<Partial<Record<RateField, string>>>({});
  const [error, setError] = useState<string | null>(null);

  async function persist(reset = false) {
    if (revision !== settings.revision) {
      setError("费率已在其他客户端更新。请返回后重新打开。");
      return;
    }
    const prices = settings.values.prices.filter((price) => !sameModel(price));
    if (!reset) {
      const entries = rateFields.map(({ key }) => {
        const draft = rates[key];
        const value = draft === undefined ? existing?.[key] : draft.trim() ? parseDecimal(draft) : undefined;
        return [key, value] as const;
      }).filter(([, value]) => value !== undefined);
      const parsed = modelPrice.safeParse({ ...Object.fromEntries(entries), provider, model });
      if (!parsed.success) {
        setError("请输入非负的十进制费率。输入和输出必填。");
        return;
      }
      prices.push(parsed.data);
    }
    setError(null);
    if (await settings.save({ currency: reset ? settings.values.currency : currency, prices }, revision)) {
      onBack();
    } else {
      setError("费率保存失败。请核对配置后重试。");
      await settings.reload();
    }
  }

  const muted = { color: theme.colors.foregroundMuted };
  return (
    <View style={styles.form}>
      <Text style={muted}>{currencyNames[currency]} / 百万 Token。缓存费率留空时沿用输入价，填 0 表示免费。</Text>
      {picker || (
        <View>
          <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{target.label || model}</Text>
          <Text style={muted}>{labelFor(provider)}</Text>
        </View>
      )}
      {rateFields.map(({ key, label, optional }) => (
        <SettingsInput key={key} label={label} initialValue={rates[key] ?? existing?.[key]?.toString() ?? ""}
          placeholder={optional ? "沿用输入价" : "例如 0.5"} disabled={settings.saving || !model}
          onChangeText={(text) => setRates((previous) => ({ ...previous, [key]: text }))} />
      ))}
      {(error || settings.saveError) && (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{error ?? settings.saveError}</Text>
      )}
      <View style={controlRow}>
        <UsageButton label="保存" theme={theme} selected disabled={settings.saving || !model} onPress={() => { void persist(); }} />
        {existing && <UsageButton label="恢复自动计价" theme={theme} disabled={settings.saving} onPress={() => { void persist(true); }} />}
        <UsageButton label="返回" theme={theme} disabled={settings.saving} onPress={onBack} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  currency: { gap: 10, marginBottom: 12 },
  form: { gap: 12 },
  saved: { ...centeredRow, gap: 12, borderTopWidth: 1, paddingTop: 10 },
  name: { flex: 1, gap: 3 },
});
