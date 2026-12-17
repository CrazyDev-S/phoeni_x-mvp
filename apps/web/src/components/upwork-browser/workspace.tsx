"use client";

import {
  Briefcase,
  Globe,
  LogIn,
  MonitorDown,
  RotateCw,
  Search,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { ProxyBar } from "@/components/desktop/proxy-bar";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useDesktop } from "@/lib/desktop";
import {
  upworkBrowser,
  useUpworkBrowser,
  type TabView,
} from "@/lib/upwork-browser/browser";
import { UPWORK_HOME } from "@/lib/upwork-browser/tabs";

import { AddressRow } from "./address-row";
import { SideBar } from "./side-bar";
import { TabStrip } from "./tab-strip";

const SIDE_KEY = "phoenix.upwork.side";

/**
 * Upwork inside the app: tabs along the top as in an editor, the shown tab's
 * page in the middle, and the job's tools in the side bar. The pages are the
 * desktop app's own webviews, laid over the room this page keeps for them.
 */
export function UpworkWorkspace() {
  const desktop = useDesktop();
  return desktop ? <Workspace /> : <WebsiteNote />;
}

function Workspace() {
  const view = useUpworkBrowser();
  const active = view.active;
  const room = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const [sideOpen, setSideOpen] = useSideOpen();

  useEffect(() => {
    if (!room.current) return;
    return upworkBrowser.attach(room.current);
  }, []);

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
      {/* Every tab goes through the proxy chosen here, as Auto apply's pages do. */}
      <ProxyBar />
      {/* The shell pads the page's foot for scrolling; this page does not scroll,
          and a page laid over it must not drift, so it takes that room back. */}
      <div className="bg-card -mb-12 flex h-[calc(100svh_-_4.75rem_-_var(--above,0px))] min-h-[420px] overflow-hidden rounded-lg border">
        <div className="flex min-w-0 flex-1 flex-col">
          <TabStrip
            tabs={view.tabs}
            activeId={active?.id ?? null}
            sideOpen={sideOpen}
            onToggleSide={() => setSideOpen(!sideOpen)}
          />
          {active && <AddressRow key={active.id} ref={address} tab={active} />}
          <div ref={room} className="bg-background relative min-h-0 flex-1">
            {!active ? (
              <EmptyRoom />
            ) : active.problem ? (
              <ProblemRoom tab={active} />
            ) : (
              <Opening tab={active} />
            )}
          </div>
        </div>
        {sideOpen && (
          <aside
            aria-label="Job tools"
            className="animate-in fade-in-0 slide-in-from-right-2 flex w-[360px] shrink-0 flex-col border-l duration-200"
          >
            <SideBar tab={active} />
          </aside>
        )}
      </div>
    </>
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
        <Button
          size="sm"
          variant="outline"
          onClick={() => upworkBrowser.retry()}
        >
          <RotateCw />
          Try again
        </Button>
      </div>
    </div>
  );
}

/** No tab open: a job link, a search, or Upwork's own job feed. */
function EmptyRoom() {
  const [text, setText] = useState("");
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="animate-in fade-in-0 zoom-in-95 w-full max-w-md space-y-5 text-center duration-300">
        <div className="bg-brand/10 text-brand mx-auto grid size-12 place-items-center rounded-2xl">
          <Briefcase className="size-6" />
        </div>
        <div className="space-y-1">
          <h1 className="text-[15px] font-semibold">Upwork, right here</h1>
          <p className="text-muted-foreground text-xs">
            Jobs open in tabs, with their client, related portfolio and writer
            beside them.
          </p>
        </div>
        <form
          className="relative"
          onSubmit={(event) => {
            event.preventDefault();
            upworkBrowser.go(text);
            setText("");
          }}
        >
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Paste a job link, or search Upwork jobs"
            aria-label="Job link or search"
            className="h-9 pl-8"
          />
        </form>
        <div className="flex justify-center gap-2">
          <Button
            size="sm"
            variant="brand"
            onClick={() => upworkBrowser.open(UPWORK_HOME)}
          >
            <Globe />
            Find work
          </Button>
        </div>
        <p className="text-muted-foreground flex items-center justify-center gap-1.5 text-[11px]">
          <LogIn className="size-3.5" />
          Sign in to Upwork once: this browser keeps its own sign-in.
        </p>
      </div>
    </div>
  );
}

/** On the website, Upwork opens in the person's own browser; here it needs the app. */
function WebsiteNote() {
  return (
    <Panel className="mx-auto mt-10 max-w-md space-y-3 p-6 text-center">
      <MonitorDown className="text-brand mx-auto size-7" />
      <h1 className="text-[15px] font-semibold">
        The Upwork browser is in the desktop app
      </h1>
      <p className="text-muted-foreground text-xs">
        Open PhoeniX in the desktop app to view Upwork jobs in tabs, with their
        tools beside them. Here on the website, jobs open in your own browser,
        where the extension adds the same tools.
      </p>
      <Button asChild size="sm" variant="outline">
        <a href={UPWORK_HOME} target="_blank" rel="noreferrer">
          <Globe />
          Find work on Upwork
        </a>
      </Button>
    </Panel>
  );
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
