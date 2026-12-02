import { defineTranslations, type PluginClientContext } from "@getpaseo/plugin/client";
import { DisplaySettingsScreen } from "./client/display-settings";
import { SubscriptionScreen } from "./client/subscription-screen";
import { SubscriptionSidebar } from "./client/subscription-sidebar";
import { displaySettings } from "./shared/display-settings";

const SCREEN = "codex-subscription";
const messages = defineTranslations({
  resources: {
    en: { title: "Usage Statistics", display: "Quota display" },
    "zh-CN": { title: "用量统计", display: "额度显示" },
  },
});
const TITLE = messages.message("title");

export default function contribute(client: PluginClientContext) {
  const settings = client.addSettingsScreen({
    id: displaySettings.id,
    title: messages.message("display"),
    icon: "Settings2",
    Component: DisplaySettingsScreen,
  });
  const screen = client.addScreen({
    id: SCREEN, title: TITLE,
    Component: (props) => <SubscriptionScreen {...props} onOpenSettings={() => client.openSettings(displaySettings.id)} />,
  });
  const item = client.addSidebarFooterItem({
    id: SCREEN, title: TITLE,
    Component: (props) => <SubscriptionSidebar {...props} screenId={SCREEN} />,
  });
  const command = client.addCommandCenterItem({
    id: SCREEN, title: TITLE, icon: "Gauge", context: "global",
    onSelect: ({ openScreen }) => { openScreen({ screenId: SCREEN }); },
  });
  return () => { command(); item(); screen(); settings(); };
}
