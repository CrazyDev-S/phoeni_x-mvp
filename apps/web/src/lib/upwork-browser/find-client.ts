/**
 * Finding a posting's client in the desktop app, from its page in a tab. The
 * job list's panel and the tab's side bar both start it here, so each shows it
 * starting, wherever it was asked.
 *
 * A tab's page loads only once shown, so this brings the posting's tab forward
 * (opening one if none has it), waits until its page holds the posting (the
 * client watch has read it), then hands the server everything the page holds,
 * hidden parts and Upwork's own store included, as the extension's card does.
 * The search itself runs on the server's worker; the posting shows it from then
 * on (`client_search`), for the whole team.
 */
import { jobUrl } from "@phoenix/upwork-page";
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import { request } from "@/lib/api";
import type { JobDetail } from "@/lib/freelancing";

import { upworkBrowser } from "./browser";

// A page that has not shown its posting by now is signed out, stuck on a check, or gone.
const READ_WAIT_MS = 60_000;

export interface ClientFind {
  /** Opening the page, reading it, or handing it to the server. */
  starting: boolean;
  /** When it started, for its clock. */
  since: number;
  error: string | null;
}

const IDLE: ClientFind = { starting: false, since: 0, error: null };
const finds = new Map<string, ClientFind>();
const listeners = new Set<() => void>();

function set(posting: string, find: ClientFind): void {
  if (find === IDLE) finds.delete(posting);
  else finds.set(posting, find);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Where this app's lookup of a posting's client stands, before the server has it. */
export function clientFindOf(posting: string): ClientFind {
  return finds.get(posting) ?? IDLE;
}

export function useClientFind(posting: string): ClientFind {
  return useSyncExternalStore(subscribe, () => clientFindOf(posting), () => IDLE);
}

/** Bring the posting's page forward and start finding its client from it. */
export async function findClient(
  job: Pick<JobDetail, "id" | "upwork_id">,
  queryClient: QueryClient,
): Promise<void> {
  const posting = job.upwork_id;
  if (clientFindOf(posting).starting) return;
  set(posting, { starting: true, since: Date.now(), error: null });
  try {
    // Its own page: a search's slide-over holds less of it.
    upworkBrowser.visit(jobUrl(posting));
    if (!(await pageRead(posting))) {
      throw new Error("Upwork did not show this job in its tab. Check you are signed in there, then find again.");
    }
    const [page, state] = await Promise.all([
      upworkBrowser.ask(posting, { what: "page", key: posting }),
      upworkBrowser.ask(posting, { what: "store", key: posting, fresh: false, everything: true }),
    ]);
    if (!page) throw new Error("Could not read this job's page. Reload its tab, then find again.");
    const next = await request<JobDetail>(`/api/v1/freelancing/jobs/${job.id}/client`, {
      method: "POST",
      body: JSON.stringify({ page, state }),
    });
    queryClient.setQueryData(["freelancing", "job", next.id], next);
    set(posting, IDLE);
  } catch (e) {
    set(posting, { ...IDLE, error: e instanceof Error ? e.message : "Could not start the search." });
  }
}

/** Once a tab's page has shown the posting: its watch read it. False when it never did. */
function pageRead(posting: string): Promise<boolean> {
  return new Promise((resolve) => {
    let stop: () => void = () => {};
    const done = (read: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(read);
    };
    const timer = setTimeout(() => done(false), READ_WAIT_MS);
    const check = () => {
      if (upworkBrowser.watchView(posting)?.kind === "watching") done(true);
    };
    stop = upworkBrowser.subscribeWatches(check);
    check();
  });
}
