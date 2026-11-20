/**
 * Holding messages for friends, and friends holding yours: the settings in
 * Settings › Mailbox, offers on the Friends page, and the switch on a
 * friend's details.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, ChevronDown, Inbox, Monitor, Server } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, Switch, cn, collapse, spring } from "@selfchat/ui";
import { api, errorMessage, type Contact, type HoldSettings, type PersonalNode, type Settings } from "../core/api";
import { qk, useAppState, useContacts, usePersonalNodes } from "../core/queries";
import { formatSize } from "../lib/images";

export const offersKey = ["mailbox-offers"] as const;

export function useMailboxOffers() {
  return useQuery({ queryKey: offersKey, queryFn: () => api.mailboxOffers() });
}

/** Saves "Hold messages for my friends" and sends offers or stops to match. */
function useSetHold() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ settings, hold }: { settings: Settings; hold: Partial<HoldSettings> }) => {
      await api.updateSettings({ ...settings, hold: { ...settings.hold, ...hold } });
      await api.syncMailboxOffers();
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.state });
      void qc.invalidateQueries({ queryKey: offersKey });
    },
  });
}

const select = "h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-fg outline-none";

/** Settings › Mailbox: holding messages for friends. `hasMailbox`: the built-in mailbox is on or a server is paired. */
export function HoldForFriends({ hasMailbox }: { hasMailbox: boolean }) {
  const settings = useAppState().data?.settings;
  const friends = (useContacts().data ?? []).filter((c) => c.friend && !c.blocked);
  const setHold = useSetHold();
  const [details, setDetails] = useState(false);
  const held = useQuery({ queryKey: ["held-for"], queryFn: () => api.heldFor(), refetchInterval: 30_000, enabled: !!settings?.hold.on });
  const qc = useQueryClient();
  if (!settings) return null;
  const hold = settings.hold;
  const set = (h: Partial<HoldSettings>) => setHold.mutate({ settings, hold: h });

  return (
    <div className="mt-6">
      <div className="rounded-xl border border-line px-4">
        <div className="flex items-center gap-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="font-medium">Hold messages for my friends</div>
            <div className="mt-0.5 text-[13px] text-faint">
              {hasMailbox
                ? "Friends without a mailbox of their own can leave messages for each other with you while they're offline. They choose whether to use it."
                : "Turn on the built-in mailbox or add a server first."}
            </div>
          </div>
          <Switch label="Hold messages for my friends" checked={hold.on} disabled={!hasMailbox || setHold.isPending} onCheckedChange={(on) => set({ on })} />
        </div>
        <AnimatePresence initial={false}>
          {hold.on && (
            <motion.div key="where" {...collapse} className="overflow-hidden">
              <WhereToHold hold={hold} onChange={(mailboxes) => set({ mailboxes })} />
            </motion.div>
          )}
        </AnimatePresence>
        {hold.on && (
          <button
            type="button"
            aria-expanded={details}
            onClick={() => setDetails((d) => !d)}
            className="flex w-full items-center gap-2 border-t border-line py-2.5 text-left text-[13px] text-muted hover:text-fg"
          >
            Details: who, how much space, how long
            <motion.span animate={{ rotate: details ? 180 : 0 }} transition={spring.snappy} className="ml-auto flex">
              <ChevronDown className="size-4" />
            </motion.span>
          </button>
        )}
        <AnimatePresence initial={false}>
          {hold.on && details && (
            <motion.div key="details" {...collapse} className="overflow-hidden">
              <div className="flex flex-col gap-3 border-t border-line py-3 text-[13px]">
                <label className="flex items-center justify-between gap-3">
                  Who may leave messages here
                  <select className={select} value={hold.everyone ? "all" : "chosen"} onChange={(e) => set({ everyone: e.target.value === "all" })}>
                    <option value="all">All friends</option>
                    <option value="chosen">Friends I choose</option>
                  </select>
                </label>
                {!hold.everyone && (
                  <div className="flex flex-wrap gap-1.5">
                    {friends.map((f) => {
                      const on = hold.chosen.includes(f.identityId);
                      return (
                        <button
                          key={f.identityId}
                          type="button"
                          aria-pressed={on}
                          onClick={() => set({ chosen: on ? hold.chosen.filter((x) => x !== f.identityId) : [...hold.chosen, f.identityId] })}
                          className={
                            on
                              ? "flex items-center gap-1.5 rounded-lg border border-volt/60 bg-volt-soft px-2 py-1"
                              : "flex items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-muted hover:text-fg"
                          }
                        >
                          <Avatar name={f.name} color={f.color} src={f.avatar} size="2xs" /> {f.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <label className="flex items-center justify-between gap-3">
                  Space for each person
                  <select className={select} value={hold.perPersonMb ?? 0} onChange={(e) => set({ perPersonMb: Number(e.target.value) || null })}>
                    <option value={100}>100 MB</option>
                    <option value={1024}>1 GB</option>
                    <option value={10240}>10 GB</option>
                    <option value={0}>Unlimited</option>
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  Space for everyone together
                  <select className={select} value={hold.totalMb ?? 0} onChange={(e) => set({ totalMb: Number(e.target.value) || null })}>
                    <option value={1024}>1 GB</option>
                    <option value={10240}>10 GB</option>
                    <option value={102400}>100 GB</option>
                    <option value={0}>Unlimited</option>
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  Keep messages nobody collects
                  <select className={select} value={hold.keepDays ?? 0} onChange={(e) => set({ keepDays: Number(e.target.value) || null })}>
                    <option value={7}>7 days</option>
                    <option value={30}>30 days</option>
                    <option value={90}>90 days</option>
                    <option value={365}>A year</option>
                    <option value={0}>Forever</option>
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  When it's full
                  <select className={select} value={hold.deleteOldest ? "oldest" : "refuse"} onChange={(e) => set({ deleteOldest: e.target.value === "oldest" })}>
                    <option value="refuse">Refuse new messages</option>
                    <option value="oldest">Delete the oldest</option>
                  </select>
                </label>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {setHold.error && <p className="mt-2 text-[13px] text-danger">{errorMessage(setHold.error)}</p>}
      {hold.on && (held.data?.length ?? 0) > 0 && (
        <>
          <h4 className="mt-4 mb-2 text-[13px] font-medium text-muted">Held right now</h4>
          <div className="rounded-xl border border-line px-4">
            {held.data!.map((h) => (
              <div key={h.identity ?? "me"} className="flex items-center gap-3 border-b border-line py-2.5 text-[13px] last:border-b-0">
                <Inbox className="size-4 text-faint" />
                <span className="flex-1">
                  {h.name}: {h.messages} {h.messages === 1 ? "message" : "messages"}, {formatSize(h.bytes)}
                </span>
                {h.identity && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      confirm(`Delete what your mailbox holds for ${h.name}? They can still leave new messages.`) &&
                      void api.clearHeldFor(h.identity!).then(() => qc.invalidateQueries({ queryKey: ["held-for"] }))
                    }
                  >
                    Clear
                  </Button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      <p className="mt-4 text-[13px] leading-relaxed text-faint">
        What a mailbox can see: that something arrived for an inbox, roughly when, and roughly how big (messages are padded
        to a few fixed sizes). It can't read anything, can't tell who sent it, and doesn't know whose inbox is whose: each
        person's inbox has a different name on every mailbox. What it stores is encrypted on its disk too.
      </p>
    </div>
  );
}

/**
 * Which of your mailboxes hold friends' messages, ticked, in the order
 * friends try them: when one is full or off, they try the next.
 */
function WhereToHold({ hold, onChange }: { hold: HoldSettings; onChange: (mailboxes: string[] | null) => void }) {
  const nodes = usePersonalNodes().data ?? [];
  if (nodes.length === 0) return null;
  const all = nodes.map((n) => n.id);
  // Ticked ones in your order (all of them when you haven't chosen), then the rest.
  const ticked = hold.mailboxes ? hold.mailboxes.filter((id) => all.includes(id)) : all;
  const ordered = [...ticked, ...all.filter((id) => !ticked.includes(id))].map((id) => nodes.find((n) => n.id === id)!);
  const save = (next: string[]) => onChange(next.length === all.length && next.every((id, i) => id === all[i]) ? null : next);
  return (
    <div className="border-t border-line py-3">
      <div className="text-[13px] font-medium">Where to hold them</div>
      <div className="mb-2 text-[12.5px] text-faint">
        {ticked.length > 1 ? "Friends try them in this order: if one is full or off, the next." : "Tick each mailbox that should hold friends' messages."}
      </div>
      <div className="flex flex-col gap-1">
        {ordered.map((n) => {
          const i = ticked.indexOf(n.id);
          const on = i >= 0;
          const last = on && ticked.length === 1;
          return (
            <motion.label
              layout="position"
              transition={spring.smooth}
              key={n.id}
              className={cn("flex items-center gap-3 rounded-lg px-2 py-1.5 text-[13px]", on ? "bg-surface-2" : "text-muted")}
            >
              <input
                type="checkbox"
                className="size-4 accent-[var(--color-volt)]"
                checked={on}
                disabled={last}
                title={last ? "At least one mailbox holds friends' messages while this is on." : undefined}
                onChange={() => save(on ? ticked.filter((id) => id !== n.id) : [...ticked, n.id])}
              />
              {n.builtin || n.builtinOn ? <Monitor className="size-4 text-faint" /> : <Server className="size-4 text-faint" />}
              <span className="min-w-0 flex-1 truncate">{holdName(n)}</span>
              {on && ticked.length > 1 && <span className="text-[12px] text-faint tabular-nums">{i + 1}</span>}
              {on && i > 0 && (
                <button
                  type="button"
                  aria-label={`Move ${holdName(n)} up`}
                  onClick={(e) => {
                    e.preventDefault();
                    const next = [...ticked];
                    [next[i - 1], next[i]] = [next[i]!, next[i - 1]!];
                    save(next);
                  }}
                  className="rounded p-0.5 text-faint hover:bg-hover hover:text-fg"
                >
                  <ArrowUp className="size-3.5" />
                </button>
              )}
            </motion.label>
          );
        })}
      </div>
    </div>
  );
}

function holdName(n: PersonalNode) {
  if (n.builtin) return "This device";
  if (n.name) return n.name;
  if (n.builtinOn) return `Built-in mailbox on ${n.builtinOn}`;
  return `${n.id.slice(0, 12)}…`;
}

/** Friends page: friends offering to hold your messages. */
export function MailboxOffersBanner() {
  const offers = (useMailboxOffers().data ?? []).filter((o) => !o.outgoing && o.state === "pending");
  const qc = useQueryClient();
  const answer = useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) => api.answerMailboxOffer(id, accept),
    onSettled: () => void qc.invalidateQueries({ queryKey: offersKey }),
  });
  // One per friend, even if they offered several mailboxes.
  const byFriend = offers.filter((o, i) => offers.findIndex((x) => x.identity === o.identity) === i);
  if (byFriend.length === 0) return null;
  return (
    <div className="mb-4 flex flex-col gap-2">
      {byFriend.map((o) => (
        <div key={o.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[13px]">
          <Inbox className="size-4 shrink-0 text-faint" />
          <span className="flex-1 text-muted">
            <span className="font-medium text-fg">{o.name}</span> offers to hold your messages while your devices are off. They
            can't read them or see who they're from.
          </span>
          <Button
            size="sm"
            variant="primary"
            disabled={answer.isPending}
            onClick={() => offers.filter((x) => x.identity === o.identity).forEach((x) => answer.mutate({ id: x.id, accept: true }))}
          >
            Accept
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={answer.isPending}
            onClick={() => offers.filter((x) => x.identity === o.identity).forEach((x) => answer.mutate({ id: x.id, accept: false }))}
          >
            Decline
          </Button>
        </div>
      ))}
    </div>
  );
}

/** A friend's details: whether they hold your messages. */
export function FriendHoldsMine({ contact }: { contact: Contact }) {
  const offers = (useMailboxOffers().data ?? []).filter((o) => !o.outgoing && o.identity === contact.identityId);
  const qc = useQueryClient();
  const accepted = offers.some((o) => o.state === "accepted");
  const pending = offers.filter((o) => o.state === "pending");
  if (!accepted && pending.length === 0) return null;
  const label = `Let ${contact.name} hold my messages`;
  const change = async (on: boolean) => {
    if (on) for (const o of pending) await api.answerMailboxOffer(o.id, true);
    else await api.stopFriendHoldingMine(contact.identityId);
    void qc.invalidateQueries({ queryKey: offersKey });
  };
  return (
    <section className="border-b border-line px-5 py-4">
      <label className="flex items-center gap-3">
        <span className="flex-1 text-[13px] font-medium">{label}</span>
        <Switch label={label} checked={accepted} onCheckedChange={(v) => void change(v)} />
      </label>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-faint">
        {contact.name}'s mailbox keeps messages for you while your devices are off. It can't read them.
      </p>
    </section>
  );
}
