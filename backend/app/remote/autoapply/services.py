"""Auto apply's records: whose turn it is, what was found, what was sent."""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.llm.provider import LLMEvent, LLMProviderPort, LLMRequest, LLMResponse, Usage
from app.models.application import JobApplication
from app.models.auto_apply import ApplyJob
from app.models.enums import (
    ApplicationStatus,
    ApplyStatus,
    LLMProvider,
    ResumeMode,
    ResumeSource,
    ResumeStatus,
    WorkMode,
)
from app.models.generation import LLMCall
from app.models.resume import BaseResume, TailoredResume
from app.remote.orchestration import ats_report
from app.remote.resume.document import Resume
from app.remote.resume.renderer import render_plain_text, render_resume_markdown
from app.remote.services.applications import start_stages
from app.remote.services.job_links import job_key
from app.remote.services.links import link_resume, tracked_postings
from app.services.generation import job_description_hash

CHECK_YOUR_EMAIL = (
    "Submit was pressed, but the site did not confirm it. "
    "Check your email for a confirmation before trying again."
)


def usable_resumes(user_id: uuid.UUID):
    """Resumes auto apply may use as the base for tailoring: any non-archived, final resume."""
    return select(BaseResume).where(
        BaseResume.user_id == user_id,
        BaseResume.is_archived.is_(False),
        BaseResume.status == ResumeStatus.FINAL,
    )


async def sent_today(session: AsyncSession, user_id: uuid.UUID) -> int:
    midnight = utc_now().replace(hour=0, minute=0, second=0, microsecond=0)
    return await session.scalar(
        select(func.count()).select_from(ApplyJob)
        .where(ApplyJob.user_id == user_id, ApplyJob.submitted_at >= midnight)
    ) or 0


async def claim(session: AsyncSession, user_id: uuid.UUID) -> uuid.UUID | None:
    """The user's newest queued posting, taken so no other process takes it too."""
    job = await session.scalar(
        select(ApplyJob)
        .where(ApplyJob.user_id == user_id, ApplyJob.status == ApplyStatus.QUEUED)
        .order_by(ApplyJob.published_at.desc()).limit(1).with_for_update(skip_locked=True)
    )
    if job is None:
        return None
    job.status, job.step, job.problem, job.questions = ApplyStatus.RUNNING, "Starting", "", []
    return job.id


async def already_applied(session: AsyncSession, job: ApplyJob) -> bool:
    key = job_key(job.url)
    return bool((await tracked_postings(session, job.user_id, {key})).get(key))


async def recover(session: AsyncSession) -> None:
    """Sort out the jobs a restart cut off: again if unsent, the user's call if not."""
    cut_off = ApplyJob.status == ApplyStatus.RUNNING
    await session.execute(
        update(ApplyJob).where(cut_off, ApplyJob.submitted_at.is_not(None))
        .values(status=ApplyStatus.WAITING, step="", problem=CHECK_YOUR_EMAIL)
    )
    await session.execute(update(ApplyJob).where(cut_off).values(status=ApplyStatus.QUEUED, step=""))


async def save_tailored(session: AsyncSession, job: ApplyJob, base: BaseResume, resume: Resume) -> TailoredResume:
    row = TailoredResume(
        user_id=job.user_id,
        base_resume_id=base.id,
        display_name=f"{job.company_name} — {job.title}"[:200],
        company_name=job.company_name,
        job_title=job.title,
        job_url=job.url,
        job_source="auto_apply",
        job_description_text=job.description_text,
        job_description_hash=job_description_hash(job.description_text),
        content_markdown=render_resume_markdown(resume),
        content_text=render_plain_text(resume),
        status=ResumeStatus.FINAL,
    )
    session.add(row)
    await session.flush()
    return row


