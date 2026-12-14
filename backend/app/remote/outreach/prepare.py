"""Preparing one contact: the company found and researched, the resume fitted, the email drafted.

One ``Generation`` per contact on the shared worker queue, fed a few at a time
by ``loop.py`` so a long list never starves anyone's other work. Research is
per company: the company row is locked while it is read, so a second contact
at the same company waits and reuses it instead of paying for it again.

The resume is the list's base resume fitted to the research in one small call
(``autoapply.tailor.fit``): the summary, skill order and a few bullets, never a
new fact. It is saved as a tailored resume, so it opens, edits, exports and
upgrades like any other. A company keeps one: research again rewrites it in place.

Nothing is flushed until the last progress event has gone out. A flush writes
the generation row too, which locks it for the rest of this transaction, and
``emit_now`` updates that row from its own connection: it would wait forever.
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ids import uuid7
from app.core.timezone import utc_now
from app.llm.factory import get_provider
from app.llm.provider import LLMError
from app.models.enums import GenerationStatus, LLMProvider, OutreachStatus, ResumeStatus
from app.models.generation import Generation
from app.models.outreach import OutreachCompany, OutreachContact, OutreachList
from app.models.resume import BaseResume, TailoredResume
from app.models.user import UserSettings
from app.remote.autoapply.services import Metered
from app.remote.autoapply.tailor import fit
from app.remote.outreach import draft
from app.remote.outreach.research import brief, research
from app.remote.outreach.site import homepage
from app.remote.resume.document import Resume
from app.remote.resume.parser import ResumeMarkdownError, parse
from app.remote.resume.renderer import render_plain_text, render_resume_markdown
from app.services.generation import emit, emit_now, job_description_hash

RESEARCH_KEEPS = timedelta(days=30)


def company_key(contact: OutreachContact) -> str:
    """Who the company is: the address's domain, else the website's, else the name on the list."""
    if contact.domain:
        return contact.domain
    if contact.website and (host := urlsplit(contact.website).hostname):
        return host.lower().removeprefix("www.")
    if name := " ".join(contact.company_name.lower().split()):
        return f"name:{name}"
    return ""


async def run_outreach_generation(session: AsyncSession, generation: Generation) -> None:
    payload = generation.input or {}
    contact = await session.get(OutreachContact, uuid.UUID(payload["contact_id"]))
    if contact is None or contact.user_id != generation.user_id:
        raise LLMError("CONTACT_NOT_FOUND", "This contact is no longer on the list.")
    listing = await session.get(OutreachList, contact.list_id)
    base = await session.get(BaseResume, listing.base_resume_id) if listing.base_resume_id else None
    if base is None:
        raise LLMError("NO_RESUME", "Choose the resume this list sends, then try again.")
    key = company_key(contact)
    if not key:
        raise LLMError(
            "NO_COMPANY",
            "A personal address, and the row names no company. Add the company's website, then try again.",
        )

    user_id = generation.user_id
    settings = await session.get(UserSettings, user_id)
    generation.provider = settings.default_provider if settings else LLMProvider.ANTHROPIC
    generation.prompt_version = draft.VERSION
    # Search on the low-cost search model, the light fit on fast, the writing on heavy.
    searcher = Metered(await get_provider(session, user_id, "search"), user_id)
    fitter = Metered(await get_provider(session, user_id, "fast"), user_id)
    writer = Metered(await get_provider(session, user_id, "heavy"), user_id)
    generation.model = writer.model

    company = await _locked_company(session, user_id, key, contact.company_name)
    if payload.get("research") or _stale(company):
        await _phase(generation, "site", "Finding the website", 10)
        page = await homepage(contact.website or company.website, contact.domain)
        await _phase(generation, "research", f"Researching {company.name or key.removeprefix('name:')}", 25)
        record, _ = await research(searcher, name=company.name or contact.company_name, domain=contact.domain, page=page)
        company.research, company.name, company.website = record, record["name"], record["website"]
        company.researched_at = utc_now()

    await _phase(generation, "resume", "Fitting your resume", 60)
    tailored, resume = await _fitted(session, fitter, generation, base, contact, company)

    await _phase(generation, "draft", "Writing the email", 80)
    subject, body, _ = await draft.write(
        writer,
        contact={
            "first_name": "" if contact.is_role_address else contact.first_name,
            "is_role_address": contact.is_role_address,
            "job_title": contact.job_title,
        },
        company=company.research,
        resume=resume,
        angle=listing.angle,
    )

    for meter in (searcher, fitter, writer):
        for call in meter.calls:
            call.generation_id = generation.id
            session.add(call)
            generation.total_cost_usd_micros += call.cost_usd_micros
    if await _stopped(session, generation):
        return

    # The resume row first: with no relationship between them, the flush would not order it.
    await session.flush()
    contact.company_id, contact.tailored_resume_id = company.id, tailored.id
    contact.subject, contact.body = subject, body
    contact.status, contact.problem = OutreachStatus.READY, ""
    generation.result_kind, generation.result_id = "outreach_contact", contact.id
    generation.status = GenerationStatus.SUCCEEDED
    generation.progress_percent = 100
    generation.finished_at = utc_now()
    await session.flush()
    await emit(session, generation.id, "complete", {"result_kind": "outreach_contact", "result_id": str(contact.id)})


async def _locked_company(session: AsyncSession, user_id: uuid.UUID, key: str, name: str) -> OutreachCompany:
    await session.execute(
        insert(OutreachCompany)
        .values(user_id=user_id, key=key, name=name.strip())
        .on_conflict_do_nothing(index_elements=["user_id", "key"])
    )
    # Held until the job commits: a contact at the same company waits, then reuses the research.
    return await session.scalar(
        select(OutreachCompany)
        .where(OutreachCompany.user_id == user_id, OutreachCompany.key == key)
        .with_for_update()
    )


def _stale(company: OutreachCompany) -> bool:
    return not company.research or company.researched_at is None or (
        utc_now() - company.researched_at > RESEARCH_KEEPS
    )


async def _fitted(
    session: AsyncSession,
    fitter: Metered,
    generation: Generation,
    base: BaseResume,
    contact: OutreachContact,
    company: OutreachCompany,
) -> tuple[TailoredResume, Resume]:
    """The base resume fitted to the company: reused while the research is the same."""
    text = brief(company.research)
    digest = job_description_hash(text)
    same = await session.scalar(
        select(TailoredResume).where(
            TailoredResume.base_resume_id == base.id,
            TailoredResume.job_description_hash == digest,
            TailoredResume.status != ResumeStatus.DRAFT,
        )
    )
    if same is not None:
        # Fitted already for this company - and perhaps edited since by the user.
        return same, _parsed(same.content_markdown)

    original = _parsed(base.content_markdown)
    title = base.target_title or original.header.title
    resume = await fit(fitter, original, title, company.name, text)
    current = await session.get(TailoredResume, contact.tailored_resume_id) if contact.tailored_resume_id else None
    row = current if current is not None and current.base_resume_id == base.id else None
    if row is None:
        # Its id now, not at a flush: see the module's note on flushing.
        row = TailoredResume(id=uuid7(), user_id=base.user_id, base_resume_id=base.id, job_source="outreach")
        session.add(row)
    row.display_name = f"{company.name or 'Company'} — outreach"[:200]
    row.company_name, row.job_title, row.job_url = company.name, title, company.website or None
    row.job_description_text, row.job_description_hash = text, digest
    row.content_markdown = render_resume_markdown(resume)
    row.content_text = render_plain_text(resume)
    row.status, row.generation_id = ResumeStatus.FINAL, generation.id
    return row, resume


def _parsed(markdown: str) -> Resume:
    try:
        return parse(markdown)
    except ResumeMarkdownError as exc:
        raise LLMError("RESUME_UNREADABLE", f"The resume could not be read: {exc}") from exc


async def _phase(generation: Generation, phase: str, label: str, percent: int) -> None:
    await emit_now(generation.id, "phase", {"phase": phase, "label": label, "percent": percent})


async def _stopped(session: AsyncSession, generation: Generation) -> bool:
    """Whether the user paused it, checked under a lock so a pause and a save never cross."""
    status = await session.scalar(
        select(Generation.status).where(Generation.id == generation.id).with_for_update()
    )
    return status is GenerationStatus.CANCELLED
