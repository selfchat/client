import { Outlet, createFileRoute, redirect, useParams } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { Button } from "@selfchat/ui";
import { stateQuery, useCoreEvents, useProfile } from "../core/queries";
import { useAutoUpdates } from "../core/updates";
import { useIdleTracking, useMessageNotifications, useUnreadBadge } from "../core/presence";
import { useUi } from "../core/ui-store";
import { Titlebar } from "../components/titlebar";
import { Dialogs } from "../components/dialogs";
import { LaunchUpdateScreen } from "../components/update-pill";
import { ProfileCardLayer } from "../components/profile-card";
import { Announcer } from "../components/announcer";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (!state.profile) throw redirect({ to: "/welcome" });
  },
  component: AppLayout,
});

function AppLayout() {
  useCoreEvents();
  useAutoUpdates();
  useIdleTracking();
  useMessageNotifications(useParams({ strict: false }).chatId ?? null);
  useUnreadBadge();
  return (
    <div className="flex h-full flex-col bg-ground">
      <Titlebar />
      <RecoveryReminder />
      <main className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
        <Outlet />
      </main>
      <Dialogs />
      <LaunchUpdateScreen />
      <ProfileCardLayer />
      <Announcer />
    </div>
  );
}

/** Shown until the recovery words are saved. */
function RecoveryReminder() {
  const profile = useProfile();
  const open = useUi((s) => s.open);
  if (!profile || profile.recoverySaved) return null;
  return (
    <div className="mx-2 mb-2 flex items-center gap-3 rounded-xl border border-volt/30 bg-volt-soft px-4 py-2">
      <KeyRound className="size-4 text-volt-text" />
      <p className="flex-1 text-[13px]">Save your recovery words so you never lose your chats.</p>
      <Button size="sm" variant="primary" onClick={() => open("recovery")}>
        Save now
      </Button>
    </div>
  );
}
