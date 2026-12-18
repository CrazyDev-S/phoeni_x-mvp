"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Check,
  ClipboardCopy,
  Copy,
  ExternalLink,
  FileSignature,
  FolderSearch,
  Mail,
  MessageCircleQuestion,
  RotateCcw,
  Sparkles,
  Square,
  WandSparkles,
} from "lucide-react";
import Link from "next/link";
import { useId, useRef, useState, type ReactNode, type Ref } from "react";
import { toast } from "sonner";

import { EmailSend } from "@/components/freelancing/email-send";
import { terms, useJobProposals, useJobWriter } from "@/components/freelancing/use-job-writer";
import { Panel } from "@/components/panel";
import { defaultSender } from "@/components/shared/email/sender-select";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { openUpwork } from "@/components/upwork-browser/open-upwork";
import {
  applyUrl,
  statusLabel,
  timeAgo,
  type JobDetail,
  type PortfolioLink,
  type Proposal,
  type ProposalKind,
} from "@/lib/freelancing";
import { copyText } from "@/lib/clipboard";
import { MAIL_KEY, NO_NAME, mail, resign } from "@/lib/mail";
import { isSaved, versionLabel } from "@/lib/proposal-writer";
import { proposalPath } from "@/lib/routes";
import { copyStyled } from "@/lib/text-styles";
import { cn } from "@/lib/utils";

const NO_PROFILE = "__none";

const PROMPT: Record<ProposalKind, { first: string; revise: string }> = {
  proposal: {
    first: "What to lead with, or a link to the project that fits best (optional)",
    revise: "What to change: shorter, warmer hook, lead with the HIPAA intake app…",
  },
  email: {
    first: "Who it's to and what to lead with, e.g. To Irene, irene@acme.com (optional)",
    revise: "What to change: punchier subject, warmer hook…",
  },
};

/** The writer's two places on the page: the writing, and where an email goes. */
export interface WriterParts {
  writer: ReactNode;
  /** An email's From, To and Send, kept in view beside the writing; nothing for a proposal. */
  send: ReactNode;
}

/**
 * The proposal and the email for one posting, from first draft to sent, in
 * the job panel: drafts and revisions by instruction, hand edits kept as the
 * next version. An email goes from the user's own webmail (Send); a cover
 * letter is copied into Upwork's form, opened beside the list, and marked
 * submitted. `children` lays the two parts out.
 */
export function JobWriter({
  job,
  kind,
  onKind,
  references,
  onClearReferences,
  ref,
  children,
}: {
  job: JobDetail;
  kind: ProposalKind;
  onKind: (kind: ProposalKind) => void;
  /** Portfolio links picked on the posting: the next draft cites them. */
  references: PortfolioLink[];
  onClearReferences: () => void;
  ref?: Ref<HTMLElement>;
  children: (parts: WriterParts) => ReactNode;
}) {
  const mine = useJobProposals(job.id).data ?? [];
  // One form at a time: a run is followed by the form it writes.
  return (
    <KindWriter
      key={kind}
      job={job}
      kind={kind}
      onKind={onKind}
      mine={mine}
      references={references}
      onClearReferences={onClearReferences}
      writerRef={ref}
      layout={children}
    />
  );
}

