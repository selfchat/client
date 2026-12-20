/**
 * The chart in Call details: the last minute of one measure. One series is
 * a line with a faint fill beneath it (latency). Two series share a centre
 * line: what you send rises above it and what you receive hangs below, one
 * column for each second, as data is counted. A crosshair shows the values
 * under the pointer, and a table with the same numbers is there for screen
 * readers.
 */
import { useId, useMemo, useState } from "react";
import { cn } from "@selfchat/ui";
import { HISTORY_SECONDS } from "../lib/call-history";

/** Chart colours, checked for colour blindness and contrast on each theme's pane. */
export const SERIES = [
  {
    stroke: "stroke-[#7f9e22] [[data-theme=paper]_&]:stroke-[#4f6e00]",
    fill: "bg-[#7f9e22] [[data-theme=paper]_&]:bg-[#4f6e00]",
    area: "fill-[#7f9e22] [[data-theme=paper]_&]:fill-[#4f6e00]",
  },
  {
    stroke: "stroke-[#3a9fd6] [[data-theme=paper]_&]:stroke-[#0a7ea4]",
    fill: "bg-[#3a9fd6] [[data-theme=paper]_&]:bg-[#0a7ea4]",
    area: "fill-[#3a9fd6] [[data-theme=paper]_&]:fill-[#0a7ea4]",
  },
] as const;

export interface Series {
  label: string;
  values: (number | null)[];
}

const W = 600;
const H = 160;

/** A round top for an axis: 1, 2 or 5 times a power of ten. */
function roundTop(values: (number | null)[]): number {
  const top = Math.max(1, ...values.filter((v): v is number => v != null));
  const p = 10 ** Math.floor(Math.log10(top));
  return [1, 2, 5, 10].map((m) => m * p).find((v) => v >= top) ?? top;
}

