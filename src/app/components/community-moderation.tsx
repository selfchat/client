/**
 * Community settings › Bans (who's banned, by whom and when, and lifting a
 * ban) and Moderator log (what moderators did, newest first). In the
 * browser preview, both show samples.
 */
import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Ban as BanIcon, FileText } from "@selfchat/ui/icons";
import { Avatar, Button, Spinner, collapse } from "@selfchat/ui";
import { LIVE, ME, colorFor, type Community } from "../core/communities";
import { api, errorMessage } from "../core/api";
import type { Ban, LogEntry, ModeratorLogPage } from "../core/bindings";
import { useContacts, useProfile } from "../core/queries";
import { whenText } from "../lib/invite-limits";
import { logParts } from "../lib/moderator-log";
import { ConfirmDialog } from "./confirm-dialog";
import { settingsList } from "./settings-window";

const bansKey = (c: Community) => ["community-bans", c.id];
const logKey = (c: Community) => ["community-moderator-log", c.id];

/** What to call someone who may not be in the community any more: as you know them, or by the name the server has. */
function useNames(c: Community) {
  const mine = useProfile()?.identityId;
  const contacts = useContacts().data ?? [];
  return (identity: string, said?: string) => {
    const you = identity === ME || identity === mine;
    const name = c.members.find((m) => m.id === (you ? ME : identity))?.name ?? contacts.find((x) => x.identityId === identity)?.name ?? said?.trim();
    return { you, name: name || `Someone (${identity.slice(0, 6)})` };
  };
}

/** A list's loading, error and empty states. */
function Nothing({ icon: Icon, title, detail }: { icon: typeof BanIcon; title: string; detail: string }) {
  return (
    <div className="flex flex-col items-center gap-1 py-4 text-center">
      <Icon className="size-8 text-faint" />
      <p className="font-medium">{title}</p>
      <p className="text-[13px] text-faint">{detail}</p>
    </div>
  );
}

function Loading() {
  return (
    <div className="flex justify-center py-2">
      <Spinner />
    </div>
  );
}

function Problem({ error }: { error: unknown }) {
  return (
    <p role="alert" className="text-[13px] text-danger">
      {errorMessage(error)}
    </p>
  );
}

// Bans -----------------------------------------------------------------------

const sampleBans = (): Ban[] => {
  const now = Math.floor(Date.now() / 1000);
  return [
    { identity: "sample-ban-1", name: "Quentin", by: "person-bob", byName: "Bob", at: now - 2 * 3600 },
    // From before servers kept who banned someone.
    { identity: "sample-ban-2", name: "Ursula", by: null, byName: "", at: now - 40 * 86400 },
  ];
};

