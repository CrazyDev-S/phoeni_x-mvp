/**
 * The client watch in the app: what the extension's card does on a posting's
 * page in Chrome (`apps/extension/src/entrypoints/upwork-watch.content`), for a
 * posting open in a tab of the Upwork browser.
 *
 * The loop is the whole job: read the open page once, then every ~2 minutes
 * either a hidden reload of the posting (alerts on, so a client visit or a new
 * interview is seen as it happens) or a bare "still here" (alerts off: a
 * teammate relays it, so this app asks Upwork for nothing). The server records
 * it all on the shared posting (`POST /freelancing/watches`) and says what this
 * user's own watch just saw. The watch ends when no tab shows the posting.
 */
import { ApiError } from "@phoenix/api-types";

import { request } from "@/lib/api";
import type { JobActivity, JobWatcher } from "@/lib/freelancing";

import type { Question } from "./agent";

export interface WatchEvent {
  kind: "client_viewed" | "interview_started";
  client_activity_at: string | null;
  interviewing: number | null;
  previous_interviewing: number | null;
}

/** The server's answer to a watch (`WatchOut`). */
export interface WatchState {
  job_id: string;
  upwork_id: string;
  title: string;
  url: string | null;
  notify: boolean;
  /** This user's watch is the one whose findings go to the whole team. */
  relay: boolean;
  watchers: JobWatcher[];
  total_applicants: number | null;
  activity: Partial<JobActivity>;
  events: WatchEvent[];
}

export type WatchView =
  | { kind: "loading" }
  | { kind: "watching"; state: WatchState; refreshing?: boolean; problem?: string }
  | { kind: "error"; error: string }
  /** Not an IT role: kept out of the shared list, so there is no client to watch. */
  | { kind: "not_it"; category: string | null };

/** The server turned the posting away as not an IT role (`NOT_IT_ROLE`); null for any other error. */
export function notItRole(error: unknown): { category: string | null } | null {
  if (!(error instanceof ApiError) || error.code !== "NOT_IT_ROLE") return null;
  const category = (error.detail as { category?: unknown } | undefined)?.category;
  return { category: typeof category === "string" ? category : null };
}

type Read = "page" | "fresh" | "none";

const REFRESH_MS = 110_000;
// Jitter, so a watch is never a perfectly regular beat.
const REFRESH_JITTER_MS = 20_000;
const HEARTBEAT_MS = 120_000;
const RETRY_MS = 15_000;

export class Watch {
  view: WatchView = { kind: "loading" };
  private state: WatchState | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ended = false;

  constructor(
    readonly key: string,
    /** Ask a tab showing this posting; null when none could answer. */
    private ask: (question: Question) => Promise<unknown>,
    /** The address it is open at now. */
    private where: () => string,
    private changed: () => void,
    /** What this user's own watch saw, to announce. */
    private alert: (state: WatchState, event: WatchEvent) => void,
  ) {}

  start(): void {
    void this.look("page");
  }

  /** No tab shows the posting any more. */
  end(): void {
    this.ended = true;
    clearTimeout(this.timer);
    const jobId = this.state?.job_id;
    if (jobId) void request(`/api/v1/freelancing/watches/${jobId}`, { method: "DELETE" }).catch(() => undefined);
  }

  /** Read the page now: it just loaded again. */
  again(): void {
    if (!this.ended) void this.look("page");
  }

  async setNotify(notify: boolean): Promise<void> {
    if (!this.state) return;
    try {
      const state = await request<WatchState>(`/api/v1/freelancing/watches/${this.state.job_id}`, {
        method: "PATCH",
        body: JSON.stringify({ notify }),
      });
      if (this.ended) return;
      this.show(state);
      // Turned on: see the client now rather than in two minutes.
      if (notify) void this.look("fresh");
      else this.plan();
    } catch (e) {
      this.fail(e);
    }
  }

  private async look(read: Read): Promise<void> {
    clearTimeout(this.timer);
    if (read === "fresh" && this.view.kind === "watching") this.set({ ...this.view, refreshing: true, problem: undefined });
    try {
      // A refresh Upwork refused becomes a heartbeat. Never the open page instead:
      // it may be older than what a teammate just reported, and would undo it.
      const reading =
        read === "none" ? null : ((await this.ask({ what: "store", key: this.key, fresh: read === "fresh" })) ?? null);
      if (this.ended) return;
      if (!reading && read === "page") throw new Error("This job has not finished loading yet.");
      const state = await request<WatchState>("/api/v1/freelancing/watches", {
        method: "POST",
        body: JSON.stringify({ upwork_id: this.key, url: this.where(), state: reading }),
      });
      if (this.ended) return;
      this.show(state);
      state.events.forEach((event) => this.alert(state, event));
    } catch (e) {
      if (this.ended) return;
      const notIt = notItRole(e);
      // The verdict stands: no more reading, nothing to watch.
      if (notIt) return this.set({ kind: "not_it", category: notIt.category });
      this.fail(e);
    }
    this.plan();
  }

  private plan(): void {
    clearTimeout(this.timer);
    if (this.ended) return;
    const [read, wait]: [Read, number] = !this.state
      ? ["page", RETRY_MS]
      : this.state.notify
        ? ["fresh", REFRESH_MS + Math.random() * REFRESH_JITTER_MS]
        : ["none", HEARTBEAT_MS];
    this.timer = setTimeout(() => void this.look(read), wait);
  }

  private show(state: WatchState): void {
    this.state = state;
    this.set({ kind: "watching", state });
  }

  private fail(e: unknown): void {
    const error =
      e instanceof ApiError && e.status === 404
        ? "Upwork has not shown this job's details yet."
        : e instanceof Error
          ? e.message
          : "Could not reach PhoeniX.";
    this.set(this.state ? { kind: "watching", state: this.state, problem: error } : { kind: "error", error });
  }

  private set(view: WatchView): void {
    this.view = view;
    this.changed();
  }
}
