"""Recording that a job was applied to."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.application import ApplicationStage, JobApplication, StageTemplate
from app.models.enums import StageStatus


async def start_stages(session: AsyncSession, application: JobApplication) -> None:
    """Give an application the user's default interview pipeline, its first step passed."""
    template = await session.scalar(
        select(StageTemplate).where(
            StageTemplate.user_id == application.user_id, StageTemplate.is_default.is_(True)
        )
    )
    if template is None:
        return
    await session.refresh(template, ["items"])
    for item in template.items:
        session.add(
            ApplicationStage(
                application_id=application.id,
                seq=item.seq,
                name=item.name,
                kind=item.kind,
                status=StageStatus.PASSED if item.kind == "applied" else StageStatus.PENDING,
            )
        )
    await session.flush()
