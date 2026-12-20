import { Bell, BellOff, Settings } from "@selfchat/ui/icons";
import { useCommunities, type Channel, type Community } from "../core/communities";
import { NOTIFY, useCommunityPrefs, type NotifyMode } from "../lib/community-prefs";
import { useCommunityAction } from "./community-dialogs";
import type { MenuItem } from "./people";

/** The muting and notification items of a channel's menus. */
export function useChannelNotifications() {
  const show = useCommunityAction();
  const prefs = useCommunityPrefs((s) => s.prefs);
  const setChannel = useCommunityPrefs((s) => s.setChannel);
  const setChannelMuted = useCommunities((s) => s.setChannelMuted);
  return (community: Community, channel: Channel): MenuItem[] => {
    const own = prefs[community.id]?.channels?.[channel.id]?.notifications;
    const theirs = prefs[community.id]?.notifications ?? "all";
    const choose = (mode: NotifyMode | undefined) => () => setChannel(community.id, channel.id, { notifications: mode });
    return [
      channel.muted
        ? { label: "Unmute channel", icon: <Bell />, run: () => setChannelMuted(community.id, channel.id, false) }
        : { label: "Mute channel", icon: <BellOff />, run: () => setChannelMuted(community.id, channel.id, true) },
      ...(channel.kind === "text"
        ? [
            {
              label: "Notifications",
              detail: NOTIFY[own ?? theirs],
              icon: <Bell />,
              run: () => {},
              items: [
                { label: "Same as the community", detail: NOTIFY[theirs], icon: null, radio: true, checked: !own, run: choose(undefined) },
                ...(Object.keys(NOTIFY) as NotifyMode[]).map((mode) => ({ label: NOTIFY[mode], icon: null, radio: true, checked: mode === own, run: choose(mode) })),
                { label: "Notification settings", divider: true, icon: <Settings />, run: () => show("notifications", community.id) },
              ],
            },
          ]
        : []),
    ];
  };
}
