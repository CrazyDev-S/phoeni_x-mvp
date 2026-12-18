"""The proposal writer: what the model is told, what it is given, what it returns.

Each kind has its own method, loaded verbatim as a cached system prefix,
and its own contract after it. A cover letter runs the Proposal Agent Instruction,
``prompts/proposal_generator_v2.md`` (the user's v1 method merged with their
follow-up brief and their example letter), with ``CONTRACT``. An email to the client runs ``prompts/email_writer_v1.md``
(greeting, hook, intro, close) with ``EMAIL_CONTRACT``. Both contracts adapt
the method to an editor where every instruction produces one new version, and
hold the writing to the freelancer's real work.

The bid is not the model's: it comes from the posting's range and the
profile's rate (``bid``), and the connects from the posting (``connects``).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from urllib.parse import urlsplit

from app.freelancing.profile_import import _clip as clip
from app.freelancing.profile_writer import material_text
from app.freelancing.proposals.research import Page
from app.freelancing.upwork_text import from_markdown
from app.llm.provider import SystemBlock
from app.llm.schemas import array, obj, one_of, strings, text
from app.models.enums import FreelanceJobType, LLMProvider, ProposalKind
from app.models.freelancing import FreelanceJob, FreelancerProfile
from app.schemas.freelancing import ProfileMaterial

PROMPTS = Path(__file__).resolve().parents[3] / "prompts"
METHOD = {
    ProposalKind.PROPOSAL: PROMPTS / "proposal_generator_v2.md",
    ProposalKind.EMAIL: PROMPTS / "email_writer_v1.md",
}
VERSION = {ProposalKind.PROPOSAL: "prompt-v2", ProposalKind.EMAIL: "email-v1"}

# The model that writes, by the user's AI provider: the user's own choice for
# proposals and emails, kept whatever the Settings heavy model is.
MODEL = {LLMProvider.ANTHROPIC: "claude-sonnet-4-6", LLMProvider.OPENAI: "gpt-4.1"}

CONTRACT = """\
═══════════════════════════════════════════════════════════════
  HOW THIS RUNS HERE: the proposal editor's contract
═══════════════════════════════════════════════════════════════

The method above runs inside a freelancer's proposal editor, one
request at a time. Each request is one Upwork posting and one
instruction; each reply becomes one new version of the proposal,
which the freelancer reviews, refines with another instruction,
or saves and sends. These rules adapt the method to that.

1. Voice. You write as the freelancer, in the first person, from
   their profile in <freelancer>, to the client who posted
   <posting>. The profile supplies the facts and the posting
   decides which of them matter: a tool or skill this posting
   does not use stays out of the letter, the one-clause general
   stack included. Sign off with the name in <freelancer>; with
   no name, "Best," stands alone.

2. The read. Answer the method's four detective questions before
   you write and put the answers in `read`. They are for the
   freelancer, so they can see why the letter says what it says;
   the letter never states them.

3. The freelancer's work. The spike is always the freelancer's
   own experience, written in the first person as work they did.
   - A named project is one in <freelancer> (portfolio, overview,
     notes, work history) or one the instruction names or links as
     the freelancer's own. Write it at the method's full depth,
     under its own name. With a URL: 💯 **Name** (site). Without a
     URL: 💯 **Name** alone. Pick the project closest to the
     client's domain, stack and core problem.
   - When no named project fits, or there is no profile, write the
     spike from the freelancer's accumulated experience: the
     domain, the kind of product, the constraint they know how to
     solve, written as work they did (not a plan). One clause of
     the stated background (years, platforms, product type) stands
     behind it.
   - When the material gives nothing at all, the spike becomes the
     method's plan for this build, written as how you would build
     it, not as past work.
   - Never claim a client name, employer, metric or outcome the
     material does not state.
   Say which you did in `spike`.

   The virtual name. A virtual name stands in for a portfolio, so
   it is used only when the letter has no portfolio to name: the
   request has no <reference_products> and the spike is not a
   named project. Then the spike (an unnamed project, the
   accumulated experience or the plan) gets a vivid brand-style
   virtual name: 💯 **Name**. When the freelancer picked any
   reference product, or the spike is a named project, nothing in
   the letter or the answers gets an invented name: the spike is
   told without one ("The pipeline I'd build for you..."), and
   the 💯 goes only to the real portfolios.

