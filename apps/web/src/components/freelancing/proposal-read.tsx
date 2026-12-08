"use client";

import { Check, X } from "lucide-react";
import type { ReactNode } from "react";

import { Panel, PanelHead } from "@/components/panel";
import { StatusBadge } from "@/components/status-badge";
import { versionLabel, type ProposalLead, type ProposalSpike, type ProposalVersion } from "@/lib/proposal-writer";

type Basis = Exclude<ProposalSpike["basis"] | ProposalLead["basis"], "">;

const BASIS: Record<Basis, { label: string; tone: "ok" | "warn" }> = {
  profile: { label: "From your profile", tone: "ok" },
  instructions: { label: "From your instruction", tone: "ok" },
  plan: { label: "A plan, not past work", tone: "warn" },
  posting: { label: "Matched to the posting", tone: "warn" },
};

/**
 * What the writer saw in the posting before it wrote: the method's four
 * detective answers, and where the letter's experience spike, or the email's
 * intro, came from. The client never sees this; it is how the freelancer
 * checks the writing's aim.
 */
export function ProposalRead({ version }: { version: ProposalVersion }) {
  const { read, spike, lead, researched } = version.document;
  const leadTitle = [lead?.role, lead?.company].filter(Boolean).join(" · ");
  if (!read?.fear && !spike?.name && !leadTitle) return null;

  const rows: [string, ReactNode][] = [
    ["Fear", read?.fear],
    ["Anchor", read?.anchor],
    ["Outcome", read?.outcome],
    ["Mirror", read?.mirror],
  ];

  return (
    <Panel>
      <PanelHead title="The read" count={versionLabel(version)} />
      <dl className="grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 px-3 py-2.5 text-[13px]">
        {rows
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground pt-px text-xs">{label}</dt>
              <dd className="min-w-0 leading-snug">{value}</dd>
            </div>
          ))}
      </dl>

      {spike?.name && <Source heading="Experience spike" basis={spike.basis} title={spike.name} detail={spike.source} />}
      {leadTitle && (
        <Source heading="Intro leads with" basis={lead?.basis} title={leadTitle} detail={lead?.skills.join(" · ")} />
      )}

      {researched && researched.length > 0 && (
        <ul className="space-y-1 border-t px-3 py-2.5 text-xs" aria-label="Pages read">
          {researched.map((page) => (
            <li key={page.url} className="flex items-start gap-1.5" title={page.problem || page.url}>
              {page.problem ? (
                <X className="text-destructive mt-px size-3.5 shrink-0" />
              ) : (
                <Check className="text-success mt-px size-3.5 shrink-0" />
              )}
              <span className="min-w-0">
                <span className="block truncate">{page.title || hostOf(page.url)}</span>
                {page.problem && <span className="text-muted-foreground">{page.problem}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Where the letter's spike or the email's intro came from, badged when it needs checking. */
function Source({ heading, basis, title, detail }: { heading: string; basis?: Basis | ""; title: string; detail?: string }) {
  const badge = basis ? BASIS[basis] : null;
  return (
    <section className="space-y-1 border-t px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-muted-foreground text-xs">{heading}</h3>
        {badge && <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
      </div>
      <p className="text-[13px] font-semibold">{title}</p>
      {detail && <p className="text-muted-foreground text-xs">{detail}</p>}
    </section>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
