import { SettingsField as Field } from "./settings-ui";
import { useCommunitySection, SECTIONS } from "./community-settings";
import { createInvite } from "./community-dialogs";
import { may, meIn } from "../core/communities";
import { toast } from "@selfchat/ui";
/**
 * Your communities, as a narrow column of pictures in the order you
 * choose (drag), with folders that hold several (right-click a community,
 * Add to folder). A dot says something's unread, a number says how many
 * mention you, a red cross says its community server isn't answering; the
 * magnifier finds one by name; + joins or creates one. The order and the
 * folders are in your settings, so they follow you to your other devices.
 * With the layout down the side, it's on every screen with Direct messages
 * at the top (`home`).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { create } from "zustand";
import { CustomColor } from "./color-picker";
import { isHex, pickVars } from "../lib/readable-colors";
import { AnimatePresence, motion, Reorder, useDragControls, type DragControls } from "motion/react";
import {
  Bell,
  BellOff,
  CheckCheck,
  Copy,
  Eye,
  EyeOff,
  UserPlus,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  Lock,
  LogIn,
  LogOut,
  MessageCircle,
  Palette,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Settings,
  UserRound,
  X,
} from "@selfchat/ui/icons";
import { useAppState, useChats, useUpdateSettings } from "../core/queries";
import { Avatar, Button, Dialog, Input, Pane, cn, collapse, spring } from "@selfchat/ui";
import { canManageChannels, firstTextChannel, hasUnread, mentionCount, useCommunities, type Community } from "../core/communities";
import { MUTE_FOR, NOTIFY, useCommunityPrefs } from "../lib/community-prefs";
import { api } from "../core/api";
import { errorMessage } from "../core/errors";
import { useUi } from "../core/ui-store";
import { inGroups, useContextMenu, type MenuAbout, type MenuItem } from "./menu";
import { useCommunityAction } from "./community-dialogs";
import { ROLE_DOT } from "./role-color";
import { onlineIn, sameServer, withOnlineIn } from "../lib/online-in";
import { menuAtButton } from "../lib/menu-point";
import { isNarrow } from "../lib/narrow";
import {
  FOLDER_COLORS,
  addToFolder,
  changeFolder,
  folderColor,
  folderDrop,
  takeOutAt,
  folderOf,
  keyOf,
  newFolder,
  railOf,
  removeFolder,
  reorder,
  reorderFolder,
  search,
  takeOut,
  type Folder,
  type FolderColor,
  type RailEntry,
} from "../lib/rail";

/** A folder's colour behind its pictures. Spelled out so the styles are generated. */
const CUSTOM_FOLDER = "bg-current/15 text-(--pick) [[data-theme=paper]_&]:text-(--pick-paper)";
const FOLDER_BG: Record<FolderColor, string> = {
  volt: "bg-role-volt/15",
  aqua: "bg-role-aqua/15",
  sky: "bg-role-sky/15",
  lilac: "bg-role-lilac/15",
  rose: "bg-role-rose/15",
  amber: "bg-role-amber/15",
};
const FOLDER_TEXT: Record<FolderColor, string> = {
  volt: "text-role-volt",
  aqua: "text-role-aqua",
  sky: "text-role-sky",
  lilac: "text-role-lilac",
  rose: "text-role-rose",
  amber: "text-role-amber",
};
const COLOR_NAME: Record<FolderColor, string> = { volt: "Volt", aqua: "Aqua", sky: "Sky", lilac: "Lilac", rose: "Rose", amber: "Amber" };

/** The column as saved in your settings, and a way to change it. */
export function useRail() {
  const communities = useCommunities((s) => s.communities);
  const loaded = useCommunities((s) => s.loaded);
  const settings = useAppState().data?.settings;
  const save = useUpdateSettings();
  const ids = communities.map((c) => c.id).join(",");
  const saved = settings?.communityRail;
  const rail = useMemo(() => railOf(saved ?? [], ids ? ids.split(",") : []), [saved, ids]);
  const set = (next: RailEntry[]) => {
    // Not before the communities are read: one that hasn't arrived yet would drop out.
    if (!settings || !loaded) return;
    save.mutate({ ...settings, communityRail: next });
  };
  return { rail, set };
}

/** Opens a community where you left it, or its first channel. */
export function useGoToCommunity() {
  const navigate = useNavigate();
  const lastChannel = useCommunities((s) => s.lastChannel);
  return (c: Community) => {
    // A phone shows its channels first.
    if (isNarrow()) return void navigate({ to: "/communities/$communityId", params: { communityId: c.id } });
    const last = lastChannel[c.id];
    const channel = (last && c.channels[last] ? last : null) ?? firstTextChannel(c);
    if (channel) void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: c.id, channelId: channel } });
    else void navigate({ to: "/communities/$communityId", params: { communityId: c.id } });
  };
}