export function BansSection({ community: c }: { community: Community }) {
  const qc = useQueryClient();
  const nameOf = useNames(c);
  const bans = useQuery({
    queryKey: bansKey(c),
    queryFn: () => (LIVE ? api.communityBans(c.id) : Promise.resolve(sampleBans())),
    staleTime: LIVE ? 0 : Infinity,
  });
  const [lifting, setLifting] = useState<Ban | null>(null);
  // Keep the name while the dialog fades out.
  const [shown, setShown] = useState<Ban | null>(null);
  useEffect(() => {
    if (lifting) setShown(lifting);
  }, [lifting]);
  const list = bans.data ?? [];
  return (
    <>
      {bans.isPending ? (
        <Loading />
      ) : bans.isError ? (
        <Problem error={bans.error} />
      ) : (
        <>
          {list.length === 0 && <Nothing icon={BanIcon} title="Nobody is banned" detail="People you ban show here, and you can let them back in." />}
          <ul className={list.length ? settingsList : undefined}>
            <AnimatePresence initial={false}>
              {list.map((b) => {
                const { name } = nameOf(b.identity, b.name);
                const by = b.by ? nameOf(b.by, b.byName) : null;
                return (
                  <motion.li key={b.identity} {...collapse} className="overflow-hidden border-b border-line last:border-b-0">
                    <div className="flex items-center gap-3 py-3">
                      <Avatar name={name} color={colorFor(b.identity)} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium">{name}</span>
                        <span className="block text-[12.5px] text-faint">
                          Banned{by && ` by ${by.you ? "you" : by.name}`} · {whenText(b.at, Date.now())}
                        </span>
                      </span>
                      <Button size="sm" aria-label={`Lift the ban on ${name}`} onClick={() => setLifting(b)}>
                        Lift ban
                      </Button>
                    </div>
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        </>
      )}
      <ConfirmDialog
        open={!!lifting}
        onClose={() => setLifting(null)}
        title="Lift ban"
        description={`${shown ? nameOf(shown.identity, shown.name).name : "They"} can join ${c.name} again with an invite.`}
        action="Lift ban"
        onConfirm={async () => {
          if (!lifting) return;
          if (LIVE) await api.liftCommunityBan(c.id, lifting.identity);
          qc.setQueryData<Ban[]>(bansKey(c), (l) => l?.filter((b) => b.identity !== lifting.identity));
          void qc.invalidateQueries({ queryKey: logKey(c) });
        }}
      />
    </>
  );
}

// Moderator log --------------------------------------------------------------

const sampleLog = (c: Community): ModeratorLogPage => {
  const now = Date.now();
  const text = Object.values(c.channels).find((ch) => ch.kind === "text" && ch.name === "general") ?? Object.values(c.channels).find((ch) => ch.kind === "text");
  const bob = { by: "person-bob", byName: "Bob" };
  const carol = { by: "person-carol", byName: "Carol" };
  const entries: LogEntry[] = [
    { id: 6, ...bob, at: now - 2 * 3600_000, action: { type: "memberBanned", identity: "sample-ban-1", name: "Quentin" } },
    { id: 5, ...bob, at: now - 2.1 * 3600_000, action: { type: "messageDeleted", identity: "sample-ban-1", name: "Quentin", channel: text?.id } },
    { id: 4, by: ME, byName: "Alice", at: now - 26 * 3600_000, action: { type: "rolesGiven", identity: "person-grace", name: "Grace", added: ["Reading leads"], removed: [] } },
    { id: 3, by: ME, byName: "Alice", at: now - 27 * 3600_000, action: { type: "roleChanged", role: "Reading leads" } },
    { id: 2, ...carol, at: now - 9 * 86400_000, action: { type: "memberUnbanned", identity: "person-mallory", name: "Mallory" } },
    { id: 1, ...carol, at: now - 12 * 86400_000, action: { type: "memberRemoved", identity: "person-dave", name: "Dave" } },
  ];
  return { entries, more: false };
};

export function ModeratorLogSection({ community: c }: { community: Community }) {
  const nameOf = useNames(c);
  const log = useInfiniteQuery({
    queryKey: logKey(c),
    queryFn: ({ pageParam }) => (LIVE ? api.communityModeratorLog(c.id, pageParam) : Promise.resolve(sampleLog(c))),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => (page.more ? page.entries.at(-1)?.id : undefined),
    staleTime: 0,
  });
  if (log.isPending) return <Loading />;
  if (log.isError && !log.data) return <Problem error={log.error} />;
  const entries = log.data?.pages.flatMap((p) => p.entries) ?? [];
  if (!entries.length) return <Nothing icon={FileText} title="Nothing yet" detail="When a moderator removes someone, deletes a message or changes a role, it shows here." />;
  return (
    <div className="flex flex-col gap-3">
      <ul className={settingsList}>
        {entries.map((e) => {
          const by = nameOf(e.by, e.byName);
          const a = e.action;
          const who = "identity" in a ? nameOf(a.identity, a.name) : null;
          const channel = a.type === "messageDeleted" && a.channel ? c.channels[a.channel]?.name : undefined;
          return (
            <li key={e.id} className="flex items-start gap-3 border-b border-line py-3 last:border-b-0">
              <Avatar name={by.name} color={c.members.find((m) => m.id === (by.you ? ME : e.by))?.color ?? colorFor(e.by)} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] break-words text-muted">
                  {logParts(a, by.you ? "You" : by.name, who ? (who.you ? "you" : who.name) : "", channel).map((p, i) =>
                    p.strong ? (
                      <span key={i} className="font-medium text-fg">
                        {p.text}
                      </span>
                    ) : (
                      p.text
                    ),
                  )}
                </span>
                <time dateTime={new Date(e.at).toISOString()} className="block first-letter:uppercase text-[12.5px] text-faint">
                  {whenText(Math.floor(e.at / 1000), Date.now())}
                </time>
              </span>
            </li>
          );
        })}
      </ul>
      {log.isError && <Problem error={log.error} />}
      {log.hasNextPage && (
        <Button className="self-center" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
          {log.isFetchingNextPage && <Spinner />}
          Show older
        </Button>
      )}
    </div>
  );
}
