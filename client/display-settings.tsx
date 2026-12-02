import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { displaySettings, workHours, workMinutes, workWeekdays, type WorkSchedule } from "../shared/display-settings";
import { controlRow, UsageButton, type PressableState, type Theme } from "./usage-ui";

const workTimeLabels = { start: "工作开始时间", end: "工作结束时间" };
type WorkTimeField = keyof typeof workTimeLabels;
type WorkScheduleEdit = {
  field: WorkTimeField | "days";
  values: ReturnType<typeof displaySettings.schema.parse>;
  revision: string;
};

export function DisplaySettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(displaySettings);
  const [editing, setEditing] = useState<WorkScheduleEdit | null>(null);

  if (settings.status === "loading") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>正在读取显示设置…</Text>;
  }
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="额度显示">
        <SettingsCard>
          <SettingsAction label="显示设置" error={settings.error} actionLabel="重新读取" onPress={() => { void settings.reload(); }} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const { values, revision, saving } = settings;
  const { workSchedule } = values;
  const selectedDays = workWeekdays.filter(({ value }) => workSchedule.days.includes(value));
  const everyDay = selectedDays.length === workWeekdays.length;
  const closeEditor = () => setEditing(null);

  async function saveSchedule(changes: Partial<WorkSchedule>) {
    if (!editing) return;
    const saved = await settings.save({
      ...editing.values,
      workSchedule: { ...editing.values.workSchedule, ...changes },
    }, editing.revision);
    if (saved) closeEditor();
  }

  return (
    <>
      <SettingsSection title="额度显示">
        <SettingsCard>
          <SettingsSwitch label="显示月度用量限制" value={values.showMonthly} disabled={saving} onValueChange={(showMonthly) => {
            void settings.save({ ...values, showMonthly }, revision);
          }} />
          <SettingsSwitch label="按工作时间计算" hint="匀速进度只在所选工作日的工作时段内推进（本地时间）" value={workSchedule.enabled}
            disabled={saving} onValueChange={(enabled) => {
              void settings.save({ ...values, workSchedule: { ...workSchedule, enabled } }, revision);
            }} />
          {workSchedule.enabled && (
            <SettingsAction label="工作日" actionLabel={everyDay ? "每天" : `已选 ${selectedDays.length} 天`} disabled={saving}
              hint={everyDay ? undefined : selectedDays.map(({ label }) => label).join("、")}
              onPress={() => setEditing({ field: "days", values, revision })} />
          )}
          {workSchedule.enabled && (["start", "end"] as const).map((field) => (
            <SettingsAction key={field} label={workTimeLabels[field]} actionLabel={workSchedule[field]} disabled={saving}
              hint={field === "end" && workSchedule.end < workSchedule.start ? "次日结束" : undefined}
              onPress={() => setEditing({ field, values, revision })} />
          ))}
          {settings.saveError && (
            <SettingsAction label="已保存的配置" error={settings.saveError} actionLabel="重新读取" onPress={() => { void settings.reload(); }} />
          )}
        </SettingsCard>
      </SettingsSection>
      {editing?.field === "days" && (
        <WorkDayPicker initialDays={editing.values.workSchedule.days} theme={theme} saving={saving} saveError={settings.saveError}
          onClose={closeEditor} onSave={(days) => saveSchedule({ days })} />
      )}
      {editing && editing.field !== "days" && (
        <WorkTimePicker field={editing.field} workSchedule={editing.values.workSchedule} theme={theme} saving={saving} saveError={settings.saveError}
          onClose={closeEditor} onSave={(time) => saveSchedule({ [editing.field]: time })} />
      )}
    </>
  );
}

function WorkDayPicker({ initialDays, theme, saving, saveError, onClose, onSave }: {
  initialDays: WorkSchedule["days"];
  theme: Theme;
  saving: boolean;
  saveError: string | null;
  onClose: () => void;
  onSave: (days: WorkSchedule["days"]) => void;
}) {
  const [days, setDays] = useState(initialDays);
  const error = days.length === 0 ? "至少选择一个工作日" : saveError;

  return (
    <Modal title="工作日" open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <Modal.Content>
        <View style={controlRow}>
          {workWeekdays.map(({ value, label }) => (
            <UsageButton key={value} label={label} theme={theme} selected={days.includes(value)} disabled={saving}
              onPress={() => setDays((selected) => selected.includes(value)
                ? selected.filter((day) => day !== value) : [...selected, value])} />
          ))}
        </View>
        {error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{error}</Text>}
        <UsageButton label="保存" theme={theme} disabled={saving || days.length === 0} onPress={() => onSave(days)} />
      </Modal.Content>
    </Modal>
  );
}

function WorkTimePicker({ field, workSchedule, theme, saving, saveError, onClose, onSave }: {
  field: WorkTimeField;
  workSchedule: WorkSchedule;
  theme: Theme;
  saving: boolean;
  saveError: string | null;
  onClose: () => void;
  onSave: (time: string) => void;
}) {
  const [initialHour, initialMinute] = workSchedule[field].split(":");
  const [hour, setHour] = useState(initialHour);
  const [minute, setMinute] = useState(initialMinute);
  const time = `${hour}:${minute}`;
  const sameTime = time === workSchedule[field === "start" ? "end" : "start"];
  const error = sameTime ? "开始和结束时间不能相同" : saveError;

  return (
    <Modal title={workTimeLabels[field]} open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <Modal.Content>
        <TimeOptions label="小时" options={workHours} value={hour} theme={theme} disabled={saving} onSelect={setHour} />
        <TimeOptions label="分钟" options={workMinutes} value={minute} theme={theme} disabled={saving} onSelect={setMinute} />
        {error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{error}</Text>}
        <UsageButton label="保存" theme={theme} disabled={saving || sameTime} onPress={() => onSave(time)} />
      </Modal.Content>
    </Modal>
  );
}

function TimeOptions({ label, options, value, theme, disabled, onSelect }: {
  label: string;
  options: readonly string[];
  value: string;
  theme: Theme;
  disabled: boolean;
  onSelect: (value: string) => void;
}) {
  const { colors } = theme;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.group}>
      <Text style={{ color: colors.foregroundMuted }}>{label}</Text>
      <View style={styles.grid}>
        {options.map((option) => (
          <View key={option} style={styles.cell}>
            <Pressable accessibilityRole="radio" accessibilityLabel={`${option} ${label}`}
              accessibilityState={{ checked: value === option, disabled }} disabled={disabled} onPress={() => onSelect(option)}
              style={({ pressed, focused, hovered }: PressableState) => [styles.option, {
                borderColor: value === option || focused ? colors.accent : colors.border,
                backgroundColor: value === option || pressed || hovered ? colors.surface2 : colors.surface1,
              }]}>
              <Text style={{ color: colors.foreground, fontVariant: ["tabular-nums"], fontWeight: value === option ? "600" : "400" }}>
                {option}
              </Text>
            </Pressable>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  cell: { width: "16.6666%", padding: 2 },
  option: { minHeight: 44, alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 7 },
});
