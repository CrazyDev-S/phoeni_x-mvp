"use client";

import { RotateCw, TriangleAlert } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { Above } from "@/components/desktop/above";
import { ProxyBar } from "@/components/desktop/proxy-bar";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useDesktop } from "@/lib/desktop";
import { upworkBrowser, useUpworkBrowser, type TabView } from "@/lib/upwork-browser/browser";
import { UPWORK_HOME } from "@/lib/upwork-browser/tabs";

import { AddressRow } from "./address-row";
import { SideBar } from "./side-bar";
import { TabStrip } from "./tab-strip";

const SIDE_KEY = "phoenix.upwork.side";

/**
 * The Jobs page in the desktop app: the job list is the first tab, and every
 * Upwork page opened from the portal is a tab after it, its page in the middle
 * and the job's tools beside it. On the website the list is all there is, and
 * Upwork opens in the person's own browser.
 */
export function JobTabs({ children }: { children: ReactNode }) {
  const desktop = useDesktop();
  return desktop ? <Tabs list={children} /> : children;
}

function Tabs({ list }: { list: ReactNode }) {
  const view = useUpworkBrowser();
  const active = view.active;
  const address = useRef<HTMLInputElement>(null);
  const [sideOpen, setSideOpen] = useSideOpen();
  useListScroll(active === null);

  // The same keys as in the page itself (where the page's agent passes them on).
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "w" && active) upworkBrowser.close(active.id);
    else if (key === "t") upworkBrowser.open(UPWORK_HOME);
    else if (event.key === "Tab") upworkBrowser.step(event.shiftKey ? -1 : 1);
    else if (key === "l" && address.current) {
      address.current.focus();
      address.current.select();
    } else return;
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <>
      {/* Held at the top while the list scrolls under it, as a browser's tabs are.
          Every tab goes through the proxy chosen here, as Auto apply's pages do. */}
      <Above className="bg-background sticky top-14 z-10 before:absolute before:inset-x-0 before:-top-3 before:h-3 before:bg-inherit md:top-15 md:before:-top-4 md:before:h-4">
        <ProxyBar />
        <TabStrip
          tabs={view.tabs}
          activeId={active?.id ?? null}
          sideOpen={sideOpen}
          onToggleSide={() => setSideOpen(!sideOpen)}
        />
      </Above>
      {/* Hidden, not gone, behind a page's tab: it comes back as it was left. */}
      <div hidden={active !== null}>{list}</div>
      {active && <PageTab tab={active} address={address} sideOpen={sideOpen} />}
    </>
  );
}

/**
 * A page's tab: its address, its page and the job's tools. The page is laid
 * over a room sized to the window, which the page must not scroll away from;
 * the job list's tab scrolls as before.
 */
function PageTab({
  tab,
  address,
  sideOpen,
}: {
  tab: TabView;
  address: RefObject<HTMLInputElement | null>;
  sideOpen: boolean;
}) {
  const room = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!room.current) return;
    return upworkBrowser.attach(room.current);
  }, []);

  return (
    // The shell pads the page's foot for scrolling; this one takes that room back.
    <div className="bg-card -mb-12 flex h-[calc(100svh_-_4.75rem_-_var(--above,0px))] min-h-[420px] overflow-hidden rounded-lg border">
      <div className="flex min-w-0 flex-1 flex-col">
        <AddressRow key={tab.id} ref={address} tab={tab} />
        <div ref={room} className="bg-background relative min-h-0 flex-1">
          {tab.problem ? <ProblemRoom tab={tab} /> : <Opening tab={tab} />}
        </div>
      </div>
      {sideOpen && (
        <aside
          aria-label="Job tools"
          className="animate-in fade-in-0 slide-in-from-right-2 flex w-[360px] shrink-0 flex-col border-l duration-200"
        >
          <SideBar tab={tab} />
        </aside>
      )}
    </div>
  );
}

/** Under the page while it opens: the page covers this as soon as it is placed. */
function Opening({ tab }: { tab: TabView }) {
  return (
    <div className="text-muted-foreground grid h-full place-items-center text-xs">
      <span className="flex items-center gap-2">
        <Spinner className="size-3.5" />
        Opening {tab.title}
      </span>
    </div>
  );
}

function ProblemRoom({ tab }: { tab: TabView }) {
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="max-w-sm space-y-3 text-center">
        <TriangleAlert className="text-destructive mx-auto size-6" />
        <p className="text-sm font-medium">This page could not be opened</p>
        <p className="text-muted-foreground text-xs">{tab.problem}</p>
        <Button size="sm" variant="outline" onClick={() => upworkBrowser.retry()}>
          <RotateCw />
          Try again
        </Button>
      </div>
    </div>
  );
}

/**
 * The list scrolls the window and a page's tab does not, so the list's place
 * is kept while it is shown and given back when its tab is shown again.
 */
function useListScroll(onList: boolean) {
  const shown = useRef(onList);
  const kept = useRef(0);
  shown.current = onList;
  useEffect(() => {
    const keep = () => shown.current && (kept.current = window.scrollY);
    window.addEventListener("scroll", keep, { passive: true });
    return () => window.removeEventListener("scroll", keep);
  }, []);
  useLayoutEffect(() => {
    if (onList) window.scrollTo({ top: kept.current });
  }, [onList]);
}

/** Whether the side bar is out, as the person last left it. */
function useSideOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem(SIDE_KEY) === "0") setOpen(false);
    } catch {
      // Storage blocked: the side bar starts out.
    }
  }, []);
  const save = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(SIDE_KEY, next ? "1" : "0");
    } catch {
      // Storage blocked: it holds for this visit.
    }
  };
  return [open, save];
}
