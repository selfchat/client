/**
 * What you can do with a person, wherever they show up: add them as a
 * friend, remove them, block or unblock them. Also a right-click menu to
 * offer it from any row.
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, EyeOff, Eye, MessageCircle, Music, ShieldCheck, UserMinus, UserPlus } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cn, popDown } from "@selfchat/ui";
import { api, errorMessage, type Contact } from "../core/api";
import { useUi } from "../core/ui-store";
import { qk } from "../core/queries";

export interface MenuItem {
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
}

/** Friend, unfriend, block and unblock, with the lists kept fresh. */
export function usePeopleActions() {
  const qc = useQueryClient();
  const openDialog = useUi((s) => s.open);
  const navigate = useNavigate();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.contacts });
    void qc.invalidateQueries({ queryKey: qk.chats });
    void qc.invalidateQueries({ queryKey: ["blocked"] });
    void qc.invalidateQueries({ queryKey: ["ignored"] });
  };
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      alert(errorMessage(e));
    } finally {
      refresh();
    }
  };
  return {
    message: (chatId: string) => void navigate({ to: "/direct/$chatId", params: { chatId } }),
    chatSound: (chatId: string) => openDialog("chatSound", chatId),
    befriend: (c: Contact) =>
      run(async () => {
        const chat = await api.befriend(c.identityId);
        void navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
      }),
    removeFriend: (c: Contact) =>
      confirm(`Remove ${c.name} from your friends? Your chats with them stay.`) && run(() => api.removeFriend(c.identityId)),
    block: (c: Contact) =>
      confirm(`Block ${c.name}? They won't be able to message you or see your status, and they won't be told.`) &&
      run(() => api.block(c.identityId)),
    unblock: (c: Contact) => run(() => api.unblock(c.identityId)),
    ignore: (c: Contact, on: boolean) => run(() => api.ignorePerson(c.identityId, on)),
    approve: (c: Contact) => run(() => api.approveRequest(c.identityId)),
    decline: (c: Contact) =>
      run(async () => {
        await api.declineRequest(c.identityId);
        void navigate({ to: "/direct" });
      }),
    acceptInvite: (chatId: string) =>
      run(async () => {
        await api.acceptInvite(chatId);
        void navigate({ to: "/direct/$chatId", params: { chatId } });
      }),
    declineInvite: (chatId: string) =>
      run(async () => {
        await api.declineInvite(chatId, false);
        void navigate({ to: "/direct" });
      }),
    blockInviter: (chatId: string, inviter: Contact) =>
      confirm(`Block ${inviter.name} and leave the group? They won't be able to message you or add you to groups, and they won't be told.`) &&
      run(async () => {
        await api.declineInvite(chatId, true);
        void navigate({ to: "/direct" });
      }),
    declineAll: (count: number) =>
      confirm(`Decline all ${count} requests? Nobody is told.`) && run(() => api.declineAllRequests()),
  };
}

/** The menu items for a person. */
export function personItems(
  c: Contact,
  actions: ReturnType<typeof usePeopleActions>,
  { chatId }: { chatId?: string } = {},
): MenuItem[] {
  const items: MenuItem[] = [];
  if (chatId && !c.blocked) items.push({ label: "Message", icon: <MessageCircle />, run: () => actions.message(chatId) });
  if (chatId && !c.blocked) items.push({ label: "Notification sound…", icon: <Music />, run: () => actions.chatSound(chatId) });
  if (!c.friend && !c.blocked) items.push({ label: "Add friend", icon: <UserPlus />, run: () => void actions.befriend(c) });
  if (c.friend) items.push({ label: "Remove friend", icon: <UserMinus />, run: () => void actions.removeFriend(c), danger: true });
  if (!c.blocked)
    items.push(
      c.ignored
        ? { label: "Stop ignoring", icon: <Eye />, run: () => void actions.ignore(c, false) }
        : { label: "Ignore", icon: <EyeOff />, run: () => void actions.ignore(c, true) },
    );
  items.push(
    c.blocked
      ? { label: "Unblock", icon: <ShieldCheck />, run: () => void actions.unblock(c) }
      : { label: "Block", icon: <Ban />, run: () => void actions.block(c), danger: true },
  );
  return items;
}

/** A right-click menu: `open(e, items)` from `onContextMenu`, and render `menu`. */
export function useContextMenu() {
  const [at, setAt] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const open = (e: MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    if (items.length) setAt({ x: e.clientX, y: e.clientY, items });
  };
  const menu = createPortal(
    <AnimatePresence>{at && <FloatingMenu key={`${at.x},${at.y}`} {...at} onClose={() => setAt(null)} />}</AnimatePresence>,
    document.body,
  );
  return { open, menu };
}

function FloatingMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useEffect(() => {
    // Keep it on screen.
    const r = box.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.min(x, window.innerWidth - r.width - 8), top: Math.min(y, window.innerHeight - r.height - 8) });
    const close = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    window.addEventListener("blur", onClose);
    window.addEventListener("wheel", onClose, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("wheel", onClose);
    };
  }, [x, y, onClose]);
  return (
    <motion.div
      {...popDown}
      ref={box}
      role="menu"
      style={{ ...pos, transformOrigin: "top left" }}
      className="fixed z-50 w-48 rounded-xl border border-line bg-surface p-1 shadow-pane"
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            it.run();
          }}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] hover:bg-hover [&_svg]:size-4",
            it.danger ? "text-danger [&_svg]:text-danger" : "[&_svg]:text-faint",
          )}
        >
          {it.icon} {it.label}
        </button>
      ))}
    </motion.div>
  );
}
