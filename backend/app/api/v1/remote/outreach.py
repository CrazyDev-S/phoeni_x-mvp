"""Outreach: the user's mailboxes, the email lists they upload, and the emails written and sent from them."""

from __future__ import annotations

import uuid
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile, status
from sqlalchemy import func, select, update

from app.core.deps import CurrentUser, Session
from app.core.ids import uuid7
from app.core.timezone import utc_now
from app.models.enums import OutreachStatus
from app.models.generation import Generation
from app.models.outreach import Mailbox, OutreachCompany, OutreachContact, OutreachList
from app.models.resume import BaseResume
from app.remote.autoapply.services import usable_resumes
from app.remote.outreach import loop, sheet
from app.schemas.outreach import (
    ContactOut,
    ContactPatch,
    ContactRow,
    DeliveryIn,
    Found,
    ListDetail,
    ListOut,
    ListPatch,
    MailboxIn,
    MailboxOut,
    MailboxPatch,
    MailboxTested,
    OutboxItem,
    OutboxNext,
    OutreachOut,
    Pick,
    RedoIn,
    ResumeChoice,
    SendIn,
    UploadOut,
)
from app.services.generation import cancel

router = APIRouter(prefix="/outreach", tags=["outreach"])

S = OutreachStatus
# What the user may still change, stop or redo; the rest is under way or done.
OPEN = (S.NEW, S.READY, S.FAILED, S.SKIPPED)


def _refuse(code: int, message: str) -> HTTPException:
    return HTTPException(status_code=code, detail={"code": "OUTREACH", "message": message})


# --- overview ---------------------------------------------------------------------


@router.get("", response_model=OutreachOut)
async def overview(user: CurrentUser, session: Session) -> OutreachOut:
    resumes = await session.scalars(usable_resumes(user.id).order_by(BaseResume.created_at.desc()))
    return OutreachOut(
        lists=await _summaries(session, user.id),
        mailboxes=[await _mailbox_out(session, m) for m in await _mailboxes(session, user.id)],
        resumes=[ResumeChoice(id=r.id, display_name=r.display_name) for r in resumes],
    )


# --- mailboxes --------------------------------------------------------------------
# The user's own webmail, which the PhoeniX extension uses in their browser. The
# server never signs in to it and holds no password.


@router.post("/mailboxes", response_model=MailboxOut, status_code=status.HTTP_201_CREATED)
async def add_mailbox(body: MailboxIn, user: CurrentUser, session: Session) -> MailboxOut:
    email = body.email.lower()
    if await session.scalar(select(Mailbox.id).where(Mailbox.user_id == user.id, Mailbox.email == email)):
        raise _refuse(status.HTTP_409_CONFLICT, "This mailbox is already added.")
    box = Mailbox(id=uuid7(), user_id=user.id, provider=body.provider, email=email, daily_limit=body.daily_limit)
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


