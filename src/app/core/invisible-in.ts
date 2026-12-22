import { toast } from "@selfchat/ui";
import { onlineIn, sameServer, withOnlineIn } from "../lib/online-in";
import { useCommunities, type Community } from "./communities";
import { useAppState, useUpdateSettings } from "./queries";

/** Being Invisible in one community, whatever your status is elsewhere. */
export function useInvisibleIn() {
  const settings = useAppState().data?.settings;
  const communities = useCommunities((s) => s.communities);
  const save = useUpdateSettings();
  return {
    /** Show when I'm online is Nobody: only Privacy settings changes that. */
    everywhere: settings?.privacy.onlineTo === "nobody",
    in: (c: Community) => !!settings && !onlineIn(settings.privacy, c, communities),
    toggle: (c: Community) => {
      if (!settings) return;
      const p = settings.privacy;
      const online = !onlineIn(p, c, communities);
      save.mutate({ ...settings, privacy: { ...p, communityOnline: withOnlineIn(p, c, communities, online) } });
      const others = sameServer(c, communities);
      if (others.length) toast({ id: "invisible-in", text: `Also ${online ? "visible" : "Invisible"} in ${others.map((o) => o.name).join(", ")}, on the same server` });
    },
  };
}
