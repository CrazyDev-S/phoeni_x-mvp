"use client";

import {
  Check,
  Copy,
  ExternalLink,
  FileSignature,
  FolderSearch,
  Mail,
  MessageCircleQuestion,
  PenLine,
  RotateCcw,
  Sparkles,
  Square,
  WandSparkles,
} from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";

import { terms, useJobWriter } from "@/components/freelancing/use-job-writer";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { PortfolioLink, ProposalKind } from "@/lib/freelancing";
import { versionLabel } from "@/lib/proposal-writer";
import { proposalPath } from "@/lib/routes";
import { copyText } from "@/lib/clipboard";
import { copyStyled } from "@/lib/text-styles";
import { cn } from "@/lib/utils";

import { ToolRow } from "./side-parts";

const PROMPT = {
  proposal: {
    first: "Optional: what to lead with. A link here is read first.",
    revise: "What to change: shorter, lead with the multiplayer build…",
  },
  email: {
    first: "Optional: who it's to and what to lead with, e.g. To Irene, irene@acme.com",
    revise: "What to change: punchier subject, warmer hook…",
  },
};

/**
 * The proposal and email writer beside the posting: the draft to copy into
 * Upwork's form (open in the next tab) or a mail app, revisions by
 * instruction, and the portfolio links picked above cited.
 */
