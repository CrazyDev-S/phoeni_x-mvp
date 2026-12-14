"use client";

import { ExternalLink, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import { Panel, PanelHead } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { Research } from "@/lib/outreach";

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** What the research found about the company, as the email draws on it. */
export function CompanyCard({
  research,
  busy,
  onResearch,
}: {
  research: Research;
  busy: boolean;
  onResearch?: () => void;
}) {
  const products = [...research.flagship, ...research.products];
  return (
    <Panel>
      <PanelHead title={research.name || "Company"}>
        {research.website && (
          <Button asChild size="xs" variant="ghost">
            <a href={research.website} target="_blank" rel="noreferrer">
              {host(research.website)}
              <ExternalLink />
            </a>
          </Button>
        )}
        {onResearch && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={onResearch} title="Search the web again">
            <RefreshCw />
          </Button>
        )}
      </PanelHead>
      <dl className="space-y-2.5 p-3 text-[13px]">
        {research.industry && <Fact label="Industry">{research.industry}</Fact>}
        {research.core_focus && <Fact label="Focus">{research.core_focus}</Fact>}
        {products.length > 0 && (
          <Fact label="Products">
            <ul className="space-y-1">
              {products.map((p, i) => (
                <li key={p.name} className="line-clamp-2" title={p.what || undefined}>
                  {i === 0 && research.flagship.length > 0 && (
                    <span className="bg-brand-soft text-brand-ink mr-1.5 rounded px-1 py-px text-[10px] font-semibold uppercase">
                      Flagship
                    </span>
                  )}
                  <span className="font-medium">{p.name}</span>
                  {p.what && <span className="text-muted-foreground"> · {p.what}</span>}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {research.technologies.length > 0 && (
          <Fact label="Tech">
            <div className="flex flex-wrap gap-1">
              {research.technologies.map((t) => (
                <span key={t} className="bg-muted rounded px-1.5 py-0.5 text-xs">
                  {t}
                </span>
              ))}
            </div>
          </Fact>
        )}
        <Fact label="Hiring">
          {research.openings.length ? (
            <ul className="space-y-0.5">
              {research.openings.map((o) => (
                <li key={o.title}>
                  {o.url ? (
                    <a href={o.url} target="_blank" rel="noreferrer" className="hover:underline">
                      {o.title}
                    </a>
                  ) : (
                    o.title
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-muted-foreground">No openings found</span>
          )}
        </Fact>
        {research.projects.length > 0 && (
          <Fact label="Projects">
            <ul className="space-y-1">
              {research.projects.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Fact>
        )}
        {research.sources.length > 0 && (
          <Collapsible>
            <CollapsibleTrigger className="text-muted-foreground hover:text-foreground text-xs">
              {research.sources.length} sources
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="mt-1 space-y-0.5 text-xs">
                {research.sources.map((s) => (
                  <li key={s} className="truncate">
                    <a href={s} target="_blank" rel="noreferrer" className="text-muted-foreground hover:underline">
                      {s.replace(/^https?:\/\/(www\.)?/, "")}
                    </a>
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        )}
      </dl>
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground pt-px text-xs">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
