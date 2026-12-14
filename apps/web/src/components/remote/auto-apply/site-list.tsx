"use client";

import { Switch } from "@/components/ui/switch";
import type { JobSite, SiteId } from "@/lib/auto-apply";

const NAME: Record<SiteId, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby" };

const count = (n: number) => n.toLocaleString("en-US");

/** "Greenhouse 412 of 4,811 companies" */
export function siteProgress(site: JobSite): string {
  return `${NAME[site.id]} ${count(site.read)} of ${count(site.companies)} companies`;
}

/** The job sites, each with the remote jobs its companies have posted this week. */
export function SiteList({
  sites,
  on,
  onChange,
}: {
  sites: JobSite[];
  on: SiteId[];
  onChange: (on: SiteId[]) => void;
}) {
  return (
    <ul className="min-w-0 divide-y rounded-md border">
      {sites.map((site) => (
        <li key={site.id}>
          <label className="hover:bg-muted/60 flex h-11 cursor-pointer items-center gap-3 px-3">
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">{NAME[site.id]}</span>
              <span className="text-muted-foreground block truncate text-xs tabular-nums">
                {site.read < site.companies && `${count(site.read)} of `}
                {count(site.companies)} companies · {count(site.jobs)} jobs this week
              </span>
            </span>
            <Switch
              size="sm"
              aria-label={NAME[site.id]}
              checked={on.includes(site.id)}
              onCheckedChange={(checked) =>
                onChange(checked ? [...on, site.id] : on.filter((id) => id !== site.id))
              }
            />
          </label>
        </li>
      ))}
    </ul>
  );
}