export function WriterTool(props: {
  jobId: string;
  references: PortfolioLink[];
  onClearReferences: () => void;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const [kind, setKind] = useState<ProposalKind>("proposal");
  // One posting in one form per writer: a run is followed only where it belongs.
  return <KindWriter key={`${props.jobId}:${kind}`} {...props} kind={kind} onKind={setKind} />;
}

function KindWriter({
  jobId,
  kind,
  onKind,
  references,
  onClearReferences,
  open,
  onOpen,
}: {
  jobId: string;
  kind: ProposalKind;
  onKind: (kind: ProposalKind) => void;
  references: PortfolioLink[];
  onClearReferences: () => void;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const w = useJobWriter(jobId, kind, references);
  const box = useRef<HTMLTextAreaElement>(null);
  const email = kind === "email";
  const busy = Boolean(w.run);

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

  return (
    <ToolRow
      icon={<PenLine />}
      running={busy}
      title={w.run?.label ?? (email ? "Email" : "Proposal")}
      meta={
        w.run ? `${Math.round(w.run.percent)}%` : w.active ? versionLabel(w.active) : w.proposal === undefined ? "" : "Write"
      }
      open={open}
      onToggle={() => onOpen(!open)}
      error={!open ? w.error : null}
    >
      <div className="flex items-center gap-2">
        <div role="group" aria-label="What to write" className="bg-muted flex rounded-md p-0.5">
          {(["proposal", "email"] as const).map((form) => (
            <button
              key={form}
              type="button"
              aria-pressed={kind === form}
              onClick={() => onKind(form)}
              className={cn(
                "flex h-6 items-center gap-1.5 rounded px-2 text-xs font-medium transition-all",
                kind === form ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {form === "email" ? <Mail className="size-3.5" /> : <FileSignature className="size-3.5" />}
              {form === "email" ? "Email" : "Proposal"}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        {w.proposal && (
          <Button asChild size="icon-xs" variant="ghost" className="text-muted-foreground">
            <Link href={proposalPath(w.proposal.id)} aria-label="Edit in Proposals" title="Edit in Proposals">
              <ExternalLink />
            </Link>
          </Button>
        )}
      </div>

      {w.proposal === undefined ? (
        <div className="bg-muted/60 h-20 animate-pulse rounded-md" aria-busy />
      ) : (
        <>
          {w.letter && (
            <div
              key={w.letter.version_id ?? "letter"}
              className={cn("space-y-2 rounded-md transition-shadow duration-700", w.arrived && "ring-brand/40 ring-2")}
            >
              {email && w.letter.subject && <Piece title="Subject" text={w.letter.subject} />}
              <Piece
                title={[email ? "Email" : "Cover letter", w.active && versionLabel(w.active)].filter(Boolean).join(" · ")}
                text={w.letter.cover_letter_markdown}
                note={terms(w.letter)}
                rich={email}
                lead
              />
              {w.answers.map((a, i) => (
                <Piece
                  key={i}
                  title={`Q${i + 1}. ${a.question}`}
                  text={a.answer}
                  onRegen={() => void w.regenAnswer(i)}
                  regenning={w.regenning === i}
                />
              ))}
            </div>
          )}

          {w.questions.length > 0 && !busy && (
            <div className="space-y-1">
              <p className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-medium">
                <MessageCircleQuestion className="size-3.5" />
                The writer asks
              </p>
              {w.questions.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => answer(q)}
                  title="Answer it in the next instruction"
                  className="hover:border-brand/50 hover:bg-brand/5 block w-full rounded-md border border-dashed px-2 py-1 text-left text-xs transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-2">
            {!w.letter && w.profiles.length > 0 && (
              <label className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground shrink-0">Write as</span>
                <select
                  value={w.profileId}
                  onChange={(e) => w.setProfileId(e.target.value)}
                  disabled={busy}
                  className="bg-card h-7 min-w-0 flex-1 rounded-md border px-1.5 text-xs"
                >
                  <option value="">No profile</option>
                  {w.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.is_default ? " (default)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Textarea
              ref={box}
              rows={2}
              value={w.instruction}
              onChange={(e) => w.setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void w.write();
              }}
              disabled={busy}
              aria-label={w.letter ? "What to change" : "What to lead with"}
              placeholder={w.letter ? PROMPT[kind].revise : PROMPT[kind].first}
              className="min-h-14 text-xs"
            />
            {references.length > 0 && !busy && (
              <p
                className="text-muted-foreground flex items-start gap-1.5 text-[11px]"
                title="Picked in Related portfolio. The draft aims at these as the target, never as your own work."
              >
                <FolderSearch className="text-brand mt-px size-3.5 shrink-0" />
                <span className="min-w-0 flex-1">
                  Uses {references.length} portfolio link{references.length === 1 ? "" : "s"}:{" "}
                  {references.map((r) => r.name).join(", ")}
                </span>
                <button type="button" onClick={onClearReferences} className="hover:text-foreground underline-offset-2 hover:underline">
                  Clear
                </button>
              </p>
            )}
            {w.run ? (
              <div className="flex items-center gap-2">
                <span className="bg-muted h-1.5 flex-1 overflow-hidden rounded-full">
                  <span
                    className="bg-brand block h-full rounded-full transition-[width] duration-500"
                    style={{ width: `${Math.max(3, w.run.percent)}%` }}
                  />
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => void w.stop()}
                  disabled={w.stopping}
                  aria-label="Stop writing"
                  title="Stop writing"
                >
                  <Square />
                </Button>
              </div>
            ) : (
              <Button variant="brand" size="sm" className="w-full" disabled={!w.ready} onClick={() => void w.write()}>
                {w.letter ? <WandSparkles /> : <Sparkles />}
                {w.letter ? "Revise" : email ? "Write email" : "Write proposal"}
              </Button>
            )}
          </div>
          {w.error && <p className="text-destructive text-xs">{w.error}</p>}
        </>
      )}
    </ToolRow>
  );
}

/** One piece as it is pasted, with its copy button. */
function Piece({
  title,
  text,
  note,
  rich,
  lead,
  onRegen,
  regenning,
}: {
  title: string;
  text: string;
  note?: string;
  rich?: boolean;
  lead?: boolean;
  onRegen?: () => void;
  regenning?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await (rich ? copyStyled(text) : copyText(text));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // The browser refused both ways of copying; the text stays selectable in the box.
    }
  };
  return (
    <section className={cn("bg-muted/30 rounded-md border", lead && "bg-card")}>
      <header className="flex h-7 items-center gap-1 border-b pr-1 pl-2">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-[11px] font-medium" title={title}>
          {title}
        </span>
        {onRegen && (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={onRegen}
            disabled={regenning}
            aria-label="Regenerate this answer"
            title="Regenerate this answer"
            className="text-muted-foreground"
          >
            <RotateCcw className={cn(regenning && "animate-spin")} />
          </Button>
        )}
        {text && (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={() => void copy()}
            aria-label={`Copy ${title}`}
            title="Copy"
            className={cn("text-muted-foreground transition-transform active:scale-90", copied && "text-success")}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        )}
      </header>
      <p
        className={cn(
          "max-h-72 overflow-y-auto px-2.5 py-2 text-[12.5px] leading-relaxed whitespace-pre-wrap",
          !text && "text-muted-foreground",
        )}
      >
        {text || "Not yet written."}
      </p>
      {note && <p className="text-muted-foreground border-t px-2.5 py-1 text-[11px]">{note}</p>}
    </section>
  );
}
