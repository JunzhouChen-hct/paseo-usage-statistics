import { useRpc, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { displaySettings } from "../shared/display-settings";
import { revealAccountEmail, redeemCredit } from "../shared/subscription";
import { countdown, quotaDisplay, resetTimeLabel, timeLabel, type QuotaDisplay, type QuotaWindow } from "./quota-display";
import { redemptionMutationKey, useQuotaClock, useSubscriptionReport } from "./subscription-report";
import { baselineRow, centeredRow, UsageControls, type PressableState, type RenderUsageToolbar, type Theme } from "./usage-ui";
import { UsageView, type UsageMetric } from "./usage-view";

const MAX_HATCH_LINES = 36;
const HIDDEN_IDENTITY = "********";
type Metric = UsageMetric | "limits";
const metrics = [
  { value: "limits", label: "额度" },
  { value: "cost", label: "费用" },
  { value: "tokens", label: "Token" },
] as const;
const errorText = (error: unknown) => error instanceof Error ? error.message : "请求失败，请重试。";

const paceLabels = { fast: "消耗偏快", even: "接近匀速", slow: "消耗偏慢" };

const outcomeText = {
  reset: "已使用 1 张重置卡。",
  alreadyRedeemed: "这次兑换已完成，未再次消耗重置卡。",
  nothingToReset: "当前没有可以重置的额度。",
  noCredit: "当前没有可用的重置卡。",
  stale: "额度或账号已变化。核对刷新后的卡数，再重新确认。",
  busy: "已有一次兑换正在进行。",
};

function Action({ label, theme, onPress, disabled = false, primary = false }: {
  label: string; theme: Theme; onPress: () => void; disabled?: boolean; primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered, focused }: PressableState) => {
        const highlighted = !disabled && (pressed || hovered || focused);
        return [styles.action, {
          borderColor: primary || highlighted ? theme.colors.accent : theme.colors.border,
          backgroundColor: highlighted ? theme.colors.surface2 : theme.colors.surface1,
          opacity: disabled ? 0.45 : pressed ? 0.65 : 1,
        }];
      }}
    >
      <Text style={{ color: primary ? theme.colors.accent : theme.colors.foreground, fontWeight: "600", textAlign: "center" }}>{label}</Text>
    </Pressable>
  );
}

