"""Email: the user's own mailboxes, and the one outbox every feature sends through.

The server never signs in to a mailbox and holds no password. The PhoeniX
extension writes and sends each email in the user's own webmail tab, as they
would by hand (``extension/src/lib/mail``). The server keeps the outbox and the
pace, and hands the extension one email at a time (``shared.mail.outbox``).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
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
from app.models.enums import OutboxStatus, pg_enum

OUTBOX_STATUS_ENUM = pg_enum(OutboxStatus, "outbox_status")


def _owner() -> Mapped[uuid.UUID]:
    return mapped_column(
        PGUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )


class Mailbox(PrimaryKey, Timestamps, Base):
    """A mailbox the user sends from: their own webmail, open in their browser."""

    __tablename__ = "mailboxes"
    __table_args__ = (
        UniqueConstraint("user_id", "email"),
        CheckConstraint("provider IN ('gmail', 'outlook', 'office')", name="provider"),
    )

    user_id: Mapped[uuid.UUID] = _owner()
    # gmail: Gmail or Google Workspace; outlook: Outlook.com and Hotmail; office: Outlook
    # for work or school (Microsoft 365). Each is its own web app.
    provider: Mapped[str] = mapped_column(Text, nullable=False)
    email: Mapped[str] = mapped_column(CITEXT, nullable=False)
    # The sender's name: an email written to go from this mailbox is signed with it.
    name: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # Most messages in any 24 hours: providers cap a mailbox, and a burst reads as spam.
    daily_limit: Mapped[int] = mapped_column(Integer, nullable=False, server_default="40")
    # When the extension last sent from it.
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Why the extension could not send from it (signed out, the page changed). Its queue waits while set.
    problem: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The test email the user last asked for ({state: asked | sending | done, at, where, sent,
    # problem}): it waits here for the browser that has the mailbox open (``shared.mail.presence``).
    test: Mapped[dict | None] = mapped_column(JSONB)


class MailBrowser(PrimaryKey, Timestamps, Base):
    """One of the user's browsers with the PhoeniX extension, and the webmail accounts
    open in it, as the extension last read its tabs. How a mailbox stands comes from
    these: nothing is checked against a list (``shared.mail.presence``)."""

    __tablename__ = "mail_browsers"
    __table_args__ = (UniqueConstraint("user_id", "key"),)

    user_id: Mapped[uuid.UUID] = _owner()
    # The extension's own id for its browser, kept in that browser.
    key: Mapped[str] = mapped_column(Text, nullable=False)
    # "Chrome on Windows".
    label: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # One per account open in a tab there: {provider, email (None when the page doesn't
    # say), name, state, detail}.
    accounts: Mapped[list] = mapped_column(JSONB, nullable=False, server_default="[]")
    # When it last said: one silent for a couple of minutes is closed or asleep.
    seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class OutboxEmail(PrimaryKey, Timestamps, Base):
    """One email to one address, from wherever it was written: an email to an Upwork
    posting's client (a proposal of kind email), or a contact on an Outreach list."""

    __tablename__ = "outbox_emails"
    __table_args__ = (
        Index("ix_outbox_emails_user_status", "user_id", "status"),
        CheckConstraint("source IN ('upwork', 'outreach')", name="source"),
    )

    user_id: Mapped[uuid.UUID] = _owner()
    # Which mailbox sends it. Null once that mailbox is removed: sent_from keeps the record.
    mailbox_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("mailboxes.id", ondelete="SET NULL"), index=True
    )
    to_email: Mapped[str] = mapped_column(CITEXT, nullable=False)
    to_name: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    subject: Mapped[str] = mapped_column(Text, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)

    # "upwork": to a posting's client; "outreach": a contact on a list, with its fitted resume attached.
    source: Mapped[str] = mapped_column(Text, nullable=False)
    # What it is about, as written when it was queued: the posting's title, or the list's name.
    about: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("freelance_jobs.id", ondelete="SET NULL"), index=True
    )
    # An Upwork email is a proposal of kind email: the proposal shows how its sending went.
    proposal_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("proposals.id", ondelete="SET NULL"), index=True
    )
    # One email per contact: sending it again reuses this row.
    outreach_contact_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("outreach_contacts.id", ondelete="SET NULL"), unique=True
    )

    status: Mapped[OutboxStatus] = mapped_column(
        OUTBOX_STATUS_ENUM, nullable=False, server_default=OutboxStatus.QUEUED.value
    )
    problem: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    send_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    send_attempts: Mapped[int] = mapped_column(SmallInteger, nullable=False, server_default="0")
    # Set before the email is handed to the extension: one cut off after it is never resent.
    sending_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The address it went from, kept as text so removing a mailbox keeps the record.
    sent_from: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
