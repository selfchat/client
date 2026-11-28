import { Outlet, createFileRoute } from "@tanstack/react-router";
import { CommunityRail } from "../../components/community-rail";
import { CommunityDialogs } from "../../components/community-dialogs";
import { useSideLayout } from "../../components/layout";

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
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
      {!side && <CommunityRail />}
      <Outlet />
      <CommunityDialogs />
    </div>
  );
}
