import { Outlet, createFileRoute } from "@tanstack/react-router";
import { CommunityRail } from "../../components/community-rail";
import { CommunityDialogs } from "../../components/community-dialogs";
import { useCommunities } from "../../core/communities";
import { useNarrow } from "../../lib/narrow";

export const Route = createFileRoute("/_app/communities")({
  component: CommunitiesLayout,
});

/** Communities: your communities in a column, then the one you're in. Panels that slide over sit in this box. */
function CommunitiesLayout() {
  // On a phone, an empty column next to "No communities yet" only squeezes it.
  const none = useCommunities((c) => c.loaded && c.communities.length === 0);
  const narrow = useNarrow();
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
      {!(narrow && none) && <CommunityRail />}
      <Outlet />
      <CommunityDialogs />
    </div>
  );
}
