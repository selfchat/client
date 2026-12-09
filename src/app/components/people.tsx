/**
 * What you can do with a person, wherever they show up: add them as a
 * friend, remove them, block or unblock them. Also a right-click menu to
 * offer it from any row.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, ChevronRight, EyeOff, Eye, MessageCircle, ShieldCheck, UserMinus, UserPlus } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { cn, popDown } from "@selfchat/ui";
import { api, errorMessage, type Contact } from "../core/api";
import { qk } from "../core/queries";

export interface MenuItem {
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
  /** Shown but can't be chosen (Move up on the first channel). */
  disabled?: boolean;
  /** Opens a second list beside this one (Move to category), and `run` is not used. */
  items?: MenuItem[];
  /** An emoji drawn large in place of the icon (Add reaction's list). */
  emoji?: string;
}

/** A quick choice in a row across a menu's top (a message's reactions). */
export interface QuickItem {
  emoji: string;
  label: string;
  run: () => void;
}

/** Friend, unfriend, block and unblock, with the lists kept fresh. */
export function usePeopleActions() {
  const qc = useQueryClient();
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

/** The menu items for a person. `friendOnly` leaves out Ignore and Block,
 * for a menu that already has them (a direct chat's, as "Block Alice"). */
export function personItems(
  c: Contact,
  actions: ReturnType<typeof usePeopleActions>,
  { chatId, friendOnly = false }: { chatId?: string; friendOnly?: boolean } = {},
): MenuItem[] {
  const items: MenuItem[] = [];
  if (chatId && !c.blocked) items.push({ label: "Message", icon: <MessageCircle />, run: () => actions.message(chatId) });
  if (!c.friend && !c.blocked) items.push({ label: "Add friend", icon: <UserPlus />, run: () => void actions.befriend(c) });
  if (c.friend) items.push({ label: "Remove friend", icon: <UserMinus />, run: () => void actions.removeFriend(c), danger: true });
  // Unblock stays: a blocked person's chat has no Ignore or Block of its own.
  if (friendOnly && !c.blocked) return items;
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
  const [at, setAt] = useState<{ x: number; y: number; items: MenuItem[]; quick?: QuickItem[] } | null>(null);
  const open = (e: Pick<MouseEvent, "clientX" | "clientY" | "preventDefault">, items: MenuItem[], quick?: QuickItem[]) => {
    e.preventDefault();
    if (items.length || quick?.length) setAt({ x: e.clientX, y: e.clientY, items, quick });
  };
  const menu = createPortal(
    <AnimatePresence>{at && <FloatingMenu key={`${at.x},${at.y}`} {...at} onClose={() => setAt(null)} />}</AnimatePresence>,
    document.body,
  );
  return { open, menu };
}

function FloatingMenu({ x, y, items, quick, onClose }: { x: number; y: number; items: MenuItem[]; quick?: QuickItem[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  // What had the keyboard before the menu opened, to hand it back.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  // The keyboard starts on the first choice.
  useEffect(() => {
    const list = choices(box.current);
    (list.find((el) => !el.dataset.quick) ?? list[0])?.focus({ preventScroll: true });
  }, []);
  /** Close from inside the menu: focus returns to what opened it. */
  const dismiss = () => {
    before?.focus({ preventScroll: true });
    onClose();
  };
  useEffect(() => {
    // Keep it on screen.
    const r = box.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.min(x, window.innerWidth - r.width - 8), top: Math.min(y, window.innerHeight - r.height - 8) });
    const outside = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && dismiss();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("blur", onClose);
    window.addEventListener("wheel", outside, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("wheel", outside);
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
      onKeyDown={(e) => {
        if (e.key === "Tab") return dismiss();
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const list = choices((e.target as HTMLElement).closest('[role="menu"]'));
        const at = list.indexOf(e.target as HTMLElement);
        list[(at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
      }}
    >
      {!!quick?.length && (
        <div className="mb-1 flex gap-1 border-b border-line px-0.5 pt-0.5 pb-1.5">
          {quick.map((q) => (
            <button
              key={q.emoji}
              type="button"
              role="menuitem"
              data-quick
              aria-label={q.label}
              data-tooltip={q.label}
              onClick={() => {
                dismiss();
                q.run();
              }}
              className="emoji-glyph flex h-10 flex-1 items-center justify-center rounded-lg bg-surface-2 text-[22px] leading-none hover:bg-hover focus-visible:bg-hover"
            >
              {q.emoji}
            </button>
          ))}
        </div>
      )}
      <MenuItems items={items} onClose={dismiss} flip={pos.left + 2 * 224 + 16 > window.innerWidth} />
    </motion.div>
  );
}

/** The choices of one menu (not of a list opened beside it) that can be picked. */
function choices(menu: Element | null): HTMLElement[] {
  if (!menu) return [];
  return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')].filter((el) => el.closest('[role="menu"]') === menu);
}

/** The rows of a menu; a row with `items` opens them beside it. */
function MenuItems({ items, onClose, flip }: { items: MenuItem[]; onClose: () => void; flip: boolean }) {
  const [openAt, setOpenAt] = useState<number | null>(null);
  return (
    <>
      {items.map((it, i) => {
        const sub = it.items;
        const open = !!sub && openAt === i;
        return (
          <div key={`${i} ${it.label}`} className="relative" onMouseEnter={() => setOpenAt(sub ? i : null)}>
            <button
              type="button"
              role="menuitem"
              disabled={it.disabled}
              aria-haspopup={sub ? "menu" : undefined}
              aria-expanded={sub ? open : undefined}
              onClick={(e) => {
                if (sub) {
                  setOpenAt(i);
                  // Opened with the keyboard: go into it.
                  if (e.detail === 0) enter(e.currentTarget);
                  return;
                }
                onClose();
                it.run();
              }}
              onKeyDown={(e) => {
                if (!sub || e.key !== "ArrowRight") return;
                setOpenAt(i);
                enter(e.currentTarget);
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] hover:bg-hover focus-visible:bg-hover disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4",
                open && "bg-hover",
                it.danger ? "text-danger [&_svg]:text-danger" : "[&_svg]:text-faint",
              )}
            >
              {it.emoji ? <span className="emoji-glyph w-5 shrink-0 text-center text-[19px] leading-none">{it.emoji}</span> : it.icon}{" "}
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {sub && <ChevronRight />}
            </button>
            <AnimatePresence>
              {open && (
                <SideMenu label={it.label} flip={flip} onBack={() => setOpenAt(null)}>
                  <MenuItems items={sub} onClose={onClose} flip={flip} />
                </SideMenu>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </>
  );
}

/** Focus the first choice of the list beside `row`, once it's there. */
function enter(row: HTMLElement) {
  requestAnimationFrame(() => choices(row.parentElement?.querySelector('[role="menu"]') ?? null)[0]?.focus({ preventScroll: true }));
}

/** A list opened beside a menu row, nudged to stay inside the window. */
function SideMenu({ label, flip, onBack, children }: { label: string; flip: boolean; onBack: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [nudge, setNudge] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    const row = el?.parentElement?.getBoundingClientRect();
    if (!el || !row) return;
    // Measured from the row and the list's own size, which its opening animation doesn't change.
    const left = flip ? row.left - 4 - el.offsetWidth : row.right + 4;
    setNudge({
      x: Math.max(8, Math.min(left, window.innerWidth - el.offsetWidth - 8)) - left,
      y: Math.min(0, window.innerHeight - 8 - row.top - el.offsetHeight),
    });
  }, [flip]);
  return (
    <div className={cn("absolute z-10", flip ? "right-full mr-1" : "left-full ml-1")} style={{ top: nudge.y, translate: `${nudge.x}px 0` }} ref={box}>
      <motion.div
        {...popDown}
        role="menu"
        aria-label={label}
        style={{ transformOrigin: flip ? "top right" : "top left" }}
        className="max-h-80 w-max max-w-64 min-w-48 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pane"
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft") return;
          e.stopPropagation();
          box.current?.parentElement?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
          onBack();
        }}
      >
        {children}
      </motion.div>
    </div>
  );
}
