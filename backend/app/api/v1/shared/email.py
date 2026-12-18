"""Email: the user's mailboxes (registered, tested, held), the one outbox every
feature sends through, and sending an Upwork email proposal to its client.

The server never signs in to a mailbox and holds no password. The PhoeniX
extension takes the outbox one email at a time and sends each in the user's own
webmail tab (``shared.mail.outbox``). What became of an email shows where it was
written: on its proposal, or on its Outreach list.

Every browser with the extension says which webmail accounts are open in it
(``/sync``). The portal shows each registered mailbox as its best tab in any
browser, whichever browser or device the portal itself is open in, and offers
the accounts open and not registered (``/available``) (``shared.mail.presence``).
Each browser also holds a live line here (``/live``): a test or an email that
waits for a browser wakes it the moment it is committed (``shared.mail.live``).
"""

from __future__ import annotations

import asyncio
import uuid
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Response, WebSocket, WebSocketDisconnect, status
from sqlalchemy import select

from app.core.deps import CurrentUser, Session, user_for_token
from app.core.timezone import utc_now
from app.db.session import SessionLocal
from app.freelancing.services.tracking import proposal_submitted
from app.models.enums import OutboxStatus as S
from app.models.enums import ProposalKind
from app.models.freelancing import FreelanceJob, Proposal
from app.models.mail import Mailbox, OutboxEmail
from app.models.outreach import OutreachContact, OutreachList
from app.remote.outreach.loop import attachment as outreach_attachment
from app.schemas.mail import (
    BrowserIn,
    DeliveryIn,
    MailboxIn,
    MailboxOut,
    MailboxPatch,
    MailboxRef,
    MailboxTested,
    NextIn,
    OpenAccount,
    OutboxItem,
    OutboxNext,
    Recipient,
    RetryIn,
    Schedule,
    SendIn,
    SendOut,
    SentEmail,
    SyncIn,
    SyncOut,
)
from app.shared.mail import live, outbox, presence, upwork

router = APIRouter(prefix="/email", tags=["email"])


def _refuse(code: int, message: str) -> HTTPException:
    return HTTPException(status_code=code, detail={"code": "EMAIL", "message": message})


# --- mailboxes --------------------------------------------------------------------


@router.get("", response_model=list[MailboxOut])
async def mailboxes(user: CurrentUser, session: Session) -> list[MailboxOut]:
    """The user's mailboxes, in the order they were added."""
    rows = await session.scalars(select(Mailbox).where(Mailbox.user_id == user.id).order_by(Mailbox.created_at))
    browsers = await presence.browsers(session, user.id)
    return [await _mailbox_out(session, m, browsers) for m in rows]


@router.get("/available", response_model=list[OpenAccount])
async def available(user: CurrentUser, session: Session) -> list[OpenAccount]:
    """The webmail accounts open in the user's browsers right now that aren't registered yet."""
    boxes = (await session.scalars(select(Mailbox).where(Mailbox.user_id == user.id))).all()
    return presence.unregistered(boxes, await presence.browsers(session, user.id), utc_now())


@router.post("/mailboxes", response_model=MailboxOut, status_code=status.HTTP_201_CREATED)
async def add_mailbox(body: MailboxIn, user: CurrentUser, session: Session) -> MailboxOut:
    email = body.email.lower()
    if await session.scalar(select(Mailbox.id).where(Mailbox.user_id == user.id, Mailbox.email == email)):
        raise _refuse(status.HTTP_409_CONFLICT, "This mailbox is already added.")
    box = Mailbox(
        user_id=user.id, name=body.name.strip(), provider=body.provider, email=email, daily_limit=body.daily_limit
    )
    session.add(box)
    await session.flush()
    return await _mailbox_out(session, box)


@router.patch("/mailboxes/{mailbox_id}", response_model=MailboxOut)
async def change_mailbox(mailbox_id: uuid.UUID, body: MailboxPatch, user: CurrentUser, session: Session) -> MailboxOut:
    box = await _owned_mailbox(session, user.id, mailbox_id)
    if body.name is not None:
        box.name = body.name.strip()
    if body.daily_limit is not None:
        box.daily_limit = body.daily_limit
    return await _mailbox_out(session, box)


