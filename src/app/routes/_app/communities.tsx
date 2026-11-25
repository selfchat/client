import { Outlet, createFileRoute } from "@tanstack/react-router";
import { CommunityRail } from "../../components/community-rail";
import { CommunityDialogs } from "../../components/community-dialogs";

export const Route = createFileRoute("/_app/communities")({
  component: CommunitiesLayout,
});

/** Communities: your communities in a column, then the one you're in. Panels that slide over sit in this box. */
function CommunitiesLayout() {
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
      <CommunityRail />
      <Outlet />
      <CommunityDialogs />
    </div>
  );
}
