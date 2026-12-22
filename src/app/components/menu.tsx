/**
 * selfchat's menus: right-click menus, the menus of More buttons, and the
 * lists that open beside a row. One look for all of them.
 *
 * A right-click menu starts with what you clicked (`about`): its picture,
 * its name, and its colour falling from the top, so it's clear who Block
 * or Delete is about. A menu opened from a button leaves that out: the
 * button already says it.
 *
 * Choices come in groups (`inGroups`), in one order everywhere: what's
 * right under the pointer, what you do most, settings, and last what
 * takes something away.
 */
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronRight } from "@selfchat/ui/icons";
import { TOUCH, cn, isTextField, popDown, useMenuPosition } from "@selfchat/ui";
import type { MenuPoint } from "../lib/menu-point";
import { menuPanel, settingsMenuItem } from "./settings-ui";

export interface MenuItem {
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
  /** Has a tick box at its end, ticked or not. */
  checked?: boolean;
  /** One of several (with `checked`): a tick in the icon's place where it's the one chosen. */
  radio?: boolean;
  /** Starts a new group: a line above it. `inGroups` sets it. */
  divider?: boolean;
  /** What it's set to now, in small words at its end. */
  detail?: string;
  /** Shown but can't be chosen (Move up on the first channel). */
  disabled?: boolean;
  /** Opens a second list beside this one (Move to category), and `run` is not used. */
  items?: MenuItem[];
}

/** A quick choice in a row across a menu's top (a message's reactions). */
export interface QuickItem {
  emoji: ReactNode;
  label: string;
  run: () => void;
}

/** What a right-click menu is about, across its top. */
export interface MenuAbout {
  name: string;
  /** Its avatar (`size="xs"`) or icon. */
  picture: ReactNode;
  /** Its own colour, if it has one. */
  color?: string | null;
}

export interface MenuExtras {
  about?: MenuAbout;
  quick?: QuickItem[];
}

/** A menu's groups one after another, with a line between them. Empty groups leave none. */
export function inGroups(...groups: (MenuItem | false | null | undefined | "")[][]): MenuItem[] {
  return groups
    .map((g) => g.filter((it): it is MenuItem => !!it))
    .filter((g) => g.length)
    .flatMap((g, i) => (i ? [{ ...g[0]!, divider: true }, ...g.slice(1)] : g));
}

type OpenMenu = MenuExtras & { x: number; y: number; items: MenuItem[]; trigger?: Element };

/** A right-click menu: `open(e, items)` from `onContextMenu`, and render `menu`. */
export function useContextMenu() {
  const [at, setAt] = useState<OpenMenu | null>(null);
  const open = (e: MenuPoint, items: MenuItem[], extras: MenuExtras = {}) => {
    e.preventDefault();
    if (!items.length && !extras.quick?.length) return;
    const { clientX: x, clientY: y, trigger } = e;
    setAt((prev) => (trigger && prev?.trigger === trigger ? null : { x, y, items, trigger, ...extras }));
  };
  const menu = createPortal(
    <AnimatePresence>{at && <FloatingMenu key={`${at.x},${at.y}`} {...at} onClose={() => setAt(null)} />}</AnimatePresence>,
    document.body,
  );
  return { open, menu, expanded: !!at?.trigger };
}

