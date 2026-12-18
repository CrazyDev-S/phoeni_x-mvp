"use client";

import { seriesColor, type Series } from "@/lib/dashboard";

import type { SeriesGroup } from "./daily-chart";

/** Where a chart's marks go: the frame (`DailyChart`) works this out once for both shapes. */
export interface Plot {
  days: string[];
  groups: SeriesGroup[];
  left: number;
  band: number;
  top: number;
  bottom: number;
  x: (day: number) => number;
  y: (value: number) => number;
  focused?: Series;
  /** The picked day, if any. */
  at: number | null;
  /** The id of the plot area's clip path: marks past a focused axis stop at its edge. */
  clip: string;
}

const GAP = 2; // the surface gap between touching marks
const MAX_COLUMN = 24;

/**
 * One 2px line per series. The focused line comes to the front with a wash
 * under it; the picked day gets a crosshair and an 8px ringed point per line.
 */
export function LineMarks({ plot }: { plot: Plot }) {
  const { days, groups, x, y, focused, at, clip } = plot;
  const all = groups.flatMap((g) => g.series);
  const line = (s: Series) => s.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return (
    <>
      {at !== null && (
        <line x1={x(at)} x2={x(at)} y1={plot.top} y2={plot.bottom} className="stroke-foreground/35" strokeWidth={1} />
      )}
      <g clipPath={`url(#${clip})`}>
        {focused && (
          <path
            d={`${line(focused)}L${x(days.length - 1)},${y(0)}L${x(0)},${y(0)}Z`}
            style={{ fill: seriesColor(focused.key), opacity: 0.1 }}
          />
        )}
        <g fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round">
          {/* Keyed by the range, so a new range draws in again and a refetch does not. The
              order never changes: moving a path in the DOM would replay its draw-in. */}
          <g key={`${days[0]}-${days.length}`}>
            {all.map((s, k) => (
              <path
                key={s.key}
                d={line(s)}
                pathLength={1}
                className="viz-draw"
                style={{
                  stroke: seriesColor(s.key),
                  // The focused line is painted once, by its copy on top.
                  opacity: !focused ? 1 : focused === s ? 0 : 0.2,
                  animationDelay: `${(k / Math.max(1, all.length)) * 160}ms`,
                  // Lines quiet softly when a focus comes; when it goes they are all back at once,
                  // so the line just read never blinks out as its copy leaves.
                  transition: focused ? "opacity 150ms" : "none",
                }}
              />
            ))}
          </g>
          {/* The focused line again, on top of the rest. It is the anchor: on a new range it
              stands while the others draw in around it. */}
          {focused && <path d={line(focused)} style={{ stroke: seriesColor(focused.key) }} />}
        </g>
      </g>
      {at !== null &&
        (focused ? [focused] : all).map((s) => (
          <circle
            key={s.key}
            cx={x(at)}
            cy={y(s.values[at] ?? 0)}
            r={5}
            strokeWidth={2}
            style={{ fill: seriesColor(s.key), stroke: "var(--card)" }}
          />
        ))}
    </>
  );
}

/**
 * One column per day, each group's series stacked bottom-up; two groups stand
 * side by side (bids beside replies). The focused series sits on the baseline
 * so its own shape reads; the picked day stays bright while the rest quiet.
 */
export function BarMarks({ plot }: { plot: Plot }) {
  const { days, groups, left, band, y, focused, at, clip } = plot;
  const n = groups.length;
  // Side-by-side groups keep their gap until a day is too narrow for one (90 days on a phone).
  const room = band * 0.74;
  const apart = n > 1 && room >= n * 2 + GAP ? GAP : 0;
  const column = Math.max(1, Math.min(MAX_COLUMN / n, (room - apart * (n - 1)) / n));
  return (
    <>
      {at !== null && (
        <rect x={left + at * band} y={plot.top} width={band} height={plot.bottom - plot.top} className="fill-foreground/[0.05]" />
      )}
      {/* Keyed by the range, so a new range rises again and a refetch does not. */}
      <g key={`${days[0]}-${days.length}`} clipPath={`url(#${clip})`}>
        {days.map((day, i) => (
          <g
            key={day}
            className="viz-rise"
            style={{
              animationDelay: `${(i / days.length) * 260}ms`,
              opacity: at === null || at === i ? 1 : 0.45,
              transition: "opacity 150ms",
            }}
          >
            {groups.map((group, g) => {
              const x0 = left + i * band + (band - (column * n + apart * (n - 1))) / 2 + g * (column + apart);
              const parts = group.series
                .filter((s) => (s.values[i] ?? 0) > 0)
                .sort((a, b) => Number(b === focused) - Number(a === focused));
              let total = 0;
              return parts.map((s, k) => {
                // Every part sits exactly where its values put it, so a column always ends at its
                // true total. A part tall enough gives up a 2px gap at its foot; a sliver too
                // small to see is still drawn 1px tall, over the part below, never pushing up.
                const below = y(total);
                total += s.values[i];
                const top = y(total);
                const bottom = k > 0 && below - top > GAP + 1 ? below - GAP : below;
                const h = Math.max(1, bottom - top);
                const shape = k === parts.length - 1 ? roundedTop(x0, top, column, h) : flat(x0, top, column, h);
                return (
                  <path
                    key={s.key}
                    d={shape}
                    style={{
                      fill: seriesColor(s.key),
                      opacity: focused && focused !== s ? 0.18 : 1,
                      transition: "opacity 150ms",
                    }}
                  />
                );
              });
            })}
          </g>
        ))}
      </g>
    </>
  );
}

function flat(x: number, y: number, w: number, h: number) {
  return `M${x},${y}h${w}v${h}h${-w}Z`;
}

/** Rounded at the data end, square on the baseline. */
function roundedTop(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** The largest day of any group, its series stacked: the top a column chart needs. */
export function stackedMax(groups: SeriesGroup[], days: number) {
  let max = 0;
  for (let i = 0; i < days; i++) {
    for (const group of groups) max = Math.max(max, group.series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  }
  return max;
}
