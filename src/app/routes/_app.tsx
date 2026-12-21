import { Outlet, createFileRoute, redirect, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { StreamPlayer } from "../components/stream-player";
import { CommunityRail } from "../components/community-rail";
import { useSideLayout } from "../components/layout";
import { useNarrow } from "../lib/narrow";
import { useEffect } from "react";
import { KeyRound } from "@selfchat/ui/icons";
import { Button } from "@selfchat/ui";
import { stateQuery, useCoreEvents, useDevices, useProfile } from "../core/queries";
import { useAutoUpdates } from "../core/updates";
import { useIdleTracking, useMessageNotifications, useUnreadBadge } from "../core/presence";
import { useUi } from "../core/ui-store";
import { Titlebar } from "../components/titlebar";
import { Dialogs } from "../components/dialogs";
import { LaunchUpdateScreen } from "../components/update-pill";
import { CallBar } from "../components/call";
import { ProfileCardLayer } from "../components/profile-card";
import { CommunityDialogs } from "../components/community-dialogs";
import { useOpenedLinks } from "../components/opened-links";
import { Announcer } from "../components/announcer";
import { AppLockGate } from "../components/app-lock";
import { LinkCheckDialog } from "../components/link-check";
import { useMacMenu } from "../components/mac-menu";
import { useAppShortcuts } from "../components/app-shortcuts";
import { useVoiceNotices } from "../components/community-voice";
import { ChooseFriendsDialog } from "../components/friend-recovery";
import { NewDeviceDialog } from "../components/new-device";
import { useWaysBack } from "../components/recovery";
import { WordsGuard } from "../components/words-guard";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (!state.profile) throw redirect({ to: "/welcome" });
  },
  component: AppLayout,
});

function AppLayout() {
  const side = useSideLayout();
  useCoreEvents();
  useAutoUpdates();
  useIdleTracking();
  const params = useParams({ strict: false });
  useMessageNotifications(params.chatId ?? params.channelId ?? null);
  useUnreadBadge();
  useMacMenu();
  useAppShortcuts();
  useOpenedLinks();
  useVoiceNotices();
  useRememberBeforeSettings();
  return (
    <div className="flex h-full flex-col bg-ground">
      <Titlebar />
      <CallBar />
      <RecoveryReminder />
      <main className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
        {/* Down the side: Direct messages and every community, on every screen. */}
        {side && <CommunityRail home />}
        <Outlet />
      </main>
      <Dialogs />
      <LinkCheckDialog />
      <NewDeviceDialog />
      <WordsGuard />
      <LaunchUpdateScreen />
      <ProfileCardLayer />
      {/* Here, not only on community pages: a member's profile card can open from anywhere. */}
      <CommunityDialogs />
      <StreamPlayer />
      <Announcer />
      <AppLockGate />
    </div>
  );
}

/** Keeps where you were outside Settings, for its back button. */
function useRememberBeforeSettings() {
  const href = useRouterState({ select: (s) => s.location.href });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const remember = useUi((s) => s.setBeforeSettings);
  useEffect(() => {
    if (!pathname.startsWith("/settings")) remember(href);
  }, [href, pathname, remember]);
}

/**
 * Shown until there's a way back into the account: saved recovery words,
 * or another device (either device can bring the other back).
 */
function RecoveryReminder() {
  const profile = useProfile();
  const devices = useDevices().data;
  const open = useUi((s) => s.open);
  const navigate = useNavigate();
  const otherDevice = (devices ?? []).some((d) => !d.thisDevice);
  // On a phone it takes a third of the screen: Settings already says it
  // (Recovery words, Your devices), so it stays out of the way there.
  const narrow = useNarrow();
  const inSettings = useRouterState({ select: (s) => s.location.pathname.startsWith("/settings") });
  if (!profile || profile.recoverySaved || !devices || otherDevice || (narrow && inSettings)) return null;
  return (
    <div className="mx-2 mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-volt/30 bg-volt-soft px-4 py-2">
      <KeyRound className="size-4 shrink-0 text-volt-text" />
      {/* At least 14rem of words: on a phone the buttons go underneath. */}
      <p className="min-w-56 flex-1 text-[13px]">Protect your account: save your recovery words or add another device, so losing this one doesn't lose your chats.</p>
      <div className="ml-auto flex gap-2">
        <Button size="sm" variant="ghost" onClick={() => void navigate({ to: "/settings", hash: "devices" })}>
          Add a device
        </Button>
        <Button size="sm" variant="primary" onClick={() => open("recovery")}>
          Save words
        </Button>
      </div>
    </div>
  );
}
