/**
 * Small pieces about call audio, shared by the call's menus, Call details
 * and Settings › Voice and video: the signal bars, a volume slider and the
 * microphone's level meter.
 */
import { cn } from "@selfchat/ui";
import type { CallQuality } from "../core/api";

/** The connection as bars: four for Excellent down to one for Poor. */
export function SignalBars({ quality, className }: { quality: CallQuality | null; className?: string }) {
  const lit = quality ? { excellent: 4, good: 3, fair: 2, poor: 1 }[quality] : 0;
  const tone = quality === "poor" ? "bg-danger" : quality === "fair" ? "bg-warning" : "bg-success";
  return (
    <span aria-hidden className={cn("flex h-3.5 items-end gap-[2px]", className)}>
      {[0.3, 0.55, 0.8, 1].map((h, i) => (
        <span key={i} className={cn("w-[3px] rounded-full", i < lit ? tone : "bg-line-strong")} style={{ height: `${h * 100}%` }} />
      ))}
    </span>
  );
}

/** A call volume from 0 to 200%: 100 is as it comes. */
export function CallVolume({
  label,
  value,
  onChange,
  bare = false,
  className,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  /** Leave the label to the row it's in (it's still read out). */
  bare?: boolean;
  className?: string;
}) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 flex items-baseline justify-between">
        <span className={cn("text-[13px] font-medium", bare && "sr-only")}>{label}</span>
        <span className="ml-auto text-[12px] text-muted tabular-nums">{value}%</span>
      </span>
      <input
        type="range"
        min={0}
        max={200}
        step={5}
        value={value}
        aria-valuetext={`${value}%`}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[var(--color-volt)]"
      />
    </label>
  );
}

const METER_BARS = 28;
/** The quietest level the meter shows, in dB. */
export const METER_FLOOR_DB = -60;

const fraction = (db: number) => Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / -METER_FLOOR_DB));

/**
 * Your microphone's level as a row of bars, so you can see it hears you.
 * With `thresholdDb`, a marker shows how loud you need to be to be sent,
 * and bars under it are faint.
 */
export function LevelMeter({ db, thresholdDb }: { db: number | null; thresholdDb?: number | null }) {
  const level = db == null ? 0 : fraction(db);
  const lit = Math.round(level * METER_BARS);
  const mark = thresholdDb == null ? null : fraction(thresholdDb);
  return (
    <div
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(level * 100)}
      aria-valuetext={mark == null ? undefined : level > mark ? "Loud enough to be sent" : "Too quiet to be sent"}
      className="relative flex h-4 items-stretch gap-[3px]"
    >
      {Array.from({ length: METER_BARS }, (_, i) => (
        <span
          key={i}
          className={cn(
            "flex-1 rounded-full",
            i >= lit ? "bg-line-strong" : mark != null && i < Math.round(mark * METER_BARS) ? "bg-faint" : "bg-success",
          )}
        />
      ))}
      {mark != null && <span aria-hidden className="absolute -inset-y-1 w-[2px] -translate-x-1/2 rounded-full bg-fg" style={{ left: `${mark * 100}%` }} />}
    </div>
  );
}