async def save_tailored_pipeline(
    session: AsyncSession,
    job: ApplyJob,
    base: BaseResume,
    result: "GenerationResult",  # noqa: F821
) -> TailoredResume:
    """Save a TailoredResume from a full pipeline GenerationResult, with ATS coverage."""
    row = TailoredResume(
        user_id=job.user_id,
        base_resume_id=base.id,
        display_name=f"{job.company_name} — {job.title}"[:200],
        company_name=job.company_name,
        job_title=job.title,
        job_url=job.url,
        job_source="auto_apply",
        job_description_text=job.description_text,
        job_description_hash=job_description_hash(job.description_text),
        content_markdown=result.content_markdown,
        content_text=result.content_text,
        status=ResumeStatus.NEEDS_REVIEW if result.needs_review else ResumeStatus.FINAL,
        ledger=result.ledger_record(),
        ats_report=result.report,
        flags=result.flags,
        validation={"findings": [f.as_dict() for f in result.findings]} if result.findings else None,
    )
    for key, value in ats_report.coverage_columns(result.report).items():
        setattr(row, key, value)
    session.add(row)
    await session.flush()
    return row


async def tailored_already(session: AsyncSession, job: ApplyJob, base: BaseResume) -> TailoredResume | None:
    return await session.scalar(
        select(TailoredResume).where(
            TailoredResume.base_resume_id == base.id,
            TailoredResume.job_description_hash == job_description_hash(job.description_text),
            TailoredResume.status != ResumeStatus.DRAFT,
        )
    )


async def record_application(session: AsyncSession, job: ApplyJob) -> None:
    """A submitted posting joins the user's applications, with the resume it was sent."""
    row = JobApplication(
        user_id=job.user_id,
        company_name=job.company_name,
        role_title=job.title,
        job_url=job.url,
        job_description_text=job.description_text,
        location=job.location or None,
        work_mode=WorkMode.REMOTE,
        status=ApplicationStatus.APPLIED,
        origin="auto_apply",
        applied_at=utc_now(),
    )
    session.add(row)
    await session.flush()
    await link_resume(session, row, tailored_id=job.tailored_resume_id)
    await start_stages(session, row)
    job.application_id = row.id
    job.status, job.step, job.problem, job.questions = ApplyStatus.APPLIED, "", "", []
    job.finished_at = utc_now()


class Metered:
    """A provider that keeps count of what one job spends."""

    def __init__(self, inner: LLMProviderPort, user_id: uuid.UUID) -> None:
        self.inner, self.user_id = inner, user_id
        self.calls: list[LLMCall] = []

    def __getattr__(self, name: str):
        # Expose inner provider attrs (name, model, spec) so streaming helpers work.
        return getattr(self.inner, name)

    async def complete(self, req: LLMRequest) -> LLMResponse:
        response = await self.inner.complete(req)
        self.calls.append(
            LLMCall(
                user_id=self.user_id, provider=LLMProvider(self.inner.name), model=response.model,
                purpose=req.purpose, stop_reason=response.stop_reason, latency_ms=response.latency_ms,
                cost_usd_micros=response.cost_usd_micros, **response.usage.as_dict(),
            )
        )
        return response

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMEvent]:
        from app.llm.catalog import cost_micros
        started = time.perf_counter()
        usage_data: dict = {}
        stop_reason: str | None = None
        async for event in self.inner.stream(req):
            if event.type == "usage":
                usage_data = event.data
            elif event.type == "done":
                stop_reason = event.data.get("stop_reason")
            yield event
        usage = Usage(
            input_tokens=usage_data.get("input_tokens", 0),
            output_tokens=usage_data.get("output_tokens", 0),
            cache_read_tokens=usage_data.get("cache_read_tokens", 0),
            cache_write_5m_tokens=usage_data.get("cache_write_5m_tokens", 0),
            cache_write_1h_tokens=usage_data.get("cache_write_1h_tokens", 0),
        )
        self.calls.append(
            LLMCall(
                user_id=self.user_id, provider=LLMProvider(self.inner.name),
                model=getattr(self.inner, "model", ""),
                purpose=req.purpose, stop_reason=stop_reason,
                latency_ms=int((time.perf_counter() - started) * 1000),
                cost_usd_micros=cost_micros(getattr(self.inner, "spec", None), usage.as_dict()),
                **usage.as_dict(),
            )
        )

    @property
    def cost_usd_micros(self) -> int:
        return sum(c.cost_usd_micros or 0 for c in self.calls)