/**
 * Everything you can do with a community: the menu under its `name` above
 * the channels, for running it, and its right-click menu in the `rail`.
 */
export function useCommunityItems(place: "name" | "rail") {
  const { readCommunity, setMuted, leave } = useCommunities.getState();
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  const show = useCommunityAction();
  const { rail, set } = useRail();
  const me = useAppState().data;
  const profile = me?.profile;
  const mySettings = me?.settings;
  const save = useUpdateSettings();
  const communities = useCommunities((s) => s.communities);
  const openSection = useCommunitySection();
  const naming = useFolderNaming((s) => s.start);
  const prefs = useCommunityPrefs((s) => s.prefs);
  const setPrefs = useCommunityPrefs((s) => s.set);
  return (c: Community): MenuItem[] => {
    const folders = rail.filter((e): e is Folder => e.kind === "folder");
    const inFolder = folderOf(rail, c.id);
    const manage = canManageChannels(c);
    const hideMuted = !!prefs[c.id]?.hideMuted;
    const copy = async (text: string) => {
      await navigator.clipboard.writeText(text);
      toast({ id: "community-copy", text: "Copied" });
    };
    const fail = (e: unknown) => toast({ id: "community-copy", text: errorMessage(e) });
    const copyLink = async () => {
      const invite = await createInvite(c.id, c.address);
      await copy(invite.link);
    };
    const settings = SECTIONS.filter((section) => section.shown(c)).map(({ id, label, icon: Icon }) => ({
      label, icon: <Icon />, run: () => openSection(c.id, id),
    }));
    const notify = prefs[c.id]?.notifications ?? "all";
    const read = { label: "Mark as read", icon: <CheckCheck />, disabled: !hasUnread(c) && mentionCount(c) === 0, run: () => readCommunity(c.id) };
    const invite = may(c, "invite") ? [{ label: "Invite people", icon: <UserPlus />, run: () => show("invite", c.id) }] : [];
    const create = manage
      ? [
          { label: "Create channel…", icon: <Plus />, run: () => show("addChannel", c.id, null) },
          { label: "Create category…", icon: <FolderPlus />, run: () => show("addCategory", c.id) },
        ]
      : [];
    const notifications = [
      c.muted
        ? { label: "Unmute community", icon: <Bell />, run: () => setMuted(c.id, false) }
        : {
            label: "Mute community",
            icon: <BellOff />,
            run: () => {},
            items: MUTE_FOR.map((m) => ({ label: m.label, icon: null, run: () => setMuted(c.id, true, m.ms) })),
          },
      {
        label: "Notifications",
        detail: NOTIFY[notify],
        icon: <Bell />,
        run: () => {},
        items: [
          ...(Object.keys(NOTIFY) as (keyof typeof NOTIFY)[]).map((mode) => ({
            label: NOTIFY[mode],
            icon: null,
            radio: true,
            checked: mode === notify,
            run: () => setPrefs(c.id, { notifications: mode }),
          })),
          { label: "Notification settings", divider: true, icon: <Settings />, run: () => show("notifications", c.id) },
        ],
      },
      { label: "Hide muted channels", checked: hideMuted, icon: <EyeOff />, run: () => setPrefs(c.id, { hideMuted: !hideMuted }) },
    ];
    const yours = [
      ...(mySettings ? [{
        label: "Show when I'm online",
        icon: <Eye />,
        checked: onlineIn(mySettings.privacy, c, communities),
        // "Nobody" hides you everywhere: Privacy settings changes that.
        disabled: mySettings.privacy.onlineTo === "nobody",
        run: () => {
          const p = mySettings.privacy;
          const on = !onlineIn(p, c, communities);
          save.mutate({ ...mySettings, privacy: { ...p, communityOnline: withOnlineIn(p, c, communities, on) } });
          const others = sameServer(c, communities);
          if (others.length) toast({ id: "community-online", text: `${on ? "Shown" : "Hidden"} in ${others.map((o) => o.name).join(", ")} too, on the same server` });
        },
      }] : []),
      { label: "Privacy settings", icon: <Lock />, run: () => void navigate({ to: "/settings", hash: "privacy" }) },
      ...(profile ? [{ label: "Your profile in this community", icon: <UserRound />, run: () => {
        const anchor = document.querySelector<HTMLElement>(`[data-rail-key="${CSS.escape(c.id)}"] button`);
        useUi.getState().openProfile(profile.identityId, anchor?.getBoundingClientRect() ?? new DOMRect(16, 80, 40, 40), c.id);
      } }] : []),
    ];
    const folder = [
      {
        label: inFolder ? "Move to folder" : "Add to folder",
        icon: <FolderInput />,
        run: () => {},
        items: [
          ...folders.map((f) => ({
            label: f.name,
            icon: <FolderIcon />,
            disabled: f.id === inFolder?.id,
            run: () => set(addToFolder(rail, c.id, f.id)),
          })),
          {
            label: "New folder…",
            divider: folders.length > 0,
            icon: <FolderPlus />,
            run: () => {
              const id = `f${Date.now().toString(36)}`;
              const color = FOLDER_COLORS[folders.length % FOLDER_COLORS.length]!;
              set(newFolder(rail, c.id, { id, name: "Folder", color }));
              naming(id);
            },
          },
        ],
      },
      ...(inFolder ? [{ label: "Take out of folder", icon: <LogOut />, run: () => set(takeOut(rail, c.id)) }] : []),
    ];
    const last = [
      {
        label: "Copy",
        icon: <Copy />,
        run: () => {},
        items: [
          { label: "Name", icon: null, run: () => void copy(c.name).catch(fail) },
          { label: "Address", icon: null, run: () => void copy(c.address).catch(fail) },
          ...(may(c, "invite") ? [{ label: "A new invite link", icon: null, run: () => void copyLink().catch(fail) }] : []),
        ],
      },
    ];
    const leaveIt = meIn(c)?.owner ? [] : [{
      label: "Leave community",
      icon: <LogOut />,
      danger: true,
      run: () => {
        if (!confirm(`Leave ${c.name}? You can join again with a new invite.`)) return;
        leave(c.id)
          .then(() => {
            if (params.communityId === c.id) void navigate({ to: "/communities" });
          })
          .catch((e) => alert(errorMessage(e)));
      },
    }];
    const everything = { label: "Community settings", icon: <Settings />, run: () => openSection(c.id, "overview") };
    return inGroups(
      ...(place === "name"
        ? [[...invite, everything, ...create], [read, ...notifications], yours, last, leaveIt]
        : [[read, ...invite], notifications, [{ ...everything, items: settings }, ...yours], create, [...folder, ...last], leaveIt]),
    );
  };
}

