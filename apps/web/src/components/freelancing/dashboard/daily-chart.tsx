"use client";

import { format } from "date-fns";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

import { parseDay, seriesColor, type Series } from "@/lib/dashboard";
import { cn } from "@/lib/utils";

import { BarMarks, LineMarks, stackedMax, type Plot } from "./chart-marks";

/** Series read together in the tooltip (bids sent, then replies received); as columns, a group stacks. */
export interface SeriesGroup {
  label: string;
  series: Series[];
}

export type ChartShape = "line" | "bar";

const PAD = { top: 12, right: 10, bottom: 22 };

/**
 * A day-by-day chart, drawn as lines or as columns (`chart-marks.tsx`).
 * Pointing anywhere over a day (or the arrow keys, or a tap) picks it and the
 * tooltip reads every series there. `focus` brings one series forward, quiets
 * the rest and fits the axis to it, so a small series can be read beside a big one.
 */
export function DailyChart({
  shape,
  days,
  groups,
  formatValue,
  formatTick,
  focus,
  height = 220,
  label,
  empty,
}: {
  shape: ChartShape;
  days: string[];
  groups: SeriesGroup[];
  formatValue: (value: number) => string;
  /** The y-axis labels, given the step between ticks; `formatValue` when left out. */
  formatTick?: (value: number, step: number) => string;
  focus?: string | null;
  height?: number;
  label: string;
  /** Shown over the empty axis when every value is zero. */
  empty: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const width = useWidth(wrap);
  const [picked, setPicked] = useState<number | null>(null);
  // Read aloud only when the chart is in hand (keys or a tap), not as a mouse passes over.
  const [held, setHeld] = useState(false);
  const pointer = useRef<string | null>(null);
  // A day picked on a longer range may be past the end of a shorter one.
  const at = picked !== null && picked < days.length ? picked : null;

  const all = groups.flatMap((g) => g.series);
  const focused = focus ? all.find((s) => s.key === focus) : undefined;
  const anything = all.some((s) => s.values.some((v) => v > 0));
  const whole = all.every((s) => s.values.every(Number.isInteger));
  const scaleOf = (series: Series[]) => niceTicks(Math.max(0, ...series.flatMap((s) => s.values)), whole);
  const tickLabel = (t: number, scale: number[]) => (formatTick ? formatTick(t, scale[1] - scale[0]) : formatValue(t));
  // Columns stack, so their axis reaches the tallest day; lines need only the tallest series.
  const overall = shape === "bar" ? niceTicks(stackedMax(groups, days.length), whole) : scaleOf(all);
  const ticks = focused ? scaleOf([focused]) : overall;
  const top = ticks[ticks.length - 1];
  const tickText = (t: number) => tickLabel(t, ticks);
  // Room for the widest label any focus could need, so focusing never shifts the plot sideways.
  const scales = [overall, ...all.map((s) => scaleOf([s]))];
  const left = Math.max(...scales.flatMap((scale) => scale.map((t) => tickLabel(t, scale).length))) * 6.5 + 10;
  const clip = `plot-${useId().replace(/[^\w-]/g, "")}`;

  const plotW = Math.max(0, width - left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const band = days.length ? plotW / days.length : 0;
  const x = (i: number) => left + (i + 0.5) * band;
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const every = Math.max(1, Math.ceil(64 / Math.max(band, 1)));
  const dayLabel = (day: string) => format(parseDay(day), days.length <= 7 ? "EEE d" : "MMM d");
  const plot: Plot = { days, groups, left, band, top: PAD.top, bottom: PAD.top + plotH, x, y, focused, at, clip };

  function dayAt(clientX: number, target: HTMLElement) {
    const i = Math.floor((clientX - target.getBoundingClientRect().left - left) / band);
    return i >= 0 && i < days.length ? i : null;
  }

  function step(event: KeyboardEvent<HTMLDivElement>) {
    const move = { ArrowLeft: -1, ArrowRight: 1, Home: -days.length, End: days.length }[event.key];
    if (move === undefined) return;
    event.preventDefault();
    setHeld(true);
    setPicked((i) => Math.min(days.length - 1, Math.max(0, (i !== null && i < days.length ? i : days.length - 1) + move)));
  }

  return (
    <div
      ref={wrap}
      role="group"
      aria-label={`${label}. Use the arrow keys to read each day.`}
      tabIndex={0}
      className="focus-visible:ring-ring/40 relative rounded-md outline-none select-none focus-visible:ring-2"
      style={{ height }}
      // A mouse reads as it moves; a finger picks a day with a tap (a click), never with the
      // swipe that scrolls the page, and a swipe that turns into a scroll lets go.
      onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
        if (e.pointerType !== "mouse") return;
        setHeld(false);
        setPicked(dayAt(e.clientX, e.currentTarget));
      }}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        pointer.current = e.pointerType;
        setHeld(e.pointerType !== "mouse");
      }}
      onPointerLeave={(e: PointerEvent<HTMLDivElement>) => e.pointerType === "mouse" && setPicked(null)}
      onPointerCancel={() => setPicked(null)}
      onClick={(e: MouseEvent<HTMLDivElement>) => setPicked(dayAt(e.clientX, e.currentTarget))}
      onFocus={() => {
        setHeld(pointer.current !== "mouse");
        pointer.current = null;
        setPicked((i) => (i !== null && i < days.length ? i : days.length - 1));
      }}
      onBlur={() => {
        pointer.current = null;
        setHeld(false);
        setPicked(null);
      }}
      onKeyDown={step}
    >
      {width > 0 && (
        <svg width={width} height={height} className="block overflow-visible" aria-hidden>
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={left}
                x2={width - PAD.right}
                y1={y(t)}
                y2={y(t)}
                className={t === 0 ? "stroke-foreground/25" : "stroke-border"}
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
              <text x={left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                {tickText(t)}
              </text>
            </g>
          ))}

          {/* With the axis fitted to a focused series, taller quiet marks stop at the plot's edge. */}
          <clipPath id={clip}>
            <rect x={left - 4} y={PAD.top - 4} width={plotW + 8} height={plotH + 8} />
          </clipPath>
          {shape === "bar" ? <BarMarks plot={plot} /> : <LineMarks plot={plot} />}

          {days.map((day, i) =>
            (days.length - 1 - i) % every === 0 ? (
              <text
                key={day}
                x={x(i)}
                y={height - 6}
                textAnchor="middle"
                className={cn("text-[11px]", at === i ? "fill-foreground font-medium" : "fill-muted-foreground")}
              >
                {dayLabel(day)}
              </text>
            ) : null,
          )}
        </svg>
      )}

      {!anything && width > 0 && (
        <p className="text-muted-foreground pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-xs">
          {empty}
        </p>
      )}

      <p className="sr-only" aria-live="polite">
        {held && at !== null ? reading(days[at], groups, at, formatValue) : ""}
      </p>

      {at !== null && width > 0 && anything && (
        <Tooltip
          x={x(at)}
          width={width}
          day={format(parseDay(days[at]), "EEE, MMM d")}
          groups={groups}
          index={at}
          formatValue={formatValue}
        />
      )}
    </div>
  );
}

