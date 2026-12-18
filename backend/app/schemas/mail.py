from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.models.enums import OutboxStatus

Provider = Literal["gmail", "outlook", "office"]


# --- mailboxes --------------------------------------------------------------------


class MailboxIn(BaseModel):
    provider: Provider
    email: EmailStr
    daily_limit: int = Field(default=40, ge=1, le=500)


class MailboxPatch(BaseModel):
    daily_limit: int = Field(ge=1, le=500)


class MailboxOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    provider: Provider
    email: str
    daily_limit: int
    verified_at: datetime | None
    problem: str
    sent_today: int = 0


class MailboxTested(BaseModel):
    # What the extension saw sending the mailbox a test email to itself.
    sent: bool
    problem: str = Field(default="", max_length=500)


# --- the outbox, as the extension sends it ------------------------------------------


class OpenTabIn(BaseModel):
    provider: Provider
    # The account the tab is signed in to, when its page says; None for any.
    email: str | None = Field(default=None, max_length=320)


class NextIn(BaseModel):
    # The webmail tabs open in the browser: only their mailboxes send.
    tabs: list[OpenTabIn] = Field(default_factory=list, max_length=30)


class OutboxItem(BaseModel):
    id: uuid.UUID
    mailbox_id: uuid.UUID
    provider: Provider
    from_email: str
    to: str
    subject: str
    body: str
    # A file goes with it (Outreach's fitted resume): fetch it from /outbox/{id}/attachment.
    attachment: bool


class OutboxNext(BaseModel):
    # The email to send now, already marked sending; None when nothing is due.
    item: OutboxItem | None = None
    # Seconds until the next one is due, when more wait on a mailbox's gap.
    wait_seconds: int | None = None


class DeliveryIn(BaseModel):
    # sent; mailbox: the mailbox can't send (signed out, the page changed), so it is held
    # and the email waits; waiting: its tab closed, so it waits for the tab; temporary:
    # try again later; failed: this email can't go.
    outcome: Literal["sent", "mailbox", "waiting", "temporary", "failed"]
    problem: str = Field(default="", max_length=500)


# --- the outbox, as the portal shows it ---------------------------------------------


class OutboxRow(BaseModel):
    id: uuid.UUID
    to_email: str
    to_name: str
    subject: str
    body: str
    status: OutboxStatus
    problem: str
    source: Literal["upwork", "outreach"]
    about: str
    job_id: uuid.UUID | None
    outreach_list_id: uuid.UUID | None = None
    outreach_contact_id: uuid.UUID | None
    mailbox_id: uuid.UUID | None
    # The mailbox it goes from, or went from.
    from_email: str
    created_at: datetime
    send_after: datetime | None
    sent_at: datetime | None


class MailOut(BaseModel):
    mailboxes: list[MailboxOut]
    outbox: list[OutboxRow]


class RetryIn(BaseModel):
    # Send it from another mailbox; None keeps the one it had.
    mailbox_id: uuid.UUID | None = None


# --- Upwork clients ---------------------------------------------------------------


class LastSent(BaseModel):
    status: OutboxStatus
    at: datetime


class Recipient(BaseModel):
    address: str
    # The person's name, or the company's for a company address.
    name: str
    role: str
    # verified / likely: the email finder's; seen: a page showed it; unconfirmed: nothing showed it.
    status: Literal["verified", "likely", "seen", "unconfirmed"]
    # Who found it: "Apollo", "Pattern of 3", "Seen on acme.com".
    source: str
    # This user's newest email to the address, from any posting or list.
    last: LastSent | None = None


class Draft(BaseModel):
    proposal_id: uuid.UUID
    subject: str
    body: str


class UpworkClient(BaseModel):
    job_id: uuid.UUID
    upwork_id: str
    title: str
    company: str
    person: str
    found_at: str | None
    recipients: list[Recipient]
    # This user's newest email for the posting, from the writer.
    draft: Draft | None = None


class RecipientIn(BaseModel):
    address: EmailStr
    name: str = Field(default="", max_length=160)


class SendIn(BaseModel):
    mailbox_id: uuid.UUID
    job_id: uuid.UUID
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=20_000)
    # Each picked address gets its own email.
    recipients: list[RecipientIn] = Field(min_length=1, max_length=25)


class SendOut(BaseModel):
    queued: list[OutboxRow]
    # Addresses left out because an email to them is already in the outbox.
    skipped: list[str]
