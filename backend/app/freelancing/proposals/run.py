"""Write one version of a proposal, from the worker.

The first instruction writes draft 1.1 from the posting and the profile, if
one was picked; each one after it revises the version the editor holds. A
proposal row is a cover letter or an email (``Proposal.kind``), and every
version of it is written in that form. The draft lands as a
``ProposalVersion`` and in the proposal row, so the editor, the list and the
tracker all show it at once.
"""

from __future__ import annotations

import uuid

from sqlalchemy import select

from app.core.timezone import utc_now
from app.freelancing.capture import extras as job_extras
from app.freelancing.profile_import import _json_object as json_object
from app.freelancing.proposals import engine
from app.freelancing.proposals.research import Page, links, read_pages
from app.freelancing.proposals.versions import lineage, next_draft, version_label, versions
from app.freelancing.services.tracking import ensure_track, set_stage
from app.llm.factory import get_provider
from app.llm.provider import LLMError, LLMRequest
from app.llm.schemas import shape
from app.llm.streaming import streamed_turn
from app.models.enums import (
    FreelanceTrackStage,
    GenerationStatus,
    LLMProvider,
    ProposalKind,
    ProposalStatus,
)
from app.models.freelancing import (
    FreelanceJob,
    FreelancerProfile,
    Proposal,
    ProposalVersion,
)
from app.models.generation import Generation
from app.models.mail import Mailbox
from app.models.user import User, UserSettings
from app.services.generation import emit, emit_now, record_calls


