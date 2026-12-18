"""Enumerations.

Native PostgreSQL enums are used only for genuinely closed sets. Anything a
user can configure - most importantly interview stage names - is ``text``
plus a lookup table, because ``ALTER TYPE ... ADD VALUE`` cannot run inside a
transaction on every path and values can never be removed. Modelling a
user-editable pipeline as an enum guarantees a migration crisis the first
time somebody adds "Take-home review".
"""

from __future__ import annotations

from enum import StrEnum

from sqlalchemy import Enum as SAEnum


def pg_enum[E: StrEnum](enum_cls: type[E], name: str) -> SAEnum:
    """Native PostgreSQL enum whose labels are the enum VALUES.

    Without ``values_callable`` SQLAlchemy emits member NAMES ("GROUNDED"),
    which then disagree with every server_default and every value the API
    serialises.
    """
    return SAEnum(
        enum_cls,
        name=name,
        native_enum=True,
        values_callable=lambda c: [m.value for m in c],
    )


class LLMProvider(StrEnum):
    ANTHROPIC = "anthropic"
    OPENAI = "openai"


class CredentialStatus(StrEnum):
    UNVERIFIED = "unverified"
    VALID = "valid"
    INVALID = "invalid"
    REVOKED = "revoked"


class ResumeSource(StrEnum):
    UPLOAD = "upload"
    GENERATED_STORY = "generated_story"
    GENERATED_JOB = "generated_job"
    TAILORED_JOB = "tailored_job"
    TAILORED_INSTRUCTION = "tailored_instruction"


class ResumeMode(StrEnum):
    """Mode A / Mode B from the generator prompt."""

    GROUNDED = "grounded"
    CONSTRUCTED = "constructed"


class WorkMode(StrEnum):
    ONSITE = "onsite"
    HYBRID = "hybrid"
    REMOTE = "remote"


class GenerationKind(StrEnum):
    RESUME_STORY = "resume_story"
    RESUME_JOB = "resume_job"
    TAILOR_JOB = "tailor_job"
    TAILOR_INSTRUCTION = "tailor_instruction"
    RESUME_REPAIR = "resume_repair"
    # An uploaded document restructured into the house format.
    RESUME_IMPORT = "resume_import"
    # Interview prep written for a saved resume, in place.
    RESUME_PREP = "resume_prep"
    FORM_ANSWER = "form_answer"
    JD_PARSE = "jd_parse"
    # Freelancing: a proposal drafted for an Upwork posting.
    PROPOSAL = "proposal"
    # Freelancing: a profile version written or revised from the user's instruction.
    PROFILE = "profile"
    # Freelancing: live products like a posting's, found on the web for its shared row.
    PORTFOLIO = "portfolio"
    # Freelancing: who a posting's client is, and their LinkedIn, found from the page and the web.
    CLIENT_IDENTITY = "client_identity"
    # Runs of a removed client email finder: kept so their rows and costs still load.
    CLIENT_EMAIL = "client_email"
    # Remote: one outreach contact's company researched, resume fitted, email drafted.
    OUTREACH = "outreach"


class GenerationStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"
    NEEDS_REVIEW = "needs_review"


class ApplicationStatus(StrEnum):
    SAVED = "saved"
    APPLIED = "applied"
    IN_PROCESS = "in_process"
    OFFER = "offer"
    HIRED = "hired"
    REJECTED = "rejected"
    WITHDRAWN = "withdrawn"
    GHOSTED = "ghosted"


class StageStatus(StrEnum):
    PENDING = "pending"
    SCHEDULED = "scheduled"
    IN_PROGRESS = "in_progress"
    PASSED = "passed"
    FAILED = "failed"
    # A resting state for display only. The truth for "rescheduled twice, then
    # passed" lives in application_stage_events.
    RESCHEDULED = "rescheduled"
    CANCELLED = "cancelled"
    NO_SHOW = "no_show"
    WAITING_FEEDBACK = "waiting_feedback"
    SKIPPED = "skipped"


class MeetingStatus(StrEnum):
    SCHEDULED = "scheduled"
    HELD = "held"
    CANCELLED = "cancelled"
    RESCHEDULED = "rescheduled"
    NO_SHOW = "no_show"


class ResumeStatus(StrEnum):
    DRAFT = "draft"
    NEEDS_REVIEW = "needs_review"
    FINAL = "final"


class MaintainedJobStatus(StrEnum):
    ACTIVE = "active"
    ENDED = "ended"


class Severity(StrEnum):
    ERROR = "error"
    WARNING = "warning"
    INFO = "info"


# --- Freelancing -------------------------------------------------------------


class FreelanceJobType(StrEnum):
    HOURLY = "hourly"
    FIXED = "fixed"


class FreelanceTrackStage(StrEnum):
    """The bidding pipeline, in the order a job moves through it.

    A closed set: unlike interview stages, Upwork's own states are fixed, so a
    native enum is right here and the tracking board can rely on the order.
    """

    FOCUSED = "focused"
    PROPOSAL_DRAFTED = "proposal_drafted"
    SUBMITTED = "submitted"
    VIEWED = "viewed"
    INTERVIEWING = "interviewing"
    HIRED = "hired"
    DECLINED = "declined"
    WITHDRAWN = "withdrawn"
    CLOSED = "closed"


class FreelanceAlertKind(StrEnum):
    """What a watched posting's client just did, as the team is told it."""

    # The client came back to the posting (Upwork's "last viewed by client").
    CLIENT_VIEWED = "client_viewed"
    # Upwork's "Interviewing" count went up.
    INTERVIEW_STARTED = "interview_started"


class ProposalStatus(StrEnum):
    DRAFT = "draft"
    READY = "ready"
    SUBMITTED = "submitted"
    ARCHIVED = "archived"


class ProposalKind(StrEnum):
    """What the writer writes for a posting: Upwork's cover letter, or an email to the client."""

    PROPOSAL = "proposal"
    EMAIL = "email"


class ApplyStatus(StrEnum):
    """Where one posting stands in auto apply. WAITING needs a person."""

    QUEUED = "queued"
    RUNNING = "running"
    WAITING = "waiting"
    APPLIED = "applied"
    SKIPPED = "skipped"
    FAILED = "failed"


class OutreachStatus(StrEnum):
    """Where one address on an uploaded email list stands.

    A contact stores only its preparing states (new, preparing, ready, failed,
    skipped). Once its email is in the outbox, the outbox email's own status
    (queued, sending, sent, failed) is what it shows: see ``OutboxStatus``.
    """

    NEW = "new"
    PREPARING = "preparing"
    # Company researched, resume fitted, email drafted: the user's to read and send.
    READY = "ready"
    FAILED = "failed"
    QUEUED = "queued"
    SENDING = "sending"
    SENT = "sent"
    SKIPPED = "skipped"


class OutboxStatus(StrEnum):
    """Where one email in the outbox stands (``shared.mail``)."""

    QUEUED = "queued"
    # Handed to the extension, committed first so it can never go twice.
    SENDING = "sending"
    SENT = "sent"
    FAILED = "failed"
