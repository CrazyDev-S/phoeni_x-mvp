"""Outreach: the email lists the user uploads, and the emails written for them.

Sending is Email's (``api/v1/shared/email``): a ready email goes into its one
outbox, from the list's mailbox. Once it is there, the outbox email's status
(queued, sending, sent, failed) is the contact's.
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile, status
from sqlalchemy import String, cast, delete, func, select, update

from app.core.deps import CurrentUser, Session
from app.models.enums import OutboxStatus, OutreachStatus
from app.models.generation import Generation
from app.models.mail import Mailbox, OutboxEmail
from app.models.outreach import OutreachCompany, OutreachContact, OutreachList
from app.models.resume import BaseResume
from app.remote.autoapply.services import usable_resumes
from app.remote.outreach import loop, sheet
from app.schemas.mail import MailboxOut
from app.schemas.outreach import (
    ContactOut,
    ContactPatch,
    ContactRow,
    Found,
    ListDetail,
    ListOut,
    ListPatch,
    OutreachOut,
    Pick,
    RedoIn,
    ResumeChoice,
    SendIn,
    UploadOut,
)
from app.services.generation import cancel
from app.shared.mail import outbox

router = APIRouter(prefix="/outreach", tags=["outreach"])

S = OutreachStatus
Out = OutboxStatus
# What the user may still change, stop or redo; the rest is under way or done.
OPEN = (S.NEW, S.READY, S.FAILED, S.SKIPPED)
# An email in the outbox that the contact can no longer take back.
GONE = (Out.SENDING, Out.SENT)


def _refuse(code: int, message: str) -> HTTPException:
    return HTTPException(status_code=code, detail={"code": "OUTREACH", "message": message})


def _status(contact: OutreachContact, email: OutboxEmail | None) -> OutreachStatus:
    """Where the contact stands: its email's place in the outbox, once it has one."""
    return S(email.status.value) if email is not None else contact.status


# --- overview ---------------------------------------------------------------------


@router.get("", response_model=OutreachOut)
async def overview(user: CurrentUser, session: Session) -> OutreachOut:
    resumes = await session.scalars(usable_resumes(user.id).order_by(BaseResume.created_at.desc()))
    mailboxes = await session.scalars(select(Mailbox).where(Mailbox.user_id == user.id).order_by(Mailbox.created_at))
    return OutreachOut(
        lists=await _summaries(session, user.id),
        mailboxes=[
            MailboxOut.model_validate(m).model_copy(update={"sent_today": await outbox.sent_in_day(session, m)})
            for m in mailboxes.all()
        ],
        resumes=[ResumeChoice(id=r.id, display_name=r.display_name) for r in resumes],
    )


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
        mailbox_id = await session.scalar(
            select(Mailbox.id).where(Mailbox.user_id == user.id).order_by(Mailbox.created_at).limit(1)
        )
    listing = OutreachList(
        user_id=user.id,
        name=filename.rsplit(".", 1)[0].replace("_", " ").strip()[:160] or "Email list",
        base_resume_id=base.id if base else None,
        mailbox_id=mailbox_id,
        angle=angle.strip(),
    )
    session.add(listing)
    await session.flush()

    # Never the same person twice: an address already emailed, from a list or an Upwork posting, starts skipped.
    emailed = {
        address.lower(): sent
        for address, sent in (
            await session.execute(
                select(OutboxEmail.to_email, func.max(OutboxEmail.sent_at))
                .where(
                    OutboxEmail.user_id == user.id,
                    OutboxEmail.status == Out.SENT,
                    OutboxEmail.to_email.in_([c.email for c in found.contacts]),
                )
                .group_by(OutboxEmail.to_email)
            )
        ).all()
    }
    for c in found.contacts:
        sent = emailed.get(c.email.lower())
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
            # What waits in the outbox goes from the list's new mailbox.
            await session.execute(
                update(OutboxEmail)
                .where(OutboxEmail.outreach_contact_id.in_(_contacts_of(listing)), OutboxEmail.status == Out.QUEUED)
                .values(mailbox_id=body.mailbox_id)
            )
        listing.mailbox_id = body.mailbox_id
    return await _detail(session, listing)


