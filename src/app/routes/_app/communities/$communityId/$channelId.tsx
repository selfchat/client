import { Navigate, createFileRoute } from "@tanstack/react-router";
import { useCommunities } from "../../../../core/communities";
import { CommunityChannel } from "../../../../components/community-channel";

export const Route = createFileRoute("/_app/communities/$communityId/$channelId")({
  component: ChannelScreen,
});

function ChannelScreen() {
  const { communityId, channelId } = Route.useParams();
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const channel = community?.channels[channelId];
  if (!community || !channel) return <Navigate to="/communities/$communityId" params={{ communityId }} replace />;
  return <CommunityChannel community={community} channel={channel} />;
}
