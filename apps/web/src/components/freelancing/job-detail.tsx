"use client";

import { BadgeCheck } from "lucide-react";
import type { ReactNode } from "react";

import { ClientActive, watcherNames } from "@/components/freelancing/client-watch";
import { JobMetaChips } from "@/components/freelancing/job-list";
import { Panel, PanelHead } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { timeAgo, type JobDetail } from "@/lib/freelancing";
import { cn } from "@/lib/utils";

function money(value: number | null | undefined): string {
  return value == null ? "—" : `$${value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

/**
 * Everything about one posting below its title: the brief, the questions, the
 * `writer` for this user's proposal and email, and the client and activity
 * facts. Two columns once the container is wide enough, one before. `send`
 * (an email's From, To and Send) rides the side column below the facts and
 * stays in view while the writing scrolls; in one column it follows the writer.
 */
export function JobDetailBody({ job, writer, send }: { job: JobDetail; writer: ReactNode; send?: ReactNode }) {
  const preferred = job.preferred_freelancer_location ?? [];
  const questions = job.screening_questions ?? [];
  return (
    <div className="@container">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 @2xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 space-y-3 @2xl:self-start">
          <Panel className="space-y-3 p-4">
            <JobMetaChips job={job} />
            {preferred.length > 0 && (
              <p className="text-muted-foreground text-xs">Preferred freelancer location: {preferred.join(", ")}</p>
            )}
            <Description text={job.description} />
            {job.skills.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {job.skills.map((skill) => (
                  <li key={skill}>
                    <Badge variant="outline">{skill}</Badge>
                  </li>
                ))}
              </ul>
            )}
            {/* Strictly null: the row the panel paints first has no such field yet. */}
            {job.detail_captured_at === null && (
              <p className="text-muted-foreground border-t pt-2 text-xs">
                Seen in a search list so far. Open the posting on Upwork with the extension on to bring in its full
                description, client history and activity.
              </p>
            )}
          </Panel>

          {questions.length > 0 && (
            <Panel>
              <PanelHead title="Screening questions" count={questions.length} />
              <ol className="divide-y">
                {questions.map((q, index) => (
                  <li key={q} className="flex items-start gap-2.5 px-3 py-2">
                    <span className="text-muted-foreground w-4 shrink-0 text-xs font-semibold tabular-nums">{index + 1}</span>
                    <p className="text-[13px]">{q}</p>
                  </li>
                ))}
              </ol>
            </Panel>
          )}

          {writer}
        </div>

        {/* As tall as the writing beside it, so Send has the length to stick along. */}
        <aside className="flex min-w-0 flex-col gap-3">
          {send && (
            <div className="animate-in fade-in-0 slide-in-from-right-2 duration-200 @2xl:sticky @2xl:top-3 @2xl:order-last">
              {send}
            </div>
          )}
          <JobFacts job={job} />
        </aside>
      </div>
    </div>
  );
}

function JobFacts({ job }: { job: JobDetail }) {
  const client = job.client;
  const activity = job.activity ?? {};
  const watchers = job.watchers ?? [];
  return (
    <Panel>
      <FactGroup title="Client">
        <Facts
          items={[
            { label: "Location", value: [client.city, client.country].filter(Boolean).join(", ") || "-" },
            {
              label: "Payment",
              value: client.payment_verified ? (
                <span className="text-success inline-flex items-center gap-1">
                  <BadgeCheck className="size-3.5" />
                  Verified
                </span>
              ) : client.payment_verified === false ? (
                "Unverified"
              ) : (
                "-"
              ),
            },
            { label: "Total spent", value: client.total_spent_display ?? money(client.total_spent) },
            { label: "Hires", value: client.total_hires ?? "-" },
            ...(client.hire_rate_percent != null
              ? [{ label: "Hire rate", value: `${Math.round(client.hire_rate_percent)}%` }]
              : []),
            ...(client.avg_hourly_rate != null
              ? [{ label: "Avg hourly paid", value: `$${client.avg_hourly_rate.toFixed(2)}` }]
              : []),
            { label: "Jobs posted", value: client.total_posted_jobs ?? "-" },
            {
              label: "Rating",
              value:
                client.feedback != null
                  ? `${client.feedback.toFixed(2)}★${client.total_reviews ? ` · ${client.total_reviews} reviews` : ""}`
                  : "-",
            },
            ...(client.industry ? [{ label: "Industry", value: client.industry, muted: true }] : []),
            { label: "Member since", value: client.member_since ?? "-", muted: true },
          ]}
        />
      </FactGroup>

      <FactGroup title="Activity on this posting">
        <Facts
          items={[
            { label: "Proposals", value: job.proposals_label ?? job.total_applicants ?? "-" },
            { label: "Interviewing", value: activity.total_invited_to_interview ?? "-" },
            { label: "Invites sent", value: activity.invites_sent ?? "-" },
            { label: "Unanswered invites", value: activity.total_unanswered_invites ?? "-" },
            { label: "Hired", value: activity.total_hired ?? "-" },
            { label: "Last client activity", value: <ClientActive job={job} /> },
            ...(watchers.length ? [{ label: "Watching", value: watcherNames(watchers) }] : []),
            ...(job.posted_by
              ? [{ label: "Posted by", value: job.posted_by.you ? "You" : job.posted_by.name, muted: true }]
              : []),
            { label: "Seen on Upwork", value: timeAgo(job.last_seen_at), muted: true },
          ]}
        />
      </FactGroup>
    </Panel>
  );
}

/**
 * The posting's text. Upwork shows plain text, so structure is read from its
 * shape: a run of "-" or "•" lines is a list, and a short line with no full
 * stop between paragraphs is a heading.
 */
function Description({ text }: { text: string | null }) {
  if (!text?.trim()) return <p className="text-muted-foreground text-[13px]">No description.</p>;
  const blocks = text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.split("\n").filter((line) => line.trim()))
    .filter((lines) => lines.length);
  const bullet = /^\s*[-•*]\s+/;
  return (
    <div className="text-foreground/85 space-y-2 text-[13px] leading-relaxed">
      {blocks.map((lines, index) => {
        if (lines.every((line) => bullet.test(line))) {
          return (
            <ul key={index} className="list-disc space-y-0.5 pl-5">
              {lines.map((line) => (
                <li key={line}>{line.replace(bullet, "")}</li>
              ))}
            </ul>
          );
        }
        if (lines.length === 1 && lines[0].length <= 60 && !/[.!?,;]$/.test(lines[0].trim()) && index > 0) {
          return (
            <h4 key={index} className="text-foreground !mt-3 text-[13px] font-semibold">
              {lines[0].trim()}
            </h4>
          );
        }
        return (
          <p key={index} className="whitespace-pre-line">
            {lines.join("\n")}
          </p>
        );
      })}
    </div>
  );
}

/** A titled block of facts in the fact column; blocks are ruled apart. */
function FactGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t px-3 py-2 first:border-t-0">
      <h2 className="mb-1 text-[13px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** Label/value rows. */
function Facts({ items }: { items: { label: string; value: ReactNode; muted?: boolean }[] }) {
  return (
    <dl>
      {items.map(({ label, value, muted }) => (
        <div key={label} className="flex items-baseline justify-between gap-3 py-0.5 text-xs">
          <dt className="text-muted-foreground shrink-0">{label}</dt>
          <dd className={cn("text-right font-medium", muted && "text-muted-foreground font-normal")}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