/** Which folder's name and colour are being changed: after New folder, or Rename folder. */
const useFolderNaming = create<{ folder: string | null; custom: boolean; start: (id: string, custom?: boolean) => void; stop: () => void }>((set) => ({
  folder: null,
  custom: false,
  start: (folder, custom = false) => set({ folder, custom }),
  stop: () => set({ folder: null }),
}));

/** Folders open right now, on this device. */
const useOpenFolders = create<{ open: string[]; toggle: (id: string) => void }>((set) => ({
  open: [],
  toggle: (id) => set((s) => ({ open: s.open.includes(id) ? s.open.filter((x) => x !== id) : [...s.open, id] })),
}));

/** A folder in its own colour, across the top of its right-click menu. */
function FolderMark({ folder: f }: { folder: Folder }) {
  return (
    <span style={isHex(f.color) ? pickVars(f.color) : undefined} className={isHex(f.color) ? "text-(--pick) [[data-theme=paper]_&]:text-(--pick-paper)" : FOLDER_TEXT[folderColor(f)]}>
      <FolderIcon />
    </span>
  );
}

/** A community across the top of its right-click menu. */
const aboutCommunity = (c: Community): MenuAbout => ({
  name: c.name,
  color: c.color,
  picture: <Avatar name={c.name} color={c.color} src={c.picture} size="xs" />,
});

