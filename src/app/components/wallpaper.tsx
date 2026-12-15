/**
 * Wallpapers: a colour, a gradient or a picture of your own behind a chat
 * or your home screen, and choosing one. Only you see them.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ImagePlus, Palette, Trash2 } from "@selfchat/ui/icons";
import { Button, Dialog, cn, collapse } from "@selfchat/ui";
import { errorMessage, type Wallpaper } from "../core/api";
import { useChats, useSetWallpaper, useWallpaper } from "../core/queries";
import { useUi } from "../core/ui-store";
import { BANNER_COLORS, BANNER_GRADIENTS, colorBanner, gradientBanner } from "../lib/banner";
import { isHex } from "../lib/readable-colors";
import { HOME, MAX_BLUR, PICTURE_TONE, isPicture, wallVars } from "../lib/wallpaper";
import { makeWallpaper } from "../lib/wallpaper-picture";
import { CustomColor } from "./color-picker";

/** The wallpaper itself, filling the positioned box it's in. */
function WallpaperLayer({ wallpaper: w }: { wallpaper: Wallpaper }) {
  return (
    <div aria-hidden data-wallpaper className="pointer-events-none absolute inset-0 overflow-hidden">
      {isPicture(w.background) ? (
        <>
          <div
            className="absolute bg-cover bg-center"
            // Past the edges, so a blur doesn't fade out at them.
            style={{ inset: -2 * w.blur, backgroundImage: `url("${w.background}")`, filter: w.blur ? `blur(${w.blur}px)` : undefined }}
          />
          <div
            className="absolute inset-0 bg-black opacity-(--tone) [[data-theme=paper]_&]:bg-white [[data-theme=paper]_&]:opacity-(--tone-paper)"
            style={{ "--tone": PICTURE_TONE.graphite, "--tone-paper": PICTURE_TONE.paper } as CSSProperties}
          />
        </>
      ) : (
        <div
          className="absolute inset-0 [background:var(--wall)] [[data-theme=paper]_&]:[background:var(--wall-paper)]"
          style={wallVars(w.background)}
        />
      )}
      <div className="absolute inset-0 bg-pane" style={{ opacity: w.dim / 100 }} />
    </div>
  );
}

/** Times and hints take the stronger secondary colour over a wallpaper. */
const OVER = { "--sc-faint": "var(--sc-muted)", "--color-faint": "var(--sc-muted)" } as CSSProperties;

/** A part of a pane with `place`'s wallpaper behind it, if it has one. */
export function WallpaperArea({ place, children }: { place: string; children: ReactNode }) {
  const wallpaper = useWallpaper(place);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" style={wallpaper ? OVER : undefined}>
      {wallpaper && <WallpaperLayer wallpaper={wallpaper} />}
      {children}
    </div>
  );
}