@router.delete("/lists/{list_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_list(list_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    listing = await _owned_list(session, user.id, list_id)
    if await outbox.busy(session, OutboxEmail.outreach_contact_id.in_(_contacts_of(listing))):
        raise _refuse(status.HTTP_409_CONFLICT, "An email from this list is going out. Try again in a moment.")
    await _stop_preparing(session, listing)
    # Nothing goes out for a list that is gone; what went stays in Email's outbox as a record.
    await session.execute(
        delete(OutboxEmail).where(
            OutboxEmail.outreach_contact_id.in_(_contacts_of(listing)), OutboxEmail.status.in_((Out.QUEUED, Out.FAILED))
        )
    )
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
        for contact, email in await _picked(session, listing, body.contact_ids):
            if email is None and contact.status in (S.NEW, S.FAILED):
                await loop.start(session, contact)
    return await _detail(session, listing)


@router.post("/lists/{list_id}/pause", response_model=ListDetail)
async def pause(list_id: uuid.UUID, user: CurrentUser, session: Session) -> ListDetail:
    listing = await _owned_list(session, user.id, list_id)
    await _stop_preparing(session, listing)
    return await _detail(session, listing)


@router.post("/lists/{list_id}/send", response_model=ListDetail)
async def queue_send(list_id: uuid.UUID, body: SendIn, user: CurrentUser, session: Session) -> ListDetail:
    """Into Email's outbox: every ready email, or the ones picked (a failed one goes again)."""
    listing = await _owned_list(session, user.id, list_id)
    box = await session.get(Mailbox, listing.mailbox_id) if listing.mailbox_id else None
    if box is None:
        raise _refuse(status.HTTP_409_CONFLICT, "Choose the mailbox this list sends from.")
    # Sending again is the user's word that the mailbox is fixed (signed in again, say).
    box.problem = ""
    listing.resume_style = {"template": body.template, "accent": body.accent}
    for contact, email in await _picked(session, listing, body.contact_ids):
        again = email is not None and email.status is Out.FAILED and body.contact_ids is not None
        if contact.status is not S.READY or (email is not None and not again):
            continue
        if not (contact.subject.strip() and contact.body.strip()):
            continue
        if email is None:
            email = OutboxEmail(user_id=user.id, source="outreach", outreach_contact_id=contact.id)
            session.add(email)
        email.to_email, email.to_name = contact.email, contact.full_name or contact.first_name
        email.subject, email.body, email.about = contact.subject, contact.body, listing.name
        outbox.queue(email, box.id)
    return await _detail(session, listing)


@router.post("/lists/{list_id}/hold", response_model=ListDetail)
async def hold(list_id: uuid.UUID, body: Pick, user: CurrentUser, session: Session) -> ListDetail:
    """Out of the outbox again, before they go."""
    listing = await _owned_list(session, user.id, list_id)
    for _, email in await _picked(session, listing, body.contact_ids):
        if email is not None and email.status is Out.QUEUED:
            await session.delete(email)
    return await _detail(session, listing)


# --- contacts ---------------------------------------------------------------------


@router.get("/contacts/{contact_id}", response_model=ContactOut)
async def read_contact(contact_id: uuid.UUID, user: CurrentUser, session: Session) -> ContactOut:
    return await _contact_out(session, await _owned_contact(session, user.id, contact_id))


@router.patch("/contacts/{contact_id}", response_model=ContactOut)
async def change_contact(contact_id: uuid.UUID, body: ContactPatch, user: CurrentUser, session: Session) -> ContactOut:
    contact = await _owned_contact(session, user.id, contact_id)
    email = await _email_of(session, contact)
    if email is not None and email.status in GONE:
        raise _refuse(status.HTTP_409_CONFLICT, "This email has gone out; it can no longer change.")
    given = body.model_fields_set
    for key in ("first_name", "company_name", "subject"):
        if key in given and getattr(body, key) is not None:
            setattr(contact, key, getattr(body, key).strip())
    if "body" in given and body.body is not None:
        contact.body = body.body.strip()
    if "website" in given and body.website is not None:
        contact.website = sheet.website(body.website)
    if email is not None:
        # The outbox sends its own copy: it follows the edit until it goes.
        email.subject, email.body = contact.subject, contact.body
    if body.skipped is True and contact.status is not S.SKIPPED:
        if contact.status is S.PREPARING and contact.generation_id:
            await cancel(session, contact.generation_id)
        if email is not None:
            await session.delete(email)
        contact.status = S.SKIPPED
    elif body.skipped is False and contact.status is S.SKIPPED:
        contact.status, contact.problem = (S.READY if contact.body else S.NEW), ""
    return await _contact_out(session, contact)


@router.post("/contacts/{contact_id}/redo", response_model=ContactOut)
async def redo(contact_id: uuid.UUID, body: RedoIn, user: CurrentUser, session: Session) -> ContactOut:
    """Write the email again, and with ``research`` search the web again first."""
    contact = await _owned_contact(session, user.id, contact_id)
    email = await _email_of(session, contact)
    if _status(contact, email) not in OPEN:
        raise _refuse(status.HTTP_409_CONFLICT, "This contact is being prepared or sent right now.")
    listing = await session.get(OutreachList, contact.list_id)
    if listing.base_resume_id is None:
        raise _refuse(status.HTTP_409_CONFLICT, "Choose the resume this list sends first.")
    # A failed email gives way to the new one.
    if email is not None:
        await session.delete(email)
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


async def _usable_resume(session: Session, user_id: uuid.UUID, resume_id: uuid.UUID | None) -> BaseResume | None:
    """The resume asked for, or the newest one when none is named."""
    query = usable_resumes(user_id)
    if resume_id is not None:
        row = await session.scalar(query.where(BaseResume.id == resume_id))
        if row is None:
            raise _refuse(status.HTTP_404_NOT_FOUND, "Resume not found.")
        return row
    return await session.scalar(query.order_by(BaseResume.created_at.desc()).limit(1))


def _contacts_of(listing: OutreachList):
    return select(OutreachContact.id).where(OutreachContact.list_id == listing.id)


async def _email_of(session: Session, contact: OutreachContact) -> OutboxEmail | None:
    return await session.scalar(select(OutboxEmail).where(OutboxEmail.outreach_contact_id == contact.id))


async def _picked(
    session: Session, listing: OutreachList, ids: list[uuid.UUID] | None
) -> list[tuple[OutreachContact, OutboxEmail | None]]:
    """The list's contacts (those picked, or all), each with its email in the outbox if it has one."""
    query = (
        select(OutreachContact, OutboxEmail)
        .outerjoin(OutboxEmail, OutboxEmail.outreach_contact_id == OutreachContact.id)
        .where(OutreachContact.list_id == listing.id)
    )
    if ids is not None:
        query = query.where(OutreachContact.id.in_(ids))
    return [tuple(row) for row in (await session.execute(query.order_by(OutreachContact.sheet_row))).all()]


async def _stop_preparing(session: Session, listing: OutreachList) -> None:
    listing.is_preparing = False
    preparing = await session.scalars(
        select(OutreachContact).where(OutreachContact.list_id == listing.id, OutreachContact.status == S.PREPARING)
    )
    for contact in preparing.all():
        # A run that finished in the same instant keeps its result.
        if contact.generation_id is None or await cancel(session, contact.generation_id):
            contact.status = S.NEW


def _shown_status():
    """A contact's status in SQL, as ``_status`` has it."""
    return func.coalesce(cast(OutboxEmail.status, String), cast(OutreachContact.status, String))


async def _summaries(session: Session, user_id: uuid.UUID) -> list[ListOut]:
    lists = list(
        await session.scalars(
            select(OutreachList).where(OutreachList.user_id == user_id).order_by(OutreachList.created_at.desc())
        )
    )
    counts: dict[uuid.UUID, dict[str, int]] = {row.id: {} for row in lists}
    shown = _shown_status()
    tallies = await session.execute(
        select(OutreachContact.list_id, shown, func.count())
        .outerjoin(OutboxEmail, OutboxEmail.outreach_contact_id == OutreachContact.id)
        .where(OutreachContact.user_id == user_id)
        .group_by(OutreachContact.list_id, shown)
    )
    for list_id, state, count in tallies:
        counts.setdefault(list_id, {})[state] = count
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
            select(OutreachContact, OutboxEmail, OutreachCompany.name, Generation.phase, Generation.progress_percent)
            .outerjoin(OutboxEmail, OutboxEmail.outreach_contact_id == OutreachContact.id)
            .outerjoin(OutreachCompany, OutreachCompany.id == OutreachContact.company_id)
            .outerjoin(Generation, Generation.id == OutreachContact.generation_id)
            .where(OutreachContact.list_id == listing.id)
            .order_by(OutreachContact.sheet_row, OutreachContact.email)
        )
    ).all()
    counts: dict[str, int] = {}
    contacts = []
    for contact, email, company, phase, percent in rows:
        fields = _row_fields(contact, email, company, phase, percent)
        counts[fields["status"].value] = counts.get(fields["status"].value, 0) + 1
        contacts.append(ContactRow(**fields))
    return ListDetail(**_summary(listing, counts).model_dump(), contacts=contacts)


