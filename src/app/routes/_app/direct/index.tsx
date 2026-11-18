import { createFileRoute } from "@tanstack/react-router";
import { Lock, UserPlus } from "lucide-react";
import { Button, LogoMark, Pane } from "@selfchat/ui";
import { useChats } from "../../../core/queries";
import { useUi } from "../../../core/ui-store";

export const Route = createFileRoute("/_app/direct/")({
  component: DirectHome,
});

function DirectHome() {
  const open = useUi((s) => s.open);
  const hasChats = (useChats().data?.length ?? 0) > 0;
  return (
    <Pane className="flex-1 items-center justify-center">
      <div className="flex max-w-sm flex-col items-center text-center">
        <LogoMark className="size-12" />
        <h2 className="mt-5 font-display text-2xl font-semibold tracking-tight">
          {hasChats ? "Pick a chat" : "Add a friend to start chatting"}
        </h2>
        <p className="mt-2 text-muted">
          Share your link or QR code. Messages go straight from your device to theirs.
        </p>
        <Button variant="primary" className="mt-5" onClick={() => open("addFriend")}>
          <UserPlus /> Add a friend
        </Button>
        <p className="mt-8 flex items-center gap-1.5 text-[12.5px] text-faint">
          <Lock className="size-3.5" /> End-to-end encrypted
        </p>
      </div>
    </Pane>
  );
}
