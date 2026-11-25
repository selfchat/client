import { createFileRoute, redirect } from "@tanstack/react-router";
import { firstTextRoom, useCommunities } from "../../../../core/communities";

export const Route = createFileRoute("/_app/communities/$communityId/")({
  beforeLoad: ({ params }) => {
    const { communities, lastRoom } = useCommunities.getState();
    const community = communities.find((c) => c.id === params.communityId);
    const remembered = community && lastRoom[community.id];
    const room = community && (remembered && community.rooms[remembered] ? remembered : firstTextRoom(community));
    throw redirect(room ? { to: "/communities/$communityId/$roomId", params: { communityId: params.communityId, roomId: room } } : { to: "/communities" });
  },
});