export function LineChart({
  title,
  unit,
  times,
  series,
  digits = 0,
}: {
  /** What it shows, for screen readers: the tab above names it on screen. */
  title: string;
  unit: string;
  /** When each value was taken (ms), oldest first. */
  times: number[];
  series: Series[];
  digits?: number;
}) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const n = times.length;
  const mirrored = series.length > 1;
  const max = useMemo(() => roundTop(series.flatMap((s) => s.values)), [series]);
  const fmt = (v: number | null) => (v == null ? "–" : `${v.toFixed(digits)} ${unit}`);
  const latest = n - 1;
  const span = n > 1 ? Math.round((times[latest]! - times[0]!) / 1000) : 0;

  // A whole minute across, newest at the right, so a column is always one
  // second wide and a new call fills in from the right.
  const slots = Math.max(HISTORY_SECONDS, n);
  const slot = W / slots;
  const first = slots - n;
  const mid = H / 2;
  const half = mid - 2;
  const lineX = (i: number) => (first + i + 0.5) * slot;
  const lineY = (v: number) => H - 2 - (v / max) * (H - 6);
  const line = (values: (number | null)[]) =>
    values
      .map((v, i) => (v == null ? null : `${lineX(i).toFixed(1)},${lineY(v).toFixed(1)}`))
      .reduce<string>((d, p, i, all) => (p == null ? d : `${d}${d && all[i - 1] != null ? " L" : " M"}${p}`), "")
      .trim();
  const area = (values: (number | null)[]) => {
    const d = line(values);
    const last = values.findLastIndex((v) => v != null);
    const first = values.findIndex((v) => v != null);
    return d && first >= 0 ? `${d} L${lineX(last).toFixed(1)},${H} L${lineX(first).toFixed(1)},${H} Z` : "";
  };
  // Where the pointer is, along the chart: a slot for columns, a point for the line.
  const pointX = (i: number) => lineX(i);

  return (
    <figure className="min-w-0">
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-labelledby={`${id}-t`}
          className="block h-40 w-full overflow-visible"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const f = (e.clientX - r.left) / r.width;
            const i = Math.floor(f * slots) - first;
            setHover(n && i >= 0 ? Math.min(n - 1, i) : null);
          }}
          onMouseLeave={() => setHover(null)}
        >
          {mirrored ? (
            <>
              {[0.5, 1].flatMap((f) => [mid - half * f, mid + half * f]).map((y) => (
                <line key={y} x1={0} x2={W} y1={y} y2={y} className="stroke-line" strokeWidth={1} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
              ))}
              {series.slice(0, 2).map((s, k) =>
                s.values.map((v, i) => {
                  if (v == null || v <= 0) return null;
                  const h = Math.max(1, (v / max) * half);
                  return (
                    <rect
                      key={`${k}-${i}`}
                      x={(first + i) * slot + slot * 0.2}
                      width={slot * 0.6}
                      y={k === 0 ? mid - h : mid}
                      height={h}
                      rx={0}
                      className={cn(SERIES[k]!.area, hover != null && hover !== i && "opacity-45")}
                    />
                  );
                }),
              )}
              <line x1={0} x2={W} y1={mid} y2={mid} className="stroke-line-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            </>
          ) : (
            <>
              {[0.5, 1].map((f) => (
                <line key={f} x1={0} x2={W} y1={lineY(max * f)} y2={lineY(max * f)} className="stroke-line" strokeWidth={1} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
              ))}
              <line x1={0} x2={W} y1={H - 1} y2={H - 1} className="stroke-line-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              {series[0] && (
                <>
                  <path d={area(series[0].values)} className={cn(SERIES[0].area, "opacity-15")} />
                  <path
                    d={line(series[0].values)}
                    fill="none"
                    className={SERIES[0].stroke}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              )}
            </>
          )}
          {hover != null && (
            <line x1={pointX(hover)} x2={pointX(hover)} y1={0} y2={H} className="stroke-muted" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {/* The point under the pointer on the line, round whatever the chart's width. */}
        {!mirrored && hover != null && series[0]?.values[hover] != null && (
          <span
            aria-hidden
            className={cn("pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-canvas", SERIES[0].fill)}
            style={{ left: `${(lineX(hover) / W) * 100}%`, top: `${(lineY(series[0].values[hover]!) / H) * 100}%` }}
          />
        )}
        {/* The scale, and which side is which. */}
        <span className="pointer-events-none absolute top-0 left-0 text-[11px] text-faint tabular-nums">
          {max} {unit}
          {mirrored && ` ${series[0]!.label.toLowerCase()}`}
        </span>
        {mirrored && (
          <span className="pointer-events-none absolute bottom-0 left-0 text-[11px] text-faint tabular-nums">
            {max} {unit} {series[1]!.label.toLowerCase()}
          </span>
        )}
        {hover != null && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 rounded-lg border border-line bg-surface px-2 py-1 text-[11.5px] whitespace-nowrap shadow-pane"
            style={pointX(hover) > W * 0.6 ? { right: `${100 - (pointX(hover) / W) * 100 + 1}%` } : { left: `${(pointX(hover) / W) * 100 + 1}%` }}
          >
            <div className="text-faint">{hover === latest ? "Now" : `${Math.round((times[latest]! - times[hover]!) / 1000)} s ago`}</div>
            {series.map((s, i) => (
              <div key={s.label} className="flex items-center gap-1.5">
                <span className={cn("size-1.5 rounded-full", SERIES[i]!.fill)} />
                <span className="text-muted">{s.label}</span>
                <span className="ml-auto pl-2 font-medium text-fg tabular-nums">{fmt(s.values[hover] ?? null)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-faint">
        <span>1 min ago</span>
        <span>Now</span>
      </div>
      <table className="sr-only">
        <caption id={`${id}-t`}>
          {title}, the last {span} seconds
        </caption>
        <thead>
          <tr>
            <th>Seconds ago</th>
            {series.map((s) => (
              <th key={s.label}>{s.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {times.map((t, i) => (
            <tr key={t}>
              <td>{Math.round((times[latest]! - t) / 1000)}</td>
              {series.map((s) => (
                <td key={s.label}>{fmt(s.values[i] ?? null)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
