import { ExternalLink, Lock } from "lucide-react";
import type { ReactNode } from "react";

/** The top of a page shown inside the portal: its buttons, its address, and the way to open it outside. */
export function AddressBar({ url, children }: { url: string; children?: ReactNode }) {
  return (
    <div className="bg-muted/60 flex h-9 shrink-0 items-center gap-1 border-b px-2">
      {children}
      <span className="bg-card text-muted-foreground mx-1 flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2 text-xs">
        {url.startsWith("https:") && <Lock className="size-3 shrink-0" />}
        <span className="truncate" title={url}>
          {url.replace(/^https?:\/\//, "")}
        </span>
      </span>
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        aria-label="Open in your browser"
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 rounded-sm p-1 outline-none focus-visible:ring-2"
      >
        <ExternalLink className="size-3.5" />
      </a>
    </div>
  );
}
