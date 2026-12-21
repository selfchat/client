import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useRouter } from "@tanstack/react-router";
import { Avatar, Command, CommandEmpty, CommandInput, CommandItem, CommandList, Popover, PopoverContent, PopoverTrigger, cn } from "@selfchat/ui";
import { Hash, Pin, PinOff, Plus, Volume2, X } from "@selfchat/ui/icons";
import { useChats } from "../core/queries";
import { allChannels, may, useCommunities } from "../core/communities";
import { channelPath, chatPath, useNewTab } from "../core/chat-tabs";
import { closeTab, suggestions, visit, type TabState } from "../lib/chat-tabs";
import { inGroups, useContextMenu } from "./menu";
import { TabMark } from "./settings-ui";
import { motion } from "motion/react";

type Destination = {
  path: string;
  name: string;
  detail: string;
  color: string;
  picture?: string | null;
  kind: "chat" | "voice" | "text";
  recent: number;
  unread: boolean;
};

function restore(key: string): TabState {
  const empty: TabState = { tabs: [], active: null, visits: {} };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!Array.isArray(saved?.pins) || !saved.visits || typeof saved.visits !== "object") return empty;
    return { ...empty, tabs: saved.pins.map((path: string) => ({ path, pinned: true })), visits: saved.visits };
  } catch {
    return empty;
  }
}

function TabIcon({ item, small, current }: { item: Destination; small?: boolean; current?: boolean }) {
  const Icon = item.kind === "voice" ? Volume2 : Hash;
  return item.kind !== "chat" && small ? <Icon className={cn("size-4 shrink-0", current ? "text-volt-text" : "text-muted")} /> : (
    <Avatar name={item.kind === "chat" ? item.name : item.detail} color={item.color} src={item.picture} size={small ? "xs" : "sm"} className={small ? "size-5 text-[10px]" : undefined} />
  );
}

