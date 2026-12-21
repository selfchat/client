import { useEffect } from "react";
import { Outlet, createFileRoute, redirect, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { cn, drawer, fade } from "@selfchat/ui";
import { useCommunities } from "../../../core/communities";
import { useUi } from "../../../core/ui-store";
import { CommunityRail } from "../../../components/community-rail";
import { ChannelsPane } from "../../../components/community-channels";
import { WIDE_FOR_CHANNELS, useMediaQuery } from "../../../lib/media-query";

export const Route = createFileRoute("/_app/communities/$communityId")({
  beforeLoad: ({ params }) => {
    if (!useCommunities.getState().communities.some((c) => c.id === params.communityId)) throw redirect({ to: "/communities" });
  },
  component: CommunityLayout,
});

const channels = drawer("left");

/**
 * A community: its channels in a column, then the channel. In a narrow window
 * they slide over it, beside your communities when those aren't on screen.
 */
function CommunityLayout() {
  const { communityId } = Route.useParams();
  const channelId = useParams({ strict: false }).channelId;
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const docked = useMediaQuery(WIDE_FOR_CHANNELS);
  const channelsOpen = useUi((s) => s.channelsOpen);
  const setChannelsOpen = useUi((s) => s.setChannelsOpen);

  useEffect(() => {
    if (docked) setChannelsOpen(false);
  }, [docked, setChannelsOpen]);
  useEffect(() => {
    if (!channelsOpen) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setChannelsOpen(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [channelsOpen, setChannelsOpen]);

  if (!community) return null;
  return (
    <>
      {docked && <ChannelsPane community={community} activeChannel={channelId} />}
      <Outlet />
      <AnimatePresence>
        {!docked && channelsOpen && (
          <>
            <motion.div key="backdrop" {...fade} className="absolute inset-0 z-30 rounded-[14px] bg-black/45" onClick={() => setChannelsOpen(false)} />
            <motion.div key="channels" {...channels} className={cn("absolute top-0 bottom-0 z-40 flex max-w-full gap-2", channelId ? "left-0" : "left-[72px]")} style={{ transformOrigin: "left" }}>
              {channelId && <CommunityRail />}
              <ChannelsPane community={community} activeChannel={channelId} className="shadow-pane" />
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
