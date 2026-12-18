"""The outreach loop: lists prepared a few contacts at a time.

Runs beside the API, as auto apply does. Every few seconds it
1. settles contacts whose preparing run failed or was stopped,
2. gives each user's lists being prepared new runs, at most ``PER_USER`` at
   once - a list of hundreds would otherwise fill the shared worker queue and
   hold up everyone's resumes and proposals for hours.

Sending is Email's (``shared.mail.outbox``): a ready email goes into its one
outbox, and ``attachment`` is the fitted resume the extension attaches to it.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re

from sqlalchemy import exists, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionLocal
from app.models.enums import GenerationKind, GenerationStatus, OutreachStatus
from app.models.generation import Generation
from app.models.outreach import OutreachContact, OutreachList
from app.models.resume import BaseResume, TailoredResume
from app.remote.export.docx_renderer import render_docx
from app.remote.export.pdf import PdfFailed, PdfUnavailable, docx_to_pdf
from app.remote.export.profiles import ExportOptions
from app.remote.resume.parser import parse
from app.services.generation import enqueue

log = logging.getLogger("outreach")

TICK_SECONDS = 5.0
# Contacts being prepared at once per user. The worker runs three jobs; this leaves one for the rest.
PER_USER = 2
# One feeder at a time across processes, so PER_USER holds.
FEED_LOCK = 7_310_441

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PROBLEMS = {
    "NO_PROVIDER_KEY": "Add an AI provider key in Settings, then try again.",
    "BAD_CREDENTIAL": "Your AI provider refused the key in Settings. Check it there, then try again.",
    "RATE_LIMITED": "Your AI provider is rate limiting. Try again in a minute.",
    "WORKER_LOST": "The server restarted while this was being prepared. Try again.",
}


async def run_outreach(stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            await tick()
        except Exception:
            log.exception("outreach tick failed")
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=TICK_SECONDS)


async def tick() -> None:
    async with SessionLocal() as session:
        await settle(session)
        await feed(session)
        await session.commit()


def problem(code: str | None, detail: str | None) -> str:
    """Words for the user. Only the app's own errors (UPPER_SNAKE codes) carry readable detail."""
    if code in PROBLEMS:
        return PROBLEMS[code]
    if code and code.isupper() and detail:
        return detail.removeprefix(f"{code}: ")
    return "Preparing failed unexpectedly. Try again."


async def settle(session: AsyncSession) -> None:
    finished = await session.execute(
        select(OutreachContact, Generation.status, Generation.error_code, Generation.error_detail)
        .join(Generation, Generation.id == OutreachContact.generation_id)
        .where(
            OutreachContact.status == OutreachStatus.PREPARING,
            Generation.status.in_([GenerationStatus.FAILED, GenerationStatus.CANCELLED]),
        )
    )
    for contact, status, code, detail in finished:
        if status is GenerationStatus.CANCELLED:
            contact.status, contact.problem = OutreachStatus.NEW, ""
        else:
            contact.status, contact.problem = OutreachStatus.FAILED, problem(code, detail)
    # A run whose generation row is gone (cleaned up) left nothing to wait for.
    await session.execute(
        update(OutreachContact)
        .where(OutreachContact.status == OutreachStatus.PREPARING, OutreachContact.generation_id.is_(None))
        .values(status=OutreachStatus.NEW)
    )


async def feed(session: AsyncSession) -> None:
    if not await session.scalar(text(f"SELECT pg_try_advisory_xact_lock({FEED_LOCK})")):
        return
    users = await session.scalars(select(OutreachList.user_id).where(OutreachList.is_preparing).distinct())
    for user_id in users.all():
        busy = await session.scalar(
            select(func.count()).where(
                OutreachContact.user_id == user_id, OutreachContact.status == OutreachStatus.PREPARING
            )
        )
        if busy >= PER_USER:
            continue
        upcoming = await session.scalars(
            select(OutreachContact)
            .join(OutreachList, OutreachList.id == OutreachContact.list_id)
            .where(
                OutreachList.user_id == user_id,
                OutreachList.is_preparing,
                OutreachContact.status == OutreachStatus.NEW,
            )
            .order_by(OutreachList.created_at, OutreachContact.sheet_row)
            .limit(PER_USER - busy)
            .with_for_update(of=OutreachContact, skip_locked=True)
        )
        for contact in upcoming.all():
            await start(session, contact)
    # A list is prepared once nothing on it is new or under way.
    await session.execute(
        update(OutreachList)
        .where(
            OutreachList.is_preparing,
            ~exists().where(
                OutreachContact.list_id == OutreachList.id,
                OutreachContact.status.in_([OutreachStatus.NEW, OutreachStatus.PREPARING]),
            ),
        )
        .values(is_preparing=False)
    )


async def start(session: AsyncSession, contact: OutreachContact, *, research: bool = False) -> None:
    run = await enqueue(
        session,
        user_id=contact.user_id,
        kind=GenerationKind.OUTREACH,
        payload={"contact_id": str(contact.id), "research": research},
    )
    contact.status, contact.problem, contact.generation_id = OutreachStatus.PREPARING, "", run.id


# --- the attachment -------------------------------------------------------------


async def attachment(
    session: AsyncSession, contact: OutreachContact, listing: OutreachList
) -> tuple[bytes, str, str] | None:
    """The contact's fitted resume as a PDF in the list's look; a .docx when there is no converter."""
    row = await session.get(TailoredResume, contact.tailored_resume_id) if contact.tailored_resume_id else None
    if row is None and listing.base_resume_id:
        row = await session.get(BaseResume, listing.base_resume_id)
    if row is None:
        return None
    resume = parse(row.content_markdown)
    style = listing.resume_style or {}
    options = ExportOptions(template=style.get("template"), accent=style.get("accent"))
    docx = await asyncio.to_thread(render_docx, resume, options)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", f"{resume.header.name} Resume").strip(" .") or "Resume"
    try:
        return await docx_to_pdf(docx), f"{stem}.pdf", "application/pdf"
    except (PdfUnavailable, PdfFailed):
        return docx, f"{stem}.docx", DOCX_MIME
