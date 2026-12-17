"use client";

import { ArrowLeft, ArrowRight, RotateCw, Shield } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { AddressBar } from "@/components/address-bar";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { activeProxy, routeOf, useProxySettings } from "@/lib/proxy";
import {
  boxOf,
  closePage,
  onPageLoad,
  openPage,
  pageBack,
  pageForward,
  placeIn,
  placePage,
  reloadPage,
} from "@/lib/web-page";

/**
 * A site's own page, live, in the desktop app. The browser showing it is not
 * part of this page: this draws its bar and keeps it over the room below.
 * `children` go between the two; `end` closes the bar, in place of the way to
 * show the page full size. It goes through the proxy chosen in `lib/proxy.ts`,
 * and takes a new one at once.
 */
export function WebPage({ url, children, end }: { url: string; children?: ReactNode; end?: ReactNode }) {
  const room = useRef<HTMLDivElement>(null);
  const opened = useRef<string | null>(null);
  const proxy = activeProxy(useProxySettings());
  const proxied = proxy !== null;
  const route = routeOf(proxy);
  const routed = useRef(route);
  const [page, setPage] = useState<string | null>(null);
  const [address, setAddress] = useState(url);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const el = room.current;
    if (!el) return;
    let name: string | null = null;
    let gone = false;
    let frame = 0;
    let moving = false;
    let placed = "";
    setPage(null);
    setAddress(url);
    setLoading(true);
    setProblem("");

    // Scrolling, resizing, a sidebar folding, a dialog opening: looking once a
    // frame covers them all, and nothing is sent unless the place has changed.
    const follow = () => {
      frame = requestAnimationFrame(follow);
      if (!name || moving) return;
      const place = placeIn(el);
      const now = JSON.stringify(place);
      if (now === placed) return;
      placed = now;
      moving = true;
      void placePage(name, place).finally(() => (moving = false));
    };

    const stop = onPageLoad((load) => {
      if (gone || load.page !== name) return;
      setAddress(load.url);
      setLoading(load.loading);
    });
    // A webview's proxy is fixed when it opens, so going through one, or no
    // longer, opens the page again; from one proxy to another does not.
    const opening = openPage(url, boxOf(el), { proxy: proxied ? activeProxy() : null });
    opening.then(
      (label) => {
        if (gone) return;
        name = label;
        opened.current = label;
        setPage(label);
        follow();
      },
      (error) => !gone && setProblem(String(error)),
    );

    return () => {
      gone = true;
      opened.current = null;
      cancelAnimationFrame(frame);
      stop();
      // It may still be opening; it is closed either way.
      opening.then(closePage).catch(() => undefined);
    };
  }, [url, proxied, attempt]);

  // Another proxy: the relay has taken it already, so the page is loaded again
  // through it, for the user to see the new route at work.
  useEffect(() => {
    if (routed.current === route) return;
    routed.current = route;
    if (opened.current && proxied) void reloadPage(opened.current);
  }, [route, proxied]);

  return (
    <>
      <AddressBar url={address} end={end}>
        <Button size="icon-xs" variant="ghost" aria-label="Back" disabled={!page} onClick={() => page && pageBack(page)}>
          <ArrowLeft />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Forward"
          disabled={!page}
          onClick={() => page && pageForward(page)}
        >
          <ArrowRight />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Reload"
          disabled={!page}
          onClick={() => page && reloadPage(page)}
        >
          {loading && !problem ? <Spinner /> : <RotateCw />}
        </Button>
        {proxy && (
          <span
            title={`Through ${proxy.protocol} ${proxy.host}:${proxy.port}`}
            className="text-muted-foreground flex max-w-32 shrink-0 items-center gap-1 px-1 text-[11px] font-medium"
          >
            <Shield className="text-primary size-3 shrink-0" />
            <span className="truncate">{proxy.name}</span>
          </span>
        )}
      </AddressBar>
      {children}
      <div ref={room} className="bg-muted/40 text-muted-foreground grid min-h-0 flex-1 place-items-center text-[13px]">
        {problem && (
          <div className="space-y-3 p-4 text-center">
            <p>This page did not open: {problem}</p>
            <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              <RotateCw />
              Try again
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