function Tooltip({
  x,
  width,
  day,
  groups,
  index,
  formatValue,
}: {
  x: number;
  width: number;
  day: string;
  groups: SeriesGroup[];
  index: number;
  formatValue: (value: number) => string;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Beside the day, on whichever side it fits, and never past the chart's edges.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const w = el.offsetWidth;
    // Beside the day when it fits; on a narrow chart, against the far edge from it.
    const place = x + 14 + w <= width ? x + 14 : x - 14 - w >= 0 ? x - 14 - w : x > width / 2 ? 0 : width - w;
    el.style.left = `${Math.max(0, Math.min(place, width - w))}px`;
  });
  return (
    <div
      ref={box}
      className="bg-popover text-popover-foreground pointer-events-none absolute top-1 left-0 z-10 max-w-full min-w-44 rounded-md border px-2.5 py-2 text-xs shadow-md"
    >
      <p className="mb-1 font-medium">{day}</p>
      {groups.map((group, g) => (
        <div key={group.label} className={cn(g > 0 && "mt-1.5 border-t pt-1.5")}>
          {groups.length > 1 && <p className="text-muted-foreground mb-0.5 text-[11px]">{group.label}</p>}
          {group.series.map((s) => {
            const value = s.values[index] ?? 0;
            return (
              <div key={s.key} className={cn("flex items-center gap-2 py-px", value === 0 && "opacity-50")}>
                <span className="h-0.5 w-2.5 shrink-0 rounded-full" style={{ background: seriesColor(s.key) }} />
                <span className="font-semibold tabular-nums">{formatValue(value)}</span>
                <span className="text-muted-foreground truncate">{s.label}</span>
              </div>
            );
          })}
          {group.series.length > 1 && (
            <div className="text-muted-foreground mt-0.5 flex gap-2 pl-[18px]">
              <span className="text-foreground font-semibold tabular-nums">
                {formatValue(group.series.reduce((sum, s) => sum + (s.values[index] ?? 0), 0))}
              </span>
              in all
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** What a screen reader says for a day: its date, then each group's series and total. */
function reading(day: string, groups: SeriesGroup[], index: number, formatValue: (value: number) => string) {
  const parts = groups.map((group) => {
    const shown = group.series.filter((s) => (s.values[index] ?? 0) > 0);
    const total = group.series.reduce((sum, s) => sum + (s.values[index] ?? 0), 0);
    const list = shown.map((s) => `${formatValue(s.values[index])} ${s.label}`).join(", ");
    return `${group.label}: ${formatValue(total)}${list ? ` (${list})` : ""}`;
  });
  return `${format(parseDay(day), "EEEE, MMMM d")}. ${parts.join(". ")}.`;
}

/** A day-by-day table of the same numbers: the chart's readable twin. */
export function DailyTable({
  days,
  series,
  formatValue,
}: {
  days: string[];
  series: Series[];
  formatValue: (value: number) => string;
}) {
  const rows = days.map((day, i) => ({ day, values: series.map((s) => s.values[i] ?? 0) })).reverse();
  return (
    <div className="max-h-[260px] overflow-auto">
      <table className="w-full text-xs">
        <thead className="bg-card sticky top-0">
          <tr className="text-muted-foreground border-b text-[11px]">
            <th className="px-3 py-1.5 text-left font-medium">Day</th>
            {series.map((s) => (
              <th key={s.key} className="px-2 py-1.5 text-right font-medium whitespace-nowrap">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((row) => (
            <tr key={row.day} className="border-b last:border-0">
              <td className="px-3 py-1 whitespace-nowrap">{format(parseDay(row.day), "EEE, MMM d")}</td>
              {row.values.map((v, k) => (
                <td key={series[k].key} className={cn("px-2 py-1 text-right", v === 0 && "text-muted-foreground/60")}>
                  {formatValue(v)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** Four or five round steps from zero past the largest value; whole steps for counts. */
function niceTicks(max: number, whole: boolean): number[] {
  if (max <= 0) return [0, whole ? 4 : 1];
  const raw = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const residual = raw / magnitude;
  let step = (residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10) * magnitude;
  if (whole) step = Math.max(1, Math.ceil(step));
  const ticks = [];
  for (let t = 0; t < max + step * 0.001; t += step) ticks.push(round(t));
  if (ticks[ticks.length - 1] < max) ticks.push(round(ticks[ticks.length - 1] + step));
  return ticks;
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;