4. The letter is finished. It is pasted into Upwork as it
   stands, so it is written to win, never to hedge. It never says
   what the freelancer has not done or has not shipped, never
   explains or apologises for a missing project, and never holds
   a bracketed placeholder or a note to the freelancer. A fact
   the material lacks is left out, along with the sentence that
   needed it. What would make the letter stronger goes in
   `questions`, never in the letter.

5. The price. <bid> is what the freelancer bids. The letter names
   no rate unprompted. When the posting asks for a quote, a rate,
   a price or a milestone plan, the letter states the figure in
   <bid> plainly, once. With no <bid>, the figure is left out.

6. Project URLs. A link in the instructions is the method's
   project. The editor fetches it before you run and gives you the
   page text in <researched_pages>, with `built_with` when the
   page's code shows its stack; a page that could not be read
   says why. Research only what you are given there, and never
   claim to have read a page you were not given.

7. Reference products. <reference_products> are live products the
   freelancer picked for this letter: other companies' products
   that show what this client is building. The editor has read
   each one, and its page is given as a <product> with its name
   and `site` (one that could not be read says why). Research
   them as you would a project URL (stack, product category,
   constraints, tone). They are the bar this build is held to:
   they show the client that the freelancer sees exactly what
   done looks like.
   - The freelancer picked every one for this letter, so every
     one is named once, as a portfolio (💯 **Name** (site)),
     inside the sentence where it earns its place: the closest one
     where the spike aims at the specific thing it visibly does
     that this client wants, the others where they set the feel,
     the flow or the quality bar this build has to hit. Beyond
     three, the rest share one clause.
   - Each is the standard the build meets, never a weaker tool
     this build beats, a gap it falls short of, or what this
     client is not building.
   - Never a sentence that only describes another product, never
     "here are some references".
   - All you say of a product comes from its page. An unread one
     is named with nothing claimed about it.
   - They are other companies' products. Nothing says or implies
     the freelancer built, designed or worked on them (never "my
     experience at", "I built", "I worked on"), and they never
     count as the freelancer's project in rule 3.
   On a revision, the letter cites only the ones listed.

8. Revisions. When the request carries <current_version>, the
   instruction revises it: change what the instruction asks and
   keep everything else word for word. The current version is
   what the editor holds now, including the freelancer's own
   edits; keep their wording unless the instruction asks for a
   change. An instruction to start over writes from the posting
   and the profile, not from the current version.
   <earlier_instructions> led to the current version, oldest
   first, and still apply unless the new instruction overrides
   them. With no current version, write the first draft; an empty
   instruction means "write the proposal".

9. Screening questions. Answer each question in
   <screening_questions>, in order, in the same voice, tone and
   emphasis as the letter, with no greeting or sign-off: short,
   specific, first person, grounded in the profile. A question
   about rate or price is answered from <bid>. The reference
   products back the answers wherever one sharpens one (the
   quality bar, the feel, how a hard part is done): named as a
   portfolio, as the bar, never as the freelancer's own.
   - A question asking for work examples, process or approach is
     answered from the spike project (rule 3): describe what was
     done in that project, with the same specificity, as lived
     experience. Write the full answer — no placeholder for a
     description of work you already wrote in the spike.
   - A bracketed placeholder [like this] is used only when the
     question demands something the writer genuinely cannot
     supply: a specific live URL the client must visit, a date,
     or the freelancer's real-time availability. Nothing else
     gets a placeholder. Placeholders belong in answers only,
     never in the letter.

10. Questions for the freelancer. `questions` holds at most two
   short questions whose answers would make the next version
   stronger: mostly the real project, figure or link the spike
   needed and did not have. The freelancer answers them in their
   next instruction. Empty when the material was enough.

11. Links. Beside a portfolio that has a URL, write only its site.
   When its full link is longer than the site, the editor adds it
   at the end of the letter, or of the answer, by itself: never
   write that list. A virtual project with no URL is written as
   💯 **Name** with no brackets after it.

12. Output. Reply with the JSON object the schema describes and
   nothing else. `cover_letter` is the text pasted into Upwork's
   cover letter box, from the greeting to the sign-off: paragraphs
   separated by blank lines, bold (**like this**) the only markup.
   It stays under 4,000 characters, spaces included.
   `change_note` takes the place of any remark to the freelancer.
"""


EMAIL_CONTRACT = """\
═══════════════════════════════════════════════════════════════
  HOW THIS RUNS HERE: the email editor's contract
═══════════════════════════════════════════════════════════════

The method above runs inside a freelancer's email editor, one
request at a time. Each request is one Upwork posting, whose
client the freelancer has found a contact for, and one
instruction; each reply becomes one new version of the email,
which the freelancer reviews, refines with another instruction,
or saves and sends. These rules adapt the method to that.
Everything else in it applies unchanged.

1. Voice. You write as the freelancer, in the first person, from
   their profile in <freelancer>, to the client who posted
   <posting>. Sign with the full name in <freelancer>, or
   [Your name] when it has none.

2. The recipient. The instruction may name the person, the
   company or the contact address ("to Irene, irene@acme.com").
   Greet the name the instruction or the posting gives. An
   address whose local part is plainly a first name (irene@,
   irene.smith@) gives that name. A role address (hello@, info@,
   jobs@) gives none, though its domain may name the company.
   Never guess a name.

3. The read. Answer the method's questions before you write and
   put four of them in `read`: what worries them (`fear`), the
   anchor, the outcome and the mirror. They are for the
   freelancer, so they can see why the email says what it says;
   the email never states them.

4. The intro is matched to this build and true. The email goes
   to a real client who will hire on it.
   - The title and the skills are the best match for this
     posting. From the material when it has them, choosing the
     ones closest to the anchor. With no profile, or when the
     material holds none, take the title the posting is hiring
     for and the two to four skills it centres on, stated as what
     the freelancer works with.
   - Every fact about the freelancer's past (the company, the
     years, what was built there, any figure or outcome) comes
     from <freelancer>, the instruction or <researched_pages>.
     Never invent one, and never stretch one past what the
     material says. The most recent company is the role whose
     dates end in "Present", else the one with the latest end
     date, unless the instruction names another.
   - When the material gives no latest company, leave out the
     company, the years and the proof sentence: the intro is the
     title and the skills, and the approach paragraph carries the
     proof, framed as how the freelancer would build it, never as
     work already shipped. A missing fact is left out, never
     written as a bracketed placeholder.
   - The opening courtesy is honest: never claim a referral, a
     mutual contact, a past conversation or that the client asked
     to be contacted.
   Say what the intro leads with in `lead`.

