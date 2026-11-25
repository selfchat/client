/**
 * A community's rooms: its name and menu at the top, rooms outside any
 * category, then categories you can fold, each with its rooms and voice
 * rooms. People in a voice room show under it. Members who may manage
 * rooms can drag rooms and categories and add a room from a category's +.
 */
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion, Reorder, useDragControls } from "motion/react";
import { Bell, BellOff, CheckCheck, ChevronDown, GripVertical, Hash, LogOut, Plus, Settings, UserPlus, Volume2 } from "lucide-react";
import { Pane, PaneHeader, RoomRow, cn, collapse, spring } from "@selfchat/ui";
import { api } from "../core/api";
import { useCall } from "../core/queries";
import { canManageRooms, useCommunities, type Category, type Community, type Room } from "../core/communities";
import { useUi } from "../core/ui-store";
import { CallDock } from "./call";
import { MeCard } from "./status-menu";
import { useContextMenu } from "./people";
import { useCommunityDialog } from "./community-dialogs";
import { TalkingAvatar, joinVoiceRoom, useVoiceRoom } from "./community-voice";

export function RoomsPane({ community, activeRoom, className }: { community: Community; activeRoom: string | undefined; className?: string }) {
  const navigate = useNavigate();
  const menu = useContextMenu();
  const show = useCommunityDialog((s) => s.show);
  const { leave, setCategories, setLoose, readCommunity } = useCommunities.getState();
  const manage = canManageRooms(community);

  return (
    <Pane className={cn("w-[248px] shrink-0", className)}>
      {menu.menu}
      <PaneHeader className="px-2">
        <button
          type="button"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            menu.open({ ...e, preventDefault: () => {}, clientX: r.left + 4, clientY: r.bottom + 4 }, [
              { label: "Invite people", icon: <UserPlus />, run: () => show("invite", community.id) },
              { label: "Community settings", icon: <Settings />, run: () => show("settings", community.id) },
              { label: "Notification settings", icon: <Bell />, run: () => show("notifications", community.id) },
              { label: "Mark all as read", icon: <CheckCheck />, run: () => readCommunity(community.id) },
              {
                label: "Leave community",
                icon: <LogOut />,
                danger: true,
                run: () => {
                  if (!confirm(`Leave ${community.name}? You can join again with a new invite.`)) return;
                  leave(community.id);
                  void navigate({ to: "/communities" });
                },
              },
            ]);
          }}
          className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2 text-left hover:bg-hover"
        >
          <span className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold tracking-tight">{community.name}</span>
          {community.muted && <BellOff aria-label="Muted" className="size-3.5 shrink-0 text-faint" />}
          <ChevronDown className="size-4 shrink-0 text-faint" />
        </button>
      </PaneHeader>

      <div className="flex-1 overflow-x-hidden overflow-y-auto p-2">
        <RoomList community={community} ids={community.loose} manage={manage} active={activeRoom} onReorder={(ids) => setLoose(community.id, ids)} />
        <Reorder.Group
          as="div"
          axis="y"
          values={community.categories.map((k) => k.id)}
          onReorder={(ids) => setCategories(community.id, ids)}
          className="flex flex-col"
        >
          {community.categories.map((k) =>
            manage ? (
              <DraggableCategory key={k.id} community={community} category={k} manage active={activeRoom} />
            ) : (
              <div key={k.id}>
                <CategoryBlock community={community} category={k} manage={false} active={activeRoom} />
              </div>
            ),
          )}
        </Reorder.Group>
        {community.loose.length === 0 && community.categories.length === 0 && <p className="px-3 py-6 text-center text-[13px] text-muted">No rooms yet.</p>}
      </div>
      <CallDock />
      <MeCard />
    </Pane>
  );
}

/** A category you can drag by its grip. */
function DraggableCategory({ community, category, manage, active }: { community: Community; category: Category; manage: boolean; active: string | undefined }) {
  const controls = useDragControls();
  return (
    <Reorder.Item as="div" value={category.id} dragListener={false} dragControls={controls} transition={spring.smooth} whileDrag={{ scale: 1.02, zIndex: 10 }}>
      <CategoryBlock community={community} category={category} manage={manage} active={active} onGrip={(e) => controls.start(e)} />
    </Reorder.Item>
  );
}

