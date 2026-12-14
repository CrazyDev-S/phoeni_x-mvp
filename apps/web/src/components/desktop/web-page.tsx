"use client";

import { ArrowLeft, ExternalLink, RotateCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { AddressBar } from "@/components/address-bar";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { boxOf, closePage, onPageLoad, openPage, pageBack, placeIn, placePage, reloadPage } from "@/lib/web-page";

/**
 * A site's own page, live, in the desktop app. The browser showing it is not
 * part of this page: this draws its bar and keeps it over the room below.
 * `children` go between the two.
 */
export function WebPage({ url, children }: { url: string; children?: ReactNode }) {
  const room = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<string | null>(null);
  const [address, setAddress] = useState(url);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState("");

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
    const opening = openPage(url, boxOf(el));
    opening.then(
      (opened) => {
        if (gone) return;
        name = opened;
        setPage(opened);
        follow();
      },
      (error) => !gone && setProblem(String(error)),
    );

    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      stop();
      // It may still be opening; it is closed either way.
      opening.then(closePage).catch(() => undefined);
    };
  }, [url]);

  return (
    <>
      <AddressBar url={address}>
        <Button size="icon-xs" variant="ghost" aria-label="Back" disabled={!page} onClick={() => page && pageBack(page)}>
          <ArrowLeft />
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
      </AddressBar>
      {children}
      <div ref={room} className="bg-muted/40 text-muted-foreground grid min-h-0 flex-1 place-items-center text-[13px]">
        {problem && (
          <div className="space-y-3 p-4 text-center">
            <p>This page did not open here: {problem}</p>
            <Button asChild size="sm" variant="outline">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink />
                Open in your browser
              </a>
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
