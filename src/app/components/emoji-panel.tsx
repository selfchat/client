import { useMenuPosition } from "@selfchat/ui";
/**
 * The emoji panel: large emoji in sections, a rail down the side to jump
 * between them (the ones you use most first), search by name or word,
 * skin tones, and the emoji under the pointer shown big at the bottom
 * with its :short_name:. Used in the message bar (next to GIFs), for
 * reactions and for your status. In a community, its own emoji (pictures,
 * written `:name:`) get a section after Frequently used.
 */
import { memo, useEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import { Car, Clock, Coffee, Flag, Heart, Leaf, Lightbulb, Search, Smile, Trophy } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { TOUCH, Avatar, Spinner, cn, popDown } from "@selfchat/ui";
import {
  EMOJI_GROUPS,
  SKIN_TONES,
  countEmoji,
  emojiInfo,
  emojiNow,
  frequentEmoji,
  loadEmoji,
  saveTone,
  savedTone,
  searchEmoji,
  shortName,
  withTone,
  type Emoji,
  type EmojiGroup,
} from "../lib/emoji";

/** Emoji per row, and each one's square. */
const COLS = 8;
const CELL = 44;
/** The panel's size inside its border, for placing it next to its button. */
// Emoji, the rail, padding, the border, and room for the scrollbar.
export const EMOJI_PANEL_W = COLS * CELL + 44 + 16 + 2 + 12;
export const EMOJI_PANEL_H = 440;

const GROUP_ICON: Record<EmojiGroup | "frequent", ComponentType<{ className?: string }>> = {
  frequent: Clock,
  people: Smile,
  nature: Leaf,
  food: Coffee,
  activities: Trophy,
  travel: Car,
  objects: Lightbulb,
  symbols: Heart,
  flags: Flag,
};

/** One emoji in the panel: a character, or a community's own (`:name:` and its picture). */
interface Item {
  emoji: string;
  info?: Emoji;
  picture?: string;
}

interface Section {
  key: EmojiGroup | "frequent" | "custom";
  label: string;
  items: Item[];
}

/** A community's own emoji, for the panel: its name and picture. */
export interface CustomEmojiSet {
  color: string;
  /** The community's name, for the section and the footer. */
  label: string;
  items: { name: string; picture: string }[];
}

/** Lets the footer show what's under the pointer without redrawing every emoji. */
type Show = (item: Item | null) => void;

export function EmojiPanel({ onPick, custom }: { onPick: (emoji: string) => void; custom?: CustomEmojiSet }) {
  const [list, setList] = useState<Emoji[] | null>(emojiNow);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!list) loadEmoji().then(setList, () => setFailed(true));
  }, [list]);
  const [query, setQuery] = useState("");
  const [tone, setToneState] = useState(savedTone);
  const setTone = (t: number) => {
    setToneState(t);
    saveTone(t);
  };
  const [frequent] = useState(() => frequentEmoji(16));
  const show = useRef<Show>(() => {});
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<Section["key"]>("frequent");

  const sections = useMemo<Section[]>(() => {
    if (!list) return [];
    const own: Section[] = custom?.items.length
      ? [{ key: "custom", label: custom.label, items: custom.items.map((e) => ({ emoji: `:${e.name}:`, picture: e.picture })) }]
      : [];
    return [
      { key: "frequent", label: "Frequently used", items: frequent.map((emoji) => ({ emoji, info: emojiInfo(list, emoji) })) },
      ...own,
      ...EMOJI_GROUPS.map((g) => ({
        key: g.key,
        label: g.label,
        items: list.filter((e) => e.group === g.key).map((info) => ({ emoji: info.emoji, info })),
      })),
    ];
  }, [list, frequent, custom]);
  const results = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^:|:$/g, "");
    if (!list || !q) return null;
    // The community's own first: they're what people here look for.
    const own: Item[] = (custom?.items ?? []).filter((e) => e.name.includes(q)).map((e) => ({ emoji: `:${e.name}:`, picture: e.picture }));
    return [...own, ...searchEmoji(list, query).map((info) => ({ emoji: info.emoji, info }))];
  }, [list, query, custom]);

  const pick = (emoji: string, info?: Emoji) => {
    const sent = info ? withTone(info, tone) : emoji;
    // A community's own emoji (`:name:`) only mean something there.
    if (!sent.startsWith(":")) countEmoji(sent);
    onPick(sent);
  };
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const stablePick = useMemo(() => (emoji: string, info?: Emoji) => pickRef.current(emoji, info), []);

  const jump = (key: Section["key"]) => {
    setQuery("");
    requestAnimationFrame(() => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-section="${key}"]`);
      if (el && scroller.current) scroller.current.scrollTop = el.offsetTop;
      setActive(key);
    });
  };
  // The rail follows the scrolling.
  const onScroll = () => {
    const box = scroller.current;
    if (!box || results) return;
    let current: Section["key"] = "frequent";
    for (const el of box.querySelectorAll<HTMLElement>("[data-section]")) {
      if (el.offsetTop - 8 <= box.scrollTop) current = el.dataset.section as Section["key"];
    }
    setActive(current);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" onPointerLeave={() => show.current(null)}>
      <div className="flex shrink-0 items-center gap-1.5 px-2 pt-2 pb-1.5">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 focus-within:border-line-strong">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            autoFocus={!TOUCH}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && results?.[0]) {
                e.preventDefault();
                pick(results[0].emoji, results[0].info);
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                scroller.current?.querySelector<HTMLElement>("[data-emoji]")?.focus();
              }
            }}
            placeholder="Search emoji"
            aria-label="Search emoji"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-faint"
          />
        </label>
        <TonePicker tone={tone} onTone={setTone} />
      </div>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Emoji sections" className="flex w-11 shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line py-1">
          {sections.map(({ key, label }) => {
            const on = !results && active === key;
            const Icon = key === "custom" ? null : GROUP_ICON[key];
            return (
              <button
                key={key}
                type="button"
                aria-label={label}
                aria-current={on || undefined}
                data-tooltip={label}
                onClick={() => jump(key)}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-hover hover:text-fg",
                  on ? "bg-hover text-fg" : "text-faint",
                )}
              >
                {Icon ? <Icon className="size-[18px]" /> : custom && <Avatar name={custom.label} color={custom.color} size="sm" className="size-5 rounded-md text-[9px]" />}
              </button>
            );
          })}
        </nav>
        <div
          ref={scroller}
          onScroll={onScroll}
          onKeyDown={moveFocus}
          className="relative min-h-0 flex-1 overflow-y-auto pr-1 pl-2 pb-2 select-none [scrollbar-gutter:stable]"
        >
          {failed ? (
            <p className="py-8 text-center text-[13px] text-faint">The emoji couldn't load.</p>
          ) : !list ? (
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          ) : results ? (
            results.length ? (
              <EmojiSection section={{ key: "frequent", label: "Results", items: results }} tone={tone} onPick={stablePick} show={show} />
            ) : (
              <p className="py-8 text-center text-[13px] text-faint">No emoji found.</p>
            )
          ) : (
            sections.map((s) => <EmojiSection key={s.key} section={s} tone={tone} onPick={stablePick} show={show} />)
          )}
        </div>
      </div>
      <Footer show={show} tone={tone} />
    </div>
  );
}

/** Arrow keys move between emoji, a row at a time up and down. */
function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLS, ArrowDown: COLS }[e.key];
  if (!step) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-emoji]")];
  const at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  all[Math.max(0, Math.min(all.length - 1, at + step))]?.focus();
}

const EmojiSection = memo(function EmojiSection({
  section,
  tone,
  onPick,
  show,
}: {
  section: Section;
  tone: number;
  onPick: (emoji: string, info?: Emoji) => void;
  show: { current: Show };
}) {
  const rows = Math.ceil(section.items.length / COLS);
  return (
    <section
      data-section={section.key}
      aria-label={section.label}
      // Sections off screen aren't drawn until they scroll near.
      style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${rows * CELL + 30}px` }}
    >
      <h3 className="sticky top-0 z-10 bg-surface px-1 pt-2.5 pb-1 text-[11.5px] font-medium text-faint">{section.label}</h3>
      <div className="grid" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }}>
        {section.items.map(({ emoji, info, picture }) => {
          const shown = info ? withTone(info, tone) : emoji;
          return (
            <button
              key={emoji}
              type="button"
              data-emoji
              aria-label={info?.label ?? emoji}
              onClick={() => onPick(emoji, info)}
              onPointerEnter={() => show.current({ emoji: shown, info, picture })}
              onFocus={() => show.current({ emoji: shown, info, picture })}
              className="emoji-glyph flex items-center justify-center rounded-lg text-[clamp(21px,7vw,32px)] leading-none hover:bg-hover focus-visible:bg-hover"
              style={{ height: CELL }}
            >
              {picture ? <img src={picture} alt="" draggable={false} className="size-8 object-contain" /> : shown}
            </button>
          );
        })}
      </div>
    </section>
  );
});

