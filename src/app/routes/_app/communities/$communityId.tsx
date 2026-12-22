import { Outlet, createFileRoute, redirect, useParams } from "@tanstack/react-router";
import { useCommunities } from "../../../core/communities";
import { ChannelsPane } from "../../../components/community-channels";
import { useNarrow } from "../../../lib/narrow";

export const Route = createFileRoute("/_app/communities/$communityId")({
  beforeLoad: ({ params }) => {
    if (!useCommunities.getState().communities.some((c) => c.id === params.communityId)) throw redirect({ to: "/communities" });
  },
  component: CommunityLayout,
});

/** A community: its channels in a column, then the channel. A phone has the channels on their own screen (`PhoneScreens`). */
function CommunityLayout() {
  const { communityId } = Route.useParams();
  const channelId = useParams({ strict: false }).channelId;
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const narrow = useNarrow();
  if (!community) return null;
  return (
    <>
      {!narrow && <ChannelsPane community={community} activeChannel={channelId} />}
      <Outlet />
    </>
  );
}
