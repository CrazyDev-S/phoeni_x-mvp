import { useCallback, useEffect, useRef, useState } from "react";

import {
  getSettings,
  stopGeneration,
  waitForGeneration,
  wasStopped,
} from "@/lib/api";
import { relay } from "@/lib/api-relay";
import { usePicks } from "@/lib/portfolio";

const PROPOSALS = "/api/v1/freelancing/proposals";
/** The profile picker's "No profile": the writer goes from the posting alone. */
export const NO_PROFILE = "";

/** Upwork's cover letter, or an email to the client. */
export type Kind = "proposal" | "email";

interface Answer {
  question: string;
  answer: string;
}

/** The slice of `ProposalOut` the card shows. The letter is stored as pasted: Unicode-styled, not markdown. */
export interface Proposal {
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
  /** An email's sender: the mailbox it goes from, whose name it is signed with. */
  mailbox_id: string | null;
  /** What became of an email: one per address it went to, oldest first. */
  emails: SentEmail[];
}

export interface SentEmail {
  id: string;
  to_email: string;
  status: "queued" | "sending" | "sent" | "failed";
  problem: string;
  from_email: string;
  created_at: string;
  sent_at: string | null;
}

/** An email as the card's fields hold it, hand edits included. */
export interface Writing {
  subject: string;
  body: string;
}

export interface Version {
  id: string;
  major: number;
  minor: number;
  document: { questions?: string[] };
}

export interface Profile {
  id: string;
  name: string;
  is_default: boolean;
}

export interface Run {
  /** Empty while the run is being queued. */
  generationId: string;
  label: string;
  percent: number;
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

export function versionLabel(v: Version): string {
  return v.minor ? `draft ${v.major}.${v.minor}` : `version ${v.major}`;
}

/** "Bid $500 fixed · 16 Connects", from what the writer computed. */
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
  const bid =
    money &&
    (p.bid_type === "hourly" ? `Bid ${money}/hr` : `Bid ${money} fixed`);
  const connects =
    p.connects_estimate != null ? `${p.connects_estimate} Connects` : null;
  return [bid, connects].filter(Boolean).join(" · ");
}

/**
 * This user's proposal or email for posting `jobId`: a first draft from the
 * posting (and a profile, when one is picked), then revisions by instruction.
 * The writer runs on the server's worker, so closing the card or leaving the
 * posting stops following the run, not the run; coming back picks it up.
 *
 * Portfolio links picked on the card are cited by the next version, exactly
 * those, as the target and never as the freelancer's own work.
 */
