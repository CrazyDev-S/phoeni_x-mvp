"""The outbox: every email the user sends, whatever wrote it, and the pace it goes at.

A feature puts an email in (``queue``). The PhoeniX extension takes the next due
one (``claim``), writes and sends it in the user's own webmail tab as they would
by hand, and says how it went (``delivered``). Each mailbox sends once 45 seconds
have passed since its last email, and while its 24-hour limit allows.

An email is marked ``sending`` and committed before the extension gets it, so a
browser closed in the middle can never send it twice: after 5 minutes without a
report it fails with "check your Sent folder" (``settle``), and a late "sent"
still counts.

Only a mailbox open in a tab of the user's browser is claimed: the extension
says which are (``OpenTab``). The others' emails wait for their tab.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.db.session import SessionLocal
from app.models.enums import OutboxStatus as S
from app.models.mail import Mailbox, OutboxEmail
from app.schemas.mail import MailboxOut, SentEmail
from app.shared.mail import presence

log = logging.getLogger("outbox")

TICK_SECONDS = 15.0
# Between two emails from one mailbox: a person's pace, and inside every provider's rate.
GAP = timedelta(seconds=45)
DAY = timedelta(hours=24)
RETRY_AFTER = timedelta(minutes=10)
MAX_ATTEMPTS = 3
CUT_OFF_AFTER = timedelta(minutes=5)
CUT_OFF = "The browser stopped before it confirmed this email went. Check your Sent folder before sending it again."
MAILBOX_GONE = "Its mailbox was removed. Choose another and send it again."


@dataclass(frozen=True)
class OpenTab:
    """A webmail tab open in the user's browser."""

    provider: str
    # The account it is signed in to, when the page says (Gmail's title does); None for any.
    email: str | None = None

    def serves(self, box: Mailbox) -> bool:
        return self.provider == box.provider and (self.email is None or self.email.lower() == box.email.lower())


@dataclass(frozen=True)
class Claimed:
    email: OutboxEmail | None = None
    mailbox: Mailbox | None = None
    # Seconds until the next email is due, when more wait on a mailbox's gap.
    wait_seconds: int | None = None


async def run_outbox(stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            async with SessionLocal() as session:
                await settle(session)
                await presence.settle(session)
                await session.commit()
        except Exception:
            log.exception("outbox tick failed")
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=TICK_SECONDS)


async def settle(session: AsyncSession) -> None:
    """Fail the emails the extension took and never reported on."""
    await session.execute(
        update(OutboxEmail)
        .where(OutboxEmail.status == S.SENDING, OutboxEmail.sending_at < utc_now() - CUT_OFF_AFTER)
        .values(status=S.FAILED, problem=CUT_OFF, sending_at=None)
    )


def queue(email: OutboxEmail, mailbox_id: uuid.UUID) -> None:
    """Into the outbox, due now: a new email, or one going again."""
    email.mailbox_id = mailbox_id
    email.status, email.problem = S.QUEUED, ""
    email.send_after, email.send_attempts, email.sending_at = utc_now(), 0, None


async def sent_in_day(session: AsyncSession, mailbox: Mailbox) -> int:
    return await session.scalar(
        select(func.count()).where(
            OutboxEmail.user_id == mailbox.user_id,
            OutboxEmail.sent_from == mailbox.email,
            OutboxEmail.sent_at > utc_now() - DAY,
        )
    ) or 0


async def mailbox_shown(session: AsyncSession, mailbox: Mailbox, browsers: presence.Browsers) -> MailboxOut:
    """A mailbox as the portal shows it: what it sent today, and how it stands in the user's browsers now."""
    out = MailboxOut.model_validate(mailbox)
    out.sent_today = await sent_in_day(session, mailbox)
    out.seen = presence.standing(mailbox, browsers, utc_now())
    return out