@router.post("/mailboxes/{mailbox_id}/test", response_model=MailboxOut)
async def test_mailbox(mailbox_id: uuid.UUID, user: CurrentUser, session: Session) -> MailboxOut:
    """A test email, sent to itself by the browser that has the mailbox open, from its own tab.

    Refused, saying why, when no browser has it ready.
    """
    box = await _owned_mailbox(session, user.id, mailbox_id)
    browsers = await presence.browsers(session, user.id)
    now = utc_now()
    seen = presence.standing(box, browsers, now)
    refusal = presence.ask_test(box, seen, browsers, live.online(user.id), now)
    if refusal:
        raise _refuse(status.HTTP_409_CONFLICT, refusal)
    live.wake(session, user.id)
    return await _mailbox_out(session, box, browsers)


@router.post("/mailboxes/{mailbox_id}/tested", response_model=MailboxOut)
async def mailbox_tested(mailbox_id: uuid.UUID, body: MailboxTested, user: CurrentUser, session: Session) -> MailboxOut:
    """What the extension saw sending this mailbox a test email to itself. A pass lifts a hold."""
    box = await _owned_mailbox(session, user.id, mailbox_id)
    presence.tested(box, body.outcome, body.problem.strip(), utc_now())
    return await _mailbox_out(session, box)


@router.post("/mailboxes/{mailbox_id}/resume", response_model=MailboxOut)
async def resume_mailbox(mailbox_id: uuid.UUID, user: CurrentUser, session: Session) -> MailboxOut:
    """The user's word that a held mailbox is fixed (signed in again, say): its queue goes again."""
    box = await _owned_mailbox(session, user.id, mailbox_id)
    box.problem = ""
    live.wake(session, user.id)
    return await _mailbox_out(session, box)