@router.delete("/mailboxes/{mailbox_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_mailbox(mailbox_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    box = await _owned_mailbox(session, user.id, mailbox_id)
    lists = select(OutreachList.id).where(OutreachList.mailbox_id == box.id)
    if await session.scalar(
        select(func.count()).where(OutreachContact.list_id.in_(lists), OutreachContact.status == S.SENDING)
    ):
        raise _refuse(status.HTTP_409_CONFLICT, "An email is going out from this mailbox. Try again in a moment.")
    # Nothing waits on a mailbox that is gone: its queue goes back to ready.
    await session.execute(
        update(OutreachContact)
        .where(OutreachContact.list_id.in_(lists), OutreachContact.status == S.QUEUED)
        .values(status=S.READY, send_after=None)
    )
    await session.delete(box)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- the outbox, as the extension sends it ------------------------------------------


@router.post("/outbox/next", response_model=OutboxNext)
async def outbox_next(user: CurrentUser) -> OutboxNext:
    """The next email for the extension to send, marked sending first so it can never go twice."""
    claimed = await loop.claim(user.id)
    contact, box = claimed.contact, claimed.mailbox
    if contact is None or box is None:
        return OutboxNext(wait_seconds=claimed.wait_seconds)
    return OutboxNext(
        item=OutboxItem(
            contact_id=contact.id,
            mailbox_id=box.id,
            provider=box.provider,
            from_email=box.email,
            to=contact.email,
            subject=contact.subject,
            body=contact.body,
        )
    )


@router.get("/contacts/{contact_id}/attachment")
async def contact_attachment(contact_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    """The resume that goes with the email, in the list's look."""
    contact = await _owned_contact(session, user.id, contact_id)
    listing = await session.get(OutreachList, contact.list_id)
    found = await loop.attachment(session, contact, listing)
    if found is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "There is no resume to attach.")
    data, filename, mime = found
    return Response(
        data, media_type=mime, headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"}
    )


@router.post("/contacts/{contact_id}/delivery", response_model=ContactOut)
async def contact_delivery(contact_id: uuid.UUID, body: DeliveryIn, user: CurrentUser, session: Session) -> ContactOut:
    """How sending went. A "sent" still counts after the email was given up as cut off."""
    contact = await _owned_contact(session, user.id, contact_id)
    late = body.outcome == "sent" and contact.status is S.FAILED and contact.problem == loop.CUT_OFF
    if contact.status is not S.SENDING and not late:
        raise _refuse(status.HTTP_409_CONFLICT, "This email isn't being sent.")
    listing = await session.get(OutreachList, contact.list_id)
    box = await session.get(Mailbox, listing.mailbox_id) if listing.mailbox_id else None
    loop.delivered(contact, box, body.outcome, body.problem.strip())
    return await _contact_out(session, contact)


# --- lists ------------------------------------------------------------------------


@router.post("/lists", response_model=UploadOut, status_code=status.HTTP_201_CREATED)
async def upload_list(
    user: CurrentUser,
    session: Session,
    file: UploadFile = File(...),
    base_resume_id: uuid.UUID | None = Form(default=None),
    mailbox_id: uuid.UUID | None = Form(default=None),
    angle: str = Form(default="", max_length=1000),
) -> UploadOut:
    filename = (file.filename or "list.xlsx")[:200]
    try:
        found = sheet.read(filename, await file.read(sheet.MAX_BYTES + 1))
    except sheet.SheetError as exc:
        raise _refuse(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    if not found.contacts:
        raise _refuse(status.HTTP_422_UNPROCESSABLE_ENTITY, "No email addresses were found in this file.")

    base = await _usable_resume(session, user.id, base_resume_id)
    if mailbox_id is not None:
        await _owned_mailbox(session, user.id, mailbox_id)
    else:
        mailbox_id = next((m.id for m in await _mailboxes(session, user.id)), None)
    listing = OutreachList(
        user_id=user.id,
        name=filename.rsplit(".", 1)[0].replace("_", " ").strip()[:160] or "Email list",
        base_resume_id=base.id if base else None,
        mailbox_id=mailbox_id,
        angle=angle.strip(),
    )
    session.add(listing)
    await session.flush()

    # Never the same person twice: an address emailed from an earlier list starts skipped.
    emailed = dict(
        (
            await session.execute(
                select(OutreachContact.email, func.max(OutreachContact.sent_at))
                .where(
                    OutreachContact.user_id == user.id,
                    OutreachContact.status == S.SENT,
                    OutreachContact.email.in_([c.email for c in found.contacts]),
                )
                .group_by(OutreachContact.email)
            )
        ).all()
    )
    for c in found.contacts:
        sent = emailed.get(c.email)
        session.add(
            OutreachContact(
                list_id=listing.id,
                user_id=user.id,
                email=c.email,
                sheet_row=c.sheet_row,
                full_name=c.full_name,
                first_name=c.first_name,
                job_title=c.job_title,
                company_name=c.company_name,
                website=c.website,
                domain=c.domain,
                is_role_address=c.is_role_address,
                cells=c.cells,
                status=S.SKIPPED if sent else S.NEW,
                problem=f"Already emailed on {sent:%b %d, %Y}." if sent else "",
            )
        )
    await session.flush()
    return UploadOut(
        list=await _detail(session, listing),
        found=Found(
            rows=found.rows,
            added=len(found.contacts),
            invalid=found.invalid,
            duplicates=found.duplicates,
            over_limit=found.over_limit,
            already_emailed=len(emailed),
        ),
    )


@router.get("/lists/{list_id}", response_model=ListDetail)
async def read_list(list_id: uuid.UUID, user: CurrentUser, session: Session) -> ListDetail:
    return await _detail(session, await _owned_list(session, user.id, list_id))


@router.patch("/lists/{list_id}", response_model=ListDetail)
async def change_list(list_id: uuid.UUID, body: ListPatch, user: CurrentUser, session: Session) -> ListDetail:
    listing = await _owned_list(session, user.id, list_id)
    given = body.model_fields_set
    if "name" in given and body.name:
        listing.name = body.name.strip()
    if "angle" in given:
        listing.angle = (body.angle or "").strip()
    if "base_resume_id" in given:
        base = await _usable_resume(session, user.id, body.base_resume_id) if body.base_resume_id else None
        listing.base_resume_id = base.id if base else None
    if "mailbox_id" in given:
        if body.mailbox_id is not None:
            await _owned_mailbox(session, user.id, body.mailbox_id)
        listing.mailbox_id = body.mailbox_id
    return await _detail(session, listing)


@router.delete("/lists/{list_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_list(list_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    listing = await _owned_list(session, user.id, list_id)
    if await session.scalar(
        select(func.count()).where(OutreachContact.list_id == listing.id, OutreachContact.status == S.SENDING)
    ):
        raise _refuse(status.HTTP_409_CONFLICT, "An email from this list is going out. Try again in a moment.")
    await _stop_preparing(session, listing)
    await session.delete(listing)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/lists/{list_id}/prepare", response_model=ListDetail)
async def prepare(list_id: uuid.UUID, body: Pick, user: CurrentUser, session: Session) -> ListDetail:
    """Research, fit and draft: the contacts picked now, or the whole list a few at a time."""
    listing = await _owned_list(session, user.id, list_id)
    if listing.base_resume_id is None:
        raise _refuse(status.HTTP_409_CONFLICT, "Choose the resume this list sends first.")
    if body.contact_ids is None:
        # Everything not prepared yet, failures included: a missing key may be fixed by now.
        await session.execute(
            update(OutreachContact)
            .where(OutreachContact.list_id == listing.id, OutreachContact.status == S.FAILED,
                   OutreachContact.body == "")
            .values(status=S.NEW, problem="")
        )
        listing.is_preparing = True
    else:
        for contact in await _picked(session, listing, body.contact_ids, (S.NEW, S.FAILED)):
            await loop.start(session, contact)
    return await _detail(session, listing)


@router.post("/lists/{list_id}/pause", response_model=ListDetail)
async def pause(list_id: uuid.UUID, user: CurrentUser, session: Session) -> ListDetail:
    listing = await _owned_list(session, user.id, list_id)
    await _stop_preparing(session, listing)
    return await _detail(session, listing)


@router.post("/lists/{list_id}/send", response_model=ListDetail)
async def queue_send(list_id: uuid.UUID, body: SendIn, user: CurrentUser, session: Session) -> ListDetail:
    """Into the outbox: every ready email, or the ones picked. The extension sends them at a person's pace."""
    listing = await _owned_list(session, user.id, list_id)
    box = await session.get(Mailbox, listing.mailbox_id) if listing.mailbox_id else None
    if box is None:
        raise _refuse(status.HTTP_409_CONFLICT, "Choose the mailbox this list sends from.")
    # Sending again is the user's word that the mailbox is fixed (signed in again, say).
    box.problem = ""
    listing.resume_style = {"template": body.template, "accent": body.accent}
    allowed = (S.READY,) if body.contact_ids is None else (S.READY, S.FAILED)
    now = utc_now()
    for contact in await _picked(session, listing, body.contact_ids, allowed):
        if contact.subject.strip() and contact.body.strip():
            contact.status, contact.problem, contact.send_after, contact.send_attempts = S.QUEUED, "", now, 0
    return await _detail(session, listing)


@router.post("/lists/{list_id}/hold", response_model=ListDetail)
async def hold(list_id: uuid.UUID, body: Pick, user: CurrentUser, session: Session) -> ListDetail:
    """Out of the outbox again, before they go."""
    listing = await _owned_list(session, user.id, list_id)
    for contact in await _picked(session, listing, body.contact_ids, (S.QUEUED,)):
        contact.status, contact.send_after = S.READY, None
    return await _detail(session, listing)


# --- contacts ---------------------------------------------------------------------


@router.get("/contacts/{contact_id}", response_model=ContactOut)
async def read_contact(contact_id: uuid.UUID, user: CurrentUser, session: Session) -> ContactOut:
    return await _contact_out(session, await _owned_contact(session, user.id, contact_id))


@router.patch("/contacts/{contact_id}", response_model=ContactOut)
async def change_contact(contact_id: uuid.UUID, body: ContactPatch, user: CurrentUser, session: Session) -> ContactOut:
    contact = await _owned_contact(session, user.id, contact_id)
    if contact.status in (S.SENDING, S.SENT):
        raise _refuse(status.HTTP_409_CONFLICT, "This email has gone out; it can no longer change.")
    given = body.model_fields_set
    for key in ("first_name", "company_name", "subject"):
        if key in given and getattr(body, key) is not None:
            setattr(contact, key, getattr(body, key).strip())
    if "body" in given and body.body is not None:
        contact.body = body.body.strip()
    if "website" in given and body.website is not None:
        contact.website = sheet.website(body.website)
    if body.skipped is True and contact.status is not S.SKIPPED:
        if contact.status is S.PREPARING and contact.generation_id:
            await cancel(session, contact.generation_id)
        contact.status, contact.send_after = S.SKIPPED, None
    elif body.skipped is False and contact.status is S.SKIPPED:
        contact.status, contact.problem = (S.READY if contact.body else S.NEW), ""
    return await _contact_out(session, contact)


@router.post("/contacts/{contact_id}/redo", response_model=ContactOut)
async def redo(contact_id: uuid.UUID, body: RedoIn, user: CurrentUser, session: Session) -> ContactOut:
    """Write the email again, and with ``research`` search the web again first."""
    contact = await _owned_contact(session, user.id, contact_id)
    if contact.status not in OPEN:
        raise _refuse(status.HTTP_409_CONFLICT, "This contact is being prepared or sent right now.")
    listing = await session.get(OutreachList, contact.list_id)
    if listing.base_resume_id is None:
        raise _refuse(status.HTTP_409_CONFLICT, "Choose the resume this list sends first.")
    await loop.start(session, contact, research=body.research)
    return await _contact_out(session, contact)


# --- helpers ----------------------------------------------------------------------


async def _owned_list(session: Session, user_id: uuid.UUID, list_id: uuid.UUID) -> OutreachList:
    row = await session.scalar(select(OutreachList).where(OutreachList.id == list_id, OutreachList.user_id == user_id))
    if row is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "List not found.")
    return row


async def _owned_contact(session: Session, user_id: uuid.UUID, contact_id: uuid.UUID) -> OutreachContact:
    row = await session.scalar(
        select(OutreachContact).where(OutreachContact.id == contact_id, OutreachContact.user_id == user_id)
    )
    if row is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Contact not found.")
    return row


async def _owned_mailbox(session: Session, user_id: uuid.UUID, mailbox_id: uuid.UUID) -> Mailbox:
    row = await session.scalar(select(Mailbox).where(Mailbox.id == mailbox_id, Mailbox.user_id == user_id))
    if row is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "Mailbox not found.")
    return row


async def _mailboxes(session: Session, user_id: uuid.UUID) -> list[Mailbox]:
    return list(await session.scalars(select(Mailbox).where(Mailbox.user_id == user_id).order_by(Mailbox.created_at)))


async def _usable_resume(session: Session, user_id: uuid.UUID, resume_id: uuid.UUID | None) -> BaseResume | None:
    """The resume asked for, or the newest one when none is named."""
    query = usable_resumes(user_id)
    if resume_id is not None:
        row = await session.scalar(query.where(BaseResume.id == resume_id))
        if row is None:
            raise _refuse(status.HTTP_404_NOT_FOUND, "Resume not found.")
        return row
    return await session.scalar(query.order_by(BaseResume.created_at.desc()).limit(1))


async def _picked(
    session: Session, listing: OutreachList, ids: list[uuid.UUID] | None, statuses: tuple[S, ...]
) -> list[OutreachContact]:
    query = select(OutreachContact).where(OutreachContact.list_id == listing.id, OutreachContact.status.in_(statuses))
    if ids is not None:
        query = query.where(OutreachContact.id.in_(ids))
    return list(await session.scalars(query.order_by(OutreachContact.sheet_row)))


async def _stop_preparing(session: Session, listing: OutreachList) -> None:
    listing.is_preparing = False
    for contact in await _picked(session, listing, None, (S.PREPARING,)):
        # A run that finished in the same instant keeps its result.
        if contact.generation_id is None or await cancel(session, contact.generation_id):
            contact.status = S.NEW


async def _mailbox_out(session: Session, box: Mailbox) -> MailboxOut:
    out = MailboxOut.model_validate(box)
    out.sent_today = await loop.sent_in_day(session, box)
    return out


async def _summaries(session: Session, user_id: uuid.UUID) -> list[ListOut]:
    lists = list(
        await session.scalars(
            select(OutreachList).where(OutreachList.user_id == user_id).order_by(OutreachList.created_at.desc())
        )
    )
    counts: dict[uuid.UUID, dict[str, int]] = {row.id: {} for row in lists}
    tallies = await session.execute(
        select(OutreachContact.list_id, OutreachContact.status, func.count())
        .where(OutreachContact.user_id == user_id)
        .group_by(OutreachContact.list_id, OutreachContact.status)
    )
    for list_id, state, count in tallies:
        counts.setdefault(list_id, {})[state.value] = count
    return [_summary(row, counts[row.id]) for row in lists]


def _summary(row: OutreachList, counts: dict[str, int]) -> ListOut:
    return ListOut(
        id=row.id, name=row.name, created_at=row.created_at, base_resume_id=row.base_resume_id,
        mailbox_id=row.mailbox_id, angle=row.angle, is_preparing=row.is_preparing,
        total=sum(counts.values()), counts=counts,
    )


async def _detail(session: Session, listing: OutreachList) -> ListDetail:
    await session.flush()
    rows = (
        await session.execute(
            select(OutreachContact, OutreachCompany.name, Generation.phase, Generation.progress_percent)
            .outerjoin(OutreachCompany, OutreachCompany.id == OutreachContact.company_id)
            .outerjoin(Generation, Generation.id == OutreachContact.generation_id)
            .where(OutreachContact.list_id == listing.id)
            .order_by(OutreachContact.sheet_row, OutreachContact.email)
        )
    ).all()
    counts: dict[str, int] = {}
    contacts = []
    for contact, company, phase, percent in rows:
        counts[contact.status.value] = counts.get(contact.status.value, 0) + 1
        contacts.append(ContactRow(**_row_fields(contact, company, phase, percent)))
    return ListDetail(**_summary(listing, counts).model_dump(), contacts=contacts)


def _row_fields(contact: OutreachContact, company: str | None, phase: str | None, percent: int | None) -> dict:
    preparing = contact.status is S.PREPARING
    return {
        "id": contact.id,
        "email": contact.email,
        "full_name": contact.full_name,
        "first_name": contact.first_name,
        "company": company or contact.company_name or contact.domain,
        "website": contact.website,
        "is_role_address": contact.is_role_address,
        "status": contact.status,
        "problem": contact.problem,
        "phase": (phase or "queued") if preparing else None,
        "percent": (percent or 0) if preparing else 0,
        "sent_at": contact.sent_at,
        "tailored_resume_id": contact.tailored_resume_id,
    }


async def _contact_out(session: Session, contact: OutreachContact) -> ContactOut:
    await session.flush()
    company = await session.get(OutreachCompany, contact.company_id) if contact.company_id else None
    run = await session.get(Generation, contact.generation_id) if contact.generation_id else None
    return ContactOut(
        **_row_fields(contact, company.name if company else None, run.phase if run else None,
                      run.progress_percent if run else None),
        job_title=contact.job_title,
        company_name=contact.company_name,
        domain=contact.domain,
        cells=contact.cells,
        subject=contact.subject,
        body=contact.body,
        research=company.research if company else None,
        researched_at=company.researched_at if company else None,
        sent_from=contact.sent_from,
        send_after=contact.send_after,
        cost_usd_micros=run.total_cost_usd_micros if run else 0,
    )
