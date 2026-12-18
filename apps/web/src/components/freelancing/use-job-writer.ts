"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useGeneration } from "@/hooks/use-generation";
import { request } from "@/lib/api";
import {
  invalidateFreelancing,
  type FreelancerProfile,
  type PortfolioLink,
  type Proposal,
  type ProposalAnswer,
  type ProposalKind,
} from "@/lib/freelancing";
import { proposalVersionsKey, proposalVersionsPath, type ProposalVersions } from "@/lib/proposal-writer";

const PROPOSALS = "/api/v1/freelancing/proposals";

/** This user's proposals and emails for one posting, newest first. */
export const jobProposalsKey = (jobId: string) => ["freelancing", "proposals", "job", jobId] as const;

const onItsWay = (p: Proposal) => p.emails.some((e) => e.status === "queued" || e.status === "sending");

/** The posting's proposals and emails; quick while an email goes out, so it reads Sent as soon as it has. */
export function useJobProposals(jobId: string) {
  return useQuery({
    queryKey: jobProposalsKey(jobId),
    queryFn: () => request<{ items: Proposal[] }>(`${PROPOSALS}?job_id=${jobId}`),
    select: (page) => page.items,
    refetchInterval: (query) => (query.state.data?.items.some(onItsWay) ? 1_500 : false),
  });
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/** "Bid $500 fixed · 16 Connects", from what the writer worked out. */
export function terms(p: Proposal): string {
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

/** The writing as the fields hold it, hand edits included. */
export interface Writing {
  subject: string;
  body: string;
  answers: ProposalAnswer[];
}

const writingOf = (p: Proposal): Writing => ({ subject: p.subject, body: p.cover_letter_markdown, answers: p.answers });

const sameWriting = (a: Writing, b: Writing) =>
  a.subject === b.subject &&
  a.body === b.body &&
  a.answers.length === b.answers.length &&
  a.answers.every((x, i) => x.answer === b.answers[i]!.answer);

/**
 * This user's proposal or email for posting `jobId`: a first draft from the
 * posting (and a profile, when one is picked), revisions by instruction, and
 * hand edits saved as the next version. The writer runs on the server's
 * worker, so leaving the posting stops following the run, not the run; coming
 * back picks it up. Picked portfolio links are cited by the next version, as
 * the target and never as the freelancer's own work.
 *
 * One hook is one posting in one form: callers key it on both, so a run is
 * followed only where it belongs.
 */
export function useJobWriter(jobId: string, kind: ProposalKind, references: PortfolioLink[]) {
  const queryClient = useQueryClient();
  const generation = useGeneration();
  const list = useJobProposals(jobId);
  const profiles = useQuery({
    queryKey: ["freelancing", "profiles"],
    queryFn: () => request<FreelancerProfile[]>("/api/v1/freelancing/profiles"),
  });
  // undefined while loading; null when there is none yet.
  const proposal = list.data ? (list.data.find((p) => p.kind === kind) ?? null) : list.isError ? null : undefined;
  const id = proposal?.id ?? null;
  const versions = useQuery({
    queryKey: proposalVersionsKey(id ?? ""),
    queryFn: () => request<ProposalVersions>(proposalVersionsPath(id!)),
    enabled: Boolean(id),
  });

  const [instruction, setInstruction] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [arrived, setArrived] = useState(false);
  const [regenning, setRegenning] = useState<number | null>(null);

  // A run started elsewhere (the card, the proposal page, an earlier visit): follow it.
  const followed = useRef<string | null>(null);
  const runningId = versions.data?.running_generation_id ?? null;
  const { attach } = generation;
  const { running, cancelled, error: runError } = generation.state;
  useEffect(() => {
    if (!runningId || running || followed.current === runningId) return;
    followed.current = runningId;
    attach(runningId);
  }, [runningId, running, attach]);

  // A run ended: show what it wrote.
  const wasRunning = useRef(false);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended) return;
    invalidateFreelancing(queryClient);
    if (runError || cancelled) return;
    setInstruction("");
    setArrived(true);
  }, [running, cancelled, runError, queryClient]);

  useEffect(() => {
    if (!arrived) return;
    const timer = setTimeout(() => setArrived(false), 1600);
    return () => clearTimeout(timer);
  }, [arrived]);

  // A proposal whose first draft was stopped has no letter: it starts again, in place.
  const letter = proposal?.cover_letter_markdown.trim() ? proposal : null;
  // The fields start as each version was written; hand edits stay until the next one lands.
  const shown = letter ? `${letter.id}:${letter.version_id}` : "";
  const [edit, setEdit] = useState<Writing | null>(() => letter && writingOf(letter));
  const [editFor, setEditFor] = useState(shown);
  if (editFor !== shown) {
    setEditFor(shown);
    setEdit(letter && writingOf(letter));
  }
  const edited = Boolean(letter && edit && !sameWriting(edit, writingOf(letter)));
  const active = letter ? versions.data?.items.find((v) => v.id === letter.version_id) : undefined;
  // No profile unless one is picked: the posting and the note alone.
  const profileId = picked ?? proposal?.profile_id ?? "";
  // Picked links alone are reason enough to revise: the server words the instruction.
  const ready = !running && (letter ? instruction.trim().length > 0 || references.length > 0 : true);

  /** A stored proposal, shown at once; whatever counts it catches up. */
  function put(next: Proposal) {
    queryClient.setQueryData<{ items: Proposal[] }>(
      jobProposalsKey(jobId),
      (page) => page && { ...page, items: page.items.map((p) => (p.id === next.id ? next : p)) },
    );
    invalidateFreelancing(queryClient);
    return next;
  }

  async function patch(fields: Record<string, unknown>) {
    if (!proposal) return null;
    return put(
      await request<Proposal>(`${PROPOSALS}/${proposal.id}`, { method: "PATCH", body: JSON.stringify(fields) }),
    );
  }

  /**
   * The fields as shown (with `over` them) stored as the next whole version
   * when they differ, with any other `fields`: what goes out is what is stored.
   */
  async function save(over?: Partial<Writing>, fields?: Record<string, unknown>) {
    if (!proposal) return;
    const next = edit && { ...edit, ...over };
    const changed = Boolean(letter && next && !sameWriting(next, writingOf(letter)));
    if (!changed && !fields) return;
    if (over && next) setEdit(next);
    await patch({
      ...(changed && next
        ? {
            subject: next.subject,
            cover_letter_markdown: next.body,
            answers: next.answers,
            version_id: letter!.version_id,
          }
        : {}),
      ...fields,
    });
  }

  /** Saved, then recorded as gone out: submitted on Upwork, or sent by hand. The track follows. */
  async function submit() {
    if (!proposal) return;
    await save();
    put(await request<Proposal>(`${PROPOSALS}/${proposal.id}/submit`, { method: "POST" }));
  }

  /** The next version; an email's `senderId` is the account whose name signs it. */
  async function write(senderId?: string | null) {
    if (!ready) return;
    setError(null);
    const queued = (await generation.start(`${PROPOSALS}/generate`, {
      job_id: jobId,
      kind,
      profile_id: profileId || null,
      proposal_id: proposal?.id ?? null,
      based_on_id: letter?.version_id ?? null,
      // The fields as they are now: a revision builds on the hand edits too.
      current: letter && edit ? { subject: edit.subject, cover_letter_markdown: edit.body, answers: edit.answers } : null,
      instruction: instruction.trim() || null,
      // None picked: a revision keeps the links of the version it revises.
      references: references.length ? references : null,
      mailbox_id: kind === "email" ? senderId || null : null,
    })) as { id: string } | null;
    if (!queued) return;
    followed.current = queued.id;
    void queryClient.invalidateQueries({ queryKey: jobProposalsKey(jobId) });
  }

  async function regenAnswer(index: number) {
    if (!letter || regenning !== null) return;
    setRegenning(index);
    setError(null);
    try {
      const { answer } = await request<{ answer: string }>(`${PROPOSALS}/${letter.id}/answer`, {
        method: "POST",
        body: JSON.stringify({ question_index: index, version_id: letter.version_id }),
      });
      setEdit((was) => was && { ...was, answers: was.answers.map((a, i) => (i === index ? { ...a, answer } : a)) });
    } catch (e) {
      setError(message(e, "Could not regenerate the answer. Try again."));
    } finally {
      setRegenning(null);
    }
  }

  // Hand edits are kept when the posting or the form changes under them.
  const leave = useRef<() => void>(() => undefined);
  useEffect(() => {
    leave.current = () => {
      if (edited && !running) void save().catch(() => undefined);
    };
  });
  useEffect(() => () => leave.current(), []);

  const loadError = list.error ?? versions.error;
  return {
    kind,
    proposal,
    letter,
    active,
    edit,
    setEdit,
    edited,
    answers: edit?.answers ?? [],
    questions: active?.document.questions ?? [],
    profiles: profiles.data ?? [],
    profileId,
    setProfileId: setPicked,
    instruction,
    setInstruction,
    run: running ? { label: generation.state.label || "Writing", percent: generation.state.percent } : null,
    stopping: generation.state.stopping,
    error: error ?? runError ?? (loadError ? message(loadError, "Could not load your proposal.") : null),
    arrived,
    ready,
    regenning,
    write,
    stop: generation.stop,
    regenAnswer,
    patch,
    save,
    submit,
  };
}
