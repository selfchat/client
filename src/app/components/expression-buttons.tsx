/**
 * The GIF and emoji buttons in the message bar, opening one panel with a
 * tab for each: the GIF button opens it on GIFs, the smiley on Emoji, and
 * the tabs switch between them. The same in direct chats, groups and
 * community channels.
 */
import { useCommunityEmoji } from "./community-emoji-context";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Smile } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { cn, popDown, popUp, spring } from "@selfchat/ui";
import type { GifInfo, GifStatus } from "../core/api";
import { usePickerPanel } from "./emoji-button";
import { EMOJI_PANEL_H, EMOJI_PANEL_W, EmojiPanel } from "./emoji-panel";
import { GifPicker, GifSetup, gifRouteText } from "./gif-button";
import { loadEmoji } from "../lib/emoji";

type Tab = "gifs" | "emoji";
const TABS: { key: Tab; label: string }[] = [
  { key: "gifs", label: "GIFs" },
  { key: "emoji", label: "Emoji" },
];
/** The tabs' row above either panel. */
const TABS_H = 40;

export function ExpressionButtons({
  onEmoji,
  onGif,
  gifs,
}: {
  onEmoji: (emoji: string) => void;
  onGif: (gif: GifInfo) => Promise<void>;
  /** GIFs, when they can be sent here: `ready` once a way to search is set up. */
  gifs?: { ready: boolean; status: GifStatus | undefined };
}) {
  const [tab, setTab] = useState<Tab | null>(null);
  const custom = useCommunityEmoji();
  // The emoji list, ready for the panel and for `:name` suggestions as you type.
  useEffect(() => {
    void loadEmoji().catch(() => {});
  }, []);
  const close = () => setTab(null);
  const { box, panel, pos } = usePickerPanel(tab !== null, close, EMOJI_PANEL_W, EMOJI_PANEL_H + (gifs ? TABS_H : 0));
  const toggle = (t: Tab) => setTab((o) => (o === t ? null : t));
  // Leaves the cursor in the message box, so closing the panel goes back to it.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  const gifReady = !!gifs?.ready;

  return (
    <div ref={box} className="relative flex items-center gap-0.5">
      {gifs && (
        <button
          type="button"
          aria-label={gifReady ? "GIFs" : "GIFs, not set up yet"}
          data-tooltip={gifReady ? "GIFs" : "Turn on GIFs"}
          aria-expanded={tab === "gifs"}
          onMouseDown={keepFocus}
          onClick={() => toggle("gifs")}
          className={cn(
            "flex h-8 min-w-8 items-center justify-center rounded-lg px-1 text-faint hover:bg-hover hover:text-fg",
            !gifReady && "opacity-45 hover:opacity-80",
            tab === "gifs" && "bg-hover text-fg opacity-100",
          )}
        >
          {/* A small badge, sized and weighted like the icons beside it. */}
          <span className="rounded-[5px] border-[1.75px] border-current px-[3px] py-[2.5px] text-[9.5px] leading-none font-bold tracking-[0.04em]">GIF</span>
        </button>
      )}
      <button
        type="button"
        aria-label="Emoji"
        data-tooltip="Emoji"
        aria-expanded={tab === "emoji"}
        onMouseDown={keepFocus}
        onClick={() => toggle("emoji")}
        className={cn("flex size-8 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg", tab === "emoji" && "bg-hover text-fg")}
      >
        <Smile className="size-5" />
      </button>
      {createPortal(
        <AnimatePresence>
          {tab && pos && (
            <motion.div
              ref={panel}
              {...(pos.up ? popUp : popDown)}
              role="dialog"
              aria-label={tab === "gifs" ? "GIFs" : "Emoji"}
              style={{
                left: pos.left,
                top: pos.top,
                width: EMOJI_PANEL_W,
                maxWidth: "calc(100vw - 16px)",
                maxHeight: "calc(100dvh - 16px)",
                height: EMOJI_PANEL_H + (gifs ? TABS_H : 0),
                transformOrigin: pos.up ? "bottom right" : "top right",
              }}
              className="fixed z-50 flex flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-pane"
            >
              {gifs && (
                <div role="tablist" aria-label="Panel" className="flex shrink-0 items-center gap-1 border-b border-line px-2" style={{ height: TABS_H }}>
                  {TABS.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      role="tab"
                      aria-selected={tab === t.key}
                      onClick={() => setTab(t.key)}
                      className={cn(
                        "relative isolate rounded-lg px-3 py-1 text-[13px] font-medium transition-colors",
                        tab === t.key ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
                      )}
                    >
                      {tab === t.key && (
                        <motion.span layoutId="expression-tab" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg selected" />
                      )}
                      {t.label}
                    </button>
                  ))}
                </div>
              )}
              <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
                {tab === "emoji" ? (
                  <EmojiPanel
                    custom={custom ?? undefined}
                    onPick={(e) => {
                      onEmoji(e);
                      close();
                    }}
                  />
                ) : gifReady ? (
                  <GifPicker
                    route={gifRouteText(gifs?.status)}
                    onPick={async (g) => {
                      await onGif(g);
                      close();
                    }}
                  />
                ) : (
                  <GifSetup onClose={close} status={gifs?.status} />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}
