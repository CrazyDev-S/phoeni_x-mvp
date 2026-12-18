"""The email finder: each user's keys for the contact services, and what was found.

A key is the user's own free account at a service such as Apollo or Hunter,
sealed like an AI provider key. What a key finds is the team's: one record per
LinkedIn person, so nobody spends a credit on someone already looked up. What
a company's mail is known to do is the team's too: one record per domain.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    DateTime,
    ForeignKey,
    LargeBinary,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, PrimaryKey, Timestamps


class EmailServiceKey(PrimaryKey, Timestamps, Base):
    """One user's API key at one contact service."""

    __tablename__ = "email_service_keys"
    __table_args__ = (UniqueConstraint("user_id", "service"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # "apollo", "prospeo", "bytemine" or "hunter": a key of email_finder.services.SERVICES.
    service: Mapped[str] = mapped_column(Text, nullable=False)

    key_ciphertext: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    key_nonce: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    encryption_key_version: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    key_last4: Mapped[str] = mapped_column(String(8), nullable=False)

    # The service said the month's free credits are spent: skipped until then.
    out_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The service refused the key; cleared when a new key is saved.
    last_error: Mapped[str | None] = mapped_column(Text)


class LinkedInContact(Base):
    """The emails found for one LinkedIn person, shared by everyone."""

    __tablename__ = "linkedin_contacts"

    # The canonical profile address (shared.linkedin.profile).
    url: Mapped[str] = mapped_column(Text, primary_key=True)
    # [{"address", "kind": "work" | "personal", "status": "verified" | "likely", "service", "found_at"}].
    emails: Mapped[list] = mapped_column(JSONB, nullable=False, server_default=text("'[]'::jsonb"))
    # {service: when it last found nothing}, so a miss isn't paid for again soon.
    missed: Mapped[dict] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    found_by_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()"), nullable=False
    )


class EmailDomain(Base):
    """The real addresses known at a company's domain, shared by everyone (``shared.email_finder.own``)."""

    __tablename__ = "email_domains"

    domain: Mapped[str] = mapped_column(Text, primary_key=True)
    # Real addresses there, each with its owner: [{"name", "address", "source", "found_at"}].
    # Together they show how the company writes its addresses.
    examples: Mapped[list] = mapped_column(JSONB, nullable=False, server_default=text("'[]'::jsonb"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()"), nullable=False
    )