function Quota({ window, view, theme, now, cardCount, onPress }: {
  window: QuotaWindow; view: QuotaDisplay; theme: Theme; now: number; cardCount: number | undefined; onPress: () => void;
}) {
  const label = `${Math.round(view.remaining)}%`;
  const countdownText = view.resetsAt === null ? "重置时间未知" : countdown(view.resetsAt, now);
  const tint = view.paceStatus === "fast" ? theme.colors.statusWarning : theme.colors.accent;
  const recoveryWidth = view.recovery ?? 0;
  const hatchLines = Math.ceil((MAX_HATCH_LINES * recoveryWidth) / 100);
  const creditLabel = cardCount === undefined ? "" : `，重置卡 ${cardCount} 张`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${window.label}剩余 ${label}，${countdownText}${creditLabel}，查看详情`}
      onPress={onPress}
      style={({ pressed, hovered, focused }: PressableState) => {
        const highlighted = pressed || hovered || focused;
        return [styles.quota, {
          borderColor: highlighted ? theme.colors.accent : theme.colors.border,
          backgroundColor: highlighted ? theme.colors.surface2 : theme.colors.surface1,
          opacity: pressed ? 0.8 : 1,
        }];
      }}
    >
      <View style={styles.between}>
        <View style={styles.quotaHeading}>
          <Text style={[styles.quotaTitle, { color: theme.colors.foreground }]}>{window.label}</Text>
          <View style={styles.quotaSummary}>
            <Text style={[styles.percentage, { color: theme.colors.foreground }]}>{label}</Text>
            <Text style={{ color: theme.colors.foregroundMuted }}>剩余</Text>
            {view.paceStatus && (
              <Text style={{ color: tint, fontSize: 12 }}>{paceLabels[view.paceStatus]}</Text>
            )}
          </View>
        </View>
        <View style={[styles.inline, { justifyContent: "flex-end" }]}>
          {cardCount !== undefined && (
            <>
              <Icon name="Ticket" size={15} color={theme.colors.foregroundMuted} />
              <Text style={{ color: theme.colors.foregroundMuted }}>{cardCount}</Text>
            </>
          )}
          <Icon name="ChevronRight" size={17} color={theme.colors.foregroundMuted} />
        </View>
      </View>
      <View style={[styles.track, { backgroundColor: theme.colors.border }]}>
        <View style={[styles.progress, { left: 0, width: `${view.remaining}%`, backgroundColor: tint }]} />
        {recoveryWidth > 0 && (
          <View style={[styles.progress, styles.recovery, { right: 0, width: `${recoveryWidth}%` }]}>
            {Array.from({ length: hatchLines }, (_, line) => (
              <View key={line} style={[styles.hatch, {
                left: `${((line + 0.5) * 100) / hatchLines}%`, backgroundColor: tint,
              }]} />
            ))}
          </View>
        )}
        {view.pace !== null && (
          <View style={[styles.paceMark, { left: `${Math.min(99.5, view.pace)}%`, backgroundColor: theme.colors.foreground }]} />
        )}
      </View>
      <View style={[styles.between, styles.wrap]}>
        <View style={styles.inline}>
          <Icon name="RotateCcw" size={13} color={theme.colors.foregroundMuted} />
          <Text style={{ color: theme.colors.foregroundMuted }}>
            {view.resetsAt !== null && view.resetsAt > now ? `${countdownText}后重置` : countdownText}
          </Text>
        </View>
        {view.recovery !== null && view.recovery > 0 && (
          <Text style={{ color: theme.colors.foregroundMuted }}>预计恢复 +{Math.round(view.recovery)}%</Text>
        )}
      </View>
      {view.blocked && (
        <Text style={{ color: theme.colors.statusWarning }}>每周额度已用尽，5 小时额度暂不可用。</Text>
      )}
    </Pressable>
  );
}

function DetailRow({ label, value, theme }: { label: string; value: string; theme: Theme }) {
  return (
    <View style={styles.detailRow}>
      <Text style={[styles.detailLabel, { color: theme.colors.foregroundMuted }]}>{label}</Text>
      <Text style={[styles.detailValue, { color: theme.colors.foreground }]}>{value}</Text>
    </View>
  );
}

function ToolbarButton({ label, icon, theme, onPress, disabled = false, busy = false }: {
  label: string; icon: string; theme: Theme; onPress: () => void; disabled?: boolean; busy?: boolean;
}) {
  const { colors } = theme;
  const unavailable = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: unavailable }}
      disabled={unavailable}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed, hovered, focused }: PressableState) => {
        const highlighted = !unavailable && (pressed || hovered || focused);
        return [styles.toolbarButton, {
          borderColor: focused ? colors.accent : "transparent",
          backgroundColor: highlighted ? colors.surface2 : "transparent",
          opacity: disabled ? 0.5 : 1,
        }];
      }}
    >
      {busy
        ? <ActivityIndicator size="small" color={colors.foregroundMuted} />
        : <Icon name={icon} size={17} color={colors.foreground} />}
    </Pressable>
  );
}

type SubscriptionScreenProps = PluginScreenProps & { onOpenSettings: () => void };

export function SubscriptionScreen(props: SubscriptionScreenProps) {
  return <HostScreen key={props.host.id} {...props} />;
}

function HostScreen({ onOpenSettings, ...props }: SubscriptionScreenProps) {
  const { layout, theme } = props;
  const colors = theme.colors;
  const [metric, setMetric] = useState<Metric>("limits");
  const [showIdentity, setShowIdentity] = useState(false);
  const hostLabel = showIdentity ? props.host.label : HIDDEN_IDENTITY;
  const renderToolbar: RenderUsageToolbar = ({ refreshing, disabled, onRefresh }) => (
    <View style={{ paddingHorizontal: layout.compact ? 16 : 28, paddingTop: 12 }}>
      <View style={[styles.page, styles.toolbar]}>
        <View style={styles.tabs}>
          <UsageControls options={metrics} value={metric} onSelect={setMetric} theme={theme} label="用量" />
        </View>
        <View style={styles.toolbarActions}>
          <ToolbarButton label="打开用量统计设置" icon="Settings" theme={theme} onPress={onOpenSettings} />
          <ToolbarButton
            label={showIdentity ? "隐藏主机名和邮箱" : "显示主机名和完整邮箱"}
            icon={showIdentity ? "EyeOff" : "Eye"}
            theme={theme}
            onPress={() => setShowIdentity((visible) => !visible)}
          />
          <ToolbarButton
            label={refreshing ? "正在刷新" : "刷新"}
            icon="RefreshCw"
            theme={theme}
            busy={refreshing}
            disabled={disabled}
            onPress={onRefresh}
          />
        </View>
      </View>
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      {metric === "limits"
        ? <HostSubscription {...props} hostLabel={hostLabel} showIdentity={showIdentity} renderToolbar={renderToolbar} />
        : <UsageView {...props} hostLabel={hostLabel} metric={metric} renderToolbar={renderToolbar} />}
    </View>
  );
}

function HostSubscription({ host, theme, layout, hostLabel, showIdentity, renderToolbar }: PluginScreenProps & {
  hostLabel: string;
  showIdentity: boolean;
  renderToolbar: RenderUsageToolbar;
}) {
  const redeem = useRpc(redeemCredit);
  const readEmail = useRpc(revealAccountEmail);
  const settings = useSettings(displaySettings);
  const now = useQuotaClock();
  const [selection, setSelection] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [spentToken, setSpentToken] = useState<string | null>(null);
  const query = useSubscriptionReport(host.id);
  const mutation = useMutation({
    mutationKey: redemptionMutationKey(host.id),
    mutationFn: (token: string) => redeem({ token }),
    retry: false,
    onSuccess: async ({ outcome }, token) => {
      if (outcome === "reset" || outcome === "alreadyRedeemed") setSpentToken(token);
      await query.refetch();
    },
  });
  const report = query.data;
  const emailQuery = useQuery({
    queryKey: ["codex-subscription", host.id, "account-email", report?.observedAt, showIdentity],
    queryFn: () => readEmail({}),
    enabled: showIdentity && report?.hasAccountEmail === true,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const showMonthly = settings.status === "ready" && settings.values.showMonthly;
  const workSchedule = settings.status === "ready" ? settings.values.workSchedule : undefined;
  const email = showIdentity ? (emailQuery.isPending ? "正在读取邮箱…" : emailQuery.data?.email ?? "邮箱暂不可用") : HIDDEN_IDENTITY;
  const visibleWindows = report?.windows.filter((window) => window.kind !== "monthly" || showMonthly) ?? [];
  const credits = report?.credits;
  const token = credits?.redeemToken;
  const busy = query.isFetching || mutation.isPending;
  const selected = visibleWindows.find((window) => window.id === selection);
  const weekly = report?.windows.find((window) => window.kind === "weekly" && window.remaining === 0);
  const time = Math.max(now, report?.observedAt ?? 0);
  const detail = selected ? quotaDisplay(selected, weekly, time, workSchedule) : null;
  const detailsOpen = Boolean(report && (selection === "credits" || selected));

  function closeDetails() {
    setSelection(null);
    setConfirming(null);
  }

  const redemptionStatus = (
    <>
      {mutation.isPending && <Text style={{ color: theme.colors.foregroundMuted }}>正在核对兑换和余额…</Text>}
      {mutation.data && !mutation.isPending && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>{outcomeText[mutation.data.outcome]}</Text>}
      {mutation.isError && <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{errorText(mutation.error)}</Text>}
      {token && token === spentToken && <Text style={{ color: theme.colors.foregroundMuted }}>余额尚未更新，请稍后刷新。</Text>}
    </>
  );

  return (
    <>
      {renderToolbar({
        refreshing: query.isFetching,
        disabled: mutation.isPending,
        onRefresh: () => { void query.refetch(); },
      })}
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 28 }}>
      <View style={styles.page}>
        <View style={styles.account}>
          <Text style={[styles.title, { color: theme.colors.foreground }]}>Codex</Text>
          <Text style={{ color: theme.colors.foregroundMuted }}>{[report?.plan, hostLabel].filter(Boolean).join(" · ")}</Text>
          {report?.hasAccountEmail && <Text style={{ color: theme.colors.foregroundMuted }}>邮箱 {email}</Text>}
        </View>

        {query.isPending && !query.isError && <Text style={{ color: theme.colors.foregroundMuted }}>正在查询订阅额度…</Text>}
        {query.isError && <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{errorText(query.error)}</Text>}
        {report && (
          <>
            <View style={styles.windows}>
              {visibleWindows.map((window) => (
                <Quota
                  key={window.id}
                  window={window}
                  view={quotaDisplay(window, weekly, time, workSchedule)}
                  theme={theme}
                  now={time}
                  cardCount={credits?.available}
                  onPress={() => setSelection(window.id)}
                />
              ))}
              {visibleWindows.length === 0 && (
                <Text style={{ color: theme.colors.foregroundMuted }}>
                  {report.windows.length === 0 ? "Codex 未返回可显示的额度。" : settings.status === "loading" ? "正在读取显示设置…" : "月度用量已隐藏。"}
                  {credits && credits.available > 0 && settings.status !== "loading" && (
                    <Text accessibilityRole="link" onPress={() => setSelection("credits")} style={{ color: theme.colors.accent }}>
                      {" 查看重置卡"}
                    </Text>
                  )}
                </Text>
              )}
            </View>
            {!detailsOpen && redemptionStatus}
            <Text style={{ color: theme.colors.foregroundMuted }}>最近读取 {timeLabel(report.observedAt)}</Text>
          </>
        )}
      </View>
      </ScrollView>
      <Modal title={selected?.label ?? "Codex 重置卡"} open={detailsOpen} onOpenChange={(open) => {
        if (!open) closeDetails();
      }}>
        <Modal.Content>
          <View style={styles.details}>
            {report?.hasAccountEmail && <DetailRow label="邮箱" value={email} theme={theme} />}
            <DetailRow label="套餐" value={report?.plan ?? "未知"} theme={theme} />
            <DetailRow label="主机" value={hostLabel} theme={theme} />
          </View>
          {detail && (
            <View style={[styles.details, styles.divided, { borderColor: theme.colors.border }]}>
              <DetailRow label="剩余" value={`${Math.round(detail.remaining)}%`} theme={theme} />
              <DetailRow label="重置时间" value={detail.resetsAt === null
                ? "未知"
                : `${resetTimeLabel(detail.resetsAt, time)} · ${detail.resetsAt > time ? "还需 " : ""}${countdown(detail.resetsAt, time)}`} theme={theme} />
              <DetailRow label="匀速进度" value={detail.pace === null
                ? detail.blocked ? "每周额度已用尽" : selected?.durationMins === null ? "未报告周期长度"
                  : detail.resetsAt !== null && detail.resetsAt > time ? "本周期未覆盖工作时间" : "等待新的额度周期"
                : `此时应剩余 ${detail.pace}% · ${paceLabels[detail.paceStatus ?? "even"]}`} theme={theme} />
              <DetailRow label="预计恢复" value={detail.recovery === null ? "等待新的额度读数" : `+${Math.round(detail.recovery)}%（到重置时间，按此账号额度计算）`} theme={theme} />
            </View>
          )}
          <View style={[styles.details, styles.divided, { borderColor: theme.colors.border }]}>
            <View style={[styles.between, styles.wrap]}>
              <View style={styles.quotaHeading}>
                <Text style={[styles.quotaTitle, { color: theme.colors.foreground }]}>重置卡</Text>
                <Text style={{ color: theme.colors.foregroundMuted }}>
                  {credits ? `已存 ${credits.available} 张${credits.expiresAt ? ` · ${credits.expiresAt > time ? `${countdown(credits.expiresAt, time)}后到期` : "到期时间已过，请刷新"}` : ""}` : "此账号未报告重置卡"}
                </Text>
              </View>
              {token && token !== spentToken && confirming !== token && (
                <Action label="使用重置" primary disabled={busy} theme={theme} onPress={() => setConfirming(token)} />
              )}
            </View>
            {credits && credits.available > 0 && !token && (
              <Text style={{ color: theme.colors.foregroundMuted }}>Codex 未返回足够的账号或卡片信息，当前无法确认兑换目标。</Text>
            )}
            {token && confirming === token && (
              <View style={styles.details}>
                <Text style={{ color: theme.colors.foreground }}>确认消耗 1 张重置卡？哪些额度可重置由 Codex 决定。</Text>
                <View style={styles.actions}>
                  <Action label="取消" theme={theme} onPress={() => setConfirming(null)} />
                  <Action label="确认使用" primary disabled={busy} theme={theme} onPress={() => {
                    setConfirming(null);
                    mutation.mutate(token);
                  }} />
                </View>
              </View>
            )}
            {detailsOpen && redemptionStatus}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 900, alignSelf: "center", gap: 20 },
  toolbar: { ...centeredRow, justifyContent: "space-between", gap: 8 },
  tabs: { flex: 1, minWidth: 0 },
  toolbarActions: { ...centeredRow, gap: 4 },
  toolbarButton: { width: 36, height: 34, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 7, borderWidth: 1 },
  account: { gap: 5 },
  title: { fontSize: 24, fontWeight: "700" },
  between: { ...centeredRow, justifyContent: "space-between", gap: 12 },
  inline: { ...centeredRow, gap: 7 },
  wrap: { flexWrap: "wrap" },
  windows: { gap: 10 },
  quota: { borderWidth: 1, borderRadius: 12, padding: 15, gap: 10 },
  quotaHeading: { flexShrink: 1, gap: 4 },
  quotaTitle: { fontSize: 16, fontWeight: "600", flexShrink: 1 },
  quotaSummary: { ...baselineRow, flexWrap: "wrap", gap: 7 },
  percentage: { fontSize: 28, fontWeight: "700", fontVariant: ["tabular-nums"] },
  track: { height: 12, borderRadius: 5, overflow: "hidden" },
  progress: { position: "absolute", top: 0, bottom: 0 },
  recovery: { overflow: "hidden" },
  hatch: { position: "absolute", width: 1, top: -3, bottom: -3, transform: [{ rotate: "35deg" }], opacity: 0.55 },
  paceMark: { position: "absolute", width: 2, top: 0, bottom: 0 },
  details: { gap: 10 },
  divided: { borderTopWidth: 1, paddingTop: 12 },
  detailRow: { ...baselineRow, gap: 12 },
  detailLabel: { width: 72, flexShrink: 0 },
  detailValue: { flex: 1, minWidth: 0, fontWeight: "500" },
  actions: { ...centeredRow, justifyContent: "flex-end", gap: 8, flexWrap: "wrap" },
  action: { minHeight: 38, justifyContent: "center", alignItems: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1 },
});
