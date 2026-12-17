"use client";

import type { ComponentProps } from "react";

import { isDesktop } from "@/lib/desktop";
import { upworkBrowser } from "@/lib/upwork-browser/browser";
import { isUpwork } from "@/lib/upwork-browser/tabs";

/**
 * Open an Upwork page: in the desktop app, in a tab of its own Upwork browser,
 * with the Upwork page of the portal brought forward; on the website, in a new
 * browser tab as before (where the extension takes over).
 */
export function openUpwork(url: string): void {
  if (isDesktop() && isUpwork(url)) upworkBrowser.visit(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

/** A link to an Upwork page that opens as `openUpwork` does; a plain link anywhere else. */
export function UpworkLink({ href, onClick, ...props }: ComponentProps<"a">) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !href || !isDesktop() || !isUpwork(href)) return;
        event.preventDefault();
        upworkBrowser.visit(href);
      }}
    />
  );
}
