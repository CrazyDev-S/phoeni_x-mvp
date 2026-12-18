"use client";

import { X } from "lucide-react";

import { Panel, PanelHead } from "@/components/panel";
import { formatCount, seriesColor, type Dashboard } from "@/lib/dashboard";

import { Legend, Swatch, useChartView, ViewToggle } from "./chart-parts";
import { DailyChart, DailyTable } from "./daily-chart";

export function PostingsPanel({
  data,
  focus,
  onFocus,
}: {
  data: Dashboard;
  focus: string | null;
  onFocus: (key: string | null) => void;
}) {
  const [view, setView] = useChartView("postings");
  const { series, total } = data.postings;
  return (
    <Panel className="xl:col-span-2">
      <PanelHead title="Postings per day, by category" count={formatCount(total)}>
        <ViewToggle view={view} onView={setView} />
      </PanelHead>
      <Legend series={series} formatValue={formatCount} focus={focus} onFocus={onFocus} />
      <div className="px-3 pt-1 pb-2">
        {view !== "table" ? (
          <DailyChart
            shape={view}
            days={data.days}
            groups={[{ label: "Postings", series }]}
            formatValue={formatCount}
            focus={focus}
            height={360}
            label="Postings per day, by category"
            empty="No postings were captured in this range."
          />
        ) : (
          <DailyTable days={data.days} series={series} formatValue={formatCount} />
        )}
      </div>
    </Panel>
  );
}

/** The 20 skills postings ask for most: across every category, or the one in focus. */
export function SkillsPanel({
  data,
  focus,
  onFocus,
}: {
  data: Dashboard;
  focus: string | null;
  onFocus: (key: string | null) => void;
}) {
  const category = focus ? data.postings.series.find((s) => s.key === focus) : undefined;
  const skills = category ? (data.postings.skills_by_category[category.key] ?? []) : data.postings.skills;
  const top = skills[0]?.count ?? 0;
  return (
    <Panel className="flex flex-col">
      <PanelHead title="Top skills" count={skills.length || undefined}>
        {category && (
          <button
            type="button"
            onClick={() => onFocus(null)}
            className="hover:bg-muted bg-muted/60 flex h-6 max-w-52 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors"
            title="Show every category"
          >
            <Swatch seriesKey={category.key} />
            <span className="truncate">{category.label}</span>
            <X className="text-muted-foreground size-3 shrink-0" />
          </button>
        )}
      </PanelHead>
      {skills.length === 0 ? (
        <p className="text-muted-foreground px-3 py-6 text-center text-xs">No skills listed on these postings.</p>
      ) : (
        <ol className="flex-1 px-1.5 py-1.5">
          {skills.map((skill, i) => (
            <li key={skill.name} className="hover:bg-muted/60 grid h-[21px] grid-cols-[1.25rem_minmax(0,11.5rem)_1fr] items-center gap-2 rounded px-1.5 text-xs">
              <span className="text-muted-foreground text-right text-[11px] tabular-nums">{i + 1}</span>
              <span className="truncate" title={skill.name}>
                {skill.name}
              </span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="h-2.5 rounded-r-[4px] transition-[width] duration-500 ease-out"
                  style={{
                    // The longest bar leaves room for its count at the tip.
                    width: `max(2px, calc((100% - 2.75rem) * ${skill.count / top}))`,
                    background: category ? seriesColor(category.key) : "color-mix(in oklab, var(--foreground) 28%, transparent)",
                  }}
                />
                <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">{formatCount(skill.count)}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