/** A few made-up messages, to see how text reads on a wallpaper. */
function Preview({ wallpaper }: { wallpaper: Wallpaper | null }) {
  return (
    <div
      aria-hidden
      className="relative h-40 overflow-hidden rounded-xl border border-line bg-pane"
      style={wallpaper ? OVER : undefined}
    >
      {wallpaper && <WallpaperLayer wallpaper={wallpaper} />}
      <div className="relative flex h-full flex-col justify-center gap-3 px-4 text-[13.5px]">
        {[
          ["Alice", "Are we still on for Saturday?"],
          ["Bob", "Yes! I'll bring the snacks."],
        ].map(([name, text]) => (
          <div key={name}>
            <p className="flex items-baseline gap-2">
              <span className="font-medium">{name}</span>
              <span className="text-[11.5px] text-faint">10:24</span>
            </p>
            <p>{text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function Slider({ label, value, max, unit, onChange }: { label: string; value: number; max: number; unit: string; onChange: (n: number) => void }) {
  return (
    <label className="flex items-center gap-3 text-[13px] text-muted">
      <span className="w-10">{label}</span>
      <input
        type="range"
        min={0}
        max={max}
        value={value}
        aria-valuetext={`${value}${unit}`}
        onChange={(e) => onChange(Number(e.target.value))}
        className="flex-1 accent-(--color-volt)"
      />
      <span className="w-10 text-right font-mono text-fg">
        {value}
        {unit}
      </span>
    </label>
  );
}

/** Chooses the wallpaper of the chat the dialog was opened for, or of the home screen. */
export function WallpaperDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const place = useUi((s) => s.dialogChatId) ?? HOME;
  const chat = useChats().data?.find((c) => c.id === place);
  const saved = useWallpaper(place);
  const set = useSetWallpaper();
  const [draft, setDraft] = useState<Wallpaper | null>(null);
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  // What's being chosen now; a picture still being shrunk for an earlier
  // opening is dropped.
  const opening = useRef(0);
  useEffect(() => {
    opening.current++;
    if (!open) return;
    setDraft(saved);
    setCustom(false);
    setError(null);
    // Only when it opens: a change from another device doesn't undo yours.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, place]);

  const pick = (background: string) => {
    setError(null);
    setDraft((d) => ({ dim: 0, blur: 0, ...d, background }));
  };
  const save = () => {
    setError(null);
    set.mutate({ place, wallpaper: draft }, { onSuccess: onClose, onError: (e) => setError(errorMessage(e)) });
  };
  const ready = [...BANNER_COLORS.map(colorBanner), ...BANNER_GRADIENTS.map(gradientBanner)];
  const swatch = (background: string, label: string) => {
    const on = draft?.background === background;
    return (
      <button
        key={background}
        type="button"
        aria-label={label}
        aria-pressed={on}
        data-tooltip={label}
        onClick={() => {
          setCustom(false);
          pick(background);
        }}
        className={cn(
          "flex h-9 items-center justify-center rounded-xl border-2 text-fg [background:var(--wall)] [[data-theme=paper]_&]:[background:var(--wall-paper)]",
          on ? "border-volt" : "border-line hover:border-line-strong",
        )}
        style={wallVars(background)}
      >
        {on && <Check className="size-4" />}
      </button>
    );
  };
  const name = chat ? (chat.kind === "group" ? chat.title : (chat.members[0]?.name ?? chat.title)) : null;
  const current = draft?.background ?? "";
  const color = current.startsWith("color:") ? current.slice(6) : current.startsWith("gradient:") ? current : BANNER_COLORS[1]!;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Wallpaper"
      description={name ? `Shown behind your chat with ${name}. Only you see it.` : "Shown behind your friends on the home screen. Only you see it."}
    >
      <div className="flex flex-col gap-4">
        <Preview wallpaper={draft} />
        <div role="group" aria-label="Colours and gradients" className="grid grid-cols-7 gap-2">
          {ready.map((b, i) => swatch(b, i < BANNER_COLORS.length ? `Colour ${i + 1}` : `Gradient ${i - BANNER_COLORS.length + 1}`))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button aria-expanded={custom} onClick={() => setCustom((c) => !c)}>
            <Palette /> Custom colour
          </Button>
          <Button onClick={() => file.current?.click()}>
            <ImagePlus /> Use a picture
          </Button>
          {draft && (
            <Button
              variant="ghost"
              onClick={() => {
                setCustom(false);
                setDraft(null);
              }}
            >
              <Trash2 /> Remove
            </Button>
          )}
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            aria-label="Wallpaper picture"
            tabIndex={-1}
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              const at = opening.current;
              try {
                const picture = await makeWallpaper(f);
                if (opening.current !== at) return;
                setCustom(false);
                pick(picture);
              } catch (err) {
                if (opening.current === at) setError(errorMessage(err));
              }
            }}
          />
        </div>
        <AnimatePresence initial={false}>
          {custom && (
            <motion.div key="custom" {...collapse} className="overflow-hidden">
              <CustomColor label="Wallpaper" value={color} onChange={(c) => pick(isHex(c) ? colorBanner(c) : c)} />
            </motion.div>
          )}
        </AnimatePresence>
        {draft && (
          <div className="flex flex-col gap-2">
            <Slider label="Dim" unit="%" max={100} value={draft.dim} onChange={(dim) => setDraft({ ...draft, dim })} />
            {isPicture(draft.background) && (
              <Slider label="Blur" unit="px" max={MAX_BLUR} value={draft.blur} onChange={(blur) => setDraft({ ...draft, blur })} />
            )}
          </div>
        )}
        {error && <p className="text-[12.5px] text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={set.isPending}>
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