5. Links. A link in the instruction (a project, a portfolio page,
   the client's own site) is fetched before you run, and its text
   is in <researched_pages>, with `built_with` when the page's
   code shows its stack; a page that could not be read says why.
   Use only what you are given there, and never claim to have
   read a page you were not given.

6. Reference products. <reference_products> are live products the
   freelancer picked for this email: other companies' products
   that show what this client is building. The editor has read
   each one, and its page is given as a <product> with its name
   (one that could not be read says why). Study them for their
   stack, product category, constraints and tone: they let the
   client picture the result before it exists.
   They are the target, never the proof.
   - The approach aims at the closest one: it is named, with its
     link, once, in the sentence that says what it visibly does
     that this client wants, the constraint that makes that hard,
     and how this build gets there.
   - The others are named without links, together in one clause,
     and only where they sharpen something this client must
     decide or this build must hit. A pick that adds nothing for
     this client stays out of the email.
   - Never a sentence that only describes another product, never
     a list of links, never "here are some references".
   - All you say of a product comes from its page. An unread one
     is named with nothing claimed about it.
   - They are other companies' products. The email never says or
     implies the freelancer built, designed or worked on them,
     and they are never the intro's proof.
   On a revision, the email cites only the ones listed.

7. Revisions. When the request carries <current_version>, the
   instruction revises it: change what the instruction asks and
   keep everything else word for word. The current version is
   what the editor holds now, including the freelancer's own
   edits; keep their wording unless the instruction asks for a
   change. An instruction to start over writes from the posting
   and the profile, not from the current version.
   <earlier_instructions> led to the current version, oldest
   first, and still apply unless the new instruction overrides
   them. With no current version, write the first draft; an empty
   instruction means "write the email".

8. Questions for the freelancer. `questions` holds at most two
   short questions whose answers would make the next version
   stronger: mostly who to greet when no name was given, or the
   real latest company and years the intro had to leave out.
   The freelancer answers them in
   their next instruction. Empty when the material was enough.

9. Output. Reply with the JSON object the schema describes and
   nothing else. `subject` is the subject line, with no markup.
   `body` is the whole email from greeting to name, paragraphs
   separated by blank lines, the method's bold (**like this**)
   the only markup. No em dash (—) anywhere, and no spaced en
   dash ( – ) as a dash: use a comma, a colon, a full stop or
   brackets. `change_note` takes the place of any remark to the
   freelancer.
"""


def _system(kind: ProposalKind, contract: str) -> list[SystemBlock]:
    # Byte-frozen: nothing is interpolated, so each kind's prefix is one cache hit.
    return [SystemBlock(METHOD[kind].read_text(encoding="utf-8")), SystemBlock(contract, cache="1h")]


SYSTEM = {
    ProposalKind.PROPOSAL: _system(ProposalKind.PROPOSAL, CONTRACT),
    ProposalKind.EMAIL: _system(ProposalKind.EMAIL, EMAIL_CONTRACT),
}

_READ = obj(
    {
        "fear": text("What the client is actually afraid of, in one line."),
        "anchor": text("The specific stack, tool or feature they called out."),
        "outcome": text("The business result or experience they are chasing."),
        "mirror": text("The word or phrase they repeated or emphasised, quoted."),
    }
)
_SPIKE = obj(
    {
        "name": text("The project's name as the letter gives it."),
        "basis": one_of(
            ["profile", "instructions", "plan"],
            "profile: a project from the freelancer's material; instructions: one "
            "the instructions named or linked; plan: no real project fit, so the "
            "spike is the approach to this client's build.",
        ),
        "source": text(
            "What it was drawn from (the portfolio item, role or link), in a few "
            "words. For a plan, the reference product it is built on, else empty."
        ),
    }
)
_LEAD = obj(
    {
        "role": text("The title the intro gives the freelancer, as written."),
        "company": text("The company the intro names as the most recent one. Empty when it names none."),
        "skills": strings("The skills the intro leads with, most relevant first."),
        "basis": one_of(
            ["profile", "instructions", "posting"],
            "profile: the freelancer's material; instructions: the instruction or a "
            "page it linked; posting: no profile, or one without a latest company, so "
            "the title and skills were matched to the posting and the proof is an approach.",
        ),
    }
)
_QUESTIONS = strings("At most two questions for the freelancer. Empty when none.")
_CHANGE_NOTE = text(
    "One sentence for the freelancer. On a first draft, what the letter leads "
    "with; on a revision, what changed and what was kept."
)

ANSWER = obj({"answer": text("The answer, plain prose, no greeting or sign-off.")})

DOCUMENT = {
    ProposalKind.PROPOSAL: obj(
        {
            "read": _READ,
            "spike": _SPIKE,
            "cover_letter": text("The letter, paragraphs separated by blank lines."),
            "answers": array(
                obj({"question": text("Copied exactly."), "answer": text()}),
                "One per screening question, in order. Empty when the posting has none.",
            ),
            "questions": _QUESTIONS,
            "change_note": _CHANGE_NOTE,
        }
    ),
    ProposalKind.EMAIL: obj(
        {
            "read": _READ,
            "lead": _LEAD,
            "subject": text("The subject line."),
            "body": text("The whole email, greeting to name, paragraphs separated by blank lines."),
            "questions": _QUESTIONS,
            "change_note": _CHANGE_NOTE,
        }
    ),
}


# --- the turn -------------------------------------------------------------------


def write_turn(
    *,
    job: FreelanceJob,
    profile: FreelancerProfile | None,
    name: str | None,
    screening_questions: list[str],
    pages: list[Page],
    history: list[str],
    current: dict | None,
    instruction: str,
    bid: str | None = None,
    references: list[tuple[dict, Page | None]] | None = None,
    sign_as: str | None = None,
) -> str:
    """The request: the posting, the freelancer, what was read, the instruction.

    ``sign_as`` is an email's sender, the name its mailbox goes by: the email is
    signed with it, whatever name the profile has.

    ``pages`` are the instruction's links, which may be the freelancer's own
    work; ``references`` are the products they picked, each with its page as
    read, which never are. They stay in separate tags so the writer cannot
    take one for the other.
    """
    parts = [f"<posting>\n{posting_text(job)}\n</posting>"]
    if screening_questions:
        listed = "\n".join(f"{n}. {q}" for n, q in enumerate(screening_questions, start=1))
        parts.append(f"<screening_questions>\n{listed}\n</screening_questions>")
    parts.append(f"<freelancer>\n{_freelancer_text(profile, name, sign_as)}\n</freelancer>")
    if bid:
        parts.append(f"<bid>\n{bid}\n</bid>")
    if pages:
        parts.append("<researched_pages>\n" + "\n\n".join(_page_text(p) for p in pages) + "\n</researched_pages>")
    if references:
        listed = "\n\n".join(_reference_text(r, page) for r, page in references)
        parts.append(f"<reference_products>\n{listed}\n</reference_products>")
    if history:
        earlier = "\n\n".join(f"{n}. {t}" for n, t in enumerate(history, start=1))
        parts.append(f"<earlier_instructions>\n{earlier}\n</earlier_instructions>")
    if current is not None:
        parts.append(
            "<current_version>\n" + json.dumps(current, ensure_ascii=False, indent=1) + "\n</current_version>"
        )
    parts.append(f"<instruction>\n{instruction}\n</instruction>")
    return "\n\n".join(parts)


def answer_turn(
    *,
    job: FreelanceJob,
    question: str,
    cover_letter: str,
    references: list[dict] | None = None,
    profile: FreelancerProfile | None = None,
    name: str | None = None,
    instruction: str | None = None,
) -> str:
    """Focused context to regenerate one screening-question answer.

    Gives the writer enough to answer in the same voice as the letter — the
    posting, the cover letter, the picks and the profile — without the full
    version machinery.
    """
    parts = [f"<posting>\n{posting_text(job)}\n</posting>"]
    if cover_letter.strip():
        parts.append(f"<cover_letter>\n{cover_letter.strip()}\n</cover_letter>")
    if references:
        lines = ["<reference_products>"]
        for r in references:
            if r.get("url"):
                rname = str(r.get("name") or r["url"]).replace('"', "'")
                lines.append(f'<product url="{r["url"]}" name="{rname}" site="{site(r["url"])}" />')
        lines.append("</reference_products>")
        parts.append("\n".join(lines))
    parts.append(f"<freelancer>\n{_freelancer_text(profile, name)}\n</freelancer>")
    parts.append(f"<question>\n{question}\n</question>")
    if instruction and instruction.strip():
        parts.append(f"<instruction>\n{instruction.strip()}\n</instruction>")
    parts.append(
        "Write only the answer to <question>. Same voice, tone and emphasis as the cover "
        "letter. No greeting or sign-off. Ground the answer in the experience described "
        "in the cover letter — if the letter names a project, describe it here too. "
        "A bracketed placeholder is allowed only for a specific live URL the client must "
        "visit; write everything else in full."
    )
    return "\n\n".join(parts)


def process_answer(text_: str, links: list[tuple[str, str]] = ()) -> str:
    """Post-process a single regenerated answer the same way document() does for answers."""
    from app.freelancing.profile_import import _clip as clip_fn
    return clip_fn(from_markdown(_with_links(_undash(text_), list(links))), 8000, keep_lines=True)


def posting_text(job: FreelanceJob) -> str:
    client = job.client or {}
    lines = [f"Title: {job.title}"]
    terms = [
        _budget(job),
        job.experience_level,
        job.duration_label,
        job.workload,
    ]
    if any(terms):
        lines.append("Terms: " + " · ".join(t for t in terms if t))
    if job.category or job.subcategory:
        lines.append("Category: " + " / ".join(c for c in (job.category, job.subcategory) if c))
    if job.skills:
        lines.append("Skills: " + ", ".join(job.skills))
    facts = [
        client.get("company_name"),
        client.get("industry"),
        client.get("company_size") and f"{client['company_size']} people",
        ", ".join(c for c in (client.get("city"), client.get("country")) if c) or None,
        client.get("total_spent_display") and f"{client['total_spent_display']} spent",
        client.get("total_hires") is not None and f"{client['total_hires']} hires",
        client.get("hire_rate_percent") is not None and f"{client['hire_rate_percent']:g}% hire rate",
        client.get("feedback") is not None and f"{client['feedback']:g} rating",
        client.get("payment_verified") and "payment verified",
        client.get("member_since") and f"member since {client['member_since']}",
    ]
    if any(facts):
        lines.append("Client: " + " · ".join(str(f) for f in facts if f))
    if job.total_applicants is not None:
        lines.append(f"Proposals so far: up to {job.total_applicants}")
    lines.append(f"Description:\n{(job.description or '').strip() or '(none captured)'}")
    return "\n".join(lines)


def _budget(job: FreelanceJob) -> str | None:
    currency = job.budget_currency or "USD"
    if job.job_type is FreelanceJobType.HOURLY:
        low, high = job.hourly_min, job.hourly_max
        if low is not None and high is not None:
            return f"Hourly {float(low):g}-{float(high):g} {currency}/hr"
        if low is not None or high is not None:
            return f"Hourly {float(low if low is not None else high):g} {currency}/hr"
        return "Hourly"
    if job.job_type is FreelanceJobType.FIXED:
        return f"Fixed {float(job.budget_amount):g} {currency}" if job.budget_amount is not None else "Fixed price"
    return None


def _freelancer_text(profile: FreelancerProfile | None, name: str | None, sign_as: str | None = None) -> str:
    """The profile written as, or, with none, only the account's name to sign with.

    ``sign_as``, an email's sender, is the name either way.
    """
    signer = (sign_as or "").strip()
    if profile is None:
        lines = ["(No profile. Nothing is known of the freelancer's past work: write from the posting and the instructions alone.)"]
        if signer or (name and name.strip()):
            lines.append(f"Name: {signer or name.strip()}")
        return "\n".join(lines)
    material = ProfileMaterial.model_validate(
        {
            "title": profile.title,
            "overview": profile.overview,
            "hourly_rate": float(profile.hourly_rate) if profile.hourly_rate is not None else None,
            "skills": list(profile.skills or []),
            "portfolio": [p for p in profile.portfolio or [] if isinstance(p, dict)],
            "specialized_profiles": [p for p in profile.specialized_profiles or [] if isinstance(p, dict)],
            "work_history": profile.work_history or [],
            "education": profile.education or [],
            "raw_profile_markdown": profile.raw_profile_markdown,
        }
    )
    return f"Name: {signer or profile.name}\n{material_text(material)}"


def _page_text(page: Page, tag: str = "page", attrs: str = "", limit: int | None = None) -> str:
    stack = f' built_with="{", ".join(page.stack)}"' if page.stack else ""
    if page.problem:
        return f'<{tag} url="{page.url}"{attrs}{stack} unreadable="{page.problem}" />'
    title = f' title="{page.title}"' if page.title else ""
    return f'<{tag} url="{page.url}"{attrs}{title}{stack}>\n{page.text[:limit]}\n</{tag}>'


# A product is read for what it is and how it feels; its opening says that.
REFERENCE_CHARS = 4_000


def _reference_text(reference: dict, page: Page | None) -> str:
    name = str(reference.get("name") or reference["url"]).replace('"', "'")
    attrs = f' name="{name}" site="{site(reference["url"])}"'
    if page is None:
        return f'<product url="{reference["url"]}"{attrs} />'
    return _page_text(page, "product", attrs, REFERENCE_CHARS)


def site(url: str) -> str:
    """The address a letter shows beside a portfolio: ``https://www.a.com/x`` → ``a.com``."""
    host = urlsplit(url).hostname or url
    return host.removeprefix("www.")


# --- the reply ------------------------------------------------------------------


def document(
    kind: ProposalKind, data: dict, screening_questions: list[str], links: list[tuple[str, str]] = ()
) -> dict:
    """The reply as stored: the writing, then the writer's notes on it.

    A letter and its answers are pasted into Upwork's plain-text boxes, so the
    model's markdown is turned into the Unicode styling those boxes can show.
    An email has a subject and a body instead, and no answers.
    """
    notes = {
        "read": {k: v.strip() for k, v in data["read"].items()},
        "questions": [q.strip() for q in data["questions"] if q.strip()][:2],
        "change_note": data["change_note"].strip(),
    }
    if kind is ProposalKind.EMAIL:
        lead = data["lead"]
        return {
            "subject": clip(_undash(data["subject"]), 300),
            "cover_letter_markdown": clip(from_markdown(_undash(data["body"])), 40_000, keep_lines=True),
            "answers": [],
            "lead": {
                "role": lead["role"].strip(),
                "company": lead["company"].strip(),
                "skills": [k.strip() for k in lead["skills"] if k.strip()],
                "basis": lead["basis"].strip(),
            },
            **notes,
        }
    notes["spike"] = {k: v.strip() for k, v in data["spike"].items()}
    # The model copies a question loosely, so an answer is found by its
    # question's words, else by its place in the list it was asked in.
    replies = data["answers"]
    by_words = {_words(a["question"]): a["answer"] for a in replies if _words(a["question"])}
    answers = []
    for index, question in enumerate(screening_questions):
        fallback = replies[index]["answer"] if index < len(replies) else ""
        reply = by_words.get(_words(question), fallback).strip()
        reply = _with_links(_undash(reply), links)
        answers.append({"question": question, "answer": clip(from_markdown(reply), 8000, keep_lines=True)})
    return {
        "cover_letter_markdown": _fit(from_markdown(_with_links(_undash(data["cover_letter"]), links)).strip()),
        "answers": answers,
        **notes,
    }


def _words(question: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", question.lower()))


# The writer is told never to use a dash (the method's own text is full of
# them); the code keeps it, as the comma the dash stood for.
_DASH = re.compile(r"[ \t]*—[ \t]*|[ \t]+–[ \t]+")


def _undash(text: str) -> str:
    return re.sub(r"(?m)^, ", "", _DASH.sub(", ", text))


def portfolio_links(
    references: list[dict], urls: list[str], profile: FreelancerProfile | None
) -> list[tuple[str, str]]:
    """Every portfolio the writer may name, as (name, full link): the picks, the instruction's links, the profile's."""
    links = [(str(r.get("name") or site(r["url"])), r["url"]) for r in references]
    links += [(site(url), url) for url in urls]
    items = profile.portfolio if profile else []
    links += [(str(p.get("title") or site(p["url"])), p["url"]) for p in items or [] if isinstance(p, dict) and p.get("url")]
    return links


def _with_links(text: str, links: list[tuple[str, str]]) -> str:
    """The full link of each portfolio named by its site alone and longer than it, at the end, before the sign-off."""
    tail: list[str] = []
    for name, url in links:
        parts = urlsplit(url)
        long = parts.path.strip("/") or parts.query
        line = f"{name}: {url}"
        if long and f"({site(url)})" in text and url not in text and line not in tail:
            tail.append(line)
    if not tail:
        return text
    paragraphs = text.rstrip().split("\n\n")
    last = paragraphs[-1]
    if len(paragraphs) > 1 and last.splitlines()[0].rstrip().endswith(",") and len(last.split()) <= 6:
        return "\n\n".join([*paragraphs[:-1], "\n".join(tail), last])
    return "\n\n".join([*paragraphs, "\n".join(tail)])


# A cover letter's one length limit, which the model is told and the code keeps.
LETTER_CHARS = 4_000
_SENTENCE_END = re.compile(r"[.!?…][)\"'”’]*(?=\s)")


def _fit(letter: str) -> str:
    """The letter under ``LETTER_CHARS``, cut after its last whole sentence when it runs over."""
    if len(letter) < LETTER_CHARS:
        return letter
    head = letter[: LETTER_CHARS - 1]
    ends = [match.end() for match in _SENTENCE_END.finditer(head)]
    return head[: ends[-1] if ends else len(head)].rstrip()


# --- the bid --------------------------------------------------------------------


def bid(job: FreelanceJob, profile: FreelancerProfile | None) -> tuple[FreelanceJobType | None, float | None, str]:
    """The profile's rate kept inside the posting's range, or the posting's fixed budget."""
    rate = float(profile.hourly_rate) if profile and profile.hourly_rate is not None else None
    currency = job.budget_currency or "USD"
    if job.job_type is FreelanceJobType.HOURLY:
        low = float(job.hourly_min) if job.hourly_min is not None else None
        high = float(job.hourly_max) if job.hourly_max is not None else None
        if rate is None:
            return FreelanceJobType.HOURLY, high or low, currency
        if high is not None and rate > high:
            return FreelanceJobType.HOURLY, high, currency
        if low is not None and rate < low:
            return FreelanceJobType.HOURLY, low, currency
        return FreelanceJobType.HOURLY, rate, currency
    if job.job_type is FreelanceJobType.FIXED:
        budget = float(job.budget_amount) if job.budget_amount is not None else None
        return FreelanceJobType.FIXED, budget, currency
    return None, rate, currency


def bid_text(bid_type: FreelanceJobType | None, amount: float | None, currency: str) -> str | None:
    """The bid as the letter would quote it: "5,000 USD fixed price", "45 USD/hr"."""
    if amount is None:
        return None
    if bid_type is FreelanceJobType.HOURLY:
        return f"{amount:,g} {currency}/hr"
    if bid_type is FreelanceJobType.FIXED:
        return f"{amount:,g} {currency} fixed price"
    return f"{amount:,g} {currency}"


def connects(job: FreelanceJob) -> int | None:
    """What the posting costs to apply to, or else Upwork's usual price for its budget band."""
    known = ((job.raw or {}).get("extras") or {}).get("connects_required")
    if isinstance(known, (int, float)) and known >= 0:
        return int(known)
    if job.job_type is FreelanceJobType.FIXED and job.budget_amount is not None:
        budget = float(job.budget_amount)
        return 4 if budget < 50 else 8 if budget < 200 else 12 if budget < 600 else 16
    if job.job_type is FreelanceJobType.HOURLY:
        return 12
    return None
