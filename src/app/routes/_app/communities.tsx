import { Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/communities")({
  component: CommunitiesLayout,
});

/** Communities: the one you're in, next to the app's column of them. Panels that slide over sit in this box. */
function CommunitiesLayout() {
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
      <Outlet />
    </div>
  );
}
