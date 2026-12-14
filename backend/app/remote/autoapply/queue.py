"""A user's queue: the board postings that match what they asked for."""

from __future__ import annotations

import re
import uuid

from sqlalchemy import and_, delete, func, literal, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.auto_apply import ApplyCompany, ApplyJob, AutoApply, BoardPosting
from app.models.enums import ApplyStatus
from app.remote.autoapply.sources import MAX_AGE, Posting, SourceError

# A location that names no place: the job can be done from any.
ANYWHERE = (
    r"^(\W|remote|fully|100|anywhere|worldwide|global|globally|international|distributed"
    r"|world|work|from|home|first|only|in|the|or)*$"
)
SAME_PLACE = (
    ("us", "usa", "united states", "north america", "americas", "amer"),
    ("uk", "united kingdom", "great britain", "england"),
)


def _wanted(auto: AutoApply):
    """The postings this user's queue should hold."""
    named = select(ApplyCompany.id).where(
        ApplyCompany.user_id == auto.user_id,
        ApplyCompany.ats == BoardPosting.ats,
        ApplyCompany.token == BoardPosting.token,
    ).exists()
    rules = [BoardPosting.published_at >= utc_now() - MAX_AGE, or_(named, BoardPosting.ats.in_(auto.sites))]
    if auto.titles:
        rules.append(or_(*(BoardPosting.title.icontains(t, autoescape=True) for t in auto.titles)))
    if auto.places:
        rules.append(or_(BoardPosting.location.op("~*")(ANYWHERE), BoardPosting.location.op("~*")(_places(auto.places))))
    return and_(*rules)


def _places(places: list[str]) -> str:
    words: dict[str, None] = {}
    for place in places:
        word = place.lower()
        words.update(dict.fromkeys(next((same for same in SAME_PLACE if word in same), (word,))))
    # Whole words: "us" is not in Australia.
    return r"\y(" + "|".join(map(re.escape, words)) + r")\y"


async def fill(session: AsyncSession, auto: AutoApply) -> None:
    """Queue what matches now, and drop what waits but no longer does."""
    wanted = _wanted(auto)
    await session.execute(
        delete(ApplyJob).where(
            ApplyJob.user_id == auto.user_id,
            ApplyJob.status == ApplyStatus.QUEUED,
            ApplyJob.picked.is_(False),
            ApplyJob.url.not_in(select(BoardPosting.url).where(wanted)),
        ).execution_options(synchronize_session=False)
    )
    # One job is often posted once per country. It is applied to once.
    known = select(ApplyJob.id).where(
        ApplyJob.user_id == auto.user_id,
        or_(
            ApplyJob.url == BoardPosting.url,
            and_(ApplyJob.company_name == BoardPosting.company, ApplyJob.title == BoardPosting.title),
        ),
    ).exists()
    columns = (
        BoardPosting.url, BoardPosting.apply_url, BoardPosting.title, BoardPosting.company,
        BoardPosting.location, BoardPosting.description, BoardPosting.published_at,
    )
    new = (
        select(func.gen_random_uuid(), literal(auto.user_id), *columns)
        .where(wanted, ~known)
        .distinct(BoardPosting.company, BoardPosting.title)
        .order_by(BoardPosting.company, BoardPosting.title, BoardPosting.published_at.desc())
    )
    await session.execute(
        insert(ApplyJob).from_select(
            ["id", "user_id", "url", "apply_url", "title", "company_name", "location", "description_text",
             "published_at"],
            new,
            include_defaults=False,
        ).on_conflict_do_nothing()
    )


def again(job: ApplyJob) -> None:
    """Back in the queue on the user's say, so it stays even once the posting is past its week."""
    job.status, job.problem, job.questions, job.submitted_at = ApplyStatus.QUEUED, "", [], None
    job.picked = True


async def pick(session: AsyncSession, user_id: uuid.UUID, posting: Posting) -> None:
    """Queue one job the user chose."""
    job = await session.scalar(select(ApplyJob).where(ApplyJob.user_id == user_id, ApplyJob.url == posting.url))
    if job is None:
        session.add(
            ApplyJob(
                user_id=user_id, url=posting.url, apply_url=posting.apply_url, title=posting.title,
                company_name=posting.company, location=posting.location,
                description_text=posting.description[:60_000] or posting.title,
                published_at=posting.published_at, picked=True,
            )
        )
    elif job.status is ApplyStatus.APPLIED:
        raise SourceError("You already applied to this job")
    elif job.status in (ApplyStatus.SKIPPED, ApplyStatus.FAILED):
        again(job)
    else:
        job.picked = True
    await session.flush()