export function CommunityRail({ home = false }: { home?: boolean }) {
  const communities = useCommunities((s) => s.communities);
  const open = useUi((s) => s.open);
  const menu = useContextMenu();
  const items = useCommunityItems("rail");
  const active = useParams({ strict: false }).communityId;
  const { rail, set } = useRail();
  const navigate = useNavigate();
  /** Asks your other devices for any missing here. With none at all, the page for that explains it. */
  const sync = () => {
    if (!communities.length) return void navigate({ to: "/communities" });
    api
      .requestCommunities()
      .then(() => toast({ id: "sync-communities", text: "Asked your other devices for missing communities" }))
      .catch((e) => toast({ id: "sync-communities", kind: "error", text: errorMessage(e) }));
  };
  const byId = new Map(communities.map((c) => [c.id, c]));

  // Dragging moves things here; the new order is saved when you let go.
  const keys = rail.map(keyOf);
  const [order, setOrder] = useState(keys);
  const dragging = useRef(false);
  const joined = keys.join("|");
  useEffect(() => {
    if (!dragging.current) setOrder(joined ? joined.split("|") : []);
  }, [joined]);
  // Dragging a community onto another makes a folder of the two; onto a
  // folder puts it in. Held over the middle of a neighbour, the swap that
  // would move it out of the way waits, so there's something to drop onto.
  const pointer = useRef(0);
  // Read before the drag handles the same move, so a swap can be held back in time.
  useEffect(() => {
    const move = (e: PointerEvent) => {
      pointer.current = e.clientY;
    };
    window.addEventListener("pointermove", move, true);
    return () => window.removeEventListener("pointermove", move, true);
  }, []);
  const draggedKey = useRef<string | null>(null);
  const [onto, setOntoState] = useState<string | null>(null);
  const ontoRef = useRef<string | null>(null);
  const setOnto = (k: string | null) => {
    ontoRef.current = k;
    setOntoState(k);
  };
  const overMiddle = (key: string) => {
    const r = document.querySelector(`[data-rail-key="${CSS.escape(key)}"]`)?.getBoundingClientRect();
    if (!r) return false;
    const edge = Math.min(r.height, 44) * 0.28;
    return pointer.current > r.top + edge && pointer.current < r.top + Math.min(r.height, 44) - edge;
  };
  const dragHandlers = (key: string) => ({
    onDragStart: () => {
      draggedKey.current = key;
    },
    onDrag: () => {
      if (ontoRef.current && !overMiddle(ontoRef.current)) setOnto(null);
    },
  });
  const column = useRef<HTMLUListElement>(null);
  const destination = (source: string, y: number) => {
    if (!column.current) return null;
    const rows = Array.from(column.current.children, (item) => {
      const { top, bottom } = item.getBoundingClientRect();
      return { key: (item as HTMLElement).dataset.railKey!, top, bottom };
    });
    return folderDrop(rows, source, y);
  };
  const dropOnto = (d: string, target: string) => {
    if (target.startsWith("folder:")) set(addToFolder(rail, d, target.slice("folder:".length)));
    else {
      const folders = rail.filter((e) => e.kind === "folder").length;
      set(newFolder(rail, target, { id: `f${Date.now().toString(36)}`, name: "Folder", color: FOLDER_COLORS[folders % FOLDER_COLORS.length]! }, d));
    }
  };
  const dropped = () => {
    dragging.current = false;
    const target = ontoRef.current;
    const d = draggedKey.current;
    draggedKey.current = null;
    setOnto(null);
    if (target && d && !d.startsWith("folder:")) {
      setOrder(keys);
      dropOnto(d, target);
      return;
    }
    if (order.join("|") !== joined) set(reorder(rail, order));
  };

  const shown = order.map((k) => rail.find((e) => keyOf(e) === k)).filter((e): e is RailEntry => !!e);

  return (
    <Pane className={cn("w-[64px] shrink-0 items-center bg-rail")}>
      {menu.menu}
      {home && (
        <>
          <HomeItem />
          <div aria-hidden className="h-px w-8 shrink-0 bg-line-strong/50" />
        </>
      )}
      <Reorder.Group
        ref={column}
        as="ul"
        axis="y"
        values={order}
        onReorder={(next) => {
          dragging.current = true;
          const d = draggedKey.current;
          const moved = next.find((k, i) => k !== d && order[i] !== k);
          const r = moved && document.querySelector(`[data-rail-key="${CSS.escape(moved)}"]`)?.getBoundingClientRect();
          if (d && moved && r) {
            // Swap only once the pointer is past the neighbour's middle; over
            // the middle, a community drops onto it instead.
            const h = Math.min(r.height, 44);
            const edge = h * 0.28;
            const down = order.indexOf(moved) > order.indexOf(d);
            const past = down ? pointer.current > r.top + h - edge : pointer.current < r.top + edge;
            if (!past) {
              setOnto(!d.startsWith("folder:") && overMiddle(moved) ? moved : null);
              // The same order as a new list: the group only asks again once its list changes.
              setOrder((o) => [...o]);
              return;
            }
          }
          setOnto(null);
          setOrder(next);
        }}
        aria-label="Your communities"
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-x-hidden overflow-y-auto py-2.5"
      >
        {shown.map((e) =>
          e.kind === "community" ? (
            byId.get(e.id) && (
              <RailItem
                key={e.id}
                community={byId.get(e.id)!}
                active={e.id === active}
                onContextMenu={(ev) => menu.open(ev, items(byId.get(e.id)!), { about: aboutCommunity(byId.get(e.id)!) })}
                onDropped={dropped}
                drag={dragHandlers(e.id)}
                dropTarget={onto === e.id}
              />
            )
          ) : (
            <FolderItem
              key={keyOf(e)}
              folder={e}
              communities={e.communities.map((id) => byId.get(id)).filter((c): c is Community => !!c)}
              active={active}
              onMenu={(ev, c) => menu.open(ev, items(c), { about: aboutCommunity(c) })}
              onFolderMenu={(ev) => menu.open(ev, folderItems(e), { about: { name: e.name, picture: <FolderMark folder={e} /> } })}
              onDropped={dropped}
              onReorder={(ids) => set(reorderFolder(rail, e.id, ids))}
              onInnerDrag={(y) => setOnto(destination(keyOf(e), y)?.target ?? null)}
              onInnerDrop={(id, y) => {
                setOnto(null);
                const drop = destination(keyOf(e), y);
                if (!drop) return false;
                if (drop.target !== undefined) dropOnto(id, drop.target);
                else set(takeOutAt(rail, id, drop.index));
                return true;
              }}
              drag={dragHandlers(keyOf(e))}
              dropTarget={onto === keyOf(e)}
            />
          ),
        )}
      </Reorder.Group>
      <div className="flex w-full justify-center border-t border-line-strong/30 py-2.5">
        <button
          type="button"
          aria-label="Join or create a community"
          aria-expanded={menu.expanded}
          data-tooltip="Join or create a community"
          data-tooltip-side="right"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            menu.open(menuAtButton(e, r.right + 6, r.top - 130), [
              { label: "Join a community", icon: <LogIn />, run: () => open("joinCommunity") },
              { label: "Create a community", icon: <Plus />, run: () => open("createCommunity") },
              { label: "Sync communities", divider: true, icon: <RotateCw />, run: sync },
            ]);
          }}
          className="flex size-10 items-center justify-center rounded-[13px] bg-canvas text-muted transition-colors hover:bg-surface hover:text-fg"
        >
          <Plus className="size-4" />
        </button>
      </div>
      <FolderDialog rail={rail} onSave={set} />
    </Pane>
  );

  function folderItems(f: Folder): MenuItem[] {
    const inside = f.communities.map((id) => byId.get(id)).filter((c): c is Community => !!c);
    const { readCommunity, setMuted } = useCommunities.getState();
    const allMuted = inside.every((c) => c.muted);
    return inGroups([
      { label: "Rename folder…", icon: <Pencil />, run: () => useFolderNaming.getState().start(f.id) },
      {
        label: "Colour",
        icon: <Palette />,
        run: () => {},
        items: [...FOLDER_COLORS.map((color) => ({
          label: COLOR_NAME[color],
          icon: <span aria-hidden className={cn("size-3 rounded-full", ROLE_DOT[color])} />,
          disabled: folderColor(f) === color,
          run: () => set(changeFolder(rail, f.id, { color })),
        })), {
          label: "Custom colour…",
          divider: true,
          icon: <Palette />,
          run: () => useFolderNaming.getState().start(f.id, true),
        }],
      },
    ], [
      { label: "Mark all as read", icon: <CheckCheck />, run: () => inside.forEach((c) => readCommunity(c.id)) },
      allMuted
        ? { label: "Unmute all", icon: <Bell />, run: () => inside.forEach((c) => setMuted(c.id, false)) }
        : { label: "Mute all", icon: <BellOff />, run: () => inside.forEach((c) => setMuted(c.id, true)) },
    ], [
      { label: "Take everything out", icon: <LogOut />, run: () => set(removeFolder(rail, f.id)) },
    ]);
  }
}

