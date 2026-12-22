import { Navigate, createFileRoute, redirect } from "@tanstack/react-router";
import { Hash } from "@selfchat/ui/icons";
import { IconTile, Pane } from "@selfchat/ui";
import { firstTextChannel, useCommunities } from "../../../../core/communities";
import { isNarrow, useNarrow } from "../../../../lib/narrow";
import { CommunityOfflinePage } from "../../../../components/community-offline";

export const Route = createFileRoute("/_app/communities/$communityId/")({
  beforeLoad: ({ params }) => {
    const { communities, lastChannel } = useCommunities.getState();
    const community = communities.find((c) => c.id === params.communityId);
    if (!community) throw redirect({ to: "/communities" });
    // A phone shows the channels first.
    if (isNarrow()) return;
    const remembered = lastChannel[community.id];
    const channel = remembered && community.channels[remembered] ? remembered : firstTextChannel(community);
    if (channel) throw redirect({ to: "/communities/$communityId/$channelId", params: { communityId: params.communityId, channelId: channel } });
  },
  component: NoChannel,
});

/** A community with no channel to open: its server is offline, or it has none yet. */
function NoChannel() {
  const { communityId } = Route.useParams();
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const narrow = useNarrow();
  if (!community) return null;
  // Its server came back, or a channel was added.
  const channel = firstTextChannel(community);
  if (channel && !narrow) return <Navigate to="/communities/$communityId/$channelId" params={{ communityId, channelId: channel }} />;
  if (community.offline) return <CommunityOfflinePage community={community} />;
  return (
    <Pane main glow={community.color} className="flex-1 items-center justify-center">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <IconTile color={community.color}>
          <Hash />
        </IconTile>
        <h2 className="font-display text-xl font-semibold tracking-tight">No channels yet</h2>
        <p className="text-muted">Channels added to this community show here.</p>
      </div>
    </Pane>
  );
}
