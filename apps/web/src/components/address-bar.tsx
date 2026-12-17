"use client";

import { ExternalLink, Lock, Maximize2 } from "lucide-react";
import type { ReactNode } from "react";

import { useDesktop } from "@/lib/desktop";
import { openInApp } from "@/lib/in-app";

const OUT_LINK =
  "text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 rounded-sm p-1 outline-none focus-visible:ring-2";

/**
 * The top of a page shown inside the portal: its buttons, its address, and,
 * unless `end` takes its place, the way to see it whole: in the desktop app a
 * page of its own, full size, as nothing leaves the app; on the website a tab.
 */
export function AddressBar({ url, children, end }: { url: string; children?: ReactNode; end?: ReactNode }) {
  const desktop = useDesktop();
  return (
    <div className="bg-muted/60 flex h-9 shrink-0 items-center gap-1 border-b px-2">
      {children}
      <span className="bg-card text-muted-foreground mx-1 flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2 text-xs">
        {url.startsWith("https:") && <Lock className="size-3 shrink-0" />}
        <span className="truncate" title={url}>
          {url.replace(/^https?:\/\//, "")}
        </span>
      </span>
      {end ??
        (desktop ? (
          <button type="button" aria-label="Open full size" title="Open full size" className={OUT_LINK} onClick={() => openInApp(url)}>
            <Maximize2 className="size-3.5" />
          </button>
        ) : (
          <a href={url} target="_blank" rel="noreferrer" aria-label="Open in your browser" className={OUT_LINK}>
            <ExternalLink className="size-3.5" />
          </a>
        ))}
    </div>
  );
}
