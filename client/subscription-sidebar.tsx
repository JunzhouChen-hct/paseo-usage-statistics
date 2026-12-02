import { useSettings, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { displaySettings } from "../shared/display-settings";
import codexSvg from "./codex.svg";
import { quotaDisplay } from "./quota-display";
import { useQuotaClock, useSubscriptionReport } from "./subscription-report";
import { centeredRow, type PressableState } from "./usage-ui";

const codexIcon = { svg: codexSvg };

export function SubscriptionSidebar({
  currentScreen, host, openScreen, screenId, theme,
}: PluginSidebarItemProps & { screenId: string }) {
  const query = useSubscriptionReport(host.id);
  const settings = useSettings(displaySettings);
  const now = useQuotaClock();
  const active = currentScreen?.screenId === screenId;
  const open = () => openScreen({ screenId });
  const report = query.data;
  const weekly = report?.windows.find((window) => window.kind === "weekly");
  if (!report || !weekly) return <SidebarRow icon={codexIcon} active={active} onPress={open} />;

  const workSchedule = settings.status === "ready" ? settings.values.workSchedule : undefined;
  const { pace, remaining } = quotaDisplay(weekly, undefined, Math.max(now, report.observedAt), workSchedule);
  const percent = `${Math.round(remaining)}%`;
  const label = `Codex 周额度剩余 ${percent}${pace === null ? "" : `，匀速应剩 ${pace}%`}`;
  const colors = theme.colors;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="打开 Codex 订阅详情"
      accessibilityState={{ selected: active }}
      onPress={open}
      style={({ hovered, focused, pressed }: PressableState) => [
        styles.row,
        (active || hovered || focused || pressed) && { backgroundColor: colors.surface2 },
      ]}
    >
      <Icon icon={codexIcon} size={16} color={colors.foregroundMuted} />
      <View style={styles.meter}>
        <View style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={[styles.fill, { width: `${remaining}%`, backgroundColor: colors.foregroundMuted }]} />
        </View>
        {pace !== null && (
          <View style={[styles.pace, { left: `${pace}%`, backgroundColor: colors.foreground, borderColor: colors.surface0 }]} />
        )}
      </View>
      <Text style={[styles.percent, { color: colors.foreground }]}>{percent}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { ...centeredRow, minHeight: 28, paddingHorizontal: 8, borderRadius: 8, gap: 8 },
  meter: { flex: 1, minWidth: 0, height: 8, justifyContent: "center" },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 3, opacity: 0.55 },
  pace: { position: "absolute", width: 4, top: -1, bottom: -1, borderWidth: 1, borderRadius: 2, transform: [{ translateX: -2 }] },
  percent: { flexShrink: 0, fontSize: 13, fontVariant: ["tabular-nums"] },
});