function KindWriter({
  job,
  kind,
  onKind,
  mine,
  references,
  onClearReferences,
  writerRef,
  layout,
}: {
  job: JobDetail;
  kind: ProposalKind;
  onKind: (kind: ProposalKind) => void;
  mine: Proposal[];
  references: PortfolioLink[];
  onClearReferences: () => void;
  writerRef?: Ref<HTMLElement>;
  layout: (parts: WriterParts) => ReactNode;
}) {
  const w = useJobWriter(job.id, kind, references);
  const email = kind === "email";
  const busy = Boolean(w.run);
  const box = useRef<HTMLTextAreaElement>(null);
  const ids = useId();

  // An email is signed with its sender's name. Picked in Send, before the first
  // draft too; from then on the email keeps it.
  const mailboxes = useQuery({ queryKey: MAIL_KEY, queryFn: mail.mailboxes, enabled: email });
  const [senderPick, setSenderPick] = useState<string | null>(null);
  const senderId = senderPick ?? w.proposal?.mailbox_id ?? null;
  const accounts = mailboxes.data ?? [];
  const sender = accounts.find((m) => m.id === senderId) ?? defaultSender(accounts);
  const write = () => void w.write(email && !w.letter ? sender?.id : null);

  const save = useMutation({
    mutationFn: () => w.save(),
    onSuccess: () => toast.success(email ? "Email saved" : "Proposal saved"),
  });
  const submit = useMutation({
    mutationFn: () => w.submit(),
    onSuccess: () => toast.success(email ? "Marked as sent" : "Marked as submitted"),
  });

  /** A question the writer asked, into the instruction to answer. */
  const answer = (question: string) => {
    w.setInstruction((text) => `${text.trimEnd()}${text.trim() ? "\n\n" : ""}${question}\n→ `);
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  /** Upwork's form takes plain text: the letter goes in as its Unicode characters. */
  const apply = () => {
    if (!w.letter || !w.edit) return;
    const bid = terms(w.letter);
    copyText(w.edit.body).then(
      () => toast.success("Cover letter copied", { description: ["Paste it into Upwork's form.", bid].filter(Boolean).join(" ") }),
      () => toast.error("Could not copy the letter", { description: "Copy it from the box." }),
    );
    openUpwork(applyUrl(job.upwork_id));
    // What was copied is kept as the next version.
    void w.save().catch((e) => toast.error("Could not save your edits", { description: (e as Error).message }));
  };

  const error = w.error ?? ((save.error ?? submit.error) as Error | null)?.message ?? null;
  const gone = w.proposal?.status === "submitted";

  const send = email && (
    <EmailSend
      jobId={job.id}
      proposal={w.proposal ?? null}
      senderId={senderId}
      busy={busy}
      onSender={(next, previous) => {
        setSenderPick(next.id);
        if (!w.proposal) return;
        // The sign-off follows the sender, who stays with the email.
        if (w.edit) w.setEdit({ ...w.edit, body: resign(w.edit.body, previous?.name, next.name) });
        void w.patch({ mailbox_id: next.id }).catch(() => undefined);
      }}
      writable={Boolean(w.edit?.subject.trim() && w.edit.body.trim())}
      unsigned={Boolean(w.edit?.body.includes(NO_NAME))}
      beforeSend={(sender) =>
        // Signed by its sender, never as [Your name], and stored as it goes.
        w.save(
          { body: resign(w.edit!.body, null, sender.name) },
          sender.id !== w.proposal!.mailbox_id ? { mailbox_id: sender.id } : undefined,
        )
      }
    />
  );

  const writer = (
    <section ref={writerRef} aria-label="Proposal and email" className="scroll-mt-3">
      <Panel className="overflow-hidden">
        <div className="flex h-10 items-center gap-2 border-b pr-1.5 pl-2">
          <div role="group" aria-label="What to write" className="bg-muted flex rounded-md p-0.5">
            {(["proposal", "email"] as const).map((form) => (
              <button
                key={form}
                type="button"
                aria-pressed={kind === form}
                onClick={() => onKind(form)}
                className={cn(
                  "flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-[13px] font-medium transition-all active:scale-95",
                  kind === form ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {form === "email" ? <Mail className="size-3.5" /> : <FileSignature className="size-3.5" />}
                {form === "email" ? "Email" : "Proposal"}
                <FormMark proposal={mine.find((p) => p.kind === form)} />
              </button>
            ))}
          </div>
          <span className="flex-1" />
          {w.letter && (
            <StatusBadge tone={gone ? "ok" : "neutral"}>
              {gone && <Check />}
              {statusLabel(w.letter.status, kind)}
              {gone && w.letter.submitted_at ? ` ${timeAgo(w.letter.submitted_at)}` : ""}
            </StatusBadge>
          )}
          {email && w.letter && !gone && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || submit.isPending}
              onClick={() => submit.mutate()}
              title="Sent it yourself, outside PhoeniX"
            >
              {submit.isPending ? <Spinner /> : <Check />}
              Mark sent
            </Button>
          )}
          {w.proposal && (
            <Button asChild size="icon-sm" variant="ghost" className="text-muted-foreground">
              <Link
                href={proposalPath(w.proposal.id)}
                aria-label="Open in Proposals"
                title="Open in Proposals: every version, compare, bid"
              >
                <ExternalLink />
              </Link>
            </Button>
          )}
        </div>

        {w.proposal === undefined ? (
          <div className="space-y-2 p-3" aria-busy>
            <Skeleton className="h-8 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <div className="space-y-3 p-3">
            {w.letter && w.edit && (
              <div
                className={cn(
                  "ring-offset-card space-y-3 rounded-md ring-offset-4 transition-shadow duration-700",
                  w.arrived && "ring-brand/40 ring-2",
                )}
              >
                {email && (
                  <div className="space-y-1">
                    <FieldHead htmlFor={`${ids}-subject`} label="Subject">
                      <CopyButton text={w.edit.subject} label="Copy the subject" />
                    </FieldHead>
                    <Input
                      id={`${ids}-subject`}
                      value={w.edit.subject}
                      maxLength={300}
                      disabled={busy}
                      onChange={(e) => w.setEdit({ ...w.edit!, subject: e.target.value })}
                      className="font-medium"
                    />
                  </div>
                )}
                <div className="space-y-1">
                  <FieldHead
                    htmlFor={`${ids}-body`}
                    label={email ? "Email" : "Cover letter"}
                    note={w.active && `${isSaved(w.active) ? "Version" : "Draft"} ${versionLabel(w.active)}`}
                  >
                    {w.edited && !busy && (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-warning"
                        disabled={save.isPending}
                        onClick={() => save.mutate()}
                        title="Edited by hand: save it as the next version"
                      >
                        {save.isPending ? <Spinner /> : <Check />}
                        Save edits
                      </Button>
                    )}
                    <CopyButton text={w.edit.body} label={email ? "Copy the email" : "Copy the cover letter"} rich={email} />
                  </FieldHead>
                  <Textarea
                    id={`${ids}-body`}
                    value={w.edit.body}
                    disabled={busy}
                    onChange={(e) => w.setEdit({ ...w.edit!, body: e.target.value })}
                    className="max-h-[36rem] min-h-40 px-3 py-2 leading-relaxed"
                  />
                </div>
                {w.answers.map((a, i) => (
                  <div key={i} className="space-y-1">
                    <FieldHead htmlFor={`${ids}-answer-${i}`} label={`${i + 1}. ${a.question}`}>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="text-muted-foreground"
                        disabled={busy || w.regenning !== null}
                        onClick={() => void w.regenAnswer(i)}
                        aria-label={`Write answer ${i + 1} again`}
                        title="Write this answer again"
                      >
                        <RotateCcw className={cn(w.regenning === i && "animate-spin")} />
                      </Button>
                      <CopyButton text={a.answer} label={`Copy answer ${i + 1}`} />
                    </FieldHead>
                    <Textarea
                      id={`${ids}-answer-${i}`}
                      value={a.answer}
                      disabled={busy}
                      placeholder="Your answer"
                      onChange={(e) =>
                        w.setEdit({
                          ...w.edit!,
                          answers: w.edit!.answers.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)),
                        })
                      }
                      className="min-h-14"
                    />
                  </div>
                ))}
              </div>
            )}

            {w.questions.length > 0 && !busy && (
              <div className="space-y-1">
                <p className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
                  <MessageCircleQuestion className="size-3.5" />
                  The writer asks
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {w.questions.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => answer(q)}
                      title="Answer it in the next instruction"
                      className="hover:border-brand/50 hover:bg-brand/5 rounded-md border border-dashed px-2 py-1 text-left text-xs transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className={cn("space-y-2", w.letter && "border-t pt-3")}>
              {!w.letter && (
                <label className="flex items-center gap-2 text-xs">
                  <span className="text-muted-foreground shrink-0">Write as</span>
                  <Select
                    value={w.profileId || NO_PROFILE}
                    onValueChange={(v) => w.setProfileId(v === NO_PROFILE ? "" : v)}
                    disabled={busy}
                  >
                    <SelectTrigger size="sm" className="min-w-0 flex-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_PROFILE}>No profile</SelectItem>
                      {w.profiles.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                          {p.is_default ? " (default)" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              )}
              <Textarea
                ref={box}
                data-writer-start={w.letter ? undefined : ""}
                styleBar="off"
                rows={2}
                value={w.instruction}
                onChange={(e) => w.setInstruction(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) write();
                }}
                disabled={busy}
                aria-label={w.letter ? "What to change" : "What to lead with"}
                placeholder={w.letter ? PROMPT[kind].revise : PROMPT[kind].first}
                className="min-h-14"
              />
              {w.run ? (
                <div className="flex h-7 items-center gap-2">
                  <Spinner className="text-brand size-3.5" />
                  <span className="max-w-[45%] truncate text-xs">{w.run.label}</span>
                  <span className="bg-muted h-1.5 flex-1 overflow-hidden rounded-full">
                    <span
                      className="bg-brand block h-full rounded-full transition-[width] duration-500"
                      style={{ width: `${Math.max(3, w.run.percent)}%` }}
                    />
                  </span>
                  <span className="text-muted-foreground w-8 text-right text-xs tabular-nums">
                    {Math.round(w.run.percent)}%
                  </span>
                  <Button size="xs" variant="ghost" onClick={() => void w.stop()} disabled={w.stopping}>
                    <Square />
                    Stop
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant={w.letter ? "outline" : "brand"} size="sm" disabled={!w.ready} onClick={write}>
                    {w.letter ? <WandSparkles /> : <Sparkles />}
                    {w.letter ? "Revise" : email ? "Write email" : "Write proposal"}
                  </Button>
                  {references.length > 0 && (
                    <p
                      className="text-muted-foreground flex min-w-0 flex-1 items-center gap-1.5 text-xs"
                      title="Picked in Related portfolio. The draft aims at these as the target, never as your own work."
                    >
                      <FolderSearch className="text-brand size-3.5 shrink-0" />
                      <span className="truncate">Cites {references.map((r) => r.name).join(", ")}</span>
                      <button
                        type="button"
                        onClick={onClearReferences}
                        className="hover:text-foreground shrink-0 underline-offset-2 hover:underline"
                      >
                        Clear
                      </button>
                    </p>
                  )}
                </div>
              )}
            </div>

            {error && <p className="text-destructive text-xs">{error}</p>}
          </div>
        )}

        {!email && w.letter && w.edit && (
          <div className="bg-muted/40 flex flex-wrap items-center gap-2 border-t px-3 py-2">
            <Button variant="brand" size="sm" className="group/apply" disabled={busy} onClick={apply}>
              <ClipboardCopy />
              Copy &amp; apply on Upwork
              <ArrowUpRight className="transition-transform duration-200 group-hover/apply:translate-x-0.5 group-hover/apply:-translate-y-0.5 motion-reduce:transition-none" />
            </Button>
            {!gone && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || submit.isPending}
                onClick={() => submit.mutate()}
                title="Sent it on Upwork: the track moves to Submitted"
              >
                {submit.isPending ? <Spinner /> : <Check />}
                Mark submitted
              </Button>
            )}
            {terms(w.letter) && <span className="text-muted-foreground ml-auto text-xs tabular-nums">{terms(w.letter)}</span>}
          </div>
        )}
      </Panel>
    </section>
  );

  return layout({ writer, send });
}

