"use client";

import { Eye, UsersRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { toast } from "sonner";

import { useDesktop } from "@/lib/desktop";
import { JOBS_ROUTE, upworkBrowser } from "@/lib/upwork-browser/browser";
import type { WatchEvent, WatchState } from "@/lib/upwork-browser/watch";

/**
 * Starts the Upwork browser for the whole visit in the desktop app, so its tabs
 * keep their pages and watches while the person is elsewhere in the portal.
 * What this user's own watch sees about a client pops up here, as the
 * extension's notification does in Chrome.
 */
export function UpworkBrowserHost() {
  const desktop = useDesktop();
  const router = useRouter();
  useEffect(() => {
    if (!desktop) return;
    upworkBrowser.start({
      // Already on the Jobs page: stay, with the job open in its panel there.
      navigate: () => !location.pathname.startsWith(JOBS_ROUTE) && router.push(JOBS_ROUTE),
      alert: announce,
    });
  }, [desktop, router]);
  return null;
}

function announce(state: WatchState, event: WatchEvent) {
  const viewed = event.kind === "client_viewed";
  toast(viewed ? "Client is viewing this job" : "Client started interviewing", {
    description: viewed
      ? state.title
      : `${state.title} · ${event.previous_interviewing ?? "?"} → ${event.interviewing ?? "?"}`,
    icon: viewed ? <Eye className="text-brand size-4" /> : <UsersRound className="text-brand size-4" />,
    duration: 12_000,
    action: { label: "Show", onClick: () => upworkBrowser.show(state.upwork_id) },
  });
}
