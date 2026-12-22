/**
 * What a community shows while its community server isn't answering: a
 * page when there's nothing to show yet, and a bar above a channel that
 * still shows what was there. Both offer to try again; the app also
 * checks by itself and the community opens again once its server is back.
 */
import { useState } from "react";
import { CloudOff, RotateCw } from "@selfchat/ui/icons";
import { Button, Pane, Spinner } from "@selfchat/ui";
import { useCommunities, type Community } from "../core/communities";

const TITLE = "This community isn't responding";
/** It answered, but wouldn't let this device in: its own words say why. */
const REFUSED = "This community didn't let this device in";
const DETAIL = "Its server may be offline or down for maintenance. What you write is sent once it's back.";

/** Asks the community's server again; `busy` while it's asking. */
function useTryAgain(communityId: string) {
  const reload = useCommunities((s) => s.reload);
  const [busy, setBusy] = useState(false);
  const run = () => {
    if (busy) return;
    setBusy(true);
    // A quick answer still shows the spinner long enough to see it tried.
    void Promise.all([reload(communityId), new Promise((r) => setTimeout(r, 600))]).finally(() => setBusy(false));
  };
  return { busy, run };
}

function TryAgain({ communityId, size }: { communityId: string; size?: "sm" }) {
  const { busy, run } = useTryAgain(communityId);
  return (
    <Button size={size} variant="ghost" onClick={run} disabled={busy}>
      {busy ? <Spinner className="size-4" /> : <RotateCw />} Try again
    </Button>
  );
}

/** The whole page, for a community with no channel to show. */
export function CommunityOfflinePage({ community }: { community: Community }) {
  return (
    <Pane main className="flex-1 items-center justify-center">
      <div role="status" className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-danger/10 text-danger">
          <CloudOff className="size-5" />
        </span>
        <h2 className="font-display text-xl font-semibold tracking-tight">{community.refused ? REFUSED : TITLE}</h2>
        <p className="text-muted">
          {community.refused ??
            `${community.name}'s server may be offline or down for maintenance. It reconnects by itself once the server is back.`}
        </p>
        <TryAgain communityId={community.id} />
      </div>
    </Pane>
  );
}

/** A bar under a channel's header: what's here may be out of date, and what you write waits. */
export function CommunityOfflineBar({ community }: { community: Community }) {
  return (
    <div role="status" className="flex items-center gap-3 border-b border-line bg-danger/10 px-4 py-2">
      <CloudOff className="size-4 shrink-0 text-danger" />
      <div className="min-w-0 flex-1 text-[12.5px]">
        <span className="font-medium text-fg">{community.refused ? REFUSED : TITLE}.</span> <span className="text-muted">{community.refused ?? DETAIL}</span>
      </div>
      <TryAgain communityId={community.id} size="sm" />
    </div>
  );
}
