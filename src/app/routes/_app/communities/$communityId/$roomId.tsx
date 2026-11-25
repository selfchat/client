import { Navigate, createFileRoute } from "@tanstack/react-router";
import { useCommunities } from "../../../../core/communities";
import { CommunityRoom } from "../../../../components/community-room";

export const Route = createFileRoute("/_app/communities/$communityId/$roomId")({
  component: RoomScreen,
});

function RoomScreen() {
  const { communityId, roomId } = Route.useParams();
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const room = community?.rooms[roomId];
  if (!community || !room) return <Navigate to="/communities/$communityId" params={{ communityId }} replace />;
  return <CommunityRoom community={community} room={room} />;
}
