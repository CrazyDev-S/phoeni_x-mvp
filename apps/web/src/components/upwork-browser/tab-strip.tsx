"use client";

import {
  Ban,
  BriefcaseBusiness,
  Globe,
  LayoutList,
  LogIn,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Send,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { HereDot } from "@/components/freelancing/client-watch";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { clientIsHere } from "@/lib/freelancing";
import { copyText } from "@/lib/clipboard";
import { upworkBrowser, useWatch, type TabView } from "@/lib/upwork-browser/browser";
import { UPWORK_HOME, type TabKind } from "@/lib/upwork-browser/tabs";
import { cn } from "@/lib/utils";

const MARK: Record<TabKind, LucideIcon> = {
  posting: BriefcaseBusiness,
  apply: Send,
  list: Search,
  signin: LogIn,
  page: Globe,
};

// One look for every tab, the job list's included.
const TAB =
  "relative flex cursor-default items-center border-r text-[12.5px] outline-none select-none focus-visible:ring-ring/40 focus-visible:ring-2 focus-visible:ring-inset";
const SHOWN = "bg-card text-foreground before:bg-brand before:absolute before:inset-x-0 before:top-0 before:h-0.5";
const HIDDEN = "text-muted-foreground hover:bg-card/60 hover:text-foreground";

/**
 * The Jobs page's tabs, sized as Chrome sizes its own. The job list is
 * pinned: a small tab at the start that never scrolls, closes or moves. The
 * pages opened from it share the rest of the row, each up to 240px, and
 * narrow as more open: first a title shortens, then a tab not shown loses its
 * ×, until only its mark is left; the shown tab keeps its ×. Past that the row
 * scrolls, with + held at its end. Closing tabs with the mouse leaves the rest
 * at their width until the mouse leaves the row, so the next × comes under
 * the pointer. Click to show, middle-click or × to close, drag to reorder,
 * right-click for the rest. A posting's tab pulses while its client is on it.
 */
export function TabStrip({
  tabs,
  activeId,
  sideOpen,
  onToggleSide,
}: {
  tabs: TabView[];
  activeId: string | null;
  sideOpen: boolean;
  onToggleSide: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ tab: TabView; x: number; y: number } | null>(null);
  const dragging = useRef<string | null>(null);
  // The width tabs are held at after a close by mouse, while fewer remain than then.
  const [hold, setHold] = useState<{ width: number; count: number } | null>(null);
  const held = hold && tabs.length < hold.count ? hold.width : null;

  const closeByMouse = (id: string, tab: Element | null) => {
    const width = held ?? tab?.getBoundingClientRect().width;
    if (width) setHold({ width, count: tabs.length });
    upworkBrowser.close(id);
  };

  // The shown tab is always in view, however many are open.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>("[data-active='true']")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  return (
    <div className="bg-muted/50 flex h-9 shrink-0 items-stretch overflow-hidden rounded-lg border">
      <div
        role="tablist"
        aria-label="Job tabs"
        className="flex min-w-0 flex-1 items-stretch"
        onMouseLeave={() => setHold(null)}
      >
        <JobsTab shown={activeId === null} />
        <div
          ref={strip}
          className="flex min-w-0 flex-1 scroll-pr-9 items-stretch overflow-x-auto [scrollbar-width:none]"
          onWheel={(event) => {
            if (strip.current && Math.abs(event.deltaY) > Math.abs(event.deltaX)) strip.current.scrollLeft += event.deltaY;
          }}
        >
          {tabs.map((tab, index) => (
            <Tab
              key={tab.id}
              tab={tab}
              active={tab.id === activeId}
              held={held}
              onClose={(element) => closeByMouse(tab.id, element)}
              onMenu={(x, y) => setMenu({ tab, x, y })}
              onDragStart={() => (dragging.current = tab.id)}
              onDragEnter={() => dragging.current && dragging.current !== tab.id && upworkBrowser.move(dragging.current, index)}
              onDragEnd={() => (dragging.current = null)}
            />
          ))}
          {/* Right after the last tab; held at the row's end once the tabs overflow it. */}
          <button
            type="button"
            onClick={() => upworkBrowser.open(UPWORK_HOME)}
            title="New tab (Ctrl+T)"
            aria-label="New tab"
            className="group/new bg-background sticky right-0 w-9 shrink-0"
          >
            <span className="bg-muted/50 text-muted-foreground group-hover/new:text-foreground group-hover/new:bg-card/70 grid size-full place-items-center transition-colors group-active/new:[&>svg]:scale-90">
              <Plus className="size-4 transition-transform" />
            </span>
          </button>
        </div>
      </div>
      {activeId !== null && (
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={onToggleSide}
          title={sideOpen ? "Hide the job tools" : "Show the job tools"}
          aria-label={sideOpen ? "Hide the job tools" : "Show the job tools"}
          aria-pressed={sideOpen}
          className="text-muted-foreground m-0.5 self-center"
        >
          {sideOpen ? <PanelRightClose /> : <PanelRightOpen />}
        </Button>
      )}

      {menu && <TabMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** The job list, pinned: its mark alone, first, never closed, moved or scrolled away. */
function JobsTab({ shown }: { shown: boolean }) {
  return (
    <div
      role="tab"
      aria-selected={shown}
      aria-label="Jobs"
      data-active={shown}
      tabIndex={shown ? 0 : -1}
      title="Jobs"
      onClick={() => upworkBrowser.activate(null)}
      className={cn(TAB, "w-10 shrink-0 justify-center", shown ? SHOWN : HIDDEN)}
    >
      <LayoutList className={cn("size-4", shown && "text-brand")} />
    </div>
  );
}

function Tab({
  tab,
  active,
  held,
  onClose,
  onMenu,
  onDragStart,
  onDragEnter,
  onDragEnd,
}: {
  tab: TabView;
  active: boolean;
  /** Set while tabs keep their width after a close by mouse. */
  held: number | null;
  /** Closed by the mouse, from this tab element. */
  onClose: (tab: Element | null) => void;
  onMenu: (x: number, y: number) => void;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragEnd: () => void;
}) {
  const watch = useWatch(tab.kind === "posting" ? tab.posting : null);
  // A posting that is not an IT role: the tab says so before it is even opened.
  const notIt = watch?.kind === "not_it";
  const Mark = notIt ? Ban : MARK[tab.kind];
  const here =
    watch?.kind === "watching" && clientIsHere(watch.state.activity.last_client_activity ?? null);
  return (
    <div
      role="tab"
      aria-selected={active}
      aria-label={tab.title}
      data-active={active}
      tabIndex={active ? 0 : -1}
      title={`${notIt ? "Not an IT role\n" : ""}${tab.title}\n${tab.url}`}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnter={onDragEnter}
      onDragOver={(event) => event.preventDefault()}
      onDragEnd={onDragEnd}
      onClick={() => upworkBrowser.activate(tab.id)}
      onAuxClick={(event) => event.button === 1 && onClose(event.currentTarget)}
      onMouseDown={(event) => event.button === 1 && event.preventDefault()}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
      onKeyDown={(event) => {
        if (event.key === "Delete") upworkBrowser.close(tab.id);
      }}
      // An equal share of the row, 240px at most; held at one width after a close by mouse.
      style={held ? { flex: `0 0 ${held}px` } : undefined}
      className={cn(
        TAB,
        "group/tab @container/tab animate-in fade-in-0 slide-in-from-top-1 max-w-60 flex-1 duration-150",
        // The shown tab keeps room for its mark and ×; another narrows to its mark.
        active ? "min-w-14" : "min-w-10",
        !held && "transition-[flex-grow,flex-basis] ease-out",
        active ? SHOWN : HIDDEN,
      )}
    >
      <div className="flex size-full min-w-0 items-center gap-1.5 pr-1 pl-2.5 @max-[60px]/tab:justify-center @max-[60px]/tab:px-0">
        {tab.loading ? (
          <Spinner className="size-3.5 shrink-0" />
        ) : here ? (
          <HereDot className="mx-[3px]" />
        ) : (
          <Mark className={cn("size-3.5 shrink-0", notIt ? "text-warning" : active && tab.kind === "posting" && "text-brand")} />
        )}
        <span className="min-w-0 flex-1 truncate @max-[60px]/tab:hidden">{tab.title}</span>
        <button
          type="button"
          aria-label={`Close ${tab.title}`}
          title="Close (Ctrl+W)"
          onClick={(event) => {
            event.stopPropagation();
            onClose(event.currentTarget.closest("[role='tab']"));
          }}
          className={cn(
            "hover:bg-foreground/10 grid size-5 shrink-0 place-items-center rounded transition-opacity active:scale-90",
            active
              ? "opacity-70 hover:opacity-100"
              : "opacity-0 group-hover/tab:opacity-70 focus-visible:opacity-100 @max-[96px]/tab:hidden",
          )}
        >
          <X className="size-3" />
        </button>
      </div>
    </div>
  );
}

function TabMenu({ tab, x, y, onClose }: { tab: TabView; x: number; y: number; onClose: () => void }) {
  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="fixed size-0" style={{ left: x, top: y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuItem onSelect={() => upworkBrowser.close(tab.id)}>Close</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => upworkBrowser.closeOthers(tab.id)}>Close others</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => upworkBrowser.closeRight(tab.id)}>Close to the right</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copyText(tab.url)}>Copy link</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
