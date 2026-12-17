"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useGeneration } from "@/hooks/use-generation";
import { request } from "@/lib/api";
import type { PortfolioLink, Proposal, ProposalKind } from "@/lib/freelancing";
import type { ProposalVersion, ProposalVersions } from "@/lib/proposal-writer";

const PROPOSALS = "/api/v1/freelancing/proposals";

export interface WriterProfile {
  id: string;
  name: string;
  is_default: boolean;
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

/**
 * This user's proposal or email for posting `jobId`, as the extension's card
 * writes it: a first draft from the posting (and a profile, when one is picked),
 * then revisions by instruction. The writer runs on the server's worker, so
 * closing the side bar or leaving the posting stops following the run, not the
 * run; coming back picks it up. Picked portfolio links are cited by the next
 * version, as the target and never as the freelancer's own work.
 */
export function useJobWriter(jobId: string, references: PortfolioLink[]) {
  const generation = useGeneration();
  // undefined while loading; null when there is none yet.
  const [proposal, setProposal] = useState<Proposal | null | undefined>(undefined);
  const [versions, setVersions] = useState<ProposalVersion[]>([]);
  const [profiles, setProfiles] = useState<WriterProfile[]>([]);
  const [kind, setKind] = useState<ProposalKind>("proposal");
  const [profileId, setProfileId] = useState("");
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [arrived, setArrived] = useState(false);
  const [regenning, setRegenning] = useState<number | null>(null);
  // A regenerated answer, shown (and copied) over the stored one until the next version lands.
  const [regenerated, setRegenerated] = useState<Record<number, string>>({});
  const proposalId = useRef<string | null>(null);

  const reload = useCallback(async (id: string) => {
    proposalId.current = id;
    const [next, thread] = await Promise.all([
      request<Proposal>(`${PROPOSALS}/${id}`),
      request<ProposalVersions>(`${PROPOSALS}/${id}/versions`),
    ]);
    setProposal(next);
    setVersions(thread.items);
    setRegenerated({});
    return thread.running_generation_id;
  }, []);

  // Each form keeps its own draft for the posting; switching shows that one.
  const { attach } = generation;
  useEffect(() => {
    let live = true;
    proposalId.current = null;
    setProposal(undefined);
    setVersions([]);
    setRegenerated({});
    setError(null);
    void (async () => {
      try {
        const [mine, profs] = await Promise.all([
          request<{ items: Proposal[] }>(`${PROPOSALS}?job_id=${jobId}&kind=${kind}&limit=1`),
          request<WriterProfile[]>("/api/v1/freelancing/profiles"),
        ]);
        if (!live) return;
        const latest = mine.items[0] ?? null;
        setProfiles(profs);
        setProfileId(latest?.profile_id ?? profs.find((p) => p.is_default)?.id ?? "");
        setProposal(latest);
        if (!latest) return;
        const running = await reload(latest.id);
        if (live && running) attach(running);
      } catch (e) {
        if (!live) return;
        setProposal(null);
        setError(message(e, "Could not load your proposal."));
      }
    })();
    return () => {
      live = false;
    };
  }, [jobId, kind, reload, attach]);

  // A run ended: show what it wrote.
  const wasRunning = useRef(false);
  const { running, cancelled, error: runError } = generation.state;
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended) return;
    if (runError) setError(runError);
    const id = proposalId.current;
    if (!id) return;
    void reload(id)
      .then(() => {
        if (runError || cancelled) return;
        setInstruction("");
        setArrived(true);
      })
      .catch(() => undefined);
  }, [running, cancelled, runError, reload]);

  useEffect(() => {
    if (!arrived) return;
    const timer = setTimeout(() => setArrived(false), 1600);
    return () => clearTimeout(timer);
  }, [arrived]);

  // A proposal whose first draft was stopped has no letter: it starts again, in place.
  const letter = proposal?.cover_letter_markdown.trim() ? proposal : null;
  const active = letter ? versions.find((v) => v.id === letter.version_id) : undefined;
  const answers = (letter?.answers ?? []).map((a, i) => ({ ...a, answer: regenerated[i] ?? a.answer }));
  // Picked links alone are reason enough to revise: the server words the instruction.
  const ready = !running && (letter ? instruction.trim().length > 0 || references.length > 0 : true);

  async function write() {
    if (!ready) return;
    setError(null);
    const queued = (await generation.start(`${PROPOSALS}/generate`, {
      job_id: jobId,
      kind,
      profile_id: profileId || null,
      proposal_id: proposal?.id ?? null,
      based_on_id: letter?.version_id ?? null,
      current: letter
        ? { subject: letter.subject, cover_letter_markdown: letter.cover_letter_markdown, answers: letter.answers }
        : null,
      instruction: instruction.trim() || null,
      references,
    })) as { proposal_id?: string } | null;
    if (queued?.proposal_id) proposalId.current = queued.proposal_id;
  }

  async function regenAnswer(index: number) {
    if (!letter || regenning !== null) return;
    setRegenning(index);
    setError(null);
    try {
      const result = await request<{ answer: string }>(`${PROPOSALS}/${letter.id}/answer`, {
        method: "POST",
        body: JSON.stringify({ question_index: index, version_id: letter.version_id }),
      });
      setRegenerated((was) => ({ ...was, [index]: result.answer }));
    } catch (e) {
      setError(message(e, "Could not regenerate the answer. Try again."));
    } finally {
      setRegenning(null);
    }
  }

  return {
    kind,
    setKind,
    proposal,
    letter,
    active,
    answers,
    questions: active?.document.questions ?? [],
    profiles,
    profileId,
    setProfileId,
    instruction,
    setInstruction,
    run: running ? { label: generation.state.label || "Writing", percent: generation.state.percent } : null,
    stopping: generation.state.stopping,
    error,
    arrived,
    ready,
    regenning,
    write,
    stop: generation.stop,
    regenAnswer,
  };
}
