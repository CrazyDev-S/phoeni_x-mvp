"use client";

import { LogIn, MousePointerClick } from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import type { TabView } from "@/lib/upwork-browser/browser";

import { JobSide } from "./job-side";
import { ago, elapsed, Stat, useNow } from "./side-parts";

/**
 * What sits beside the shown tab: a job's tools on a job (its page or its
 * proposal form), what a jobs list put in the shared list, or a word on what
 * shows here.
 */
export function SideBar({ tab }: { tab: TabView | null }) {
  let body: ReactNode;
  if (tab?.posting && (tab.kind === "posting" || tab.kind === "apply")) {
    body = <JobSide key={tab.posting} tab={tab} posting={tab.posting} />;
  } else if (tab?.kind === "list") {
    body = <ListSide tab={tab} />;
  } else if (tab?.kind === "signin") {
    body = (
      <Note icon={LogIn}>
        Sign in to Upwork here once. This browser keeps its own sign-in, apart from your other browsers, and stays
        signed in between visits.
      </Note>
    );
  } else {
    body = <Note icon={MousePointerClick}>Open a job to see its client, related portfolio and writer here.</Note>;
  }
  return <div className="scroll-soft flex min-h-0 flex-1 flex-col overflow-y-auto">{body}</div>;
}

/** A jobs list: what it read, and what it added to the shared list. */
function ListSide({ tab }: { tab: TabView }) {
  const now = useNow();
  const { capture, nextCheck } = tab;
  const check = capture.check;
  return (
    <>
      <section aria-label="Jobs on this page" className="space-y-3 border-b p-3">
        <p className="text-[13px] font-semibold">Jobs on this page</p>
        <dl className="grid grid-cols-2 gap-1">
          <Stat label="On this page" value={capture.onPage} />
          <Stat label="New to the shared list" value={capture.added} />
        </dl>
        <p className="text-muted-foreground text-xs">
          {check
            ? `Checked ${ago(check.at, now)}: ${check.found} found${
                check.added === null ? ", not saved" : check.added ? `, ${check.added} new` : ""
              }`
            : tab.loading
              ? "Reading as the page loads"
              : "Read as the page loads"}
          {nextCheck && nextCheck > now ? ` · next check in ${elapsed(now, nextCheck)}` : ""}
        </p>
        {capture.error && <p className="text-destructive text-xs">{capture.error}</p>}
      </section>
      <Note icon={MousePointerClick}>Open a job to see its client, related portfolio and writer here.</Note>
    </>
  );
}

function Note({ icon: Icon, children }: { icon: ComponentType<{ className?: string }>; children: ReactNode }) {
  return (
    <p className="text-muted-foreground flex items-start gap-2 p-3 text-xs leading-relaxed">
      <Icon className="text-brand mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