@router.delete("/mailboxes/{mailbox_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_mailbox(mailbox_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    box = await _owned_mailbox(session, user.id, mailbox_id)
    if await outbox.busy(session, OutboxEmail.mailbox_id == box.id):
        raise _refuse(status.HTTP_409_CONFLICT, "An email is going out from this mailbox. Try again in a moment.")
    await outbox.let_go(session, box)
    await session.delete(box)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- each browser's webmail accounts ------------------------------------------------


@router.post("/sync", response_model=SyncOut)
async def sync(body: SyncIn, user: CurrentUser, session: Session) -> SyncOut:
    """The webmail accounts open in one browser, as its extension read the tabs there.

    The answer: the tests it sends now, and whether an email waits on a mailbox
    that is ready in it.
    """
    now = utc_now()
    browser = await presence.report(session, user.id, body.browser, body.accounts, now)
    live.reported(session, user.id, body.browser.key)
    boxes = (await session.scalars(select(Mailbox).where(Mailbox.user_id == user.id).with_for_update())).all()
    ready = [box for box in boxes if presence.ready_in(box, browser)]
    tests = [box for box in ready if presence.take_test(box, body.browser, now)]
    return SyncOut(
        tests=[MailboxRef.model_validate(box, from_attributes=True) for box in tests],
        send=await outbox.waiting(session, [box.id for box in ready if not box.problem]),
        every_minutes=await presence.every(session, user.id),
    )


@router.websocket("/live")
async def live_line(socket: WebSocket) -> None:
    """One browser's live line: told to look the moment a test or an email waits for it.

    The first message says whose and which browser it is: ``{token, browser: {key, label}}``.
    A WebSocket can't carry the header from a browser, and a token in the URL ends up in logs.
    """
    await socket.accept()
    try:
        hello = await asyncio.wait_for(socket.receive_json(), timeout=10)
        browser = BrowserIn.model_validate(hello["browser"])
        async with SessionLocal() as session:
            user = await user_for_token(str(hello.get("token", "")), session)
    except (HTTPException, TimeoutError, ValueError, TypeError, KeyError):
        await socket.close(code=4401)
        return
    except WebSocketDisconnect:
        return
    await live.serve(socket, user.id, browser.key)


@router.post("/check", status_code=status.HTTP_204_NO_CONTENT)
async def check(user: CurrentUser) -> Response:
    """Every browser on the line says now which accounts are open: back once they have."""
    await live.check(user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/schedule", response_model=Schedule)
async def schedule(user: CurrentUser, session: Session) -> Schedule:
    """How often the user's browsers check which accounts are open."""
    return Schedule(every_minutes=await presence.every(session, user.id))


@router.put("/schedule", response_model=Schedule)
async def change_schedule(body: Schedule, user: CurrentUser, session: Session) -> Schedule:
    """A new schedule: every browser on the line takes it at once."""
    await presence.set_every(session, user.id, body.every_minutes)
    live.wake(session, user.id)
    return body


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


@router.post("/outbox/{email_id}/delivery", response_model=SentEmail)
async def email_delivery(email_id: uuid.UUID, body: DeliveryIn, user: CurrentUser, session: Session) -> SentEmail:
    """How sending went. A "sent" still counts after the email was given up as cut off.

    An email proposal that went is submitted: the proposal and its posting's track say so.
    """
    email = await _owned_email(session, user.id, email_id)
    late = body.outcome == "sent" and email.status is S.FAILED and email.problem == outbox.CUT_OFF
    if email.status is not S.SENDING and not late:
        raise _refuse(status.HTTP_409_CONFLICT, "This email isn't being sent.")
    box = await session.get(Mailbox, email.mailbox_id) if email.mailbox_id else None
    outbox.delivered(email, box, body.outcome, body.problem.strip())
    if email.status is S.SENT and email.proposal_id:
        proposal = await session.get(Proposal, email.proposal_id)
        job = await session.get(FreelanceJob, proposal.job_id) if proposal else None
        if proposal and job:
            await proposal_submitted(session, user.id, proposal, job, reason="email sent", actor="system")
    return await _shown(session, email)


# --- an email, as the feature it came from changes it ---------------------------------


@router.post("/outbox/{email_id}/retry", response_model=SentEmail)
async def retry(email_id: uuid.UUID, body: RetryIn, user: CurrentUser, session: Session) -> SentEmail:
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
    live.wake(session, user.id)
    return await _shown(session, email)


@router.delete("/outbox/{email_id}", status_code=status.HTTP_204_NO_CONTENT)
async def cancel(email_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    """Out of the outbox before it goes, or a failed one let go. An Outreach contact is ready again."""
    email = await _owned_email(session, user.id, email_id)
    if email.status not in (S.QUEUED, S.FAILED):
        raise _refuse(status.HTTP_409_CONFLICT, "This email is going out or has gone.")
    await session.delete(email)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- an Upwork email proposal, sent to its client ----------------------------------------


@router.get("/recipients/{job_id}", response_model=list[Recipient])
async def recipients(job_id: uuid.UUID, user: CurrentUser, session: Session) -> list[Recipient]:
    """The addresses found for the posting's client, each with this user's last email to it."""
    found = await upwork.recipients(session, user.id, job_id)
    if found is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Posting not found.")
    return found


@router.post("/send", response_model=SendOut)
async def send(body: SendIn, user: CurrentUser, session: Session) -> SendOut:
    """The email proposal as it is stored, one email to each address, into the outbox.

    An address with an email already waiting is left out. The proposal keeps the
    mailbox as its sender.
    """
    box = await _owned_mailbox(session, user.id, body.mailbox_id)
    proposal = await session.scalar(
        select(Proposal).where(Proposal.id == body.proposal_id, Proposal.user_id == user.id)
    )
    if proposal is None or proposal.kind is not ProposalKind.EMAIL:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Email not found.")
    subject, text = proposal.subject.strip(), proposal.cover_letter_markdown.strip()
    if not subject or not text:
        raise _refuse(status.HTTP_409_CONFLICT, "Write the subject and the email first.")
    job = await session.get(FreelanceJob, proposal.job_id)
    addresses = {r.address.lower(): r for r in body.recipients}
    waiting = {
        address.lower()
        for address in await session.scalars(
            select(OutboxEmail.to_email).where(
                OutboxEmail.user_id == user.id,
                OutboxEmail.to_email.in_(addresses),
                OutboxEmail.status.in_((S.QUEUED, S.SENDING)),
            )
        )
    }
    queued = []
    for address, recipient in addresses.items():
        if address in waiting:
            continue
        email = OutboxEmail(
            user_id=user.id, to_email=address, to_name=recipient.name.strip(), subject=subject, body=text,
            source="upwork", about=job.title if job else "", job_id=proposal.job_id, proposal_id=proposal.id,
        )
        outbox.queue(email, box.id)
        session.add(email)
        queued.append(email)
    proposal.mailbox_id = box.id
    # Sending is the user's word that the mailbox is fixed.
    box.problem = ""
    live.wake(session, user.id)
    await session.flush()
    return SendOut(queued=[await _shown(session, e) for e in queued], skipped=sorted(waiting))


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


async def _mailbox_out(
    session: Session, box: Mailbox, browsers: presence.Browsers | None = None
) -> MailboxOut:
    await session.flush()
    if browsers is None:
        browsers = await presence.browsers(session, box.user_id)
    return await outbox.mailbox_shown(session, box, browsers)


async def _shown(session: Session, email: OutboxEmail) -> SentEmail:
    await session.flush()
    await session.refresh(email)
    box = await session.get(Mailbox, email.mailbox_id) if email.mailbox_id else None
    return outbox.shown(email, box.email if box else None)
