import { Outlet, createFileRoute, redirect, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { StreamPlayer } from "../components/stream-player";
import { CommunityRail } from "../components/community-rail";
import { PhoneScreens } from "../components/phone-screens";
import { useSideLayout } from "../components/layout";
import { useNarrow } from "../lib/narrow";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { KeyRound } from "@selfchat/ui/icons";
import { Button, collapse } from "@selfchat/ui";
import { stateQuery, useAppState, useContacts, useCoreEvents, useUpdateSettings } from "../core/queries";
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
      {side ? (
        <main className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
          {/* Down the side: Direct messages and every community, on every screen. */}
          <CommunityRail home />
          <Outlet />
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 pb-2">
          <PhoneScreens />
        </main>
      )}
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

const WEEK = 7 * 24 * 60 * 60 * 1000;

/**
 * Shown while nothing would bring your account back, at most once a week
 * after you put it off. If you chose friends' help when you signed up, it
 * asks you to pick them as soon as you have enough.
 */
function RecoveryReminder() {
  const settings = useAppState().data?.settings;
  const ways = useWaysBack();
  const update = useUpdateSettings();
  const friends = (useContacts().data ?? []).filter((c) => c.friend).length;
  const [choosing, setChoosing] = useState(false);
  const navigate = useNavigate();
  // On a phone it takes a third of the screen: Settings already says it
  // (Recovery words, Your devices), so it stays out of the way there.
  const narrow = useNarrow();
  const inSettings = useRouterState({ select: (s) => s.location.pathname.startsWith("/settings") });
  if (!settings) return null;
  const pickFriends = settings.askFriendsLater && friends >= 2;
  const due = Date.now() - (settings.recoveryRemindedAt ?? 0) > WEEK;
  const show = ways.loaded && !ways.any && (pickFriends || due) && !(narrow && inSettings);
  return (
    <>
      <AnimatePresence initial={false}>
        {show && (
          <motion.div key="reminder" {...collapse} className="shrink-0 overflow-hidden">
            <div className="mx-2 mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-volt/30 bg-volt-soft px-4 py-2">
              <KeyRound className="size-4 shrink-0 text-volt-text" />
              {/* At least 14rem of words: on a phone the buttons go underneath. */}
              <p className="min-w-56 flex-1 text-[13px]">
                {pickFriends
                  ? "You have enough friends to help you back in. Choose who keeps a piece of your recovery words."
                  : "Nothing would bring your account back if you lost this device. Set up a way back in."}
              </p>
              <div className="ml-auto flex gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => update.mutate({ ...settings, askFriendsLater: false, recoveryRemindedAt: Date.now() })}
                >
                  Not now
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => (pickFriends ? setChoosing(true) : void navigate({ to: "/settings", hash: "recovery" }))}
                >
                  {pickFriends ? "Choose friends" : "Set up"}
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <ChooseFriendsDialog open={choosing} onClose={() => setChoosing(false)} />
    </>
  );
}
