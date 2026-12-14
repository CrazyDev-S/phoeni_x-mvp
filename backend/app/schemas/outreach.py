from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.models.enums import OutreachStatus

Provider = Literal["gmail", "outlook", "office"]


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


class OutboxItem(BaseModel):
    contact_id: uuid.UUID
    mailbox_id: uuid.UUID
    provider: Provider
    from_email: str
    to: str
    subject: str
    body: str


class OutboxNext(BaseModel):
    # The email to send now, already marked sending; None when nothing is due.
    item: OutboxItem | None = None
    # Seconds until the next one is due, when more wait on a mailbox's gap.
    wait_seconds: int | None = None


class DeliveryIn(BaseModel):
    # sent; mailbox: the mailbox can't send (signed out, the page changed), so it is held
    # and the email waits; temporary: try again later; failed: this email can't go.
    outcome: Literal["sent", "mailbox", "temporary", "failed"]
    problem: str = Field(default="", max_length=500)


class ListOut(BaseModel):
    id: uuid.UUID
    name: str
    created_at: datetime
    base_resume_id: uuid.UUID | None
    mailbox_id: uuid.UUID | None
    angle: str
    is_preparing: bool
    total: int
    counts: dict[str, int]


class ContactRow(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str
    first_name: str
    company: str
    website: str
    is_role_address: bool
    status: OutreachStatus
    problem: str
    # While it is being prepared: which step, and how far along.
    phase: str | None = None
    percent: int = 0
    sent_at: datetime | None
    tailored_resume_id: uuid.UUID | None


class ContactOut(ContactRow):
    job_title: str
    company_name: str
    domain: str
    cells: dict[str, str]
    subject: str
    body: str
    research: dict | None
    researched_at: datetime | None
    sent_from: str
    send_after: datetime | None
    cost_usd_micros: int = 0


class ListDetail(ListOut):
    contacts: list[ContactRow]


class Found(BaseModel):
    rows: int
    added: int
    invalid: int
    duplicates: int
    over_limit: int
    already_emailed: int


class UploadOut(BaseModel):
    list: ListDetail
    found: Found


class ResumeChoice(BaseModel):
    id: uuid.UUID
    display_name: str


class OutreachOut(BaseModel):
    lists: list[ListOut]
    mailboxes: list[MailboxOut]
    resumes: list[ResumeChoice]


class ListPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    base_resume_id: uuid.UUID | None = None
    mailbox_id: uuid.UUID | None = None
    angle: str | None = Field(default=None, max_length=1000)


class Pick(BaseModel):
    # None means every contact it applies to.
    contact_ids: list[uuid.UUID] | None = None


class SendIn(Pick):
    # The portal's resume look, for the attached PDF.
    template: str | None = Field(default=None, max_length=40)
    accent: str | None = Field(default=None, pattern=r"^[0-9A-Fa-f]{6}$")


class ContactPatch(BaseModel):
    first_name: str | None = Field(default=None, max_length=80)
    company_name: str | None = Field(default=None, max_length=200)
    website: str | None = Field(default=None, max_length=300)
    subject: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=10_000)
    skipped: bool | None = None


class RedoIn(BaseModel):
    # Search the web again rather than reuse what was found this month.
    research: bool = False
