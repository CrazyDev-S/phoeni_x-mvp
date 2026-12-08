import {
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
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api, stopGeneration, waitForGeneration, wasStopped } from "@/lib/api";
import { Spinner } from "@/components/ui/spinner";
import { usePicks } from "@/lib/portfolio";
import { cn } from "@/lib/utils";
import { Section } from "../../chrome-shell";
import { ErrorNote, PanelField, Progress } from "../../components";
import { CopyButton } from "../apply/copy-button";
import type { PostingDetail } from "./Posting";

const PROPOSALS = "/api/v1/freelancing/proposals";
const NO_PROFILE = "__none";

/** Upwork's cover letter, or an email to the client. */
type Kind = "proposal" | "email";

const PROMPT: Record<Kind, { first: string; revise: string }> = {
  proposal: {
    first: "Optional: what to lead with. A link here is read first.",
    revise: "What to change: shorter, lead with the multiplayer build…",
  },
  email: {
    first: "Optional: who it's to and what to lead with, e.g. To Irene, irene@acme.com. A link here is read first.",
    revise: "What to change: punchier subject, warmer hook, greet Irene…",
  },
};

interface Answer {
  question: string;
  answer: string;
}

/** The slice of `ProposalOut` the panel shows. The letter is stored as pasted: Unicode-styled, not markdown. */
interface Proposal {
  id: string;
  kind: Kind;
  profile_id: string | null;
  bid_type: "hourly" | "fixed" | null;
  bid_amount: number | null;
  bid_currency: string | null;
  connects_estimate: number | null;
  subject: string;
  cover_letter_markdown: string;
  answers: Answer[];
  version_id: string | null;
}

interface Version {
  id: string;
  major: number;
  minor: number;
  document: { questions?: string[] };
}

interface Profile {
  id: string;
  name: string;
  is_default: boolean;
}

interface Run {
  /** Empty while the run is being queued. */
  generationId: string;
  label: string;
  percent: number;
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

function versionLabel(v: Version): string {
  return v.minor ? `draft ${v.major}.${v.minor}` : `version ${v.major}`;
}

function terms(p: Proposal): string {
  const money =
    p.bid_amount == null
      ? null
      : new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: p.bid_currency || "USD",
          minimumFractionDigits: 0,
          maximumFractionDigits: 2,
        }).format(p.bid_amount);
  const bid = money && (p.bid_type === "hourly" ? `Bid ${money}/hr` : `Bid ${money} fixed`);
  const connects = p.connects_estimate != null ? `${p.connects_estimate} Connects` : null;
  return [bid, connects].filter(Boolean).join(" · ");
}

/**
 * This user's proposal or email for the open posting, written without leaving
 * Upwork: a first draft from the posting (and a profile, when one is picked),
 * then revisions by instruction. The letter and each screening answer copy
 * straight into Upwork's form; an email's subject and body into the mail app.
 *
 * The writer runs on the server, so leaving the posting stops following the
 * run, not the run; coming back picks it up again.
 *
 * Portfolio links picked on the posting's watch card on Upwork are cited by the
 * next version, exactly those, as products like the client's.
 */
