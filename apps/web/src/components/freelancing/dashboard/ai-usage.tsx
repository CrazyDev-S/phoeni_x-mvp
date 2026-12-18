"use client";

import { useState } from "react";

import { Panel, PanelHead } from "@/components/panel";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatCount, formatUsd, formatUsdTick, type Dashboard } from "@/lib/dashboard";
import { cn } from "@/lib/utils";

import { Legend, Swatch, useChartView, ViewToggle } from "./chart-parts";
import { DailyChart, DailyTable } from "./daily-chart";

type Measure = "cost" | "calls";

export function AIPanel({
  data,
  focus,
  onFocus,
}: {
  data: Dashboard;
  focus: string | null;
  onFocus: (key: string | null) => void;
}) {
  const [view, setView] = useChartView("ai");
  const [measure, setMeasure] = useState<Measure>("cost");
  const series = measure === "cost" ? data.ai.cost : data.ai.calls_daily;
  const formatValue = measure === "cost" ? formatUsd : formatCount;
  return (
    <Panel className="xl:col-span-2">
      <PanelHead title="AI use per day, by task" count={measure === "cost" ? formatUsd(data.ai.cost_usd) : formatCount(data.ai.calls)}>
        <Tabs value={measure} onValueChange={(v) => setMeasure(v as Measure)}>
          <TabsList className="h-7!">
            <TabsTrigger value="cost" className="px-2 text-xs">
              Cost
            </TabsTrigger>
            <TabsTrigger value="calls" className="px-2 text-xs">
              Calls
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <ViewToggle view={view} onView={setView} />
      </PanelHead>
      <Legend series={series} formatValue={formatValue} focus={focus} onFocus={onFocus} />
      <div className="px-3 pt-1 pb-2">
        {view !== "table" ? (
          <DailyChart
            shape={view}
            days={data.days}
            groups={[{ label: measure === "cost" ? "Cost" : "Calls", series }]}
            formatValue={formatValue}
            formatTick={measure === "cost" ? formatUsdTick : undefined}
            focus={focus}
            label={`AI ${measure} per day, by task`}
            empty="No AI was used in this range."
          />
        ) : (
          <DailyTable days={data.days} series={series} formatValue={formatValue} />
        )}
      </div>
    </Panel>
  );
}

/** What the AI did in the range, most spent first; a row puts its task in focus. */
export function TasksPanel({
  data,
  focus,
  onFocus,
}: {
  data: Dashboard;
  focus: string | null;
  onFocus: (key: string | null) => void;
}) {
  const { tasks, cost_usd, calls, tokens } = data.ai;
  return (
    <Panel className="flex flex-col">
      <PanelHead title="Tasks" count={tasks.length || undefined} />
      {tasks.length === 0 ? (
        <p className="text-muted-foreground px-3 py-6 text-center text-xs">No AI was used in this range.</p>
      ) : (
        <table className="w-full text-xs">
          <thead>
            <tr className="text-muted-foreground border-b text-[11px]">
              <th className="px-3 py-1.5 text-left font-medium">Task</th>
              <th className="px-2 py-1.5 text-right font-medium">Calls</th>
              <th className="px-2 py-1.5 text-right font-medium">Tokens</th>
              <th className="px-3 py-1.5 text-right font-medium">Cost</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {tasks.map((task) => {
              const on = focus === task.key;
              const share = cost_usd ? task.cost_usd / cost_usd : 0;
              return (
                <tr
                  key={task.key}
                  onClick={() => onFocus(on ? null : task.key)}
                  className={cn(
                    "hover:bg-muted/60 cursor-pointer border-b transition-[background-color,opacity] last:border-0",
                    on && "bg-muted",
                    focus && !on && "opacity-50",
                  )}
                >
                  <td className="px-3 py-1.5">
                    {/* The row's click is a shortcut for this button, which keyboards and screen readers use. */}
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocus(on ? null : task.key);
                      }}
                      className="focus-visible:ring-ring/40 -mx-1 flex items-center gap-1.5 rounded px-1 outline-none focus-visible:ring-2"
                    >
                      <Swatch seriesKey={task.key} />
                      <span className="truncate">{task.label}</span>
                    </button>
                  </td>
                  <td className="px-2 py-1.5 text-right">{formatCount(task.calls)}</td>
                  <td className="text-muted-foreground px-2 py-1.5 text-right">{formatCount(task.tokens)}</td>
                  <td className="px-3 py-1.5 text-right">
                    <span className="font-medium">{formatUsd(task.cost_usd)}</span>
                    <span className="text-muted-foreground ml-1.5 inline-block w-8 text-[11px]">{Math.round(share * 100)}%</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="tabular-nums">
            <tr className="border-t font-semibold">
              <td className="px-3 py-1.5">All tasks</td>
              <td className="px-2 py-1.5 text-right">{formatCount(calls)}</td>
              <td className="text-muted-foreground px-2 py-1.5 text-right font-normal">{formatCount(tokens)}</td>
              <td className="px-3 py-1.5 text-right">
                {formatUsd(cost_usd)}
                <span className="ml-1.5 inline-block w-8" />
              </td>
            </tr>
          </tfoot>
        </table>
      )}
    </Panel>
  );
}
