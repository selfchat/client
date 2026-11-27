import { Navigate, createFileRoute, redirect } from "@tanstack/react-router";
import { CloudOff, Hash } from "@selfchat/ui/icons";
import { Pane } from "@selfchat/ui";
import { firstTextChannel, useCommunities } from "../../../../core/communities";

export const Route = createFileRoute("/_app/communities/$communityId/")({
  beforeLoad: ({ params }) => {
    const { communities, lastChannel } = useCommunities.getState();
    const community = communities.find((c) => c.id === params.communityId);
    if (!community) throw redirect({ to: "/communities" });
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
  if (!community) return null;
  // Its server came back, or a channel was added.
  const channel = firstTextChannel(community);
  if (channel) return <Navigate to="/communities/$communityId/$channelId" params={{ communityId, channelId: channel }} />;
  const offline = !!community.offline;
  return (
    <Pane className="flex-1 items-center justify-center">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-surface-2 text-muted">
          {offline ? <CloudOff className="size-5" /> : <Hash className="size-5" />}
        </span>
        <h2 className="font-display text-xl font-semibold tracking-tight">{offline ? "Can't reach this community" : "No channels yet"}</h2>
        <p className="text-muted">
          {offline
            ? `The community server ${community.name} is on isn't answering. It opens again by itself once the server is back.`
            : "Channels added to this community show here."}
        </p>
      </div>
    </Pane>
  );
}
