/**
 * Upwork capture in the app: the postings a tab lists or shows go to the shared
 * job list as they appear or change, as the extension sends them from Chrome.
 * The page says what it shows (`agent.ts`); this keeps what each tab has sent,
 * so an unchanged posting is not sent again, and what the tab brought in.
 */
import { fingerprint, type CapturedJob } from "@phoenix/upwork-page";

import { request } from "@/lib/api";

/** What a refresh of a list brought in. */
export interface CaptureCheck {
  at: number;
  found: number;
  /** New to the shared list; null when they could not be saved. */
  added: number | null;
}

export interface CaptureView {
  /** Postings on the page now. */
  onPage: number;
  /** Postings this tab put in the shared list for the first time. */
  added: number;
  check: CaptureCheck | null;
  error: string | null;
}

interface CaptureOut {
  jobs: { upwork_id: string; id: string; created: boolean }[];
}

export const NO_CAPTURE: CaptureView = { onPage: 0, added: 0, check: null, error: null };

// "Posted 3 minutes ago" ticks on its own; that is not a change worth sending.
const TICKING = /\b(\d+|an?)\s+(second|minute|hour)s?\s+ago\b/gi;
const BATCH = 50;

export class TabCapture {
  private sent = new Map<string, string>();
  view: CaptureView = NO_CAPTURE;

  /** Send what is new or changed; gives back the tab's tally after it. */
  async take(jobs: CapturedJob[], refreshed: boolean): Promise<CaptureView> {
    const onPage = new Set(jobs.map((job) => job.upwork_id)).size;
    const changed = jobs.filter((job) => {
      const id = `${job.upwork_id}|${job.view}`;
      const print = fingerprint({ ...job, text: job.text.replace(TICKING, "") });
      if (this.sent.get(id) === print) return false;
      this.sent.set(id, print);
      return true;
    });

    let added: number | null = 0;
    let error: string | null = null;
    try {
      for (let i = 0; i < changed.length; i += BATCH) {
        const out = await request<CaptureOut>("/api/v1/freelancing/jobs/capture", {
          method: "POST",
          body: JSON.stringify({ jobs: changed.slice(i, i + BATCH) }),
        });
        added += out.jobs.filter((job) => job.created).length;
      }
    } catch (e) {
      // Not saved: these go again with the page's next change.
      changed.forEach((job) => this.sent.delete(`${job.upwork_id}|${job.view}`));
      added = null;
      error = e instanceof Error ? e.message : "Could not reach PhoeniX.";
    }

    this.view = {
      onPage,
      added: this.view.added + (added ?? 0),
      check: refreshed ? { at: Date.now(), found: onPage, added } : this.view.check,
      error: changed.length ? error : this.view.error,
    };
    return this.view;
  }
}
