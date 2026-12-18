"use client";

import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { AddressBar } from "@/components/address-bar";
import { WebPage } from "@/components/desktop/web-page";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useDesktop } from "@/lib/desktop";
import { autoApply } from "@/lib/auto-apply";
import { cn } from "@/lib/utils";

/**
 * A job's page when its browser is not running. Before it has run, its posting
 * as the site shows it: the live page in the desktop app, where no site can
 * refuse it, and a picture of it on the website, where most do. Once it has run
 * (`last`), a picture of the whole page its browser was left on, in both.
 * `children` is what the job is doing or waiting for, on a line above the page.
 */
export function PostingView({
  jobId,
  url,
  last,
  children,
  className,
}: {
  jobId: string;
  url: string;
  last?: { url: string; at: string } | null;
  children?: ReactNode;
  className?: string;
}) {
  const desktop = useDesktop();
  const line = children != null && (
    <div className="bg-card flex min-h-9 shrink-0 items-center gap-2 border-b px-3 py-1 text-xs font-medium">
      {children}
    </div>
  );
  return (
    <div className={cn("bg-card flex flex-col overflow-hidden rounded-md border", className)}>
      {desktop && !last ? (
        <WebPage url={url}>{line}</WebPage>
      ) : (
        <>
          <AddressBar url={last?.url ?? url} />
          {line}
          <Picture key={jobId} jobId={jobId} url={url} taken={last?.at} />
        </>
      )}
    </div>
  );
}

/** `taken` is when the job's browser left its page; a new run takes a new picture. */
function Picture({ jobId, url, taken }: { jobId: string; url: string; taken?: string }) {
  const { data, error } = useQuery({
    queryKey: ["posting-picture", jobId, taken],
    queryFn: () => autoApply.picture(jobId),
    staleTime: Infinity,
    retry: false,
  });
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!data) return;
    const made = URL.createObjectURL(data);
    setSrc(made);
    return () => URL.revokeObjectURL(made);
  }, [data]);

  if (src) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto bg-white">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="The posting on its own site" className="w-full" />
      </div>
    );
  }
  return (
    <div className="text-muted-foreground flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-[13px]">
      {error ? (
        <>
          <p>{(error as Error).message}</p>
          <Button asChild size="sm" variant="outline">
            <a href={url} target="_blank" rel="noreferrer">
              <ExternalLink />
              Open posting
            </a>
          </Button>
        </>
      ) : (
        <>
          <Spinner className="size-5" />
          <p>{taken ? "Loading the page" : "Opening the posting"}</p>
        </>
      )}
    </div>
  );
}