export function useWriter(jobId: string) {
  const [references, setReferences] = usePicks(jobId);
  // undefined while loading; null when there is none yet.
  const [proposal, setProposal] = useState<Proposal | null | undefined>(
    undefined,
  );
  const [versions, setVersions] = useState<Version[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [kind, setKind] = useState<Kind>("proposal");
  const [profileId, setProfileId] = useState(NO_PROFILE);
  const [instruction, setInstruction] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [arrived, setArrived] = useState(false);
  const [portalUrl, setPortalUrl] = useState("");
  const [regenning, setRegenning] = useState<number | null>(null);
  // A regenerated answer, shown (and copied) over the stored one until the next version lands.
  const [regenerated, setRegenerated] = useState<Record<number, string>>({});
  const following = useRef<AbortController | null>(null);
  // The email's subject and body as the fields hold them; null with nothing written.
  const [edit, setEdit] = useState<Writing | null>(null);

  useEffect(
    () => void getSettings().then((s) => setPortalUrl(s.portalUrl)),
    [],
  );

  /** The proposal as stored, and the run writing its next version, if one is. */
  const reload = useCallback(async (id: string) => {
    const [next, thread] = await Promise.all([
      relay<Proposal>(`${PROPOSALS}/${id}`),
      relay<{ items: Version[]; running_generation_id: string | null }>(
        `${PROPOSALS}/${id}/versions`,
      ),
    ]);
    setProposal(next);
    setVersions(thread.items);
    setRegenerated({});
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
          (label, percent) =>
            setRun({ generationId, label: label || "Writing", percent }),
          control.signal,
          relay,
        );
        landed = true;
      } catch (e) {
        if (control.signal.aborted) return;
        if (!wasStopped(e))
          setError(message(e, "The writer failed. Try again."));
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
    setRegenerated({});
    setRun(null);
    setError(null);
    void (async () => {
      try {
        const [mine, profs] = await Promise.all([
          relay<{ items: Proposal[] }>(
            `${PROPOSALS}?job_id=${jobId}&kind=${kind}&limit=1`,
          ),
          relay<Profile[]>("/api/v1/freelancing/profiles"),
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
  }, [jobId, kind, reload, follow]);

  useEffect(() => {
    if (!arrived) return;
    const timer = setTimeout(() => setArrived(false), 1600);
    return () => clearTimeout(timer);
  }, [arrived]);

  // A proposal whose first draft was stopped has no letter: it starts again, in place.
  const letter = proposal?.cover_letter_markdown.trim() ? proposal : null;
  // Each version the fields show starts as written; hand edits stay until the next one lands.
  const shown = letter ? `${letter.id}:${letter.version_id}` : "";
  useEffect(() => {
    setEdit(
      letter
        ? { subject: letter.subject, body: letter.cover_letter_markdown }
        : null,
    );
    // Only a new version resets the fields, never a reload of the same one.
  }, [shown]);
  const edited =
    Boolean(letter && edit) &&
    (edit!.subject !== letter!.subject ||
      edit!.body !== letter!.cover_letter_markdown);
  const active = letter
    ? versions.find((v) => v.id === letter.version_id)
    : undefined;
  const answers = (letter?.answers ?? []).map((a, i) => ({
    ...a,
    answer: regenerated[i] ?? a.answer,
  }));
  // Picked links alone are reason enough to revise: the server words the instruction.
  const ready =
    !run &&
    (letter ? instruction.trim().length > 0 || references.length > 0 : true);

  /** The proposal as stored now: how its emails went, its sender. */
  async function refresh() {
    if (!proposal) return;
    const next = await relay<Proposal>(`${PROPOSALS}/${proposal.id}`).catch(
      () => null,
    );
    if (next) setProposal(next);
  }

  /** Change the stored proposal; a change to the writing records the next whole version. */
  async function patch(fields: Record<string, unknown>) {
    if (!proposal) return null;
    const next = await relay<Proposal>(`${PROPOSALS}/${proposal.id}`, {
      method: "PATCH",
      body: JSON.stringify(fields),
    });
    setProposal(next);
    return next;
  }

  /** The hand edits saved, as the next version: what is sent is what is stored. */
  /** The fields as shown, or with `over` them, stored as the next version when they differ. */
  async function save(over?: Partial<Writing>) {
    if (!letter || !edit) return;
    const next = { ...edit, ...over };
    if (
      next.subject === letter.subject &&
      next.body === letter.cover_letter_markdown
    )
      return;
    if (over) setEdit(next);
    await patch({
      subject: next.subject,
      cover_letter_markdown: next.body,
      version_id: letter.version_id,
    });
  }

  /** The next version: an email's `senderId` is the mailbox whose name it is signed with. */
  async function write(senderId?: string) {
    if (!ready) return;
    setError(null);
    setRun({ generationId: "", label: "Starting the writer", percent: 1 });
    try {
      const queued = await relay<{ id: string; proposal_id: string }>(
        `${PROPOSALS}/generate`,
        {
          method: "POST",
          body: JSON.stringify({
            job_id: jobId,
            kind,
            profile_id: profileId || null,
            proposal_id: proposal?.id ?? null,
            based_on_id: letter?.version_id ?? null,
            // The fields as they are now: a revision builds on the hand edits too.
            current: letter
              ? {
                  subject: edit?.subject ?? letter.subject,
                  cover_letter_markdown:
                    edit?.body ?? letter.cover_letter_markdown,
                  answers: letter.answers,
                }
              : null,
            instruction: instruction.trim() || null,
            references,
            mailbox_id: kind === "email" ? senderId || null : null,
          }),
        },
      );
      void follow(queued.id, queued.proposal_id);
    } catch (e) {
      setRun(null);
      setError(message(e, "Could not start the writer."));
    }
  }

  async function stop() {
    if (!run?.generationId) return;
    await stopGeneration(run.generationId, relay).catch((e) =>
      setError(message(e, "Could not stop the writer.")),
    );
  }

  async function regenAnswer(index: number) {
    if (!letter || regenning !== null) return;
    setRegenning(index);
    setError(null);
    try {
      const result = await relay<{ answer: string }>(
        `${PROPOSALS}/${letter.id}/answer`,
        {
          method: "POST",
          body: JSON.stringify({
            question_index: index,
            version_id: letter.version_id,
          }),
        },
      );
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
    references,
    setReferences,
    run,
    error,
    arrived,
    ready,
    regenning,
    portalUrl,
    edit,
    setEdit,
    edited,
    refresh,
    patch,
    save,
    write,
    stop,
    regenAnswer,
  };
}
