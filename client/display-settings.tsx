import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { displaySettings } from "../shared/display-settings";

export function DisplaySettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(displaySettings);
  const label = "显示月度用量限制";

  if (settings.status === "loading") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>正在读取显示设置…</Text>;
  }

  return (
    <SettingsSection title="额度显示">
      <SettingsCard>
        {settings.status === "ready" ? (
          <SettingsSwitch
            label={label}
            value={settings.values.showMonthly}
            disabled={settings.saving}
            onValueChange={(showMonthly) => {
              void settings.save({ ...settings.values, showMonthly }, settings.revision);
            }}
          />
        ) : (
          <SettingsAction label={label} error={settings.error} actionLabel="重新读取" onPress={() => { void settings.reload(); }} />
        )}
        {settings.status === "ready" && settings.saveError && (
          <SettingsAction label="已保存的配置" error={settings.saveError} actionLabel="重新读取" onPress={() => { void settings.reload(); }} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
