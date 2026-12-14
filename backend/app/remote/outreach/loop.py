"""The outreach loop: lists prepared a few contacts at a time, and the outbox sent.

Runs beside the API, as auto apply does. Every few seconds it
1. settles contacts whose preparing run failed or was stopped,
2. gives each user's lists being prepared new runs, at most ``PER_USER`` at
   once - a list of hundreds would otherwise fill the shared worker queue and
   hold up everyone's resumes and proposals for hours,
3. fails emails the extension took and never reported back on.

The extension sends the outbox from the user's own webmail (``claim``, then
``delivered``): each mailbox's next queued email once its gap since the last one
has passed, and while its day's limit allows. An email is marked ``sending`` and
committed before the extension gets it, so a browser closed in the middle can
never send it twice: it is left for the user to check.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import and_, exists, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.db.session import SessionLocal
from app.models.enums import GenerationKind, GenerationStatus, OutreachStatus
from app.models.generation import Generation
from app.models.outreach import Mailbox, OutreachContact, OutreachList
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
# Between two emails from one mailbox: a person's pace, and inside every provider's rate.
GAP = timedelta(seconds=45)
DAY = timedelta(hours=24)
RETRY_AFTER = timedelta(minutes=10)
MAX_ATTEMPTS = 3
CUT_OFF_AFTER = timedelta(minutes=5)
CUT_OFF = "The browser stopped before it confirmed this email went. Check your Sent folder before sending it again."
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
    await session.execute(
        update(OutreachContact)
        .where(
            OutreachContact.status == OutreachStatus.SENDING,
            OutreachContact.sending_at < utc_now() - CUT_OFF_AFTER,
        )
        .values(status=OutreachStatus.FAILED, problem=CUT_OFF)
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


# --- the outbox -------------------------------------------------------------------


async def sent_in_day(session: AsyncSession, mailbox: Mailbox) -> int:
    return await session.scalar(
        select(func.count()).where(
            OutreachContact.user_id == mailbox.user_id,
            OutreachContact.sent_from == mailbox.email,
            OutreachContact.sent_at > utc_now() - DAY,
        )
    ) or 0


@dataclass(frozen=True)
class Claimed:
    contact: OutreachContact | None = None
    mailbox: Mailbox | None = None
    # Seconds until the next email is due, when more wait on a mailbox's gap.
    wait_seconds: int | None = None


async def claim(user_id: uuid.UUID) -> Claimed:
    """The user's next due email, marked sending and committed before the extension sends it."""
    now = utc_now()
    async with SessionLocal() as session:
        mailboxes = await session.scalars(
            select(Mailbox)
            .where(Mailbox.user_id == user_id, Mailbox.problem == "")
            .order_by(Mailbox.last_sent_at.asc().nulls_first())
            .with_for_update(skip_locked=True)
        )
        waits: list[timedelta] = []
        for mailbox in mailboxes.all():
            queued = (
                select(OutreachContact)
                .join(OutreachList, and_(OutreachList.id == OutreachContact.list_id, OutreachList.mailbox_id == mailbox.id))
                .where(OutreachContact.status == OutreachStatus.QUEUED)
            )
            due = await session.scalar(queued.with_only_columns(func.min(OutreachContact.send_after)))
            if due is None or await sent_in_day(session, mailbox) >= mailbox.daily_limit:
                continue
            ready_at = max(due, mailbox.last_sent_at + GAP) if mailbox.last_sent_at else due
            if ready_at > now:
                waits.append(ready_at - now)
                continue
            contact = await session.scalar(
                queued.where(OutreachContact.send_after <= now)
                .order_by(OutreachContact.send_after, OutreachContact.sheet_row)
                .limit(1)
                .with_for_update(of=OutreachContact, skip_locked=True)
            )
            if contact is None:
                continue
            contact.status, contact.sending_at = OutreachStatus.SENDING, now
            contact.send_attempts += 1
            mailbox.last_sent_at = now
            await session.commit()
            return Claimed(contact, mailbox)
        await session.commit()
        return Claimed(wait_seconds=int(min(waits).total_seconds()) + 1 if waits else None)


def delivered(contact: OutreachContact, mailbox: Mailbox | None, outcome: str, problem: str) -> None:
    """What the extension reports for an email it was handed."""
    now = utc_now()
    contact.sending_at = None
    if outcome == "sent":
        contact.status, contact.problem, contact.sent_at = OutreachStatus.SENT, "", now
        contact.sent_from = mailbox.email if mailbox else ""
        if mailbox:
            mailbox.verified_at, mailbox.problem = now, ""
    elif outcome == "mailbox":
        # The mailbox, not the email: it is held, and the email waits until the user fixes it.
        if mailbox:
            mailbox.problem = problem or "The browser couldn't send from this mailbox."
        contact.status, contact.send_attempts = OutreachStatus.QUEUED, max(0, contact.send_attempts - 1)
    elif outcome == "temporary" and contact.send_attempts < MAX_ATTEMPTS:
        contact.status, contact.problem = OutreachStatus.QUEUED, problem
        contact.send_after = now + RETRY_AFTER
    else:
        contact.status, contact.problem = OutreachStatus.FAILED, problem or "The email could not be sent."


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
