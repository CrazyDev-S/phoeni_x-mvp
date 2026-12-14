"""Outreach: the user's own mailboxes, the email lists they upload, and the companies behind them."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import CITEXT, JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, PrimaryKey, Timestamps
from app.models.enums import OutreachStatus, pg_enum

OUTREACH_STATUS_ENUM = pg_enum(OutreachStatus, "outreach_status")


def _owner() -> Mapped[uuid.UUID]:
    return mapped_column(
        PGUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )


class Mailbox(PrimaryKey, Timestamps, Base):
    """A mailbox the user sends from: their own webmail, which the PhoeniX extension uses
    in their browser (``extension/src/lib/outreach``). The server never signs in to it
    and holds no password; it keeps the pace and hands the extension one email at a time.
    """

    __tablename__ = "mailboxes"
    __table_args__ = (
        UniqueConstraint("user_id", "email"),
        CheckConstraint("provider IN ('gmail', 'outlook', 'office')", name="provider"),
    )

    user_id: Mapped[uuid.UUID] = _owner()
    # gmail: Gmail or Google Workspace; outlook: Outlook.com and Hotmail; office: Outlook
    # for work or school (Microsoft 365). Each has its own compose page.
    provider: Mapped[str] = mapped_column(Text, nullable=False)
    email: Mapped[str] = mapped_column(CITEXT, nullable=False)
    # Most messages in any 24 hours: providers cap a mailbox, and a burst reads as spam.
    daily_limit: Mapped[int] = mapped_column(Integer, nullable=False, server_default="40")
    # When the extension last sent from it.
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Why the extension could not send from it (signed out, the page changed). Its queue waits while set.
    problem: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class OutreachList(PrimaryKey, Timestamps, Base):
    """One uploaded email list, and what its emails go out with."""

    __tablename__ = "outreach_lists"

    user_id: Mapped[uuid.UUID] = _owner()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    base_resume_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("base_resumes.id", ondelete="SET NULL")
    )
    mailbox_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("mailboxes.id", ondelete="SET NULL")
    )
    # The user's own steer for every email on the list ("open to senior backend roles").
    angle: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # The template and accent the attached resume is drawn in: the portal's choice.
    resume_style: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")
    # Preparing the whole list, a few contacts at a time.
    is_preparing: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")


class OutreachCompany(PrimaryKey, Timestamps, Base):
    """What the web says about one company, researched once for all its contacts."""

    __tablename__ = "outreach_companies"
    __table_args__ = (UniqueConstraint("user_id", "key"),)

    user_id: Mapped[uuid.UUID] = _owner()
    # The company's email domain, or "name:<company>" for a contact on a personal address.
    key: Mapped[str] = mapped_column(Text, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    website: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    research: Mapped[dict | None] = mapped_column(JSONB)
    researched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class OutreachContact(PrimaryKey, Timestamps, Base):
    """One address from a list: who it is, the company behind it, and the email for it."""

    __tablename__ = "outreach_contacts"
    __table_args__ = (
        UniqueConstraint("list_id", "email"),
        Index("ix_outreach_contacts_user_status", "user_id", "status"),
    )

    list_id: Mapped[uuid.UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("outreach_lists.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID] = _owner()
    email: Mapped[str] = mapped_column(CITEXT, nullable=False)
    # Where it sits in the uploaded file, so the list keeps the file's order.
    sheet_row: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    full_name: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    first_name: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    job_title: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    company_name: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # From the sheet, or typed by the user; else found from the domain or by research.
    website: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # The address's domain when it is a company's; empty for Gmail, Outlook and the like.
    domain: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # A shared inbox (info@, careers@): greeted as a team, never by a name.
    is_role_address: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    # The row's other cells, by header, as the file had them.
    cells: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default="{}")

    company_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("outreach_companies.id", ondelete="SET NULL")
    )
    tailored_resume_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("tailored_resumes.id", ondelete="SET NULL")
    )
    generation_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("generations.id", ondelete="SET NULL")
    )

    status: Mapped[OutreachStatus] = mapped_column(
        OUTREACH_STATUS_ENUM, nullable=False, server_default=OutreachStatus.NEW.value
    )
    problem: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    subject: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    body: Mapped[str] = mapped_column(Text, nullable=False, server_default="")

    send_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    send_attempts: Mapped[int] = mapped_column(SmallInteger, nullable=False, server_default="0")
    # Set before the message is handed to the server: a run cut off after it is never resent.
    sending_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The address it went from, kept as text so removing a mailbox keeps the record.
    sent_from: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    message_id: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