function CategoryBlock({
  community,
  category: k,
  manage,
  active,
  onGrip,
}: {
  community: Community;
  category: Category;
  manage: boolean;
  active: string | undefined;
  onGrip?: (e: React.PointerEvent) => void;
}) {
  const fold = useCommunities((s) => s.fold);
  const setCategoryRooms = useCommunities((s) => s.setCategoryRooms);
  const show = useCommunityDialog((s) => s.show);
  const rooms = k.rooms.map((id) => community.rooms[id]!).filter(Boolean);
  const unread = rooms.some((r) => !r.muted && r.unread > 0);
  const mentions = rooms.reduce((n, r) => n + (r.muted ? 0 : r.mentions), 0);
  return (
    <section className="group/category mt-3" aria-labelledby={`cat-${k.id}`}>
      <div className="relative flex items-center gap-0.5 px-0.5 py-1">
        {manage && (
          <span
            onPointerDown={onGrip}
            aria-hidden
            data-tooltip="Drag to move the category"
            className="absolute -left-2 flex h-5 w-3 cursor-grab touch-none items-center justify-center text-faint opacity-0 group-hover/category:opacity-100 active:cursor-grabbing"
          >
            <GripVertical className="size-3.5" />
          </span>
        )}
        <button
          type="button"
          id={`cat-${k.id}`}
          aria-expanded={!k.folded}
          onClick={() => fold(community.id, k.id)}
          className={cn(
            "flex flex-1 items-center gap-1 rounded-md px-1 text-left text-[11.5px] font-semibold tracking-wide uppercase hover:text-muted",
            k.folded && unread ? "text-fg" : "text-faint",
          )}
        >
          <motion.span animate={{ rotate: k.folded ? -90 : 0 }} transition={spring.snappy} className="flex">
            <ChevronDown className="size-3.5" />
          </motion.span>
          <span className="truncate">{k.name}</span>
          {k.folded && unread && mentions === 0 && <span aria-label="Unread" className="ml-auto size-1.5 rounded-full bg-fg" />}
          {k.folded && mentions > 0 && (
            <span className="ml-auto min-w-5 rounded-full bg-volt px-1.5 text-center text-[11px] font-semibold text-on-volt normal-case">{mentions}</span>
          )}
        </button>
        {manage && (
          <button
            type="button"
            aria-label={`Add a room to ${k.name}`}
            data-tooltip="Add a room"
            onClick={() => show("addRoom", community.id, k.id)}
            className="rounded-md p-0.5 text-faint opacity-0 group-hover/category:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100"
          >
            <Plus className="size-3.5" />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {!k.folded && (
          <motion.div key="rooms" {...collapse} className="overflow-hidden">
            <RoomList community={community} ids={k.rooms} manage={manage} active={active} onReorder={(ids) => setCategoryRooms(community.id, k.id, ids)} />
            {k.rooms.length === 0 && <p className="px-2 py-1.5 text-[12.5px] text-faint">No rooms in this category.</p>}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

/** Rooms in a row; drag to reorder when you may manage rooms. */
function RoomList({
  community,
  ids,
  manage,
  active,
  onReorder,
}: {
  community: Community;
  ids: string[];
  manage: boolean;
  active: string | undefined;
  onReorder: (ids: string[]) => void;
}) {
  if (ids.length === 0) return null;
  return manage ? (
    <Reorder.Group as="div" axis="y" values={ids} onReorder={onReorder} className="flex flex-col gap-0.5">
      {ids.map((id) => (
        <Reorder.Item key={id} as="div" value={id} transition={spring.smooth} whileDrag={{ scale: 1.02, zIndex: 10 }}>
          <RoomItem community={community} room={community.rooms[id]!} active={id === active} />
        </Reorder.Item>
      ))}
    </Reorder.Group>
  ) : (
    <div className="flex flex-col gap-0.5">
      {ids.map((id) => (
        <RoomItem key={id} community={community} room={community.rooms[id]!} active={id === active} />
      ))}
    </div>
  );
}

function RoomItem({ community, room, active }: { community: Community; room: Room; active: boolean }) {
  const navigate = useNavigate();
  const menu = useContextMenu();
  const setRoomsOpen = useUi((s) => s.setRoomsOpen);
  const setRoomMuted = useCommunities((s) => s.setRoomMuted);
  const readRoom = useCommunities((s) => s.readRoom);
  const call = useCall().data;
  const voice = room.kind === "voice";
  const go = () => {
    setRoomsOpen(false);
    void navigate({ to: "/communities/$communityId/$roomId", params: { communityId: community.id, roomId: room.id } });
    // A voice room joins as you click it.
    if (voice && call?.chatId !== room.id) void (call ? api.hangUp().then(() => joinVoiceRoom(room.id)) : joinVoiceRoom(room.id));
  };
  const unread = !room.muted && room.unread > 0;
  return (
    <div>
      {menu.menu}
      <RoomRow
        title={room.name}
        icon={voice ? <Volume2 /> : <Hash />}
        active={active}
        bold={unread}
        faint={room.muted}
        unread={room.muted ? 0 : room.mentions}
        onClick={go}
        onContextMenu={(e) =>
          menu.open(e, [
            { label: "Mark as read", icon: <CheckCheck />, run: () => readRoom(community.id, room.id) },
            room.muted
              ? { label: "Unmute room", icon: <Bell />, run: () => setRoomMuted(community.id, room.id, false) }
              : { label: "Mute room", icon: <BellOff />, run: () => setRoomMuted(community.id, room.id, true) },
          ])
        }
      />
      {voice && <VoiceList community={community} room={room} />}
    </div>
  );
}

/** Under a voice room: who's in it, with a ring around whoever's talking. */
function VoiceList({ community, room }: { community: Community; room: Room }) {
  const people = useVoiceRoom(community, room);
  return (
    <ul aria-label={`In ${room.name}`} className="mt-0.5 mb-1 flex flex-col gap-0.5 pl-7">
      <AnimatePresence initial={false}>
        {people.map((p) => (
          <motion.li key={p.id} layout="position" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0, transition: spring.smooth }} exit={{ opacity: 0, transition: { duration: 0.1 } }} className="flex items-center gap-2 rounded-lg px-1.5 py-0.5">
            <TalkingAvatar person={p} size="xs" />
            <span className={cn("min-w-0 flex-1 truncate text-[13px]", p.talking ? "text-fg" : "text-muted")}>
              {p.name}
              {p.you && <span className="text-faint"> (you)</span>}
            </span>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}
