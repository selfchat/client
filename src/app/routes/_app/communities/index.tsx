import { Navigate, createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { api, errorMessage } from "../../../core/api";
import { LayoutGrid, LogIn, Plus } from "@selfchat/ui/icons";
import { Button, IconTile, Pane, Spinner } from "@selfchat/ui";
import { firstTextChannel, useCommunities } from "../../../core/communities";
import { useUi } from "../../../core/ui-store";
import { isNarrow } from "../../../lib/narrow";

export const Route = createFileRoute("/_app/communities/")({
  // Back to where you were, or the first community.
  beforeLoad: () => {
    const { communities, lastCommunity, lastChannel } = useCommunities.getState();
    const community = communities.find((c) => c.id === lastCommunity) ?? communities[0];
    const channel = community && (lastChannel[community.id] ?? firstTextChannel(community));
    if (community && isNarrow()) throw redirect({ to: "/communities/$communityId", params: { communityId: community.id } });
    if (community && channel) throw redirect({ to: "/communities/$communityId/$channelId", params: { communityId: community.id, channelId: channel } });
  },
  component: NoCommunities,
});

function NoCommunities() {
  const open = useUi((s) => s.open);
  const loaded = useCommunities((s) => s.loaded);
  const failed = useCommunities((s) => s.loadFailed);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const sync = async () => {
    setBusy(true);
    setNotice("");
    try {
      await api.requestCommunities();
      await useCommunities.getState().load();
      setNotice("Open selfchat on your other device and check that both devices are up to date.");
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const first = useCommunities((s) => s.communities[0]);
  // They arrived from their servers after this page opened.
  if (first) return <Navigate to="/communities/$communityId" params={{ communityId: first.id }} />;
  if (!loaded)
    return (
      <Pane main className="flex-1 items-center justify-center">
        <Spinner />
      </Pane>
    );
  return (
    <Pane main glow="color-mix(in oklab, var(--sc-volt) 60%, transparent)" className="flex-1 items-center justify-center">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <IconTile>
          <LayoutGrid />
        </IconTile>
        <h2 className="font-display text-xl font-semibold tracking-tight">{failed ? "Couldn’t load communities" : "No communities on this device"}</h2>
        <p className="text-muted">Already in a community? Bring it over from another device without a new invite.</p>
        <Button variant="primary" disabled={busy} onClick={() => void sync()}>{busy ? "Checking…" : "Sync communities"}</Button>
        <p role="status" className="text-[13px] text-muted empty:hidden">{notice}</p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          <Button onClick={() => open("joinCommunity")}>
            <LogIn /> Join a community
          </Button>
          <Button onClick={() => open("createCommunity")}>
            <Plus /> Create a community
          </Button>
        </div>
      </div>
    </Pane>
  );
}
