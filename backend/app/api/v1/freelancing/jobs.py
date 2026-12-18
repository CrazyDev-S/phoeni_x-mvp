"""The shared Upwork job list: the extension registers postings, everyone browses them."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import select

from app.core.deps import CurrentUser, Session
from app.core.timezone import utc_now
from app.freelancing import client_finder, portfolio, screen
from app.freelancing.services import jobs
from app.llm.factory import get_provider
from app.llm.provider import MissingCredentialError
from app.models.enums import GenerationKind
from app.models.freelancing import FreelanceJob, FreelanceSavedSearch
from app.schemas.common import Page
from app.schemas.freelancing import (
    CaptureIn,
    CaptureOut,
    ClientLookupIn,
    JobCard,
    JobDetail,
    JobFilter,
    JobPage,
    ReadAllOut,
    SavedSearchIn,
    SavedSearchOut,
)
from app.services.generation import LIVE, newest_for_job

router = APIRouter(prefix="/jobs", tags=["freelancing: jobs"])

async def _job(session: Session, job_id: uuid.UUID) -> FreelanceJob:
    row = await jobs.get_job(session, job_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")
    return row


async def _saved(session: Session, user: CurrentUser, saved_id: uuid.UUID) -> FreelanceSavedSearch:
    row = next((r for r in await jobs.list_saved_searches(session, user.id) if r.id == saved_id), None)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved search not found")
    return row


# Static paths first: "/search" would otherwise be read as a job id and 422.


@router.post("/capture", response_model=CaptureOut)
async def capture(body: CaptureIn, user: CurrentUser, session: Session) -> CaptureOut:
    """Register postings the extension saw on Upwork, one shared row per Upwork job id."""
    return await jobs.register(session, user.id, body.jobs)


@router.post("/search", response_model=JobPage)
async def search(body: JobFilter, user: CurrentUser, session: Session) -> JobPage:
    """The shared list, filtered. Answered from the database: instant, and free."""
    as_of = body.captured_before or utc_now()
    rows, total = await jobs.browse(session, user.id, body)
    return JobPage(
        items=await jobs.cards(session, user.id, rows),
        total=total,
        unread=await jobs.unread(session, user.id, body),
        limit=body.limit,
        offset=body.offset,
        as_of=as_of,
    )


@router.post("/read-all", response_model=ReadAllOut)
async def read_all(body: JobFilter, user: CurrentUser, session: Session) -> ReadAllOut:
    """Mark every posting the filter matches as read for this user, on every page."""
    return ReadAllOut(read=await jobs.read_all(session, user.id, body))


@router.get("", response_model=Page[JobCard])
async def list_jobs(
    user: CurrentUser,
    session: Session,
    focused: bool = Query(default=False, description="Only this user's starred postings"),
    q: str | None = Query(default=None, max_length=300),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> Page[JobCard]:
    if focused:
        rows, total = await jobs.focused(session, user.id, limit=limit, offset=offset)
    else:
        rows, total = await jobs.browse(session, user.id, JobFilter(query=q, limit=limit, offset=offset))
    return Page(items=await jobs.cards(session, user.id, rows), total=total, limit=limit, offset=offset)


@router.get("/saved-searches", response_model=list[SavedSearchOut])
async def list_saved_searches(user: CurrentUser, session: Session) -> list[SavedSearchOut]:
    return [SavedSearchOut.model_validate(r) for r in await jobs.list_saved_searches(session, user.id)]


@router.put("/saved-searches", response_model=SavedSearchOut, status_code=status.HTTP_201_CREATED)
async def save_search(body: SavedSearchIn, user: CurrentUser, session: Session) -> SavedSearchOut:
    """Create or replace by name, so re-saving a preset never makes a duplicate."""
    row = await jobs.save_search(session, user.id, name=body.name.strip(), params=body.params)
    return SavedSearchOut.model_validate(row)


@router.delete("/saved-searches/{saved_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_saved_search(saved_id: uuid.UUID, user: CurrentUser, session: Session) -> None:
    await session.delete(await _saved(session, user, saved_id))


@router.post("/saved-searches/{saved_id}/run", response_model=Page[JobCard])
async def run_saved_search(
    saved_id: uuid.UUID,
    user: CurrentUser,
    session: Session,
    offset: int = Query(default=0, ge=0),
) -> Page[JobCard]:
    saved = await _saved(session, user, saved_id)
    params = JobFilter.model_validate({**saved.params, "offset": offset})
    rows, total = await jobs.browse(session, user.id, params)
    await jobs.touch_saved_search(session, saved)
    return Page(items=await jobs.cards(session, user.id, rows), total=total, limit=params.limit, offset=offset)


@router.get("/upwork/{upwork_id}", response_model=JobDetail)
async def get_job_by_key(upwork_id: str, user: CurrentUser, session: Session) -> JobDetail:
    """The posting a browser has open, by the key in its Upwork address; 404 until it is in the list."""
    judged = await screen.verdict(session, upwork_id.removeprefix("~"))
    if judged and not judged.it_role:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=screen.not_it_detail(judged.category))
    row = await jobs.job_by_key(session, upwork_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not in the shared list yet")
    return await jobs.detail(session, user.id, row)


@router.get("/{job_id}", response_model=JobDetail)
async def get_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobDetail:
    return await jobs.detail(session, user.id, await _job(session, job_id))


@router.delete("/{job_id}", response_model=JobCard)
async def delete_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    """Out of the shared list for everyone. Proposals and tracks on it are kept."""
    row = await _job(session, job_id)
    await jobs.delete(session, user.id, row)
    return await jobs.card(session, user.id, row)


@router.post("/{job_id}/restore", response_model=JobCard)
async def restore_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    row = await _job(session, job_id)
    await jobs.restore(session, row)
    return await jobs.card(session, user.id, row)


@router.post("/{job_id}/portfolio", response_model=JobDetail)
async def find_portfolio(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobDetail:
    """Start a search of the web for live products like this posting, kept on it for everyone.

    It runs on the worker; the posting's ``portfolio_search`` says it is running
    until ``portfolio`` holds the new list. A search already running for the
    posting, a teammate's included, is joined rather than started again.
    """
    # Locked, so two clicks at once start one search.
    row = await session.scalar(
        select(FreelanceJob).where(FreelanceJob.id == job_id).with_for_update().execution_options(populate_existing=True)
    )
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")
    running = await newest_for_job(session, row.id, GenerationKind.PORTFOLIO)
    if running is None or running.status not in LIVE:
        try:
            # Said now rather than a minute into the run.
            await get_provider(session, user.id, "heavy")
        except MissingCredentialError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=portfolio.PROBLEMS["NO_PROVIDER_KEY"]
            ) from exc
        await portfolio.start(session, user.id, row)
    return await jobs.detail(session, user.id, row)


@router.post("/{job_id}/client", response_model=JobDetail)
async def find_client(job_id: uuid.UUID, body: ClientLookupIn, user: CurrentUser, session: Session) -> JobDetail:
    """Start finding who the posting's client is and their LinkedIn, from all its page holds.

    It runs on the worker; ``client_search`` says it is running until
    ``client_identity`` holds the answer. A lookup already running for the
    posting, a teammate's included, is joined rather than started again.
    """
    row = await session.scalar(
        select(FreelanceJob).where(FreelanceJob.id == job_id).with_for_update().execution_options(populate_existing=True)
    )
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found")
    running = await newest_for_job(session, row.id, GenerationKind.CLIENT_IDENTITY)
    if running is None or running.status not in LIVE:
        try:
            await get_provider(session, user.id, "search")
        except MissingCredentialError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=client_finder.PROBLEMS["NO_PROVIDER_KEY"]
            ) from exc
        await client_finder.start(session, user.id, row, body.page.model_dump(), body.state)
    return await jobs.detail(session, user.id, row)


@router.post("/{job_id}/read", response_model=JobCard)
async def read_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    """Read by this user only; every teammate has their own unread."""
    row = await _job(session, job_id)
    await jobs.mark_read(session, user.id, row.id, True)
    return await jobs.card(session, user.id, row)


@router.delete("/{job_id}/read", response_model=JobCard)
async def unread_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    row = await _job(session, job_id)
    await jobs.mark_read(session, user.id, row.id, False)
    return await jobs.card(session, user.id, row)


@router.post("/{job_id}/focus", response_model=JobCard)
async def focus_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    """Focus: the posting joins this user's tracker at its first stage."""
    row = await _job(session, job_id)
    await jobs.focus(session, user.id, row)
    return await jobs.card(session, user.id, row)


@router.delete("/{job_id}/focus", response_model=JobCard)
async def unfocus_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    row = await _job(session, job_id)
    await jobs.unfocus(session, user.id, row.id)
    return await jobs.card(session, user.id, row)


@router.post("/{job_id}/hide", response_model=JobCard)
async def hide_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    """Hidden for this user only; everyone else still sees it."""
    row = await _job(session, job_id)
    await jobs.hide(session, user.id, row.id, True)
    return await jobs.card(session, user.id, row)


@router.delete("/{job_id}/hide", response_model=JobCard)
async def unhide_job(job_id: uuid.UUID, user: CurrentUser, session: Session) -> JobCard:
    row = await _job(session, job_id)
    await jobs.hide(session, user.id, row.id, False)
    return await jobs.card(session, user.id, row)
