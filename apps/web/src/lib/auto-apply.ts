import { request, requestBlob } from "@/lib/api";

export type ApplyStatus = "queued" | "running" | "waiting" | "applied" | "skipped" | "failed";

export interface ApplyQuestion {
  label: string;
  type: string;
  options: string[];
}

export interface ApplyJob {
  id: string;
  title: string;
  company_name: string;
  location: string;
  url: string;
  published_at: string;
  status: ApplyStatus;
  step: string;
  problem: string;
  questions: ApplyQuestion[];
  submitted_at: string | null;
  chosen_base_resume_id: string | null;
  tailored_resume_id: string | null;
  application_id: string | null;
  cost_usd_micros: number;
  live: boolean;
  has_pending_code: boolean;
  /** The page its browser was left on when its run ended; its picture is the job's screenshot. */
  last_page: { url: string; at: string } | null;
  description_text: string;
}

export interface ApplyCompany {
  id: string;
  name: string;
  link: string;
  ats: string;
  problem: string;
}

export type SiteId = "greenhouse" | "lever" | "ashby";

export interface JobSite {
  id: SiteId;
  companies: number;
  /** Companies read so far: fewer than all for the first hours after a site is switched on. */
  read: number;
  jobs: number;
}

export interface AutoApply {
  is_on: boolean;
  auto_resume: boolean;
  base_resume_id: string | null;
  proxy_url: string | null;
  sites: SiteId[];
  titles: string[];
  places: string[];
  daily_limit: number;
  sent_today: number;
  counts: Partial<Record<ApplyStatus, number>>;
  resumes: { id: string; display_name: string }[];
  job_sites: JobSite[];
  companies: ApplyCompany[];
  jobs: ApplyJob[];
}

export const AUTO_APPLY_KEY = ["auto-apply"];
const BASE = "/api/v1/remote/auto-apply";

const send = <T = void>(path: string, method: string, body?: unknown) =>
  request<T>(`${BASE}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export const autoApply = {
  get: () => request<AutoApply>(BASE),
  change: (
    body: Partial<Pick<AutoApply, "is_on" | "auto_resume" | "base_resume_id" | "proxy_url" | "sites" | "titles" | "places" | "daily_limit">>,
  ) => send<AutoApply>("", "PATCH", body),
  addCompanies: (links: string[]) =>
    send<{ added: number; problems: { link: string; problem: string }[] }>("/companies", "POST", { links }),
  removeCompany: (id: string) => send(`/companies/${id}`, "DELETE"),
  answer: (id: string, answers: Record<string, string>) => send(`/jobs/${id}/answers`, "POST", { answers }),
  pickResume: (id: string, baseResumeId: string) =>
    send(`/jobs/${id}/resume`, "POST", { base_resume_id: baseResumeId }),
  getHints: (id: string) => request<{ hints: Record<string, string> }>(`${BASE}/jobs/${id}/hints`),
  /** The posting as its site shows it, photographed by the server. */
  picture: (id: string) => requestBlob(`${BASE}/jobs/${id}/screenshot`),
  act: (id: string, what: "retry" | "skip" | "sent") => send(`/jobs/${id}/${what}`, "POST"),
  retryAllFailed: () => send("/jobs/retry-failed", "POST"),
  submitCode: (id: string, code: string) => send(`/jobs/${id}/code`, "POST", { code }),
};
