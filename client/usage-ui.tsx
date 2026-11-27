import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type PressableStateCallbackType } from "react-native";

export type Theme = PluginScreenProps["theme"];
export type RenderUsageToolbar = (refresh: {
  refreshing: boolean;
  disabled?: boolean;
  onRefresh: () => void;
}) => ReactNode;
export type PressableState = PressableStateCallbackType & { hovered?: boolean; focused?: boolean };
export const centeredRow = { flexDirection: "row", alignItems: "center" } as const;
export const baselineRow = { flexDirection: "row", alignItems: "baseline" } as const;
export const controlRow = { ...centeredRow, gap: 6, flexWrap: "wrap" } as const;

export function UsageButton({ label, theme, onPress, disabled, selected, role = "button", quiet = false }: {
  label: string;
  theme: Theme;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  role?: "button" | "tab";
  quiet?: boolean;
}) {
  const color = theme.colors;
  return (
    <Pressable accessibilityRole={role} accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed, hovered, focused }: PressableState) => [styles.button, {
        borderColor: focused || (selected && !quiet) ? color.accent : quiet ? "transparent" : color.border,
        backgroundColor: selected || (!disabled && (pressed || hovered || focused)) ? color.surface2 : quiet ? "transparent" : color.surface1,
        opacity: disabled ? 0.5 : 1,
      }]}>
      <Text style={{ color: selected === false ? color.foregroundMuted : color.foreground, fontWeight: selected ? "600" : "400", textAlign: "center" }}>{label}</Text>
    </Pressable>
  );
}

export function UsageControls<T extends string | number>({ options, value, onSelect, theme, label, disabled }: {
  options: readonly { value: T; label: string }[];
  value: T;
  onSelect: (value: T) => void;
  theme: Theme;
  label: string;
  disabled?: boolean;
}) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label}
      style={[styles.segments, { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border }]}>
      {options.map((option) => <UsageButton key={option.value} label={option.label} theme={theme}
        role="tab" quiet disabled={disabled} selected={value === option.value} onPress={() => onSelect(option.value)} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 34, paddingHorizontal: 10, paddingVertical: 6, alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 7 },
  segments: { ...controlRow, gap: 2, padding: 2, borderWidth: 1, borderRadius: 9, alignSelf: "flex-start" },
});