async def claim(user_id: uuid.UUID, tabs: list[OpenTab]) -> Claimed:
    """The user's next due email from a mailbox open in their browser, marked sending and committed."""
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
            if not any(tab.serves(mailbox) for tab in tabs):
                continue
            queued = select(OutboxEmail).where(OutboxEmail.mailbox_id == mailbox.id, OutboxEmail.status == S.QUEUED)
            due = await session.scalar(queued.with_only_columns(func.min(OutboxEmail.send_after)))
            if due is None or await sent_in_day(session, mailbox) >= mailbox.daily_limit:
                continue
            ready_at = max(due, mailbox.last_sent_at + GAP) if mailbox.last_sent_at else due
            if ready_at > now:
                waits.append(ready_at - now)
                continue
            email = await session.scalar(
                queued.where(OutboxEmail.send_after <= now)
                .order_by(OutboxEmail.send_after, OutboxEmail.created_at)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if email is None:
                continue
            email.status, email.sending_at = S.SENDING, now
            email.send_attempts += 1
            mailbox.last_sent_at = now
            await session.commit()
            return Claimed(email, mailbox)
        await session.commit()
        return Claimed(wait_seconds=int(min(waits).total_seconds()) + 1 if waits else None)


def delivered(email: OutboxEmail, mailbox: Mailbox | None, outcome: str, problem: str) -> None:
    """What the extension reports for an email it was handed."""
    now = utc_now()
    email.sending_at = None
    if outcome == "sent":
        email.status, email.problem, email.sent_at = S.SENT, "", now
        email.sent_from = mailbox.email if mailbox else email.sent_from
        if mailbox:
            mailbox.verified_at, mailbox.problem = now, ""
    elif outcome in ("mailbox", "waiting"):
        # Not the email's fault: it goes back in the queue, the try uncounted. "mailbox"
        # (signed out, the page changed) also holds the mailbox until the user fixes it;
        # "waiting" (its tab closed meanwhile) waits for the tab.
        if outcome == "mailbox" and mailbox:
            mailbox.problem = problem or "The browser couldn't send from this mailbox."
        email.status, email.send_attempts = S.QUEUED, max(0, email.send_attempts - 1)
    elif outcome == "temporary" and email.send_attempts < MAX_ATTEMPTS:
        email.status, email.problem = S.QUEUED, problem
        email.send_after = now + RETRY_AFTER
    else:
        email.status, email.problem = S.FAILED, problem or "The email could not be sent."


async def let_go(session: AsyncSession, mailbox: Mailbox) -> None:
    """A mailbox being removed: what it was still to send fails, saying so, to go again from another."""
    await session.execute(
        update(OutboxEmail)
        .where(OutboxEmail.mailbox_id == mailbox.id, OutboxEmail.status == S.QUEUED)
        .values(status=S.FAILED, problem=MAILBOX_GONE, send_after=None)
    )


async def waiting(session: AsyncSession, mailbox_ids: list[uuid.UUID]) -> bool:
    """Whether an email waits in the outbox on any of these mailboxes."""
    if not mailbox_ids:
        return False
    return bool(
        await session.scalar(
            select(OutboxEmail.id)
            .where(OutboxEmail.mailbox_id.in_(mailbox_ids), OutboxEmail.status == S.QUEUED)
            .limit(1)
        )
    )


async def busy(session: AsyncSession, *where) -> bool:
    """Whether an email matching these is going out right now."""
    return bool(
        await session.scalar(select(func.count()).where(OutboxEmail.status == S.SENDING, *where))
    )


def shown(email: OutboxEmail, mailbox_email: str | None) -> SentEmail:
    """An email as the feature it came from shows it."""
    return SentEmail(
        id=email.id,
        to_email=email.to_email,
        to_name=email.to_name,
        status=email.status,
        problem=email.problem,
        mailbox_id=email.mailbox_id,
        from_email=email.sent_from or mailbox_email or "",
        created_at=email.created_at,
        send_after=email.send_after,
        sent_at=email.sent_at,
    )


async def of_proposals(session: AsyncSession, proposal_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[SentEmail]]:
    """Each email proposal's emails, oldest first: one per address it went to."""
    if not proposal_ids:
        return {}
    rows = await session.execute(
        select(OutboxEmail, Mailbox.email)
        .outerjoin(Mailbox, Mailbox.id == OutboxEmail.mailbox_id)
        .where(OutboxEmail.proposal_id.in_(proposal_ids))
        .order_by(OutboxEmail.created_at)
    )
    out: dict[uuid.UUID, list[SentEmail]] = {}
    for email, mailbox_email in rows.all():
        out.setdefault(email.proposal_id, []).append(shown(email, mailbox_email))
    return out
