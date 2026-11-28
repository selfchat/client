import { Outlet, createFileRoute } from "@tanstack/react-router";
import { CommunityRail } from "../../components/community-rail";
import { CommunityDialogs } from "../../components/community-dialogs";
import { useSideLayout } from "../../components/layout";
import { useCommunities } from "../../core/communities";
import { useNarrow } from "../../lib/narrow";

export const Route = createFileRoute("/_app/communities")({
  component: CommunitiesLayout,
});

/**
 * Communities: your communities in a column, then the one you're in (with
 * the layout down the side, the column is the app's). Panels that slide
 * over sit in this box.
 */
function CommunitiesLayout() {
  const side = useSideLayout();
  // On a phone, an empty column next to "No communities yet" only squeezes it.
  const none = useCommunities((c) => c.loaded && c.communities.length === 0);
  const narrow = useNarrow();
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
      {!side && !(narrow && none) && <CommunityRail />}
      <Outlet />
      <CommunityDialogs />
    </div>
  );
}