export function ChatTabs({ account }: { account: string }) {
  const key = "selfchat.tabs." + account;
  const [state, setState] = useState(() => restore(key));
  const router = useRouter();
  const location = useLocation();
  const chats = useChats().data;
  const communities = useCommunities((s) => s.communities);
  const menu = useContextMenu();
  const current = useRef<HTMLDivElement>(null);
  const { open, setOpen } = useNewTab();
  const [query, setQuery] = useState("");
  const destinations = useMemo(() => {
    const map = new Map<string, Destination>();
    for (const chat of chats ?? []) {
      if (chat.request || chat.invitedBy || (chat.closed && chat.kind !== "direct")) continue;
      if (chat.closed && !chat.members.some((m) => m.friend && !m.blocked)) continue;
      const person = chat.kind === "direct" ? chat.members[0] : undefined;
      const path = chatPath(chat.id);
      map.set(path, { path, name: chat.title, detail: person ? "Direct messages" : "Group", kind: "chat",
        color: person?.color ?? "var(--color-volt)", picture: person?.avatar, recent: chat.lastMessage?.sentAt ?? 0, unread: chat.unread > 0 });
    }
    for (const community of communities) {
      for (const channel of allChannels(community)) {
        if (!may(community, "viewChannel", channel.id)) continue;
        const path = channelPath(community.id, channel.id);
        map.set(path, { path, name: channel.name, detail: community.name, color: community.color, kind: channel.kind,
          recent: 0, unread: !community.muted && !channel.muted && channel.unread > 0 });
      }
    }
    return map;
  }, [chats, communities]);
  const path = destinations.get(location.pathname)?.path;
  const separate = !!location.state.newChatTab;
  useLayoutEffect(() => {
    const now = Date.now();
    if (path) setState((s) => visit(s, path, separate, now));
  }, [path, separate]);
  useLayoutEffect(() => {
    // The open tab stays in sight, also when the window gets narrower.
    const show = () => current.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    show();
    window.addEventListener("resize", show);
    return () => window.removeEventListener("resize", show);
  }, [path, state.tabs]);
  useEffect(() => {
    try {
      const pins = state.tabs.filter((t) => t.pinned).map((t) => t.path);
      localStorage.setItem(key, JSON.stringify({ pins, visits: state.visits }));
    } catch {
      // Keep tabs usable when local storage is unavailable.
    }
  }, [state, key]);
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  const tabs = state.tabs.filter((t) => destinations.has(t.path));
  const go = (target: string) => router.history.push(target, { newChatTab: true });
  const close = (target: string, others = false) => {
    const next = closeTab({ ...state, tabs }, target, others);
    setState(next);
    if (others || path === target) go(next.active ?? "/direct");
  };
  const choices = useMemo(() => {
    if (!open) return [];
    const all = [...destinations.values()];
    const needle = query.trim().toLowerCase();
    return needle
      ? all.filter((d) => ("#" + d.name + " " + d.detail).toLowerCase().includes(needle))
      : suggestions(all, state.visits);
  }, [open, destinations, query, state.visits]);

  return (
    <nav aria-label="Chat tabs" className="flex min-w-0 items-center gap-1 self-stretch">
      {/* A pixel further down than the bar, so the chosen tab's line sits on the bar's own. */}
      <motion.div layoutScroll className="-mb-px flex min-w-0 gap-2.5 self-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        {tabs.map((tab) => {
          const item = destinations.get(tab.path)!;
          const selected = path === item.path;
          return (
            <div key={item.path} ref={selected ? current : undefined}
              onContextMenu={(e) => menu.open(e, inGroups([
                { label: tab.pinned ? "Unpin tab" : "Pin tab", icon: tab.pinned ? <PinOff /> : <Pin />, run: () =>
                  setState((s) => ({ ...s, tabs: s.tabs.map((t) => t.path === tab.path ? { ...t, pinned: !t.pinned } : t)
                    .sort((a, b) => Number(b.pinned) - Number(a.pinned)) })) },
              ], [
                { label: "Close tab", icon: <X />, run: () => close(tab.path) },
                { label: "Close all other tabs", icon: null, disabled: tabs.length < 2, run: () => close(tab.path, true) },
              ]), { about: { name: item.name, color: item.color, picture: <TabIcon item={item} small /> } })}
              className={cn("group/tab flex shrink-0 items-center gap-1 transition-colors", selected ? "text-fg" : "text-muted hover:text-fg")}>
              <button type="button" aria-current={selected ? "page" : undefined}
                aria-label={item.name + " · " + item.detail} data-tooltip={item.name + " · " + item.detail} data-tooltip-side="bottom"
                className="relative flex h-full max-w-44 items-center gap-2 text-[13px] font-medium max-lg:max-w-32"
                onClick={() => go(item.path)}>
                <TabIcon item={item} small current={selected} />
                <span className="truncate">{item.name}</span>
                {selected && <TabMark id="chat-tab" />}
              </button>
              {/* One place at the end: pinned, unread, or the way to close it. */}
              <span className="relative grid size-5 shrink-0 place-items-center">
                {item.unread && !selected
                  ? <span className={cn("size-1.5 rounded-full bg-volt-text", !tab.pinned && "group-focus-within/tab:opacity-0 group-hover/tab:opacity-0")} role="img" aria-label="Unread" />
                  : tab.pinned && <Pin className="size-3.5 text-faint" aria-label="Pinned" />}
                {!tab.pinned && (
                  <button type="button" aria-label={"Close " + item.name} onClick={() => close(tab.path)}
                    className={cn("absolute inset-0 grid place-items-center rounded-md text-faint hover:bg-hover hover:text-fg",
                      !selected && "opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100")}>
                    <X className="size-3.5" />
                  </button>
                )}
              </span>
            </div>
          );
        })}
      </motion.div>
      {menu.menu}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" aria-label="New tab" data-tooltip="New tab" data-tooltip-side="bottom"
            className="grid size-8 shrink-0 place-items-center rounded-[10px] text-muted hover:bg-hover hover:text-fg aria-expanded:bg-surface-2">
            <Plus className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" aria-label="New tab" className="w-[356px]">
          <Command label="Open in new tab" shouldFilter={false}>
            <CommandInput placeholder="Open in a new tab…" value={query} onValueChange={setQuery} />
            <CommandList className="mt-1 max-h-[min(22rem,calc(var(--radix-popover-content-available-height)-4rem))]">
              <CommandEmpty className="p-4 text-center text-sm text-muted">No chats or channels found.</CommandEmpty>
              {!query.trim() && choices.length > 0 && <p className="px-2 py-1.5 text-xs font-medium text-muted">Suggested</p>}
              {choices.map((item) => (
                <CommandItem key={item.path} value={item.path} onSelect={() => { setOpen(false); go(item.path); }}>
                  <TabIcon item={item} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 truncate text-[13.5px] font-medium">
                      {item.kind !== "chat" && <TabIcon item={item} small />}
                      <span className="truncate">{item.name}</span>
                    </div>
                    <p className="truncate text-xs text-muted">{item.detail}</p>
                  </div>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </nav>
  );
}
