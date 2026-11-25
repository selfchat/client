import { useEffect } from "react";
import { Outlet, createFileRoute, redirect, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { drawer, fade } from "@selfchat/ui";
import { useCommunities } from "../../../core/communities";
import { useUi } from "../../../core/ui-store";
import { RoomsPane } from "../../../components/community-rooms";
import { WIDE_FOR_ROOMS, useMediaQuery } from "../../../lib/media-query";

export const Route = createFileRoute("/_app/communities/$communityId")({
  beforeLoad: ({ params }) => {
    if (!useCommunities.getState().communities.some((c) => c.id === params.communityId)) throw redirect({ to: "/communities" });
  },
  component: CommunityLayout,
});

const rooms = drawer("left");

/** A community: its rooms in a column (a slide-over in a narrow window), then the room. */
function CommunityLayout() {
  const { communityId } = Route.useParams();
  const roomId = useParams({ strict: false }).roomId;
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const docked = useMediaQuery(WIDE_FOR_ROOMS);
  const roomsOpen = useUi((s) => s.roomsOpen);
  const setRoomsOpen = useUi((s) => s.setRoomsOpen);

  useEffect(() => {
    if (docked) setRoomsOpen(false);
  }, [docked, setRoomsOpen]);
  useEffect(() => {
    if (!roomsOpen) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setRoomsOpen(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [roomsOpen, setRoomsOpen]);

  if (!community) return null;
  return (
    <>
      {docked && <RoomsPane community={community} activeRoom={roomId} />}
      <Outlet />
      <AnimatePresence>
        {!docked && roomsOpen && (
          <>
            <motion.div key="backdrop" {...fade} className="absolute inset-0 z-30 rounded-[14px] bg-black/45" onClick={() => setRoomsOpen(false)} />
            <motion.div key="rooms" {...rooms} className="absolute top-0 bottom-0 left-[72px] z-40 flex" style={{ transformOrigin: "left" }}>
              <RoomsPane community={community} activeRoom={roomId} className="shadow-pane" />
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
