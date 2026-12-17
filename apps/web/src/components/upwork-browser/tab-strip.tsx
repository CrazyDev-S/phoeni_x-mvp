"use client";

import {
  BriefcaseBusiness,
  Globe,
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

/**
 * The Upwork browser's tabs, as an editor's: click to show, middle-click or ×
 * to close, drag to reorder, right-click for the rest. A posting's tab pulses
 * while its client is on the posting.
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

  // The shown tab is always in view, however many are open.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>("[data-active='true']")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  return (
    <div className="bg-muted/50 flex h-9 shrink-0 items-stretch border-b">
      <div
        ref={strip}
        role="tablist"
        aria-label="Upwork tabs"
        className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]"
        onWheel={(event) => {
          if (strip.current && Math.abs(event.deltaY) > Math.abs(event.deltaX)) strip.current.scrollLeft += event.deltaY;
        }}
      >
        {tabs.map((tab, index) => (
          <Tab
            key={tab.id}
            tab={tab}
            active={tab.id === activeId}
            onMenu={(x, y) => setMenu({ tab, x, y })}
            onDragStart={() => (dragging.current = tab.id)}
            onDragEnter={() => dragging.current && dragging.current !== tab.id && upworkBrowser.move(dragging.current, index)}
            onDragEnd={() => (dragging.current = null)}
          />
        ))}
        <button
          type="button"
          onClick={() => upworkBrowser.open(UPWORK_HOME)}
          title="New tab (Ctrl+T)"
          aria-label="New tab"
          className="text-muted-foreground hover:text-foreground hover:bg-card/70 grid w-9 shrink-0 place-items-center transition-colors active:scale-90"
        >
          <Plus className="size-4" />
        </button>
      </div>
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

      {menu && <TabMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

function Tab({
  tab,
  active,
  onMenu,
  onDragStart,
  onDragEnter,
  onDragEnd,
}: {
  tab: TabView;
  active: boolean;
  onMenu: (x: number, y: number) => void;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragEnd: () => void;
}) {
  const Mark = MARK[tab.kind];
  const watch = useWatch(tab.kind === "posting" ? tab.posting : null);
  const here =
    watch?.kind === "watching" && clientIsHere(watch.state.activity.last_client_activity ?? null);
  return (
    <div
      role="tab"
      aria-selected={active}
      data-active={active}
      tabIndex={active ? 0 : -1}
      title={`${tab.title}\n${tab.url}`}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnter={onDragEnter}
      onDragOver={(event) => event.preventDefault()}
      onDragEnd={onDragEnd}
      onClick={() => upworkBrowser.activate(tab.id)}
      onAuxClick={(event) => event.button === 1 && upworkBrowser.close(tab.id)}
      onMouseDown={(event) => event.button === 1 && event.preventDefault()}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
      onKeyDown={(event) => {
        if (event.key === "Delete") upworkBrowser.close(tab.id);
      }}
      className={cn(
        "group/tab animate-in fade-in-0 slide-in-from-top-1 relative flex max-w-56 min-w-28 shrink-0 cursor-default items-center gap-1.5 border-r pr-1 pl-3 text-[12.5px] duration-150 outline-none select-none",
        "focus-visible:ring-ring/40 focus-visible:ring-2 focus-visible:ring-inset",
        active
          ? "bg-card text-foreground before:bg-brand -mb-px before:absolute before:inset-x-0 before:top-0 before:h-0.5"
          : "text-muted-foreground hover:bg-card/60 hover:text-foreground",
      )}
    >
      {tab.loading ? (
        <Spinner className="size-3.5 shrink-0" />
      ) : here ? (
        <HereDot className="mx-[3px]" />
      ) : (
        <Mark className={cn("size-3.5 shrink-0", active && tab.kind === "posting" && "text-brand")} />
      )}
      <span className="min-w-0 flex-1 truncate">{tab.title}</span>
      <button
        type="button"
        aria-label={`Close ${tab.title}`}
        title="Close (Ctrl+W)"
        onClick={(event) => {
          event.stopPropagation();
          upworkBrowser.close(tab.id);
        }}
        className={cn(
          "hover:bg-foreground/10 grid size-5 shrink-0 place-items-center rounded transition-opacity active:scale-90",
          active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover/tab:opacity-70 focus-visible:opacity-100",
        )}
      >
        <X className="size-3" />
      </button>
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
        <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(tab.url)}>Copy link</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
