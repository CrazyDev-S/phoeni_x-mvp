"""Reading the job boards, for everyone at once.

``job_boards`` is a directory of companies. Each is read about once a day, one
request at a time per site, and only while someone applies from that site or
names that company. What is remote and from the last week becomes
``board_postings``, which every user's queue is filled from.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.db.session import SessionLocal
from app.models.auto_apply import ApplyCompany, AutoApply, BoardPosting, JobBoard
from app.remote.autoapply.sources import (
    Board,
    BoardGone,
    SourceError,
    detailed,
    postings,
    recent_remote,
)

log = logging.getLogger("autoapply")
SITES = ("greenhouse", "lever", "ashby")
# The companies known from the start, one "site token" a line. See ``directory.py``.
DIRECTORY = Path(__file__).with_name("boards.txt")
# Between two requests to one site. Lever asks for a second in its robots.txt.
PAUSE_SECONDS = 1.0
IDLE_SECONDS = 5.0
AGAIN_AFTER = timedelta(days=1)
# A company a user named is watched more closely than one of thousands.
NAMED_AGAIN_AFTER = timedelta(hours=1)
FAILED_AGAIN_AFTER = timedelta(hours=3)
GONE_AGAIN_AFTER = timedelta(days=30)


async def run_boards(stop: asyncio.Event) -> None:
    try:
        async with SessionLocal() as session:
            named = [line.split() for line in DIRECTORY.read_text().splitlines()]
            await add(session, [Board(ats, token) for ats, token in named])
            await session.commit()
    except Exception:
        log.exception("the board directory could not be loaded")
    await asyncio.gather(*(_read_site(ats, stop) for ats in SITES))


async def add(session: AsyncSession, boards: list[Board]) -> None:
    """Put boards in the directory. One already there is left as it is."""
    for i in range(0, len(boards), 5000):
        rows = [{"ats": b.ats, "token": b.token} for b in boards[i : i + 5000]]
        await session.execute(insert(JobBoard).values(rows).on_conflict_do_nothing())


async def _read_site(ats: str, stop: asyncio.Event) -> None:
    while not stop.is_set():
        pause = IDLE_SECONDS
        try:
            async with SessionLocal() as session:
                board = await _next(session, ats)
                if board is not None:
                    pause = PAUSE_SECONDS
                    await read(session, board)
                    await session.commit()
        except Exception:
            log.exception("reading the %s boards failed", ats)
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=pause)


def _named(ats=JobBoard.ats, token=JobBoard.token):
    """Whether any user named this company."""
    return select(ApplyCompany.id).where(ApplyCompany.ats == ats, ApplyCompany.token == token).exists()


async def _next(session: AsyncSession, ats: str) -> JobBoard | None:
    """The most overdue of the site's boards that anyone wants read."""
    whole_site = select(AutoApply.user_id).where(AutoApply.sites.any(ats)).exists()
    return await session.scalar(
        select(JobBoard)
        .where(JobBoard.ats == ats, JobBoard.due_at <= utc_now(), or_(whole_site, _named()))
        # A named company first: its user is watching for it.
        .order_by(_named().desc(), JobBoard.due_at).limit(1)
    )


async def read(session: AsyncSession, row: JobBoard) -> None:
    """Bring the board's postings up to what it lists now."""
    board = Board(row.ats, row.token)
    mine = (BoardPosting.ats == row.ats, BoardPosting.token == row.token)
    # Put off first, so a board that breaks the reader is not read for ever.
    row.due_at = utc_now() + FAILED_AGAIN_AFTER
    await session.commit()
    try:
        found = {p.url: p for p in recent_remote(await postings(board))}
        known = set(await session.scalars(select(BoardPosting.url).where(*mine)))
        new = []
        for url in found.keys() - known:
            if row.ats == "greenhouse":
                await asyncio.sleep(PAUSE_SECONDS)
            new.append(await detailed(board, found[url]))
    except (SourceError, KeyError, TypeError, ValueError) as exc:
        row.problem = str(exc) if isinstance(exc, SourceError) else "The job board could not be read"
        if isinstance(exc, BoardGone):
            row.due_at = utc_now() + GONE_AGAIN_AFTER
            await session.execute(delete(BoardPosting).where(*mine))
        return
    await session.execute(delete(BoardPosting).where(*mine, BoardPosting.url.not_in(found)))
    if new:
        rows = [
            {
                "url": p.url, "ats": row.ats, "token": row.token, "apply_url": p.apply_url, "title": p.title,
                "company": p.company, "location": p.location, "description": p.description[:60_000] or p.title,
                "published_at": p.published_at,
            }
            for p in new
        ]
        await session.execute(insert(BoardPosting).values(rows).on_conflict_do_nothing())
        row.name = new[0].company
    followed = await session.scalar(select(_named(row.ats, row.token)))
    row.read_at, row.problem = utc_now(), ""
    row.due_at = utc_now() + (NAMED_AGAIN_AFTER if followed else AGAIN_AFTER)


async def site_sizes(session: AsyncSession) -> dict[str, dict[str, int]]:
    """Per site: companies, how many have been read, and the remote jobs found this week."""
    boards = await session.execute(
        select(JobBoard.ats, func.count(), func.count(JobBoard.read_at))
        .where(JobBoard.problem == "").group_by(JobBoard.ats)
    )
    jobs = dict(
        (await session.execute(select(BoardPosting.ats, func.count()).group_by(BoardPosting.ats))).tuples().all()
    )
    return {ats: {"companies": n, "read": read, "jobs": jobs.get(ats, 0)} for ats, n, read in boards}
