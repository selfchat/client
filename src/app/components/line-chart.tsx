/**
 * A small line chart for Call details: the last minute of one measure, one
 * or two series on one axis. Thin lines, a recessive grid, a legend when
 * there are two, and a crosshair with the values under the pointer. A table
 * with the same numbers is there for screen readers.
 */
import { useId, useMemo, useState } from "react";
import { cn } from "@selfchat/ui";

/** Chart colours, checked for colour blindness and contrast on each theme's pane. */
export const SERIES = [
  { stroke: "stroke-[#7f9e22] [[data-theme=paper]_&]:stroke-[#4f6e00]", fill: "bg-[#7f9e22] [[data-theme=paper]_&]:bg-[#4f6e00]" },
  { stroke: "stroke-[#3a9fd6] [[data-theme=paper]_&]:stroke-[#0a7ea4]", fill: "bg-[#3a9fd6] [[data-theme=paper]_&]:bg-[#0a7ea4]" },
] as const;

export interface Series {
  label: string;
  values: (number | null)[];
}

const W = 600;
const H = 120;

export function LineChart({
  title,
  unit,
  times,
  series,
  digits = 0,
}: {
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
  const max = useMemo(() => {
    const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
    const top = Math.max(1, ...all);
    // A round top for the axis: 1, 2 or 5 times a power of ten.
    const p = 10 ** Math.floor(Math.log10(top));
    return [1, 2, 5, 10].map((m) => m * p).find((v) => v >= top) ?? top;
  }, [series]);
  const x = (i: number) => (n <= 1 ? W : (i / (n - 1)) * W);
  const y = (v: number) => H - (v / max) * (H - 4) - 2;
  const path = (values: (number | null)[]) =>
    values
      .map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`))
      .reduce<string>((d, p, i, all) => (p == null ? d : `${d}${d && all[i - 1] != null ? " L" : " M"}${p}`), "")
      .trim();
  const fmt = (v: number | null) => (v == null ? "–" : `${v.toFixed(digits)} ${unit}`);
  const latest = n - 1;
  const at = hover ?? latest;

  return (
    <figure className="min-w-0">
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-[13px] font-medium text-fg">{title}</span>
        {series.length > 1 ? (
          <span className="flex gap-3 text-[12px] text-muted">
            {series.map((s, i) => (
              <span key={s.label} className="flex items-center gap-1.5">
                <span aria-hidden className={cn("h-0.5 w-3 rounded-full", SERIES[i]!.fill)} />
                {s.label} <span className="font-mono text-fg tabular-nums">{fmt(s.values[at] ?? null)}</span>
              </span>
            ))}
          </span>
        ) : (
          <span className="font-mono text-[12px] text-fg tabular-nums">{fmt(series[0]?.values[at] ?? null)}</span>
        )}
      </figcaption>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-labelledby={`${id}-t`}
          className="block h-28 w-full overflow-visible"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
            setHover(n ? Math.min(n - 1, Math.max(0, i)) : null);
          }}
          onMouseLeave={() => setHover(null)}
        >
          {[0.25, 0.5, 0.75, 1].map((f) => (
            <line key={f} x1={0} x2={W} y1={y(max * f)} y2={y(max * f)} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          <line x1={0} x2={W} y1={H - 1} y2={H - 1} className="stroke-line-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {series.map((s, i) => (
            <path
              key={s.label}
              d={path(s.values)}
              fill="none"
              className={SERIES[i]!.stroke}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {hover != null && (
            <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="stroke-muted" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {/* Points under the pointer, round whatever the chart's width. */}
        {hover != null &&
          series.map((s, i) => {
            const v = s.values[hover];
            if (v == null) return null;
            return (
              <span
                key={s.label}
                aria-hidden
                className={cn("pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-pane", SERIES[i]!.fill)}
                style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(v) / H) * 100}%` }}
              />
            );
          })}
        <span className="pointer-events-none absolute top-0 left-1 font-mono text-[10.5px] text-faint tabular-nums">
          {max} {unit}
        </span>
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-faint">
        <span>{n > 1 ? `${Math.round((times[latest]! - times[0]!) / 1000)} s ago` : ""}</span>
        <span>{hover != null && hover !== latest ? `${Math.round((times[latest]! - times[hover]!) / 1000)} s ago` : "Now"}</span>
      </div>
      <table className="sr-only">
        <caption id={`${id}-t`}>
          {title}, the last {Math.round(((times[latest] ?? 0) - (times[0] ?? 0)) / 1000)} seconds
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
