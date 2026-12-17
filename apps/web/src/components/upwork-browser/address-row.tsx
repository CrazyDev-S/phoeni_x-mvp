"use client";

import { ArrowLeft, ArrowRight, Lock, RotateCw, Search } from "lucide-react";
import { forwardRef, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { upworkBrowser, type TabView } from "@/lib/upwork-browser/browser";

/**
 * Back, forward, reload, and the address: type a link to go there, or words to
 * search Upwork's jobs for them.
 */
export const AddressRow = forwardRef<HTMLInputElement, { tab: TabView }>(function AddressRow({ tab }, ref) {
  const [text, setText] = useState(tab.url);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(tab.url);
  }, [tab.url, editing]);

  const secure = tab.url.startsWith("https:");
  return (
    <div className="bg-card flex h-9 shrink-0 items-center gap-0.5 border-b px-1.5">
      <Button size="icon-xs" variant="ghost" title="Back" aria-label="Back" onClick={upworkBrowser.back}>
        <ArrowLeft />
      </Button>
      <Button size="icon-xs" variant="ghost" title="Forward" aria-label="Forward" onClick={upworkBrowser.forward}>
        <ArrowRight />
      </Button>
      <Button size="icon-xs" variant="ghost" title="Reload" aria-label="Reload" onClick={upworkBrowser.reload}>
        {tab.loading ? <Spinner /> : <RotateCw />}
      </Button>
      <form
        className="bg-muted/60 focus-within:bg-card focus-within:ring-ring/40 mx-1 flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2 transition-colors focus-within:ring-2"
        onSubmit={(event) => {
          event.preventDefault();
          upworkBrowser.go(text);
          setEditing(false);
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        {editing ? (
          <Search className="text-muted-foreground size-3 shrink-0" />
        ) : secure ? (
          <Lock className="text-muted-foreground size-3 shrink-0" />
        ) : null}
        <input
          ref={ref}
          value={editing ? text : tab.url.replace(/^https:\/\//, "")}
          onChange={(event) => setText(event.target.value)}
          onFocus={(event) => {
            setEditing(true);
            setText(tab.url);
            requestAnimationFrame(() => event.target.select());
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") (event.target as HTMLInputElement).blur();
          }}
          spellCheck={false}
          aria-label="Address, or words to search Upwork jobs"
          placeholder="Search Upwork jobs or paste a link"
          className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-xs outline-none"
        />
      </form>
    </div>
  );
});