/** The emoji under the pointer, big, with its short name. */
function Footer({ show, tone }: { show: { current: Show }; tone: number }) {
  const [item, setItem] = useState<Item | null>(null);
  useEffect(() => {
    show.current = setItem;
  }, [show]);
  return (
    <div className="flex h-12 shrink-0 items-center gap-2.5 border-t border-line px-3" aria-live="off">
      {item ? (
        <>
          {item.picture ? (
            <img src={item.picture} alt="" className="size-7 object-contain" />
          ) : (
            <span className="emoji-glyph text-[28px] leading-none">{item.emoji}</span>
          )}
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium text-fg">{item.info ? shortName(item.info) : item.emoji}</span>
            {item.info && <span className="block truncate text-[11.5px] text-faint">{item.info.label}</span>}
          </span>
        </>
      ) : (
        <span className="text-[12.5px] text-faint">{tone ? `Skin tone: ${SKIN_TONES[tone]}` : "Pick an emoji"}</span>
      )}
    </div>
  );
}

/** The hand button: choose the skin tone emoji are sent in. */
function TonePicker({ tone, onTone }: { tone: number; onTone: (t: number) => void }) {
  const placeMenu = useMenuPosition();
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Skin tone"
        data-tooltip="Skin tone"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn("emoji-glyph flex size-8 items-center justify-center rounded-lg text-[20px] hover:bg-hover", open && "bg-hover")}
      >
        {SKIN_TONES[tone]}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            {...popDown}
            ref={placeMenu}
            role="listbox"
            aria-label="Skin tone"
            style={{ transformOrigin: "top right" }}
            className="absolute top-full right-0 z-20 mt-1 flex gap-0.5 rounded-xl border border-line bg-surface p-1 shadow-pane"
          >
            {SKIN_TONES.map((t, i) => (
              <button
                key={t}
                type="button"
                role="option"
                aria-selected={i === tone}
                aria-label={i === 0 ? "No skin tone" : `Skin tone ${i}`}
                onClick={() => {
                  onTone(i);
                  setOpen(false);
                }}
                className={cn("emoji-glyph flex size-8 items-center justify-center rounded-lg text-[20px] hover:bg-hover", i === tone && "bg-hover")}
              >
                {t}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
