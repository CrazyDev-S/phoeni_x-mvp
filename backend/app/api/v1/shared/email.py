"""Email: the user's mailboxes, the one outbox every feature sends through, and
sending to the addresses found for Upwork postings' clients.

The server never signs in to a mailbox and holds no password. The PhoeniX
extension takes the outbox one email at a time and sends each in the user's own
webmail tab (``shared.mail.outbox``).
"""

from __future__ import annotations

import uuid
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import select

from app.core.deps import CurrentUser, Session
from app.core.timezone import utc_now
from app.models.enums import OutboxStatus as S
from app.models.freelancing import FreelanceJob
from app.models.mail import Mailbox, OutboxEmail
from app.models.outreach import OutreachContact, OutreachList
from app.remote.outreach.loop import attachment as outreach_attachment
from app.schemas.mail import (
    DeliveryIn,
    MailboxIn,
    MailboxOut,
    MailboxPatch,
    MailboxTested,
    MailOut,
    NextIn,
    OutboxItem,
    OutboxNext,
    OutboxRow,
    RetryIn,
    SendIn,
    SendOut,
    UpworkClient,
)
from app.shared.mail import outbox, upwork

router = APIRouter(prefix="/email", tags=["email"])

# The outbox as the portal lists it: the newest first.
SHOWN = 300


def _refuse(code: int, message: str) -> HTTPException:
    return HTTPException(status_code=code, detail={"code": "EMAIL", "message": message})


@router.get("", response_model=MailOut)
async def overview(user: CurrentUser, session: Session) -> MailOut:
    return MailOut(
        mailboxes=[await _mailbox_out(session, m) for m in await _mailboxes(session, user.id)],
        outbox=await _rows(session, user.id),
    )


# --- mailboxes --------------------------------------------------------------------


@router.post("/mailboxes", response_model=MailboxOut, status_code=status.HTTP_201_CREATED)
async def add_mailbox(body: MailboxIn, user: CurrentUser, session: Session) -> MailboxOut:
    email = body.email.lower()
    if await session.scalar(select(Mailbox.id).where(Mailbox.user_id == user.id, Mailbox.email == email)):
        raise _refuse(status.HTTP_409_CONFLICT, "This mailbox is already added.")
    box = Mailbox(user_id=user.id, provider=body.provider, email=email, daily_limit=body.daily_limit)
    session.add(box)
    await session.flush()
    return await _mailbox_out(session, box)


@router.patch("/mailboxes/{mailbox_id}", response_model=MailboxOut)
async def change_mailbox(mailbox_id: uuid.UUID, body: MailboxPatch, user: CurrentUser, session: Session) -> MailboxOut:
    box = await _owned_mailbox(session, user.id, mailbox_id)
    box.daily_limit = body.daily_limit
    return await _mailbox_out(session, box)


@router.post("/mailboxes/{mailbox_id}/tested", response_model=MailboxOut)
async def mailbox_tested(mailbox_id: uuid.UUID, body: MailboxTested, user: CurrentUser, session: Session) -> MailboxOut:
    """What the extension saw sending this mailbox a test email to itself. A pass lifts a hold."""
    box = await _owned_mailbox(session, user.id, mailbox_id)
    if body.sent:
        box.verified_at, box.problem = utc_now(), ""
    else:
        box.problem = body.problem.strip() or "The test email didn't go."
    return await _mailbox_out(session, box)


@router.post("/mailboxes/{mailbox_id}/resume", response_model=MailboxOut)
async def resume_mailbox(mailbox_id: uuid.UUID, user: CurrentUser, session: Session) -> MailboxOut:
    """The user's word that a held mailbox is fixed (signed in again, say): its queue goes again."""
    box = await _owned_mailbox(session, user.id, mailbox_id)
    box.problem = ""
    return await _mailbox_out(session, box)


