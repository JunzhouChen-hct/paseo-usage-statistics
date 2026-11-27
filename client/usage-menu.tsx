import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { centeredRow, type PressableState, type Theme } from "./usage-ui";

type MenuItem = {
  key: string | number;
  label: string;
  checked: boolean;
  color?: string;
  divider?: boolean;
  onSelect: () => void;
};

const INSET = 8;
const MENU_WIDTH = 216;
const MENU_MAX_HEIGHT = 304;

export function UsageMenu({ title, label, icon, theme, items, multiple = false }: {
  title: string;
  label: string;
  icon?: string;
  theme: Theme;
  items: MenuItem[];
  multiple?: boolean;
}) {
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<{ x: number; bottom: number } | null>(null);
  const { width, height } = useWindowDimensions();
  const colors = theme.colors;
  const close = () => setAnchor(null);
  const menuWidth = Math.min(MENU_WIDTH, width - INSET * 2);
  const left = Math.max(INSET, Math.min(anchor?.x ?? INSET, width - menuWidth - INSET));
  const top = Math.max(INSET, Math.min((anchor?.bottom ?? 0) + 5, height - 96));
  const menuHeight = Math.min(MENU_MAX_HEIGHT, height - top - INSET);

  return (
    <View ref={trigger} collapsable={false} style={styles.anchor}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${title}，${label}`}
        accessibilityState={{ expanded: anchor !== null }} onPress={() => {
          trigger.current?.measureInWindow((x, y, measuredWidth, measuredHeight) => {
            if (measuredWidth > 0) setAnchor({ x, bottom: y + measuredHeight });
          });
        }}
        style={({ hovered, focused, pressed }: PressableState) => [styles.trigger, {
          backgroundColor: anchor || hovered || focused || pressed ? colors.surface2 : "transparent",
        }]}>
        {icon && <Icon name={icon} size={15} color={colors.foregroundMuted} />}
        <Text numberOfLines={1} style={{ color: colors.foreground, flexShrink: 1 }}>{label}</Text>
        <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
      </Pressable>
      {anchor && (
        <Modal transparent animationType="none" onRequestClose={close}>
          <View style={styles.overlay} accessibilityViewIsModal onAccessibilityEscape={close}>
            <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={close} />
            <View style={[styles.menu, { top, left, width: menuWidth, backgroundColor: colors.surface1, borderColor: colors.border }]}>
              <ScrollView accessibilityLabel={title} style={{ maxHeight: menuHeight }} contentContainerStyle={styles.items}>
                {items.map(({ key, label: itemLabel, checked, color, divider, onSelect }) => (
                  <View key={key}>
                    {divider && <View style={[styles.divider, { backgroundColor: colors.border }]} />}
                    <Pressable accessibilityRole={multiple ? "checkbox" : "radio"} accessibilityState={{ checked }}
                      onPress={() => { if (!multiple) close(); onSelect(); }}
                      style={({ hovered, focused, pressed }: PressableState) => [styles.item, {
                        backgroundColor: hovered || focused || pressed ? colors.surface2 : "transparent",
                      }]}>
                      <View style={styles.mark}>
                        {checked && <Icon name="Check" size={16} color={colors.accent} />}
                      </View>
                      {color && <View style={[styles.dot, { backgroundColor: color }]} />}
                      <Text style={{ color: colors.foreground, flex: 1 }}>{itemLabel}</Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { flexShrink: 1, minWidth: 0 },
  trigger: { ...centeredRow, minHeight: 42, gap: 6, paddingHorizontal: 7, borderRadius: 7 },
  overlay: { flex: 1 },
  menu: {
    position: "absolute", borderWidth: 1, borderRadius: 10,
    shadowColor: "#000", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.22, shadowRadius: 14, elevation: 5,
  },
  items: { padding: 4 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 4, marginHorizontal: 6 },
  item: { ...centeredRow, minHeight: 42, gap: 8, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  mark: { width: 16 },
  dot: { height: 7, width: 7, borderRadius: 4 },
});
