/**
 * Choosing your profile banner: a colour, a gradient, or a picture of
 * your own.
 */
import { useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CustomColor } from "./color-picker";
import { isHex, isPicked } from "../lib/readable-colors";
import { ImagePlus, Palette, Trash2 } from "@selfchat/ui/icons";
import { Button, Dialog, cn, collapse } from "@selfchat/ui";
import { errorMessage } from "../core/api";
import { useSetBanner } from "../core/queries";
import { BANNER_COLORS, BANNER_GRADIENTS, bannerStyle, colorBanner, gradientBanner, makeBanner } from "../lib/banner";

export function BannerPicker({
  open,
  onClose,
  current,
  color,
}: {
  open: boolean;
  onClose: () => void;
  current: string | null | undefined;
  color: string;
}) {
  const set = useSetBanner();
  const [draft, setDraft] = useState<string | null>(null);
  const banner = draft && isHex(draft) ? colorBanner(draft) : draft;
  const close = () => {
    setDraft(null);
    onClose();
  };
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const pick = (banner: string | null) => {
    setError(null);
    set.mutate(banner, { onSuccess: close, onError: (e) => setError(errorMessage(e)) });
  };
  const swatch = (banner: string, label: string) => (
    <button
      key={banner}
      type="button"
      aria-label={label}
      aria-pressed={current === banner}
      data-tooltip={label}
      onClick={() => pick(banner)}
      className={cn(
        "h-10 rounded-xl border-2 transition-transform hover:scale-[1.03]",
        current === banner ? "border-fg" : "border-transparent",
      )}
      style={bannerStyle(banner, color)}
    />
  );
  return (
    <Dialog open={open} onClose={close} title="Banner" description="Shown across the top of your profile.">
      <div className="flex flex-col gap-5">
        <div aria-hidden className="h-20 rounded-xl" style={bannerStyle(banner ?? current, color)} />
        <div>
          <h3 className="mb-2 text-[12px] font-medium tracking-wide text-muted uppercase">Colours</h3>
          <div className="grid grid-cols-4 gap-2">{BANNER_COLORS.map((c) => swatch(colorBanner(c), `Colour ${c}`))}</div>
        </div>
        <div>
          <h3 className="mb-2 text-[12px] font-medium tracking-wide text-muted uppercase">Gradients</h3>
          <div className="grid grid-cols-3 gap-2">
            {BANNER_GRADIENTS.map((g) => swatch(gradientBanner(g), `Gradient from ${g[0]} to ${g[1]}`))}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button aria-expanded={!!draft} onClick={() => {
            const value = current?.startsWith("color:") ? current.slice(6) : current;
            setDraft(draft ? null : isPicked(value) ? value : BANNER_COLORS[0]!);
          }}>
            <Palette /> Custom colour
          </Button>
          <Button onClick={() => file.current?.click()} disabled={set.isPending}>
            <ImagePlus /> Use a picture
          </Button>
          {current && (
            <Button variant="ghost" onClick={() => pick(null)} disabled={set.isPending}>
              <Trash2 /> Remove
            </Button>
          )}
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              try {
                pick(await makeBanner(f));
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          />
        </div>
        <AnimatePresence initial={false}>
          {draft && (
            <motion.div key="colour" {...collapse} className="overflow-hidden">
              <CustomColor draft label="Banner" value={draft} onChange={setDraft} />
              <Button variant="primary" disabled={set.isPending} onClick={() => pick(banner)}>Save</Button>
            </motion.div>
          )}
        </AnimatePresence>
        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}