/** An unread count on a rail button; `onVolt` turns it dark so it stands out on a button that's volt itself. */
function Badge({ count, onVolt }: { count: number; onVolt?: boolean }) {
  return (
    <span
      className={cn(
        "absolute -right-1 -bottom-1 min-w-[18px] rounded-full px-1 text-center text-[11px] leading-[18px] font-semibold ring-2 ring-rail",
        onVolt ? "bg-on-volt text-volt" : "bg-volt text-on-volt",
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

interface DragHandlers {
  onDragStart: () => void;
  onDrag: (y: number) => void;
}

function RailItem({
  community: c,
  active,
  onContextMenu,
  onDropped,
  drag,
  dropTarget,
}: {
  community: Community;
  active: boolean;
  onContextMenu: (e: React.MouseEvent) => void;
  onDropped: (info: { y: number }) => void;
  drag?: DragHandlers;
  /** Something's held over it, to make a folder with it. */
  dropTarget?: boolean;
}) {
  const go = useGoToCommunity();
  const unread = hasUnread(c);
  const mentions = mentionCount(c);
  const offline = !!c.offline;
  return (
    <Reorder.Item
      as="li"
      value={c.id}
      transition={spring.smooth}
      whileDrag={{ scale: 1.08, zIndex: 10 }}
      onDragStart={drag?.onDragStart}
      onDrag={(_, info) => drag?.onDrag(info.point.y - window.scrollY)}
      onDragEnd={(_, info) => onDropped({ y: info.point.y - window.scrollY })}
      data-rail-key={c.id}
      className="relative flex w-full touch-none justify-center"
    >
      {/* Held over it: drop to make a folder. */}
      {dropTarget && <span aria-hidden className="pointer-events-none absolute -inset-y-1 left-1/2 w-[52px] -translate-x-1/2 rounded-[17px] bg-volt-soft ring-2 ring-volt" />}
      {/* The bar on the left edge: tall for where you are, a dot for unread. */}
      {active && <motion.span layoutId="rail-active" transition={spring.snappy} aria-hidden className="absolute top-2 bottom-2 -left-px w-[3px] rounded-r-full bg-volt" />}
      {!active && unread && <span aria-hidden className="absolute top-1/2 -left-px h-2 w-[3px] -translate-y-1/2 rounded-r-full bg-fg" />}
      <CommunityButton community={c} active={active} unread={unread} mentions={mentions} offline={offline} onClick={() => go(c)} onContextMenu={onContextMenu} />
    </Reorder.Item>
  );
}

function CommunityButton({
  community: c,
  active,
  unread,
  mentions,
  offline,
  onClick,
  onContextMenu,
}: {
  community: Community;
  active: boolean;
  unread: boolean;
  mentions: number;
  offline: boolean;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null);
  const held = useRef(false);
  const clear = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => clear, []);
  return (
    <button
      type="button"
      aria-haspopup="menu"
      onClick={(e) => {
        if (!held.current || e.detail === 0) onClick();
        held.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.right, clientY: r.top }));
      }}
      onPointerDown={(e) => {
        clear();
        held.current = false;
        if (e.pointerType !== "touch") return;
        const { currentTarget, clientX: x, clientY: y } = e;
        hold.current = { x, y, timer: window.setTimeout(() => {
          currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
          held.current = true;
        }, 500) };
      }}
      onPointerMove={(e) => {
        const h = hold.current;
        if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) clear();
      }}
      onPointerUp={clear}
      onPointerCancel={clear}
      onContextMenu={(e) => {
        if (held.current) return e.preventDefault();
        if (hold.current) held.current = true;
        clear();
        onContextMenu(e);
      }}
      aria-current={active ? "page" : undefined}
      aria-label={`${c.name}${offline ? ", not responding" : ""}${unread ? ", unread" : ""}${mentions ? `, ${mentions} mention${mentions === 1 ? "" : "s"}` : ""}`}
      data-tooltip={offline ? `${c.name} · Not responding` : c.name}
      data-tooltip-side="right"
      className="group relative flex size-11 items-center justify-center rounded-[14px]"
    >
      <Avatar
        name={c.name}
        color={c.color}
        src={c.picture}
        size="md"
        className={cn(
          "size-11 rounded-[14px] text-sm transition-[filter,opacity]",
          (c.muted || offline) && !active && "opacity-55",
          offline && "grayscale",
          !active && "group-hover:brightness-110",
          active && "ring-2 ring-volt ring-offset-2 ring-offset-rail",
        )}
      />
      {offline ? (
        <span role="img" aria-label="Not responding" className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full bg-danger text-white ring-2 ring-rail">
          <X className="size-3" strokeWidth={3} />
        </span>
      ) : (
        mentions > 0 && <Badge count={mentions} />
      )}
    </button>
  );
}