function FloatingMenu({ x, y, items, quick, about, trigger, onClose }: OpenMenu & { onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, transformOrigin: "top left" });
  // What had the keyboard before the menu opened, to hand it back.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  // The keyboard starts on the first choice.
  useEffect(() => {
    const list = choices(box.current);
    (list.find((el) => !el.dataset.quick) ?? list[0])?.focus({ preventScroll: true });
  }, []);
  /** Close from inside the menu: focus returns to what opened it. */
  const dismiss = () => {
    if (!(TOUCH && isTextField(before))) before?.focus({ preventScroll: true });
    onClose();
  };
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      if (!el) return;
      el.style.removeProperty("max-height");
      const { innerWidth: w, innerHeight: h } = window;
      const rect = trigger?.getBoundingClientRect();
      let top = y;
      if (rect && y >= rect.bottom && y + el.offsetHeight > h - 8) {
        const above = rect.top - 12;
        const below = h - y - 8;
        el.style.maxHeight = Math.max(0, above, below) + "px";
        if (above > below) top = rect.top - 4 - el.offsetHeight;
      } else if (!rect && y + el.offsetHeight > h - 8 && y - el.offsetHeight >= 8) {
        // No room below the pointer: open upwards from it, not over what you clicked.
        top = y - el.offsetHeight;
      }
      // The same to the side.
      const leftward = !rect && x + el.offsetWidth > w - 8 && x - el.offsetWidth >= 8;
      setPos({
        left: Math.max(8, Math.min(leftward ? x - el.offsetWidth : x, w - el.offsetWidth - 8)),
        top: Math.max(8, Math.min(top, h - el.offsetHeight - 8)),
        transformOrigin: `${top < y ? "bottom" : "top"} ${leftward ? "right" : "left"}`,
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
      aria-label={about?.name}
      style={{ ...pos, ...(about?.color ? ({ "--glow": about.color } as CSSProperties) : {}) }}
      className={cn(
        menuPanel,
        "fixed z-50 max-h-[calc(100dvh-16px)] w-max max-w-[min(20rem,calc(100vw-16px))] min-w-52",
        about?.color && "glow",
      )}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Tab") return dismiss();
        const on = e.target as HTMLElement;
        const quickRow = !!on.dataset.quick;
        const by = { ArrowDown: 1, ArrowUp: -1, ...(quickRow ? { ArrowRight: 1, ArrowLeft: -1 } : {}) }[e.key];
        const end = e.key === "Home" || e.key === "End";
        if (!by && !end) return;
        e.preventDefault();
        const list = choices(on.closest('[role="menu"]'));
        if (end) return list.at(e.key === "Home" ? 0 : -1)?.focus();
        // Down from the reactions: to the first row, not the next reaction.
        if (quickRow && e.key === "ArrowDown") return list.find((el) => !el.dataset.quick)?.focus();
        list[(list.indexOf(on) + by! + list.length) % list.length]?.focus();
      }}
    >
      {about && (
        <div className="mb-1 flex h-8 items-center gap-2.5 px-2 [&_svg]:size-4 [&_svg]:shrink-0">
          {/* As wide as the rows' icons, so the name lines up with theirs. */}
          <span className="-mx-1 flex size-6 shrink-0 items-center justify-center text-muted">{about.picture}</span>
          <span className="min-w-0 truncate font-display text-[13.5px] font-semibold tracking-tight">{about.name}</span>
        </div>
      )}
      {!!quick?.length && (
        <div className="mb-1 flex gap-0.5 border-b border-line pb-1.5">
          {quick.map((q) => (
            <button
              key={q.label}
              type="button"
              role="menuitem"
              data-quick="true"
              aria-label={q.label}
              data-tooltip={q.label}
              onClick={() => {
                dismiss();
                q.run();
              }}
              className="emoji-glyph flex h-10 flex-1 items-center justify-center rounded-lg text-[23px] leading-none text-faint outline-none hover:bg-hover hover:text-fg focus-visible:bg-hover [&_svg]:size-5"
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

/**
 * The menu of a More button, under it: put it in the button's own
 * `relative` box, inside `<AnimatePresence>`.
 */
export function ButtonMenu({ items, onClose, onPick = onClose, children }: {
  items: MenuItem[];
  onClose: () => void;
  /** Before a choice runs, if that closes more than the menu. */
  onPick?: () => void;
  /** Shown above the choices. */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const placeMenu = useMenuPosition("below", undefined, box);
  // Often a new function each time: the listeners stay, and call the latest.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const away = (e: PointerEvent) => !box.current?.parentElement?.contains(e.target as Node) && close.current();
    const key = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, []);
  return (
    <motion.div {...popDown} ref={placeMenu} role="menu" style={{ transformOrigin: "top right" }} className={cn(menuPanel, "w-max min-w-52")}>
      {children}
      <MenuItems items={items} onClose={onPick} />
    </motion.div>
  );
}

/** The choices of one menu (not of a list opened beside it) that can be picked. */
function choices(menu: Element | null): HTMLElement[] {
  if (!menu) return [];
  return [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')].filter((el) => el.closest('[role="menu"]') === menu);
}

/** How long the pointer rests on another row before a list open beside this one gives way: time to cross to it. */
const CROSSING_MS = 140;

/** The rows of a menu; a row with `items` opens them beside it. */
function MenuItems({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const [openAt, setOpenAt] = useState<number | null>(null);
  const crossing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(crossing.current), []);
  // Names line up: a row without an icon keeps its place if others have one.
  const icons = items.some((it) => it.icon || it.radio);
  return (
    <>
      {items.map((it, i) => {
        const sub = it.items;
        const open = !!sub && openAt === i;
        return (
          <div
            key={`${i} ${it.label}`}
            className={cn("relative", it.divider && "mt-1 border-t border-line pt-1")}
            onPointerEnter={() => {
              clearTimeout(crossing.current);
              const next = sub ? i : null;
              if (openAt === null) setOpenAt(next);
              else if (openAt !== next) crossing.current = setTimeout(() => setOpenAt(next), CROSSING_MS);
            }}
          >
            <button
              type="button"
              role={it.checked === undefined ? "menuitem" : it.radio ? "menuitemradio" : "menuitemcheckbox"}
              aria-checked={it.checked}
              disabled={it.disabled}
              aria-haspopup={sub ? "menu" : undefined}
              aria-expanded={sub ? open : undefined}
              onClick={(e) => {
                if (sub) {
                  clearTimeout(crossing.current);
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
                settingsMenuItem,
                "group/item",
                open && "bg-hover",
                it.danger && "text-danger hover:bg-danger/12 focus-visible:bg-danger/12",
              )}
            >
              {icons && (
                <span
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center",
                    !it.danger && "text-faint group-hover/item:text-fg group-focus-visible/item:text-fg",
                  )}
                >
                  {it.radio ? it.checked && <Check className="text-volt-text" /> : it.icon}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {it.detail && <span className="max-w-36 shrink-0 truncate pl-3 text-[12.5px] text-faint">{it.detail}</span>}
              {it.checked !== undefined && !it.radio && (
                <span
                  aria-hidden
                  className={cn(
                    "ml-3 flex size-4 shrink-0 items-center justify-center rounded-[5px] border [&_svg]:size-3!",
                    it.checked ? "border-volt bg-volt text-on-volt" : "border-line-strong",
                  )}
                >
                  {it.checked && <Check strokeWidth={3} />}
                </span>
              )}
              {sub && <ChevronRight className="-mr-1 shrink-0 text-faint" />}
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
      className={cn(menuPanel, "w-max min-w-44")}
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