def _row_fields(
    contact: OutreachContact, email: OutboxEmail | None, company: str | None, phase: str | None, percent: int | None
) -> dict:
    shown = _status(contact, email)
    preparing = shown is S.PREPARING
    return {
        "id": contact.id,
        "email": contact.email,
        "full_name": contact.full_name,
        "first_name": contact.first_name,
        "company": company or contact.company_name or contact.domain,
        "website": contact.website,
        "is_role_address": contact.is_role_address,
        "status": shown,
        "problem": email.problem if email is not None else contact.problem,
        "phase": (phase or "queued") if preparing else None,
        "percent": (percent or 0) if preparing else 0,
        "sent_at": email.sent_at if email is not None else None,
        "tailored_resume_id": contact.tailored_resume_id,
    }


async def _contact_out(session: Session, contact: OutreachContact) -> ContactOut:
    await session.flush()
    email = await _email_of(session, contact)
    company = await session.get(OutreachCompany, contact.company_id) if contact.company_id else None
    run = await session.get(Generation, contact.generation_id) if contact.generation_id else None
    return ContactOut(
        **_row_fields(contact, email, company.name if company else None, run.phase if run else None,
                      run.progress_percent if run else None),
        job_title=contact.job_title,
        company_name=contact.company_name,
        domain=contact.domain,
        cells=contact.cells,
        subject=contact.subject,
        body=contact.body,
        research=company.research if company else None,
        researched_at=company.researched_at if company else None,
        sent_from=email.sent_from if email is not None else "",
        send_after=email.send_after if email is not None else None,
        cost_usd_micros=run.total_cost_usd_micros if run else 0,
    )