/** A folder: its communities' pictures small inside it; click to open it and show them below. */
function FolderItem({
  folder,
  communities,
  active,
  onMenu,
  onFolderMenu,
  onDropped,
  onReorder,
  onInnerDrag,
  onInnerDrop,
  drag,
  dropTarget,
}: {
  folder: Folder;
  communities: Community[];
  active: string | undefined;
  onMenu: (e: React.MouseEvent, c: Community) => void;
  onFolderMenu: (e: React.MouseEvent) => void;
  onDropped: () => void;
  onReorder: (ids: string[]) => void;
  /** A community dragged out of the open folder. */
  onInnerDrag: (y: number) => void;
  onInnerDrop: (id: string, y: number) => boolean;
  drag: DragHandlers;
  dropTarget: boolean;
}) {
  const [moving, setMoving] = useState(false);
  const controls = useDragControls();
  const isOpen = useOpenFolders((s) => s.open.includes(folder.id));
  const toggle = useOpenFolders((s) => s.toggle);
  const color = folderColor(folder);
  const custom = isHex(folder.color);
  const unread = communities.some(hasUnread);
  const mentions = communities.reduce((n, c) => n + mentionCount(c), 0);
  const holdsActive = communities.some((c) => c.id === active);
  const [inner, setInner] = useState(communities.map((c) => c.id));
  const innerKey = communities.map((c) => c.id).join("|");
  useEffect(() => setInner(innerKey ? innerKey.split("|") : []), [innerKey]);
  return (
    <Reorder.Item
      as="li"
      value={`folder:${folder.id}`}
      dragListener={false}
      dragControls={controls}
      transition={spring.smooth}
      whileDrag={{ scale: 1.05, zIndex: 10 }}
      onDragStart={drag.onDragStart}
      onDrag={(_, info) => drag.onDrag(info.point.y - window.scrollY)}
      onDragEnd={onDropped}
      data-rail-key={`folder:${folder.id}`}
      className={cn("relative flex w-full flex-col items-center", moving && "z-20")}
    >
      {dropTarget && <span aria-hidden className="pointer-events-none absolute -top-1 left-1/2 h-[52px] w-[52px] -translate-x-1/2 rounded-[17px] bg-volt-soft ring-2 ring-volt" />}
      {!isOpen && holdsActive && <motion.span layoutId="rail-active" transition={spring.snappy} aria-hidden className="absolute top-2 bottom-2 -left-px w-[3px] rounded-r-full bg-volt" />}
      {!isOpen && !holdsActive && unread && <span aria-hidden className="absolute top-[22px] -left-px h-2 w-[3px] -translate-y-1/2 rounded-r-full bg-fg" />}
      <div style={custom ? pickVars(folder.color) : undefined} className={cn("relative flex w-[54px] flex-col items-center rounded-[18px]", isOpen && [custom ? CUSTOM_FOLDER : [FOLDER_BG[color], FOLDER_TEXT[color]], "ring-1 ring-current/40 ring-inset"])}>
        <FolderButton
          folder={folder}
          communities={communities}
          open={isOpen}
          mentions={isOpen ? 0 : mentions}
          unread={unread}
          controls={controls}
          onClick={() => toggle(folder.id)}
          onContextMenu={onFolderMenu}
        />
        <AnimatePresence initial={false}>
          {isOpen && (
            <motion.div key="contents" {...collapse} className={cn("w-full", !moving && "overflow-hidden")}>
              <Reorder.Group
                as="ul"
                axis="y"
                values={inner}
                onReorder={setInner}
                aria-label={`In ${folder.name}`}
                className="flex flex-col items-center gap-2 pt-1 pb-1.5 text-fg"
              >
                {inner.map((id) => {
                  const c = communities.find((x) => x.id === id);
                  return c ? (
                    <RailItem
                      key={id}
                      community={c}
                      active={id === active}
                      onContextMenu={(e) => onMenu(e, c)}
                      drag={{ onDragStart: () => setMoving(true), onDrag: onInnerDrag }}
                      onDropped={({ y }) => {
                        setMoving(false);
                        if (onInnerDrop(id, y)) return;
                        if (inner.join("|") !== innerKey) onReorder(inner);
                      }}
                    />
                  ) : null;
                })}
              </Reorder.Group>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Reorder.Item>
  );
}

function FolderButton({
  folder,
  communities,
  open,
  mentions,
  unread,
  controls,
  onClick,
  onContextMenu,
}: {
  folder: Folder;
  communities: Community[];
  open: boolean;
  mentions: number;
  unread: boolean;
  controls: DragControls;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const color = folderColor(folder);
  const custom = isHex(folder.color);
  return (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={onContextMenu}
      onPointerDown={(e) => controls.start(e)}
      aria-expanded={open}
      aria-label={`${folder.name}, folder of ${communities.length}${unread ? ", unread" : ""}${mentions ? `, ${mentions} mention${mentions === 1 ? "" : "s"}` : ""}`}
      data-tooltip={`${folder.name} · ${communities.length} ${communities.length === 1 ? "community" : "communities"}`}
      data-tooltip-side="right"
      style={custom ? pickVars(folder.color) : undefined}
      className={cn("relative flex shrink-0 touch-none items-center justify-center", custom ? CUSTOM_FOLDER : [FOLDER_TEXT[color], FOLDER_BG[color]],
        open ? "h-9 w-full gap-1 rounded-t-[18px] border-b border-current/30" : "mt-1 h-11 w-12 rounded-[12px] rounded-tl-[5px] ring-1 ring-current/60 ring-inset")}
    >
      {open ? (
        <>
          <FolderIcon className="size-4" />
          <span aria-hidden className="text-[12px] font-semibold tabular-nums text-fg">{communities.length}</span>
        </>
      ) : (
        <span aria-hidden className={cn("grid gap-0.5", communities.length > 1 && "grid-cols-2")}>
          <span className="absolute -top-1 left-0 h-[5px] w-5 rounded-t-md bg-current" />
          {communities.slice(0, 4).map((c) => (
            <Avatar key={c.id} name={c.name} color={c.color} src={c.picture} size="sm" className={cn("rounded-[5px] text-[7px]", communities.length === 1 ? "size-6 text-[10px]" : "size-4")} />
          ))}
        </span>
      )}
      {mentions > 0 && <Badge count={mentions} />}
    </button>
  );
}

/** A folder's name and colour: after New folder, and from Rename folder. */
function FolderDialog({ rail, onSave }: { rail: RailEntry[]; onSave: (rail: RailEntry[]) => void }) {
  const { folder: id, stop, custom } = useFolderNaming();
  const folder = rail.find((e): e is Folder => e.kind === "folder" && e.id === id);
  const [name, setName] = useState("");
  const [color, setColor] = useState("sky");
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (folder) {
      setName(folder.name);
      setColor(isHex(folder.color) ? folder.color : custom ? "#7cb8ff" : folderColor(folder));
      setEditing(custom || isHex(folder.color));
    }
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return (
    <Dialog open={!!id && !!folder} onClose={stop} title="Folder" description="Its name and colour, only for you.">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!folder || !name.trim()) return;
          onSave(changeFolder(rail, folder.id, { name, color }));
          stop();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} data-autofocus />
        </Field>
        <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-2">
          {FOLDER_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={COLOR_NAME[c]}
              data-tooltip={COLOR_NAME[c]}
              onClick={() => { setEditing(false); setColor(c); }}
              className={cn("flex size-8 items-center justify-center rounded-full border", color === c ? "border-volt-text" : "border-transparent hover:border-line-strong")}
            >
              <span className={cn("size-5 rounded-full", ROLE_DOT[c])} />
            </button>
          ))}
        </div>
        <Button type="button" aria-expanded={editing} onClick={() => {
          if (!editing && !isHex(color)) setColor("#7cb8ff");
          setEditing(!editing);
        }}>
          <Palette /> Custom colour
        </Button>
        <AnimatePresence initial={false}>
          {editing && (
            <motion.div key="colour" {...collapse} className="overflow-hidden">
              <CustomColor draft solidOnly label="Folder colour" value={isHex(color) ? color : "#7cb8ff"} onChange={setColor} />
            </motion.div>
          )}
        </AnimatePresence>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Find a community by name, including inside folders: type, arrow keys, Enter. */
export function FindCommunityDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const communities = useCommunities((s) => s.communities);
  const { rail } = useRail();
  const go = useGoToCommunity();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (open) {
      setQuery("");
      setAt(0);
    }
  }, [open]);
  const found = search(communities, query);
  const pick = (c: Community | undefined) => {
    if (!c) return;
    onClose();
    go(c);
  };
  return (
    <Dialog open={open} onClose={onClose} title="Find a community" description="Search your communities by name, including those in folders.">
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setAt((i) => Math.min(found.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setAt((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(found[at]);
              }
            }}
            placeholder="Community name"
            aria-label="Community name"
            role="combobox"
            aria-expanded
            aria-controls="find-community-results"
            aria-activedescendant={found[at] ? `find-community-${found[at]!.id}` : undefined}
            className="pl-9"
            data-autofocus
          />
        </div>
        <ul id="find-community-results" role="listbox" aria-label="Communities" className="max-h-72 overflow-y-auto rounded-2xl border border-line bg-surface px-2 py-1">
          {found.length === 0 ? (
            <li className="px-2 py-2.5 text-[13px] text-faint">No community by that name.</li>
          ) : (
            found.map((c, i) => {
              const folder = folderOf(rail, c.id);
              return (
                <li
                  key={c.id}
                  id={`find-community-${c.id}`}
                  role="option"
                  aria-selected={i === at}
                  onMouseEnter={() => setAt(i)}
                  onClick={() => pick(c)}
                  className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5", i === at && "bg-hover")}
                >
                  <Avatar name={c.name} color={c.color} src={c.picture} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {folder && (
                    <span className="flex items-center gap-1 text-[12.5px] text-faint">
                      <FolderIcon className="size-3.5" />
                      {folder.name}
                    </span>
                  )}
                </li>
              );
            })
          )}
        </ul>
      </div>
    </Dialog>
  );
}