/** What there is of a form: a check once it went out, a dot while it is a draft. */
function FormMark({ proposal }: { proposal?: Proposal }) {
  if (!proposal?.cover_letter_markdown.trim()) return null;
  if (proposal.status === "submitted")
    return <Check aria-label={statusLabel("submitted", proposal.kind)} className="text-success size-3.5" />;
  return <span aria-label="Drafted" className="bg-brand size-1.5 rounded-full" />;
}

function FieldHead({
  htmlFor,
  label,
  note,
  children,
}: {
  htmlFor: string;
  label: string;
  note?: string | false;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-6 items-center gap-1.5">
      <label htmlFor={htmlFor} className="min-w-0 flex-1 truncate text-xs font-medium" title={label}>
        {label}
        {note && <span className="text-muted-foreground ml-1.5 font-normal">{note}</span>}
      </label>
      {children}
    </div>
  );
}

/** Copies as pasted: an email keeps its bold in a mail app; Upwork's boxes take plain text. */
function CopyButton({ text, label, rich }: { text: string; label: string; rich?: boolean }) {
  const [copied, setCopied] = useState(false);
  if (!text.trim()) return null;
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={() =>
        void (rich ? copyStyled(text) : copyText(text)).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }, () => undefined)
      }
      className={cn("text-muted-foreground transition-transform active:scale-90", copied && "text-success")}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  );
}
