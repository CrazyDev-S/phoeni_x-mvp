"use client";

import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { API_URL } from "@/lib/api";
import { appVersion, fetchUpdate, installUpdate, useDesktop } from "@/lib/desktop";

const HOUR = 60 * 60_000;
// One toast for the whole story: ready, installing, failed.
const TOAST = "app-update";

/**
 * The newer version that is downloaded and waiting, if any. Asked when the app
 * opens and every hour after, as it may stay open for days.
 */
function useUpdate() {
  return useQuery({
    queryKey: ["app-update"],
    queryFn: () => fetchUpdate(API_URL),
    enabled: useDesktop(),
    staleTime: HOUR,
    refetchInterval: HOUR,
    refetchIntervalInBackground: true,
    retry: false,
  });
}

/** Only ever on a click: a restart takes unsaved work with it. */
async function restartToUpdate() {
  toast.loading("Updating PhoeniX…", {
    id: TOAST,
    description: "It opens again by itself.",
    duration: Infinity,
    action: undefined,
  });
  try {
    await installUpdate();
  } catch (error) {
    toast.error("The update didn’t install", {
      id: TOAST,
      description: String(error),
      duration: Infinity,
      action: { label: "Try again", onClick: onRestart },
    });
  }
}

/** Sonner closes a toast once its button is used; this one carries on. */
function onRestart(event: React.MouseEvent) {
  event.preventDefault();
  void restartToUpdate();
}

/** Says so, on whichever page is open, once a new version is ready. */
export function UpdateNotice() {
  const { data: version } = useUpdate();

  useEffect(() => {
    if (!version) return;
    toast(`PhoeniX ${version} is ready`, {
      id: TOAST,
      duration: Infinity,
      action: { label: "Restart to update", onClick: onRestart },
    });
  }, [version]);

  return null;
}

/** The installed version, and the way to a newer one for whoever closed the notice. */
export function AppVersion() {
  const { data: installed } = useQuery({
    queryKey: ["app-version"],
    queryFn: appVersion,
    staleTime: Infinity,
  });
  const { data: ready, isFetching, isError, refetch } = useUpdate();

  const state = isFetching
    ? "Checking for updates…"
    : isError
      ? "Couldn’t check for updates"
      : ready
        ? `Version ${ready} is ready`
        : "Up to date";

  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">PhoeniX {installed}</div>
        <div className="text-muted-foreground text-xs">{state}</div>
      </div>
      {ready ? (
        <Button onClick={restartToUpdate}>Restart to update</Button>
      ) : (
        <Button variant="outline" disabled={isFetching} onClick={() => refetch()}>
          {isFetching ? <Spinner /> : <RefreshCw />}
          Check for updates
        </Button>
      )}
    </div>
  );
}