/** Direct messages: your chats and groups, at the top of the column. */
function HomeItem() {
  const navigate = useNavigate();
  const setFriendsOpen = useUi((s) => s.setFriendsOpen);
  const here = useRouterState({ select: (s) => s.location.pathname.startsWith("/direct") });
  const chats = useChats().data ?? [];
  const unread = chats.reduce((n, c) => n + c.unread, 0);
  const waiting = chats.filter((c) => c.request || c.invitedBy).length;
  const count = unread + waiting;
  return (
    <div className="relative flex w-full justify-center pt-2.5 pb-2">
      {here && <motion.span layoutId="rail-active" transition={spring.snappy} aria-hidden className="absolute top-4.5 bottom-4 -left-px w-[3px] rounded-r-full bg-volt" />}
      <button
        type="button"
        onClick={() => {
          setFriendsOpen(false);
          void navigate({ to: "/direct" });
        }}
        aria-current={here ? "page" : undefined}
        aria-label={`Direct messages${count ? `, ${count} unread` : ""}`}
        data-tooltip="Direct messages"
        data-tooltip-side="right"
        className={cn(
          "relative flex size-11 items-center justify-center rounded-[14px] transition-colors",
          here ? "bg-volt text-on-volt" : "bg-canvas text-muted hover:bg-surface hover:text-fg",
        )}
      >
        <MessageCircle className="size-5" />
        {count > 0 && <Badge count={count} onVolt={here} />}
      </button>
    </div>
  );
}
