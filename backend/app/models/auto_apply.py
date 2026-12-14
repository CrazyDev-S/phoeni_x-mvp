"""Auto apply: the job boards read for everyone, and what each user applies to from them."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, PrimaryKey, Timestamps
from app.models.enums import ApplyStatus, pg_enum

APPLY_STATUS_ENUM = pg_enum(ApplyStatus, "apply_status")


class JobBoard(Base):
    """A company's public job board. Read once, on a schedule, for every user."""

    __tablename__ = "job_boards"
    __table_args__ = (Index("ix_job_boards_due", "ats", "due_at"),)

    ats: Mapped[str] = mapped_column(Text, primary_key=True)
    token: Mapped[str] = mapped_column(Text, primary_key=True)
    # The company, once a posting has named it.
    name: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    due_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Why the last read failed; empty when it worked.
    problem: Mapped[str] = mapped_column(Text, nullable=False, server_default="")


class BoardPosting(Base):
    """A remote posting from the last week, as its board listed it when last read."""

    __tablename__ = "board_postings"
    __table_args__ = (
        ForeignKeyConstraint(["ats", "token"], ["job_boards.ats", "job_boards.token"], ondelete="CASCADE"),
        Index("ix_board_postings_board", "ats", "token"),
        Index("ix_board_postings_published", "published_at"),
    )

    url: Mapped[str] = mapped_column(Text, primary_key=True)
    ats: Mapped[str] = mapped_column(Text, nullable=False)
    token: Mapped[str] = mapped_column(Text, nullable=False)
    apply_url: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    company: Mapped[str] = mapped_column(Text, nullable=False)
    location: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class AutoApply(Timestamps, Base):
    """One user's auto apply: whether it runs, and what it applies with."""

    __tablename__ = "auto_apply"

    user_id: Mapped[uuid.UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    is_on: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    # When true the system generates a tailored resume for every job automatically.
    # When false the queue pauses at the Resume step so the user can pick or make one.
    auto_resume: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="true")
    # Optional SOCKS5 or HTTP proxy URL (e.g. socks5://user:pass@host:1080).
    # When set, the Playwright browser that fills forms routes through it,
    # so the ATS sees the user's own IP instead of the server's EC2 address.
    proxy_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    base_resume_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("base_resumes.id", ondelete="SET NULL")
    )
    # The job sites whose every company counts: "greenhouse", "lever", "ashby".
    sites: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, server_default="{}")
    # Words a posting's title must hold one of. Empty takes every title.
    titles: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, server_default="{}")
    # Places a posting may be remote in. Empty takes every place.
    places: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, server_default="{}")
    # Submissions a day: the ceiling on what a forgotten run can send or spend.
    daily_limit: Mapped[int] = mapped_column(Integer, nullable=False, server_default="50")


class ApplyCompany(PrimaryKey, Timestamps, Base):
    """A company the user named: its board counts whether or not its site is on."""

    __tablename__ = "apply_companies"
    __table_args__ = (
        UniqueConstraint("user_id", "ats", "token"),
        ForeignKeyConstraint(["ats", "token"], ["job_boards.ats", "job_boards.token"]),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    link: Mapped[str] = mapped_column(Text, nullable=False)
    ats: Mapped[str] = mapped_column(Text, nullable=False)
    token: Mapped[str] = mapped_column(Text, nullable=False)


class ApplyJob(PrimaryKey, Timestamps, Base):
    __tablename__ = "apply_jobs"
    __table_args__ = (
        UniqueConstraint("user_id", "url"),
        Index("ix_apply_jobs_queue", "user_id", "status", "published_at"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    url: Mapped[str] = mapped_column(Text, nullable=False)
    apply_url: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    company_name: Mapped[str] = mapped_column(Text, nullable=False)
    location: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    description_text: Mapped[str] = mapped_column(Text, nullable=False)
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    # The user asked for this very job, so the queue keeps it whatever else they choose.
    picked: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    status: Mapped[ApplyStatus] = mapped_column(
        APPLY_STATUS_ENUM, nullable=False, server_default=ApplyStatus.QUEUED.value
    )
    # What it is doing now, in the user's words.
    step: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # Why it stopped, or what it waits for.
    problem: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # Questions only the user can answer: [{label, type, options}].
    questions: Mapped[list] = mapped_column(JSONB, nullable=False, server_default="[]")
    # Set just BEFORE Submit is pressed. A run cut off after this may have been
    # sent, so it is never repeated without the user.
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cost_usd_micros: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default="0")

    # A security / verification code the user pasted: injected into the form on the next run.
    pending_code: Mapped[str | None] = mapped_column(Text, nullable=True)

    # A resume the user manually chose for this specific job (overrides auto_resume logic).
    chosen_base_resume_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("base_resumes.id", ondelete="SET NULL")
    )
    tailored_resume_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("tailored_resumes.id", ondelete="SET NULL")
    )
    application_id: Mapped[uuid.UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("job_applications.id", ondelete="SET NULL")
    )
