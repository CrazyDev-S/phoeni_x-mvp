import {
  ChevronDown,
  ExternalLink,
  FileSignature,
  FolderSearch,
  LoaderCircle,
  Mail,
  MessageCircleQuestion,
  PenLine,
  RotateCcw,
  Sparkles,
  Square,
  WandSparkles,
} from "lucide-react";
import { useEffect, useRef } from "react";

import { CopyButton } from "./Copy";
import { MailSend } from "./MailSend";
import { useMail } from "./useMail";
import { terms, useWriter, versionLabel, type Kind } from "./useWriter";

const PROMPT: Record<Kind, { first: string; revise: string }> = {
  proposal: {
    first: "Optional: what to lead with. A link here is read first.",
    revise: "What to change: shorter, lead with the multiplayer build…",
  },
  email: {
    first:
      "Optional: who it's to and what to lead with, e.g. To Irene, irene@acme.com",
    revise: "What to change: punchier subject, warmer hook…",
  },
};

/**
 * The proposal and email writer, on the watch card under the related
 * portfolio: one row until opened, then the draft to copy into Upwork's form,
 * revisions by instruction, and the picks above it cited. An email can be
 * edited by hand and sent from here, from the user's own mailbox.
 */
export function Writer({
  jobId,
  open,
  onOpen,
  emailAsked,
  now,
}: {
  jobId: string;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Bumped when the client row asks to email them: the writer turns to Email. */
  emailAsked: number;
  now: number;
}) {
  const w = useWriter(jobId);
  const m = useMail(jobId, w);
  const box = useRef<HTMLTextAreaElement>(null);
  const email = w.kind === "email";
  const busy = Boolean(w.run);
  const { setKind } = w;
  useEffect(() => {
    if (emailAsked) setKind("email");
  }, [emailAsked, setKind]);
  const write = () => void w.write(m.senderId);

  /** A question the writer asked, into the instruction to answer. */
  const answer = (question: string) => {
    w.setInstruction(
      (text) => `${text.trimEnd()}${text.trim() ? "\n\n" : ""}${question}\n→ `,
    );
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  return (
    <div className="tool">
      <button
        type="button"
        className="row"
        data-running={busy}
        data-quiet={Boolean(w.letter)}
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        title={
          open
            ? "Hide the writer"
            : email
              ? "Write an email to the client"
              : "Write the proposal"
        }
      >
        {busy ? (
          <LoaderCircle className="spin teal" />
        ) : (
          <PenLine className="teal" />
        )}
        <span className="row-title">
          {w.run?.label ?? (email ? "Email" : "Proposal")}
        </span>
        <span className="row-meta">
          {w.run
            ? `${Math.round(w.run.percent)}%`
            : w.active
              ? versionLabel(w.active)
              : w.proposal === undefined
                ? ""
                : "Write"}
        </span>
        <ChevronDown className="row-chev" data-open={open} />
      </button>

      {w.error && !open && <p className="row-error">{w.error}</p>}

      {open && (
        <div className="fold wr">
          <div className="wr-top">
            <div
              className="seg"
              data-kind={w.kind}
              role="group"
              aria-label="What to write"
            >
              <button
                type="button"
                aria-pressed={!email}
                disabled={busy}
                onClick={() => w.setKind("proposal")}
              >
                <FileSignature />
                Proposal
              </button>
              <button
                type="button"
                aria-pressed={email}
                disabled={busy}
                onClick={() => w.setKind("email")}
              >
                <Mail />
                Email
              </button>
            </div>
            {w.proposal && w.portalUrl && (
              <a
                className="icon"
                href={`${w.portalUrl}/freelancing/proposals/${w.proposal.id}`}
                target="_blank"
                rel="noreferrer"
                aria-label="Edit in the portal"
                title="Edit in the portal"
              >
                <ExternalLink />
              </a>
            )}
          </div>

          {w.proposal === undefined ? (
            <div className="wr-skel" aria-busy />
          ) : (
            <>
              {w.letter && (
                <div
                  className="wr-out"
                  key={w.letter.version_id ?? "letter"}
                  data-arrived={w.arrived}
                >
                  {email && w.edit ? (
                    <>
                      <section className="piece">
                        <header className="piece-head">
                          <label className="piece-title" htmlFor="wr-subject">
                            Subject
                          </label>
                          {w.edit.subject && (
                            <CopyButton
                              text={w.edit.subject}
                              label="Copy the subject"
                            />
                          )}
                        </header>
                        <input
                          id="wr-subject"
                          className="piece-input"
                          value={w.edit.subject}
                          maxLength={300}
                          disabled={busy}
                          onChange={(e) =>
                            w.setEdit({ ...w.edit!, subject: e.target.value })
                          }
                        />
                      </section>
                      <section className="piece" data-lead>
                        <header className="piece-head">
                          <label className="piece-title" htmlFor="wr-body">
                            {["Email", w.active && versionLabel(w.active)]
                              .filter(Boolean)
                              .join(" · ")}
                          </label>
                          <CopyButton
                            text={w.edit.body}
                            label="Copy the email"
                            rich
                          />
                        </header>
                        <textarea
                          id="wr-body"
                          className="piece-area"
                          value={w.edit.body}
                          disabled={busy}
                          onChange={(e) =>
                            w.setEdit({ ...w.edit!, body: e.target.value })
                          }
                        />
                        {w.edited && (
                          <p className="piece-note">
                            Edited by hand: saved as the next version when it
                            goes, and Revise builds on it.
                          </p>
                        )}
                      </section>
                    </>
                  ) : (
                    <Piece
                      title={[
                        email ? "Email" : "Cover letter",
                        w.active && versionLabel(w.active),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      text={w.letter.cover_letter_markdown}
                      copy={email ? "Copy the email" : "Copy the cover letter"}
                      note={terms(w.letter)}
                      rich={email}
                      lead
                    />
                  )}
                  {w.answers.map((a, i) => (
                    <Piece
                      key={i}
                      title={`Q${i + 1}. ${a.question}`}
                      text={a.answer}
                      copy={`Copy answer ${i + 1}`}
                      onRegen={() => void w.regenAnswer(i)}
                      regenning={w.regenning === i}
                    />
                  ))}
                </div>
              )}

              {email && w.letter && (
                <MailSend
                  m={m}
                  writing={w.edit}
                  emails={w.proposal?.emails ?? []}
                  portalUrl={w.portalUrl}
                  busy={busy}
                  now={now}
                />
              )}

              {w.questions.length > 0 && !busy && (
                <div className="wr-asks">
                  <p className="wr-asks-title">
                    <MessageCircleQuestion />
                    The writer asks
                  </p>
                  {w.questions.map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="wr-ask"
                      onClick={() => answer(q)}
                      title="Answer it in the next instruction"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}

              <div className="wr-compose">
                {!w.letter && w.profiles.length > 0 && (
                  <label className="wr-as">
                    <span>Write as</span>
                    <select
                      value={w.profileId}
                      onChange={(e) => w.setProfileId(e.target.value)}
                      disabled={busy}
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
                {/* An email is signed with its sender's name: picked before it is written. */}
                {!w.letter &&
                  email &&
                  m.mailboxes &&
                  m.mailboxes.length > 0 && (
                    <label className="wr-as">
                      <span>From</span>
                      <select
                        value={m.senderId}
                        onChange={(e) => void m.chooseSender(e.target.value)}
                        disabled={busy}
                      >
                        {!m.senderId && (
                          <option value="">No mailbox yet</option>
                        )}
                        {m.mailboxes.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name ? `${b.name} · ${b.email}` : b.email}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                <textarea
                  ref={box}
                  rows={2}
                  value={w.instruction}
                  onChange={(e) => w.setInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) write();
                  }}
                  disabled={busy}
                  aria-label={w.letter ? "What to change" : "What to lead with"}
                  placeholder={
                    w.letter ? PROMPT[w.kind].revise : PROMPT[w.kind].first
                  }
                />

                {w.references.length > 0 && !busy && (
                  <p
                    className="wr-picks"
                    title="Picked above. The draft aims at these as the target, never as your own work."
                  >
                    <FolderSearch />
                    <span>
                      Uses {w.references.length} portfolio link
                      {w.references.length === 1 ? "" : "s"}:{" "}
                      {w.references.map((r) => r.name).join(", ")}
                    </span>
                    <button
                      type="button"
                      className="link"
                      onClick={() => w.setReferences([])}
                    >
                      Clear
                    </button>
                  </p>
                )}

                {w.run ? (
                  <div className="wr-run">
                    <span className="wr-bar">
                      <span
                        style={{ width: `${Math.max(3, w.run.percent)}%` }}
                      />
                    </span>
                    <button
                      type="button"
                      className="icon"
                      onClick={() => void w.stop()}
                      disabled={!w.run.generationId}
                      aria-label="Stop writing"
                      title="Stop writing"
                    >
                      <Square />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="go"
                    disabled={!w.ready}
                    onClick={write}
                  >
                    {w.letter ? <WandSparkles /> : <Sparkles />}
                    {w.letter
                      ? "Revise"
                      : email
                        ? "Write email"
                        : "Write proposal"}
                  </button>
                )}
              </div>

              {w.error && <p className="row-error">{w.error}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** One piece as it is pasted, with its copy button. */
function Piece({
  title,
  text,
  copy,
  note,
  rich,
  lead,
  onRegen,
  regenning,
}: {
  title: string;
  text: string;
  copy: string;
  note?: string;
  rich?: boolean;
  lead?: boolean;
  onRegen?: () => void;
  regenning?: boolean;
}) {
  return (
    <section className="piece" data-lead={lead}>
      <header className="piece-head">
        <span className="piece-title" title={title}>
          {title}
        </span>
        {onRegen && (
          <button
            type="button"
            className="icon"
            onClick={onRegen}
            disabled={regenning}
            aria-label="Regenerate this answer"
            title="Regenerate this answer"
          >
            <RotateCcw className={regenning ? "spin" : undefined} />
          </button>
        )}
        {text && <CopyButton text={text} label={copy} rich={rich} />}
      </header>
      {text ? (
        <p className="piece-text">{text}</p>
      ) : (
        <p className="piece-text dim">Not yet written.</p>
      )}
      {note && <p className="piece-note">{note}</p>}
    </section>
  );
}
