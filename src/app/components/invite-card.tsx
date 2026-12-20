/**
 * A community invite in a chat or channel: the community's name and how
 * many people are in it, with Join (or Open when you're in it already).
 * The preview is asked of the community's server without signing in, so a
 * card doesn't tell a server you haven't joined who you are.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Avatar, Button, Spinner } from "@selfchat/ui";
import { Users } from "@selfchat/ui/icons";
import { api, errorMessage } from "../core/api";
import { colorFor, useCommunities } from "../core/communities";

export function InviteCard({ link }: { link: string }) {
  const navigate = useNavigate();
  const added = useCommunities((s) => s.added);
  const communities = useCommunities((s) => s.communities);
  const preview = useQuery({
    queryKey: ["communityInvite", link],
    queryFn: () => api.previewCommunityInvite(link),
    staleTime: 60_000,
    retry: false,
  });
  const [joining, setJoining] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const open = (id: string) => void navigate({ to: "/communities/$communityId", params: { communityId: id } });
  const join = async () => {
    setJoining(true);
    setFailed(null);
    try {
      const c = await added(await api.joinCommunity(link));
      open(c.id);
    } catch (e) {
      setFailed(errorMessage(e));
    } finally {
      setJoining(false);
    }
  };

  const shell = "mt-1.5 flex max-w-[min(26rem,100%)] items-center gap-3 rounded-xl border border-line bg-surface p-3";

  if (preview.isPending) {
    return (
      <div className={shell} aria-busy="true">
        <Spinner />
        <span className="flex-1 text-[13px] text-faint">Looking up the community…</span>
      </div>
    );
  }

  if (preview.isError) {
    const why = errorMessage(preview.error);
    // The server answered that the invite no longer works; otherwise it
    // couldn't be reached, and the link is shown as it is.
    const dead = /invite/i.test(why);
    return (
      <div className={shell}>
        <span className="flex size-9 shrink-0 items-center justify-center rounded-[12px] bg-surface-2 text-faint">
          <Users className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{dead ? "This invite doesn't work any more" : "Community invite"}</span>
          <span className="block text-[12.5px] text-faint">{dead ? why : "Couldn't reach its community server to show it."}</span>
          {!dead && <span className="mt-0.5 block truncate font-mono text-[11.5px] text-faint" data-tooltip={link}>{link}</span>}
        </span>
      </div>
    );
  }

  const p = preview.data;
  const yours = communities.find((c) => c.id === p.id);
  const joined = p.joined || !!yours;
  return (
    <div className={shell}>
      <Avatar name={p.name} color={yours?.color ?? colorFor(p.id)} src={yours?.picture} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block text-[11.5px] tracking-wide text-muted uppercase">Community invite</span>
        <span className="block truncate font-medium">{p.name}</span>
        <span className="block text-[12.5px] text-faint">{p.members === 1 ? "1 member" : `${p.members} members`}</span>
        {failed && (
          <span role="alert" className="block text-[12.5px] text-danger">
            {failed}
          </span>
        )}
      </span>
      {joined ? (
        <Button size="sm" onClick={() => open(p.id)}>
          Open
        </Button>
      ) : (
        <Button size="sm" variant="primary" disabled={joining} onClick={() => void join()}>
          {joining && <Spinner />}
          Join
        </Button>
      )}
    </div>
  );
}
