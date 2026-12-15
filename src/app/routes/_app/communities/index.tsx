import { Navigate, createFileRoute, redirect } from "@tanstack/react-router";
import { LayoutGrid, LogIn, Plus } from "@selfchat/ui/icons";
import { Button, Pane, Spinner } from "@selfchat/ui";
import { firstTextChannel, useCommunities } from "../../../core/communities";
import { useUi } from "../../../core/ui-store";

export const Route = createFileRoute("/_app/communities/")({
  // Back to where you were, or the first community.
  beforeLoad: () => {
    const { communities, lastCommunity, lastChannel } = useCommunities.getState();
    const community = communities.find((c) => c.id === lastCommunity) ?? communities[0];
    const channel = community && (lastChannel[community.id] ?? firstTextChannel(community));
    if (community && channel) throw redirect({ to: "/communities/$communityId/$channelId", params: { communityId: community.id, channelId: channel } });
  },
  component: NoCommunities,
});

function NoCommunities() {
  const open = useUi((s) => s.open);
  const loaded = useCommunities((s) => s.loaded);
  const first = useCommunities((s) => s.communities[0]);
  // They arrived from their servers after this page opened.
  if (first) return <Navigate to="/communities/$communityId" params={{ communityId: first.id }} />;
  if (!loaded)
    return (
      <Pane main className="flex-1 items-center justify-center">
        <Spinner />
      </Pane>
    );
  return (
    <Pane main className="flex-1 items-center justify-center">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-surface-2 text-muted">
          <LayoutGrid className="size-5" />
        </span>
        <h2 className="font-display text-xl font-semibold tracking-tight">No communities yet</h2>
        <p className="text-muted">A community is a place for a group of people, with channels to talk in. Join one with an invite, or create your own.</p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          <Button onClick={() => open("joinCommunity")}>
            <LogIn /> Join a community
          </Button>
          <Button variant="primary" onClick={() => open("createCommunity")}>
            <Plus /> Create a community
          </Button>
        </div>
      </div>
    </Pane>
  );
}
