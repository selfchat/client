import { createFileRoute, redirect } from "@tanstack/react-router";
import { firstTextChannel, useCommunities } from "../../../../core/communities";

export const Route = createFileRoute("/_app/communities/$communityId/")({
  beforeLoad: ({ params }) => {
    const { communities, lastChannel } = useCommunities.getState();
    const community = communities.find((c) => c.id === params.communityId);
    const remembered = community && lastChannel[community.id];
    const channel = community && (remembered && community.channels[remembered] ? remembered : firstTextChannel(community));
    throw redirect(channel ? { to: "/communities/$communityId/$channelId", params: { communityId: params.communityId, channelId: channel } } : { to: "/communities" });
  },
});
