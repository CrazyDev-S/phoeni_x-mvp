"use client";

import { useEffect } from "react";

import { InAppBrowser, InAppLinks } from "@/components/desktop/in-app-browser";
import { Sidebar } from "@/components/shell/sidebar";
import { TopBar } from "@/components/shell/top-bar";
import { UpworkBrowserHost } from "@/components/upwork-browser/upwork-browser-host";
import { closeInApp, useInAppPage } from "@/lib/in-app";
import type { PortalId } from "@/lib/portals";

/**
 * The frame around every signed-in page: the sidebar, the top bar, and the page
 * itself running the full width of what is left. `portal` is null on the portal
 * picker and in Settings, where the sidebar offers only the way home and the
 * account. In the desktop app a site's page opened from anywhere takes the
 * page's place, which waits out of sight as it was, until it closes or the
 * person goes elsewhere.
 */
export function Chrome({
  portal,
  pathname,
  children,
}: {
  portal: PortalId | null;
  pathname: string;
  children: React.ReactNode;
}) {
  const site = useInAppPage();
  useEffect(() => closeInApp(), [pathname]);
  return (
    <div className="flex min-h-svh w-full">
      <Sidebar portal={portal} pathname={pathname} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar portal={portal} />
        {site && <InAppBrowser url={site} />}
        <main
          hidden={site !== null}
          // Keyed on the route so each navigation replays the short fade.
          key={pathname}
          className="page-enter min-w-0 flex-1 space-y-3 p-3 pb-16 md:p-4"
        >
          {children}
        </main>
      </div>
      <UpworkBrowserHost />
      <InAppLinks />
    </div>
  );
}
