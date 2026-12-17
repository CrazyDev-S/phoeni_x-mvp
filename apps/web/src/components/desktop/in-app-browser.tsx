"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { WebPage } from "@/components/desktop/web-page";
import { Button } from "@/components/ui/button";
import { useDesktop } from "@/lib/desktop";
import { closeInApp, onOpenInApp, openInApp } from "@/lib/in-app";
import { upworkBrowser } from "@/lib/upwork-browser/browser";
import { isUpwork } from "@/lib/upwork-browser/tabs";

/**
 * Sends on every link the desktop app is asked to open in a new window: the
 * portal's own pages to their route, Upwork's to the Upwork browser, and any
 * other site to `InAppBrowser`. Nothing leaves the app.
 */
export function InAppLinks() {
  const desktop = useDesktop();
  const router = useRouter();
  useEffect(() => {
    if (!desktop) return;
    return onOpenInApp((url) => {
      const to = new URL(url);
      if (to.origin === window.location.origin) router.push(`${to.pathname}${to.search}${to.hash}`);
      else if (isUpwork(url)) upworkBrowser.visit(url);
      else openInApp(url);
    });
  }, [desktop, router]);
  return null;
}

/**
 * A site's page, live, in place of the portal's page: the portal's page is kept
 * as it was, out of sight, until this closes. It has the bar of a browser,
 * goes through the proxy chosen on Auto apply, and closes back to the portal.
 */
export function InAppBrowser({ url }: { url: string }) {
  return (
    <section aria-label="Web page" className="flex h-[calc(100svh_-_2.75rem)] min-w-0 flex-col p-3 pb-16 md:p-4">
      <div className="bg-card animate-in fade-in-0 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border duration-150">
        <WebPage
          url={url}
          end={
            <Button size="icon-xs" variant="ghost" aria-label="Close page" title="Close" onClick={closeInApp}>
              <X />
            </Button>
          }
        />
      </div>
    </section>
  );
}
