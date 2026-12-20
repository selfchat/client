/**
 * A colour of your own, or a gradient of two: the "Custom" choice under the
 * palette for the name colour and My messages colour. A square for how
 * strong and light, a bar for the hue, and the hex code; for a gradient,
 * its two colours and its angle. Everything works from the keyboard too.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Input, cn } from "@selfchat/ui";
import { TabMark } from "./settings-ui";
import { gradientText, isHex, parseGradient, type Gradient } from "../lib/readable-colors";

type Hsv = { h: number; s: number; v: number };

function hexToHsv(hex: string): Hsv {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: ((h * 60) + 360) % 360, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return `#${[f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** Drags inside `el`, as fractions of its width and height. */
function useDrag(onMove: (x: number, y: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (r) onMove(clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height));
  };
  return {
    ref,
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      move(e);
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
    },
  };
}

/** One colour: the square, the hue bar and the hex code. */
function OneColor({ value, onChange, label }: { value: string; onChange: (hex: string) => void; label: string }) {
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const [text, setText] = useState(value);
  // Follow a colour set from outside (the other gradient stop, a swatch).
  useEffect(() => {
    if (hsvToHex(hsv) !== value.toLowerCase()) {
      setHsv(hexToHsv(value));
      setText(value);
    }
  }, [value]);
  const set = (next: Hsv) => {
    setHsv(next);
    const hex = hsvToHex(next);
    setText(hex);
    onChange(hex);
  };
  const square = useDrag((x, y) => set({ ...hsv, s: x, v: 1 - y }));
  const hue = useDrag((x) => set({ ...hsv, h: Math.min(359, x * 360) }));
  const keys = (e: KeyboardEvent, step: (d: number) => void, vertical?: (d: number) => void) => {
    const d = e.shiftKey ? 0.1 : 0.02;
    const k = { ArrowRight: () => step(d), ArrowLeft: () => step(-d), ArrowUp: () => vertical?.(d), ArrowDown: () => vertical?.(-d) }[e.key];
    if (k) {
      e.preventDefault();
      k();
    }
  };
  return (
    <div className="flex flex-col gap-2.5">
      <div
        {...square}
        role="slider"
        tabIndex={0}
        aria-label={`${label}: strength and lightness`}
        aria-valuetext={`${Math.round(hsv.s * 100)}% strength, ${Math.round(hsv.v * 100)}% lightness`}
        onKeyDown={(e) => keys(e, (d) => set({ ...hsv, s: clamp(hsv.s + d) }), (d) => set({ ...hsv, v: clamp(hsv.v + d) }))}
        className="relative h-36 w-full cursor-crosshair touch-none rounded-xl"
        style={{
          backgroundColor: hsvToHex({ h: hsv.h, s: 1, v: 1 }),
          backgroundImage: "linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)",
        }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.4)]"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, backgroundColor: hsvToHex(hsv) }}
        />
      </div>
      <div
        {...hue}
        role="slider"
        tabIndex={0}
        aria-label={`${label}: hue`}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={Math.round(hsv.h)}
        onKeyDown={(e) => keys(e, (d) => set({ ...hsv, h: Math.max(0, Math.min(359, hsv.h + d * 360)) }))}
        className="relative h-3.5 w-full cursor-pointer touch-none rounded-full"
        style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.4)]"
          style={{ left: `${(hsv.h / 359) * 100}%`, backgroundColor: hsvToHex({ h: hsv.h, s: 1, v: 1 }) }}
        />
      </div>
      <Input
        aria-label={`${label}: hex code`}
        spellCheck={false}
        value={text}
        maxLength={7}
        onChange={(e) => {
          const t = e.target.value.trim();
          setText(t);
          const hex = t.startsWith("#") ? t : `#${t}`;
          if (isHex(hex)) {
            setHsv(hexToHsv(hex));
            onChange(hex.toLowerCase());
          }
        }}
        className="h-8 w-28 font-mono"
      />
    </div>
  );
}

/**
 * The custom colour editor. `value` is a picked colour (`#rrggbb` or a
 * gradient); `onChange` gets the new one a moment after it stops changing,
 * so dragging doesn't send a new colour for every step.
 */
export function CustomColor({ value, onChange, label, solidOnly, draft }: { solidOnly?: boolean; draft?: boolean; value: string; onChange: (c: string) => void; label: string }) {
  const start = parseGradient(value) ?? { from: isHex(value) ? value : "#7cb8ff", to: "#c9a2ff", angle: 90 };
  const markId = useId();
  const [mode, setMode] = useState<"one" | "gradient">(parseGradient(value) ? "gradient" : "one");
  const [one, setOne] = useState(isHex(value) ? value : start.from);
  const [grad, setGrad] = useState<Gradient>(start);
  const [stop, setStop] = useState<"from" | "to">("from");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = (c: string) => {
    if (draft) return onChange(c);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onChange(c), 400);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const setGradient = (g: Gradient) => {
    setGrad(g);
    save(gradientText(g));
  };
  const tab = (m: "one" | "gradient", text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === m}
      onClick={() => {
        setMode(m);
        save(m === "one" ? one : gradientText(grad));
      }}
      className={cn("relative -mb-px pb-2 text-[13px] font-medium transition-colors", mode === m ? "text-fg" : "text-muted hover:text-fg")}
    >
      {text}
      {mode === m && <TabMark id={markId} />}
    </button>
  );
  return (
    <div className="flex flex-col gap-3 py-3">
      {!solidOnly && <div role="tablist" aria-label={`${label}: one colour or a gradient`} className="flex gap-5 border-b border-line">
        {tab("one", "One colour")}
        {tab("gradient", "Gradient")}
      </div>}
      {mode === "one" ? (
        <OneColor
          label={label}
          value={one}
          onChange={(hex) => {
            setOne(hex);
            save(hex);
          }}
        />
      ) : (
        <>
          <div
            aria-hidden
            className="h-8 rounded-xl"
            style={{ background: `linear-gradient(${grad.angle}deg, ${grad.from}, ${grad.to})` }}
          />
          <div role="radiogroup" aria-label={`${label}: which end to change`} className="flex gap-2">
            {(["from", "to"] as const).map((end) => (
              <button
                key={end}
                type="button"
                role="radio"
                aria-checked={stop === end}
                onClick={() => setStop(end)}
                className={cn(
                  "flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[13px]",
                  stop === end ? "border-volt text-fg" : "border-line text-muted hover:text-fg",
                )}
              >
                <span aria-hidden className="size-3.5 rounded-full" style={{ backgroundColor: grad[end] }} />
                {end === "from" ? "Start" : "End"}
              </button>
            ))}
          </div>
          <OneColor
            key={stop}
            label={`${label}, ${stop === "from" ? "start" : "end"}`}
            value={grad[stop]}
            onChange={(hex) => setGradient({ ...grad, [stop]: hex })}
          />
          <label className="flex items-center gap-3 text-[13px] text-muted">
            Angle
            <input
              type="range"
              min={0}
              max={359}
              value={grad.angle}
              onChange={(e) => setGradient({ ...grad, angle: Number(e.target.value) })}
              className="flex-1 accent-(--color-volt)"
            />
            <span className="w-10 text-right font-mono text-fg">{grad.angle}°</span>
          </label>
        </>
      )}
      {(!draft || solidOnly) && <p className="text-[12.5px] text-faint">Colours are made a little lighter or darker where they'd be hard to read.</p>}
    </div>
  );
}
