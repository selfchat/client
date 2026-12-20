import type { MenuPoint } from "../lib/menu-point";
import { useMenuPosition } from "@selfchat/ui";
/**
 * What you can do with a person, wherever they show up: add them as a
 * friend, remove them, block or unblock them. Also a right-click menu to
 * offer it from any row.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Check, ChevronRight, EyeOff, Eye, MessageCircle, ShieldCheck, UserMinus, UserPlus } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { cn, popDown, toast } from "@selfchat/ui";
import { api, errorMessage, type Contact } from "../core/api";
import { findMember } from "../core/communities";
import { qk } from "../core/queries";

export interface MenuItem {
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
  /** Has a tick box at its end, ticked or not. */
  checked?: boolean;
  /** One of several (with `checked`): a tick where it's the one chosen. */
  radio?: boolean;
  divider?: boolean;
  /** What it's set to now, in small words under it. */
  detail?: string;
  /** Shown but can't be chosen (Move up on the first channel). */
  disabled?: boolean;
  /** Opens a second list beside this one (Move to category), and `run` is not used. */
  items?: MenuItem[];
  /** An emoji drawn large in place of the icon. */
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
    /** Opens a direct chat with someone from a community you share. They hear nothing until you write. */
    messageMember: (c: Contact) =>
      run(async () => {
        const chat = await api.meetMember(c.identityId, c.name, false);
        void navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
      }),
    /** Sends someone from a community you share a friend request, and stays where you are. */
    requestMember: (c: Contact) =>
      run(async () => {
        await api.meetMember(c.identityId, c.name, true);
        toast({ id: "friend-request", text: `Friend request sent to ${c.name}` });
      }),
    befriend: (c: Contact) =>
      run(async () => {
        const chat = findMember(c.identityId) ? await api.meetMember(c.identityId, c.name, true) : await api.befriend(c.identityId);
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

type OpenMenu = { x: number; y: number; items: MenuItem[]; quick?: QuickItem[]; trigger?: Element };

/** A right-click menu: `open(e, items)` from `onContextMenu`, and render `menu`. */
export function useContextMenu() {
  const [at, setAt] = useState<OpenMenu | null>(null);
  const open = (e: MenuPoint, items: MenuItem[], quick?: QuickItem[]) => {
    e.preventDefault();
    if (!items.length && !quick?.length) return;
    const { clientX: x, clientY: y, trigger } = e;
    setAt((prev) => trigger && prev?.trigger === trigger ? null : { x, y, items, quick, trigger });
  };
  const menu = createPortal(
    <AnimatePresence>{at && <FloatingMenu key={`${at.x},${at.y}`} {...at} onClose={() => setAt(null)} />}</AnimatePresence>,
    document.body,
  );
  return { open, menu, expanded: !!at?.trigger };
}

function FloatingMenu({ x, y, items, quick, trigger, onClose }: OpenMenu & { onClose: () => void }) {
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
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      if (!el) return;
      el.style.removeProperty("max-height");
      const rect = trigger?.getBoundingClientRect();
      let top = y;
      if (rect && y >= rect.bottom && y + el.offsetHeight > window.innerHeight - 8) {
        const above = rect.top - 12;
        const below = window.innerHeight - y - 8;
        el.style.maxHeight = Math.max(0, above, below) + "px";
        if (above > below) top = rect.top - 4 - el.offsetHeight;
      }
      setPos({
        left: Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)),
        top: Math.max(8, Math.min(top, window.innerHeight - el.offsetHeight - 8)),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [x, y, trigger]);
  useEffect(() => {
    const outside = (e: Event) => {
      if (e.type === "pointerdown" && trigger?.contains(e.target as Node)) return;
      if (!box.current?.contains(e.target as Node)) onClose();
    };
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
  }, [x, y, trigger, onClose]);
  return (
    <motion.div
      {...popDown}
      ref={box}
      role="menu"
      style={{ ...pos, transformOrigin: "top left" }}
      className="fixed z-50 w-max max-w-[min(18rem,calc(100vw-16px))] min-w-48 max-h-[calc(100dvh-16px)] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pane"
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
      <MenuItems items={items} onClose={dismiss} />
    </motion.div>
  );
}

/** The choices of one menu (not of a list opened beside it) that can be picked. */
function choices(menu: Element | null): HTMLElement[] {
  if (!menu) return [];
  return [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')].filter((el) => el.closest('[role="menu"]') === menu);
}

/** The rows of a menu; a row with `items` opens them beside it. */
function MenuItems({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const [openAt, setOpenAt] = useState<number | null>(null);
  return (
    <>
      {items.map((it, i) => {
        const sub = it.items;
        const open = !!sub && openAt === i;
        return (
          <div key={`${i} ${it.label}`} className={cn("relative", it.divider && "mt-1 border-t border-line pt-1")} onMouseEnter={() => setOpenAt(sub ? i : null)}>
            <button
              type="button"
              role={it.checked === undefined ? "menuitem" : it.radio ? "menuitemradio" : "menuitemcheckbox"}
              aria-checked={it.checked}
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
              <span className="min-w-0 flex-1">
                <span className="block truncate">{it.label}</span>
                {it.detail && <span className="block truncate text-[12px] leading-tight text-faint">{it.detail}</span>}
              </span>
              {it.checked !== undefined &&
                (it.radio ? (
                  it.checked && <Check className="text-volt-text!" />
                ) : (
                  <span
                    aria-hidden
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-[5px] border [&_svg]:size-3!",
                      it.checked ? "border-volt bg-volt [&_svg]:text-on-volt!" : "border-line-strong",
                    )}
                  >
                    {it.checked && <Check strokeWidth={3} />}
                  </span>
                ))}
              {sub && <ChevronRight />}
            </button>
            <AnimatePresence>
              {open && (
                <SideMenu label={it.label} onBack={() => setOpenAt(null)}>
                  <MenuItems items={sub} onClose={onClose} />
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
function SideMenu({ label, onBack, children }: { label: string; onBack: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const place = useMenuPosition("side", undefined, box);
  return (
    <motion.div
      ref={place}
      {...popDown}
      role="menu"
      aria-label={label}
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
  );
}
