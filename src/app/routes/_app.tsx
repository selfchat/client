import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { Download, KeyRound, X } from "lucide-react";
import { Button } from "@selfchat/ui";
import { stateQuery, useCoreEvents, useProfile } from "../core/queries";
import { useUpdateChecks, useUpdates } from "../core/updates";
import { useUi } from "../core/ui-store";
import { Titlebar } from "../components/titlebar";
import { Dialogs } from "../components/dialogs";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (!state.profile) throw redirect({ to: "/welcome" });
  },
  component: AppLayout,
});

function AppLayout() {
  useCoreEvents();
  useUpdateChecks();
  return (
    <div className="flex h-full flex-col bg-ground">
      <Titlebar />
      <UpdateBanner />
      <RecoveryReminder />
      <main className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
        <Outlet />
      </main>
      <Dialogs />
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

/** "selfchat 0.2.0 is ready", with one button to install and restart. */
function UpdateBanner() {
  const { phase, update, progress, error, dismissed, install, dismiss } = useUpdates();
  if (dismissed || !update || !["available", "downloading", "ready", "error"].includes(phase)) return null;
  return (
    <div className="mx-2 mb-2 flex items-center gap-3 rounded-xl border border-line-strong bg-surface px-4 py-2">
      <Download className="size-4 text-volt-text" />
      <p className="flex-1 text-[13px]">
        {phase === "downloading"
          ? `Downloading selfchat ${update.version}… ${Math.round(progress * 100)}%`
          : phase === "ready"
            ? "Restarting…"
            : phase === "error"
              ? `The update didn't install: ${error}`
              : `selfchat ${update.version} is ready. It installs in a few seconds and keeps your chats.`}
      </p>
      {(phase === "available" || phase === "error") && (
        <>
          <Button size="sm" variant="primary" onClick={() => void install()}>
            {phase === "error" ? "Try again" : "Update and restart"}
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label="Later" title="Later" onClick={dismiss}>
            <X />
          </Button>
        </>
      )}
    </div>
  );
}
