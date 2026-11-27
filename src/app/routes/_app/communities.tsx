import { Outlet, createFileRoute } from "@tanstack/react-router";
import { CommunityDialogs } from "../../components/community-dialogs";

export const Route = createFileRoute("/_app/communities")({
  component: CommunitiesLayout,
});

/** Communities: the one you're in (the column of communities is the app's). Panels that slide over sit in this box. */
function CommunitiesLayout() {
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
      <Outlet />
      <CommunityDialogs />
    </div>
  );
}
