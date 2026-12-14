"""The loop that keeps auto apply going for everyone who has it on."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid

from sqlalchemy import select

from app.db.session import SessionLocal
from app.models.auto_apply import AutoApply
from app.remote.autoapply import queue, services
from app.remote.autoapply.apply import apply_to
from app.remote.autoapply.browser import shut_down

log = logging.getLogger("autoapply")
TICK_SECONDS = 4.0
# Between two looks for new postings to queue.
FILL_SECONDS = 15.0
# Pages open at once on the whole server, waiting ones included.
MAX_PAGES = 6

# The jobs running now, by job, with whose they are.
_tasks: dict[uuid.UUID, tuple[uuid.UUID, asyncio.Task[None]]] = {}
# Of those, the ones waiting on their user, who can have another started meanwhile.
_waiting: set[uuid.UUID] = set()
# When each user's queue was last filled.
_filled: dict[uuid.UUID, float] = {}


async def run_auto_apply(stop: asyncio.Event) -> None:
    async with SessionLocal() as session:
        await services.recover(session)
        await session.commit()
    while not stop.is_set():
        try:
            await _tick()
        except Exception:
            log.exception("auto apply tick failed")
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=TICK_SECONDS)
    await _cancel(list(_tasks))
    await shut_down()


async def _tick() -> None:
    for job_id in [j for j, (_, task) in _tasks.items() if task.done()]:
        del _tasks[job_id]
    async with SessionLocal() as session:
        everyone = (await session.scalars(select(AutoApply))).all()
    for auto in everyone:
        async with SessionLocal() as session:
            if time.monotonic() - _filled.get(auto.user_id, -FILL_SECONDS) >= FILL_SECONDS:
                await queue.fill(session, auto)
                await session.commit()
                _filled[auto.user_id] = time.monotonic()
            if not auto.is_on:
                continue
            busy = any(u == auto.user_id and j not in _waiting for j, (u, _) in _tasks.items())
            if busy or len(_tasks) >= MAX_PAGES:
                continue
            if await services.sent_today(session, auto.user_id) >= auto.daily_limit:
                continue
            job_id = await services.claim(session, auto.user_id)
            await session.commit()
        if job_id is not None:
            _tasks[job_id] = (auto.user_id, asyncio.create_task(apply_to(job_id, _waiting)))


async def stop_user(user_id: uuid.UUID) -> None:
    """Stop now: an unsent job goes back in the queue."""
    await _cancel([j for j, (u, _) in _tasks.items() if u == user_id])


async def stop_job(job_id: uuid.UUID) -> None:
    await _cancel([job_id])


async def _cancel(job_ids: list[uuid.UUID]) -> None:
    tasks = [_tasks[j][1] for j in job_ids if j in _tasks]
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