export function ProposalPanel({ job, portalUrl }: { job: PostingDetail; portalUrl: string }) {
  const [references, setReferences] = usePicks(job.id);
  // undefined while loading; null when there is none yet.
  const [proposal, setProposal] = useState<Proposal | null | undefined>(undefined);
  const [versions, setVersions] = useState<Version[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [kind, setKind] = useState<Kind>("proposal");
  const [profileId, setProfileId] = useState(NO_PROFILE);
  const [instruction, setInstruction] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [arrived, setArrived] = useState(false);
  const [regenningAnswer, setRegenningAnswer] = useState<number | null>(null);
  // Local overrides for regenerated answers so the user can copy them before saving.
  const [regenAnswers, setRegenAnswers] = useState<Record<number, string>>({});
  const following = useRef<AbortController | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  /** The proposal as stored, and the run writing its next version, if one is. */
  const reload = useCallback(async (id: string) => {
    const [next, thread] = await Promise.all([
      api<Proposal>(`${PROPOSALS}/${id}`),
      api<{ items: Version[]; running_generation_id: string | null }>(`${PROPOSALS}/${id}/versions`),
    ]);
    setProposal(next);
    setVersions(thread.items);
    return thread.running_generation_id;
  }, []);

  const follow = useCallback(
    async (generationId: string, proposalId: string) => {
      following.current?.abort();
      const control = new AbortController();
      following.current = control;
      setRun({ generationId, label: "Starting the writer", percent: 2 });
      let landed = false;
      try {
        await waitForGeneration(
          generationId,
          (label, percent) => setRun({ generationId, label: label || "Writing", percent }),
          control.signal,
        );
        landed = true;
      } catch (e) {
        if (control.signal.aborted) return;
        if (!wasStopped(e)) setError(message(e, "The writer failed. Try again."));
      }
      if (control.signal.aborted) return;
      await reload(proposalId).catch(() => undefined);
      setRun(null);
      if (landed) {
        setInstruction("");
        setArrived(true);
      }
    },
    [reload],
  );

  // Each form keeps its own draft for the posting; switching shows that one.
  useEffect(() => {
    let live = true;
    setProposal(undefined);
    setVersions([]);
    setRun(null);
    setError(null);
    void (async () => {
      try {
        const [mine, profs] = await Promise.all([
          api<{ items: Proposal[] }>(`${PROPOSALS}?job_id=${job.id}&kind=${kind}&limit=1`),
          api<Profile[]>("/api/v1/freelancing/profiles"),
        ]);
        if (!live) return;
        const latest = mine.items[0] ?? null;
        setProfiles(profs);
        setProfileId(latest?.profile_id ?? NO_PROFILE);
        setProposal(latest);
        if (!latest) return;
        const running = await reload(latest.id);
        if (live && running) void follow(running, latest.id);
      } catch (e) {
        if (!live) return;
        setProposal(null);
        setError(message(e, "Could not load your proposal."));
      }
    })();
    return () => {
      live = false;
      following.current?.abort();
    };
  }, [job.id, kind, reload, follow]);

  useEffect(() => {
    if (!arrived) return;
    const timer = setTimeout(() => setArrived(false), 1600);
    return () => clearTimeout(timer);
  }, [arrived]);

  // A proposal whose first draft was stopped has no letter: it starts again, in place.
  const letter = proposal?.cover_letter_markdown.trim() ? proposal : null;
  const active = letter ? versions.find((v) => v.id === letter.version_id) : undefined;
  const questions = active?.document.questions ?? [];
  // All answers with any local regeneration overrides applied.
  const allAnswers = (letter?.answers ?? []).map((a, i) => ({ ...a, answer: regenAnswers[i] ?? a.answer }));
  const answers = allAnswers.filter((a) => a.answer.trim());
  // Picked links alone are reason enough to revise: the server words the instruction.
  const ready = !run && (letter ? instruction.trim().length > 0 || references.length > 0 : true);
  const email = kind === "email";

  async function write() {
    if (!ready) return;
    setError(null);
    setRun({ generationId: "", label: "Starting the writer", percent: 1 });
    try {
      const queued = await api<{ id: string; proposal_id: string }>(`${PROPOSALS}/generate`, {
        method: "POST",
        body: JSON.stringify({
          job_id: job.id,
          kind,
          profile_id: profileId === NO_PROFILE ? null : profileId,
          proposal_id: proposal?.id ?? null,
          based_on_id: letter?.version_id ?? null,
          current: letter
            ? { subject: letter.subject, cover_letter_markdown: letter.cover_letter_markdown, answers: letter.answers }
            : null,
          instruction: instruction.trim() || null,
          references,
        }),
      });
      void follow(queued.id, queued.proposal_id);
    } catch (e) {
      setRun(null);
      setError(message(e, "Could not start the writer."));
    }
  }

  async function stop() {
    if (!run?.generationId) return;
    await stopGeneration(run.generationId).catch((e) => setError(message(e, "Could not stop the writer.")));
  }

  function answer(question: string) {
    setInstruction((text) => `${text.trimEnd()}${text.trim() ? "\n\n" : ""}${question}\n→ `);
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }

  async function regenAnswer(index: number) {
    if (!letter || regenningAnswer !== null) return;
    setRegenningAnswer(index);
    setError(null);
    try {
      const result = await api<{ answer: string; question: string }>(
        `${PROPOSALS}/${letter.id}/answer`,
        {
          method: "POST",
          body: JSON.stringify({ question_index: index, version_id: letter.version_id }),
        },
      );
      setRegenAnswers((prev) => ({ ...prev, [index]: result.answer }));
    } catch (e) {
      setError(message(e, "Could not regenerate the answer. Try again."));
    } finally {
      setRegenningAnswer(null);
    }
  }

  return (
    <Section
      title={email ? "Email" : "Proposal"}
      action={
        proposal && (
          <a
            href={`${portalUrl}/freelancing/proposals/${proposal.id}`}
            target="_blank"
            rel="noreferrer"
            className="text-primary inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
          >
            Edit in portal
            <ExternalLink className="size-3" />
          </a>
        )
      }
    >
      <Tabs value={kind} onValueChange={(v) => setKind(v as Kind)}>
        <TabsList className="w-full" aria-label="What to write">
          <TabsTrigger value="proposal" className="text-xs">
            <FileSignature />
            Proposal
          </TabsTrigger>
          <TabsTrigger value="email" className="text-xs">
            <Mail />
            Email
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {proposal === undefined ? (
        <Skeleton className="h-28 w-full rounded-xl" />
      ) : (
        <>
          {letter && (
            <div
              key={letter.version_id ?? "letter"}
              className={cn("space-y-2", arrived && "animate-in fade-in-0 slide-in-from-bottom-2 duration-500")}
            >
              {email && letter.subject && <Writing title="Subject" text={letter.subject} copyLabel="subject" />}
              <Writing
                title={[email ? "Email" : "Cover letter", active && versionLabel(active)].filter(Boolean).join(" · ")}
                text={letter.cover_letter_markdown}
                copyLabel={email ? "email" : "cover letter"}
                note={terms(letter)}
                glow={arrived}
                rich={email}
              />
              {allAnswers.map((a, i) => (
                <Writing
                  key={i}
                  title={`Q${i + 1}: ${a.question}`}
                  text={a.answer}
                  copyLabel={`answer ${i + 1}`}
                  onRegen={() => void regenAnswer(i)}
                  regenning={regenningAnswer === i}
                />
              ))}
            </div>
          )}

          {questions.length > 0 && !run && (
            <div className="border-primary/20 bg-accent/60 space-y-1 rounded-xl border p-2">
              <p className="inline-flex items-center gap-1.5 px-1 text-[11px] font-medium">
                <MessageCircleQuestion className="text-primary size-3.5" />
                The writer asks
              </p>
              {questions.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => answer(q)}
                  className="hover:bg-background/80 block w-full rounded-md px-1.5 py-1 text-left text-[11px] leading-snug transition-colors"
                  title="Answer it in the next instruction"
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          <Card className="py-0">
            <CardContent className="space-y-2.5 p-3">
              {!letter && profiles.length > 0 && (
                <PanelField label="Write as">
                  {(control) => (
                    <Select value={profileId} onValueChange={setProfileId} disabled={Boolean(run)}>
                      <SelectTrigger {...control} size="sm" className="w-full text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_PROFILE} className="text-xs">
                          No profile
                        </SelectItem>
                        {profiles.map((p) => (
                          <SelectItem key={p.id} value={p.id} className="text-xs">
                            {p.name}
                            {p.is_default ? " (default)" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </PanelField>
              )}

              <Textarea
                ref={box}
                rows={2}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void write();
                }}
                disabled={Boolean(run)}
                aria-label={letter ? "What to change" : "What to lead with"}
                placeholder={letter ? PROMPT[kind].revise : PROMPT[kind].first}
                className="max-h-40 min-h-14 text-xs md:text-xs"
              />

              {references.length > 0 && !run && (
                <p
                  className="text-primary animate-in fade-in-0 flex items-center gap-1.5 text-[11px] font-medium"
                  title="Picked on the job's watch card on Upwork. The draft aims at these as the target, never as your own work."
                >
                  <FolderSearch className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    Uses {references.length} portfolio link{references.length === 1 ? "" : "s"}:{" "}
                    {references.map((r) => r.name).join(", ")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setReferences([])}
                    className="text-muted-foreground hover:text-foreground shrink-0 font-medium underline-offset-2 hover:underline"
                  >
                    Clear
                  </button>
                </p>
              )}

              {run ? (
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <Progress label={run.label} percent={run.percent} />
                  </div>
                  <Button
                    size="icon-sm"
                    variant="outline"
                    onClick={() => void stop()}
                    disabled={!run.generationId}
                    aria-label="Stop writing"
                    title="Stop writing"
                  >
                    <Square />
                  </Button>
                </div>
              ) : (
                <Button variant="brand" size="sm" className="w-full" disabled={!ready} onClick={() => void write()}>
                  {letter ? <WandSparkles /> : <Sparkles />}
                  {letter ? "Revise" : email ? "Write email" : "Write proposal"}
                </Button>
              )}
            </CardContent>
          </Card>

          {error && <ErrorNote>{error}</ErrorNote>}
        </>
      )}
    </Section>
  );
}

/** One piece of the proposal as it is pasted, with its copy button. `rich` copies real bold for a mail app. */
function Writing({
  title,
  text,
  copyLabel,
  note,
  glow,
  rich,
  onRegen,
  regenning,
}: {
  title: string;
  text: string;
  copyLabel: string;
  note?: string;
  glow?: boolean;
  rich?: boolean;
  onRegen?: () => void;
  regenning?: boolean;
}) {
  return (
    <Card className={cn("py-0 transition-shadow duration-700", glow && "ring-primary/40 ring-2")}>
      <CardContent className="space-y-1.5 p-3">
        <div className="flex items-start gap-2">
          <p className="text-muted-foreground min-w-0 flex-1 text-[11px] leading-snug font-medium">{title}</p>
          {onRegen && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Regenerate"
              title="Regenerate this answer"
              onClick={onRegen}
              disabled={regenning}
              className="shrink-0"
            >
              {regenning ? <Spinner className="size-3" /> : <RotateCcw className="size-3" />}
            </Button>
          )}
          {text && <CopyButton text={text} label={copyLabel} rich={rich} />}
        </div>
        {text ? (
          <p className="text-xs leading-relaxed break-words whitespace-pre-wrap">{text}</p>
        ) : (
          <p className="text-muted-foreground text-xs italic">Not yet generated.</p>
        )}
        {note && <p className="text-subtle border-t pt-1.5 text-[10px] tabular-nums">{note}</p>}
      </CardContent>
    </Card>
  );
}
