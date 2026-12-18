import { LoaderCircle, Mail } from "lucide-react";
import { useState } from "react";

import { ApiError, getSettings } from "@/lib/api";
import { relay } from "@/lib/api-relay";
import type { FoundEmail } from "@/lib/client-finder";

import { CopyButton } from "./Copy";

const FIND = "/api/v1/shared/email-finder/find";

type Problem = { text: string; settings: string | null };

const STATUS = {
  verified: { label: "Verified", why: "checked" },
  likely: {
    label: "Likely",
    why: "the company's address pattern, not checked",
  },
} as const;

/** Who to find: a LinkedIn profile (for the contact services), a name and company domain (for our own finder). */
export interface Person {
  linkedin: string | null;
  name: string;
  domain: string;
}

/** Our own finder needs a first and last name and the company's domain. */
export function findable(person: Person): boolean {
  return Boolean(
    person.linkedin || (person.domain && person.name.trim().includes(" ")),
  );
}

/**
 * A person's emails. What anyone on the team already found comes with the
 * posting (`known`); otherwise one click runs the server's finder: our own
 * (a published address, or the company's address pattern), then the user's free keys.
 */
export function useEmails(person: Person, known: FoundEmail[]) {
  const [mine, setMine] = useState<FoundEmail[] | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const emails = known.length ? known : (mine ?? []);

  const find = async () => {
    if (!findable(person)) return;
    setBusy(true);
    setNote("");
    setProblem(null);
    try {
      const out = await relay<{ emails: FoundEmail[]; note: string }>(FIND, {
        method: "POST",
        body: JSON.stringify({
          linkedin_url: person.linkedin,
          name: person.name,
          domain: person.domain,
        }),
      });
      setMine(out.emails);
      setNote(out.note);
    } catch (e) {
      // 409: no keys yet, so the message opens Settings.
      const settings =
        e instanceof ApiError && e.status === 409
          ? `${(await getSettings()).portalUrl}/settings?tab=email-finder`
          : null;
      setProblem({
        text: e instanceof Error ? e.message : "Could not reach PhoeniX.",
        settings,
      });
    } finally {
      setBusy(false);
    }
  };

  return { emails, note, problem, busy, find };
}

export function EmailButton({
  busy,
  onFind,
}: {
  busy: boolean;
  onFind: () => void;
}) {
  return (
    <button
      type="button"
      className="icon cl-mail"
      onClick={onFind}
      disabled={busy}
      aria-label="Find their email"
      title="Find their email: their company's address pattern first, then your email services"
    >
      {busy ? <LoaderCircle className="spin" /> : <Mail />}
    </button>
  );
}

export function EmailList({
  emails,
  note,
  problem,
}: {
  emails: FoundEmail[];
  note: string;
  problem: Problem | null;
}) {
  if (emails.length) {
    return (
      <ul className="cl-emails">
        {emails.map((found, index) => (
          <li
            key={found.address}
            style={{ animationDelay: `${index * 40}ms` }}
            title={`${found.kind === "work" ? "Work" : "Personal"} email · ${STATUS[found.status ?? "verified"].why} · ${found.service}`}
          >
            <a className="cl-addr" href={`mailto:${found.address}`}>
              {found.address}
            </a>
            <span className="cl-kind" data-status={found.status ?? "verified"}>
              {STATUS[found.status ?? "verified"].label}
            </span>
            <span className="cl-src">{found.service}</span>
            <CopyButton text={found.address} label={`Copy ${found.address}`} />
          </li>
        ))}
      </ul>
    );
  }
  if (problem) {
    return (
      <p className="cl-note" data-problem="true">
        {problem.settings ? (
          <a href={problem.settings} target="_blank" rel="noreferrer">
            {problem.text}
          </a>
        ) : (
          problem.text
        )}
      </p>
    );
  }
  return note ? <p className="cl-note">{note}</p> : null;
}
