"use client";

import { ChartColumn, ChartLine, Table2 } from "lucide-react";
import { useState } from "react";

import { seriesColor, type Series } from "@/lib/dashboard";
import { cn } from "@/lib/utils";

import type { ChartShape } from "./daily-chart";

/**
 * The series of a chart, each with its total for the range. A click keeps one
 * series in focus (the chart quiets the rest); a second click lets it go.
 */
export function Legend({
  series,
  formatValue,
  focus,
  onFocus,
}: {
  series: Series[];
  formatValue: (value: number) => string;
  focus: string | null;
  onFocus: (key: string | null) => void;
}) {
  return (
    <div className="flex flex-wrap gap-x-1 gap-y-0.5 px-2 pt-2">
      {series.map((s) => {
        const total = s.values.reduce((sum, v) => sum + v, 0);
        const on = focus === s.key;
        return (
          <button
            key={s.key}
            type="button"
            aria-pressed={on}
            onClick={() => onFocus(on ? null : s.key)}
            className={cn(
              "hover:bg-muted focus-visible:ring-ring/40 flex h-6 items-center gap-1.5 rounded-md px-1.5 text-xs outline-none transition-[background-color,opacity] focus-visible:ring-2 active:scale-[0.97]",
              on && "bg-muted",
              focus && !on && "opacity-50",
            )}
          >
            <Swatch seriesKey={s.key} />
            <span className="text-muted-foreground">{s.label}</span>
            <span className="font-semibold tabular-nums">{formatValue(total)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** A series' key, drawn as a short stroke like its line in the chart. */
export function Swatch({ seriesKey, className }: { seriesKey: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("h-[3px] w-3 shrink-0 rounded-full", className)}
      style={{ background: seriesColor(seriesKey) }}
    />
  );
}

export type ChartView = ChartShape | "table";

const VIEWS: ChartView[] = ["line", "bar", "table"];

/**
 * A chart's view (lines by default), remembered per chart. Charts only render
 * once their data has loaded in the browser, so reading storage up front is safe.
 */
export function useChartView(chart: string) {
  const key = `ra.dashboard.view.${chart}`;
  const [view, setView] = useState<ChartView>(() => {
    const saved = typeof window === "undefined" ? null : localStorage.getItem(key);
    return VIEWS.find((v) => v === saved) ?? "line";
  });
  const choose = (next: ChartView) => {
    setView(next);
    localStorage.setItem(key, next);
  };
  return [view, choose] as const;
}

/** Lines, columns, or the same numbers as a table. */
export function ViewToggle({ view, onView }: { view: ChartView; onView: (view: ChartView) => void }) {
  return (
    <div className="bg-muted flex rounded-md p-0.5">
      {(
        [
          ["line", ChartLine, "Show as lines"],
          ["bar", ChartColumn, "Show as bars"],
          ["table", Table2, "Show as a table"],
        ] as const
      ).map(([value, Icon, label]) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={view === value}
          onClick={() => onView(value)}
          className={cn(
            "text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 grid size-6 place-items-center rounded-[5px] outline-none transition-colors focus-visible:ring-2",
            view === value && "bg-card text-foreground shadow-xs",
          )}
        >
          <Icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