async def run_proposal_generation(session, generation: Generation) -> None:
    payload = generation.input or {}
    user_id = generation.user_id

    # Postings are shared; the proposal, the profile and the track are the user's.
    job = await session.get(FreelanceJob, uuid.UUID(payload["job_id"]))
    if job is None:
        raise LLMError("JOB_NOT_FOUND", "The posting this proposal is for no longer exists.")
    proposal = await session.get(Proposal, uuid.UUID(payload["proposal_id"]))
    if proposal is None or proposal.user_id != user_id:
        raise LLMError("PROPOSAL_NOT_FOUND", "The proposal being drafted no longer exists.")
    profile = await _profile(session, user_id, payload.get("profile_id"))
    kind = proposal.kind
    email = kind is ProposalKind.EMAIL

    thread = await versions(session, proposal.id)
    based_on = next((v for v in thread if str(v.id) == payload.get("based_on_id")), None)
    instruction = str(payload.get("instruction") or "").strip()
    references = [r for r in payload.get("references") or [] if isinstance(r, dict) and r.get("url")]
    if references and based_on and not instruction:
        # Picking links and pressing Revise is the whole instruction.
        instruction = "Build on the picked reference products."
    # An email answers none of the posting's questions; those go in Upwork's form.
    questions = [] if email else job_extras(job.raw)["screening_questions"]
    # The bid is the freelancer's once set, else the engine's; the letter quotes it
    # when the posting asks for a price. An email goes outside Upwork's form, so it
    # bids nothing and costs no connects.
    bid = None
    if not email:
        computed = engine.bid(job, profile)
        bid = (
            (proposal.bid_type or computed[0], float(proposal.bid_amount), proposal.bid_currency or computed[2])
            if proposal.bid_amount is not None
            else computed
        )
    user = await session.get(User, user_id)
    # An email signs with its sender's name: the mailbox it goes from.
    sender = await session.get(Mailbox, proposal.mailbox_id) if email and proposal.mailbox_id else None

    provider = await get_provider(session, user_id, "heavy", pinned=engine.MODEL)
    settings = await session.get(UserSettings, user_id)
    generation.provider = settings.default_provider if settings else LLMProvider.ANTHROPIC
    generation.model = getattr(provider, "model", None)

    # The method researches what it cites: the instruction's links and the
    # picked products, read together.
    urls = links(instruction)
    picks = [r["url"] for r in references if r["url"] not in urls]
    read: dict[str, Page] = {}
    if urls or picks:
        label = "Reading the linked pages" if urls else "Reading the picked products"
        await emit_now(generation.id, "phase", {"phase": "research", "label": label, "percent": 8})
        read = {page.url: page for page in await read_pages(urls + picks)}

    label = f"Revising {version_label(based_on)}" if based_on else "Writing the email" if email else "Writing the proposal"
    await emit_now(generation.id, "phase", {"phase": "writing", "label": label, "percent": 15})

    response = await streamed_turn(
        provider,
        LLMRequest(
            purpose="proposal_write",
            system=engine.SYSTEM[kind],
            messages=[
                {
                    "role": "user",
                    "content": engine.write_turn(
                        job=job,
                        profile=profile,
                        name=user.display_name if user else None,
                        screening_questions=questions,
                        pages=[read[url] for url in urls],
                        references=[(r, read.get(r["url"])) for r in references],
                        history=lineage(thread, based_on),
                        current=_current(kind, payload.get("current")),
                        instruction=instruction or ("Write the email." if email else "Write the proposal."),
                        bid=engine.bid_text(*bid) if bid else None,
                        sign_as=sender.name if sender else None,
                    ),
                }
            ],
            output_schema=engine.DOCUMENT[kind],
            max_output_tokens=16_000,
            effort="medium",
            timeout_s=420.0,
        ),
        lambda event: emit_now(generation.id, event.type, event.data),
    )
    await record_calls(
        session,
        generation,
        [
            {
                "purpose": "proposal_write",
                "model": response.model,
                "latency_ms": response.latency_ms,
                "stop_reason": response.stop_reason,
                "cost_usd_micros": response.cost_usd_micros,
                **response.usage.as_dict(),
            }
        ],
    )
    if response.stop_reason == "max_tokens":
        raise LLMError("OUTPUT_TOO_LONG", f"The {kind.value} ran past the length limit. Try a narrower instruction.")
    raw = response.parsed if isinstance(response.parsed, dict) else json_object(response.text)
    if raw is None:
        raise LLMError("UNREADABLE_REPLY", f"The {kind.value} came back unreadable. Try again.")
    # The turn takes a while; the proposal may have been deleted meanwhile.
    if await session.scalar(select(Proposal.id).where(Proposal.id == proposal.id)) is None:
        raise LLMError("PROPOSAL_NOT_FOUND", "The proposal was deleted while it was being written.")

    major, minor = next_draft(thread)
    version = ProposalVersion(
        user_id=user_id,
        proposal_id=proposal.id,
        major=major,
        minor=minor,
        instruction=instruction or None,
        document={
            **engine.document(
                kind, shape(engine.DOCUMENT[kind], raw), questions, engine.portfolio_links(references, urls, profile)
            ),
            "researched": [{"url": p.url, "title": p.title, "problem": p.problem} for p in read.values()],
            "references": references,
        },
        based_on_id=based_on.id if based_on else None,
        generation_id=generation.id,
    )
    session.add(version)
    await session.flush()

    proposal.subject = version.document.get("subject", "")
    proposal.cover_letter_markdown = version.document["cover_letter_markdown"]
    proposal.answers = version.document["answers"]
    proposal.version_id = version.id
    proposal.engine_version = engine.VERSION[kind]
    proposal.generation_id = generation.id
    # Written as this profile, or as no one in particular.
    proposal.profile_id = profile.id if profile else None
    # The writer only fills what is empty, with the bid the letter quoted.
    if bid:
        bid_type, bid_amount, currency = bid
        if proposal.bid_amount is None:
            proposal.bid_type = proposal.bid_type or bid_type
            proposal.bid_amount = bid_amount
            proposal.bid_currency = proposal.bid_currency or currency
        if proposal.connects_estimate is None:
            proposal.connects_estimate = engine.connects(job)
    if proposal.status is ProposalStatus.ARCHIVED:
        proposal.status = ProposalStatus.DRAFT

    track = await ensure_track(session, user_id, job)
    if track.proposal_id is None:
        track.proposal_id = proposal.id
    if track.stage is FreelanceTrackStage.FOCUSED:
        await set_stage(session, track, FreelanceTrackStage.PROPOSAL_DRAFTED, reason="draft written", actor="engine")

    generation.result_kind = "proposal_version"
    generation.result_id = version.id
    generation.status = GenerationStatus.SUCCEEDED
    generation.progress_percent = 100
    generation.finished_at = utc_now()
    await session.flush()
    await emit(
        session,
        generation.id,
        "complete",
        {
            "result_kind": "proposal_version",
            "result_id": str(version.id),
            "proposal_id": str(proposal.id),
            "label": version_label(version),
            "needs_review": True,
            "findings": [],
            "report": None,
        },
    )


def _current(kind: ProposalKind, current: dict | None) -> dict | None:
    """The editor's writing, when it holds any: what an instruction revises.

    Given in the reply's own terms, so the model revises the fields it writes.
    """
    if not current or not str(current.get("cover_letter_markdown") or "").strip():
        return None
    if kind is ProposalKind.EMAIL:
        return {"subject": current.get("subject") or "", "body": current["cover_letter_markdown"]}
    return {"cover_letter": current["cover_letter_markdown"], "answers": current.get("answers") or []}


async def _profile(session, user_id: uuid.UUID, profile_id: str | None) -> FreelancerProfile | None:
    """The profile asked for. None means none: the writer writes from the posting alone."""
    if not profile_id:
        return None
    profile = await session.get(FreelancerProfile, uuid.UUID(profile_id))
    return profile if profile is not None and profile.user_id == user_id else None