@router.delete("/mailboxes/{mailbox_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_mailbox(mailbox_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    box = await _owned_mailbox(session, user.id, mailbox_id)
    if await outbox.busy(session, OutboxEmail.mailbox_id == box.id):
        raise _refuse(status.HTTP_409_CONFLICT, "An email is going out from this mailbox. Try again in a moment.")
    await outbox.let_go(session, box)
    await session.delete(box)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- the outbox, as the extension sends it ------------------------------------------


@router.post("/outbox/next", response_model=OutboxNext)
async def outbox_next(body: NextIn, user: CurrentUser) -> OutboxNext:
    """The next email for the extension to send, marked sending first so it can never go twice."""
    tabs = [outbox.OpenTab(provider=t.provider, email=t.email) for t in body.tabs]
    claimed = await outbox.claim(user.id, tabs)
    email, box = claimed.email, claimed.mailbox
    if email is None or box is None:
        return OutboxNext(wait_seconds=claimed.wait_seconds)
    return OutboxNext(
        item=OutboxItem(
            id=email.id,
            mailbox_id=box.id,
            provider=box.provider,
            from_email=box.email,
            to=email.to_email,
            subject=email.subject,
            body=email.body,
            attachment=email.outreach_contact_id is not None,
        )
    )


@router.get("/outbox/{email_id}/attachment")
async def email_attachment(email_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    """The file that goes with the email: an Outreach contact's fitted resume, in the list's look."""
    email = await _owned_email(session, user.id, email_id)
    contact = await session.get(OutreachContact, email.outreach_contact_id) if email.outreach_contact_id else None
    found = None
    if contact is not None:
        found = await outreach_attachment(session, contact, await session.get(OutreachList, contact.list_id))
    if found is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "There is no file to attach.")
    data, filename, mime = found
    return Response(
        data, media_type=mime, headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"}
    )


@router.post("/outbox/{email_id}/delivery", response_model=OutboxRow)
async def email_delivery(email_id: uuid.UUID, body: DeliveryIn, user: CurrentUser, session: Session) -> OutboxRow:
    """How sending went. A "sent" still counts after the email was given up as cut off."""
    email = await _owned_email(session, user.id, email_id)
    late = body.outcome == "sent" and email.status is S.FAILED and email.problem == outbox.CUT_OFF
    if email.status is not S.SENDING and not late:
        raise _refuse(status.HTTP_409_CONFLICT, "This email isn't being sent.")
    box = await session.get(Mailbox, email.mailbox_id) if email.mailbox_id else None
    outbox.delivered(email, box, body.outcome, body.problem.strip())
    return await _row(session, email)


# --- the outbox, as the portal changes it -------------------------------------------


@router.post("/outbox/{email_id}/retry", response_model=OutboxRow)
async def retry(email_id: uuid.UUID, body: RetryIn, user: CurrentUser, session: Session) -> OutboxRow:
    """A failed email into the outbox again, from its mailbox or another."""
    email = await _owned_email(session, user.id, email_id)
    if email.status is not S.FAILED:
        raise _refuse(status.HTTP_409_CONFLICT, "Only an email that failed can go again.")
    mailbox_id = body.mailbox_id or email.mailbox_id
    if mailbox_id is None:
        raise _refuse(status.HTTP_409_CONFLICT, "Choose the mailbox to send it from.")
    box = await _owned_mailbox(session, user.id, mailbox_id)
    # Sending again is the user's word that the mailbox is fixed.
    box.problem = ""
    outbox.queue(email, box.id)
    return await _row(session, email)


@router.delete("/outbox/{email_id}", status_code=status.HTTP_204_NO_CONTENT)
async def cancel(email_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    """Out of the outbox before it goes, or a failed one let go. An Outreach contact is ready again."""
    email = await _owned_email(session, user.id, email_id)
    if email.status not in (S.QUEUED, S.FAILED):
        raise _refuse(status.HTTP_409_CONFLICT, "This email is going out or has gone.")
    await session.delete(email)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- Upwork postings' clients -------------------------------------------------------


@router.get("/upwork", response_model=list[UpworkClient])
async def upwork_clients(user: CurrentUser, session: Session) -> list[UpworkClient]:
    """Every posting whose client has an address, each address with what this user last sent it."""
    return await upwork.clients(session, user.id)


@router.get("/upwork/{job_id}", response_model=UpworkClient)
async def upwork_client(job_id: uuid.UUID, user: CurrentUser, session: Session) -> UpworkClient:
    """One posting's client, with no address found as well: the user types it in."""
    found = await upwork.client(session, user.id, job_id)
    if found is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Posting not found.")
    return found


@router.post("/send", response_model=SendOut)
async def send(body: SendIn, user: CurrentUser, session: Session) -> SendOut:
    """One email to each address picked, into the outbox. An address already waiting there is left out."""
    box = await _owned_mailbox(session, user.id, body.mailbox_id)
    job = await session.get(FreelanceJob, body.job_id)
    if job is None or job.deleted_at is not None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Posting not found.")
    addresses = {r.address.lower(): r for r in body.recipients}
    waiting = set(
        await session.scalars(
            select(OutboxEmail.to_email).where(
                OutboxEmail.user_id == user.id,
                OutboxEmail.to_email.in_(addresses),
                OutboxEmail.status.in_((S.QUEUED, S.SENDING)),
            )
        )
    )
    waiting = {address.lower() for address in waiting}
    queued = []
    for address, recipient in addresses.items():
        if address in waiting:
            continue
        email = OutboxEmail(
            user_id=user.id, to_email=address, to_name=recipient.name.strip(), subject=body.subject.strip(),
            body=body.body.strip(), source="upwork", about=job.title, job_id=job.id,
        )
        outbox.queue(email, box.id)
        session.add(email)
        queued.append(email)
    # Sending is the user's word that the mailbox is fixed.
    box.problem = ""
    await session.flush()
    return SendOut(queued=[await _row(session, e) for e in queued], skipped=sorted(waiting))


# --- helpers ----------------------------------------------------------------------


async def _owned_mailbox(session: Session, user_id: uuid.UUID, mailbox_id: uuid.UUID) -> Mailbox:
    row = await session.scalar(select(Mailbox).where(Mailbox.id == mailbox_id, Mailbox.user_id == user_id))
    if row is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Mailbox not found.")
    return row


async def _owned_email(session: Session, user_id: uuid.UUID, email_id: uuid.UUID) -> OutboxEmail:
    row = await session.scalar(select(OutboxEmail).where(OutboxEmail.id == email_id, OutboxEmail.user_id == user_id))
    if row is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Email not found.")
    return row


async def _mailboxes(session: Session, user_id: uuid.UUID) -> list[Mailbox]:
    return list(await session.scalars(select(Mailbox).where(Mailbox.user_id == user_id).order_by(Mailbox.created_at)))


async def _mailbox_out(session: Session, box: Mailbox) -> MailboxOut:
    await session.flush()
    out = MailboxOut.model_validate(box)
    out.sent_today = await outbox.sent_in_day(session, box)
    return out


def _listed():
    """The outbox with each email's mailbox address and, for Outreach, its list."""
    return (
        select(OutboxEmail, Mailbox.email, OutreachContact.list_id)
        .outerjoin(Mailbox, Mailbox.id == OutboxEmail.mailbox_id)
        .outerjoin(OutreachContact, OutreachContact.id == OutboxEmail.outreach_contact_id)
    )


def _out(email: OutboxEmail, mailbox_email: str | None, list_id: uuid.UUID | None) -> OutboxRow:
    return OutboxRow(
        id=email.id, to_email=email.to_email, to_name=email.to_name, subject=email.subject, body=email.body,
        status=email.status, problem=email.problem, source=email.source, about=email.about, job_id=email.job_id,
        outreach_list_id=list_id, outreach_contact_id=email.outreach_contact_id, mailbox_id=email.mailbox_id,
        from_email=email.sent_from or mailbox_email or "", created_at=email.created_at,
        send_after=email.send_after, sent_at=email.sent_at,
    )


async def _rows(session: Session, user_id: uuid.UUID) -> list[OutboxRow]:
    rows = await session.execute(
        _listed().where(OutboxEmail.user_id == user_id).order_by(OutboxEmail.created_at.desc()).limit(SHOWN)
    )
    return [_out(*row) for row in rows.all()]


async def _row(session: Session, email: OutboxEmail) -> OutboxRow:
    await session.flush()
    await session.refresh(email)
    row = (await session.execute(_listed().where(OutboxEmail.id == email.id))).one()
    return _out(*row)
