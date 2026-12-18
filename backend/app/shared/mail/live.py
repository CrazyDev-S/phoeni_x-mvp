"""Each browser's live line to the server, so what waits for a browser goes at once.

Every browser with the PhoeniX extension signed in holds one WebSocket here
(``/email/live``). Whatever puts work in a browser's way (a test asked for,
emails into the outbox, a held mailbox let go, a new schedule) wakes the user's
browsers once it is committed (``wake``). Each one looks at once (the
extension's sync), and the one that has the mailbox ready takes the work, in
whichever browser or device the portal was used. A browser that missed a word
(asleep, between lines) looks as soon as its line opens again.

"Check now" has every browser on the line look, and waits for their reports
(``check``).

One process holds the lines, as it holds the auto apply live views.
"""

from __future__ import annotations

import asyncio
import contextlib
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field

from fastapi import WebSocket, WebSocketDisconnect
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

# How long "Check now" waits for the browsers' reports.
CHECK_WAIT = 8.0


@dataclass(eq=False)
class _Line:
    """One browser's line: told to look, and heard back from once its report is in."""

    look: asyncio.Event = field(default_factory=asyncio.Event)
    heard: asyncio.Event = field(default_factory=asyncio.Event)


# Each user's browsers on the line now, by the browser's own key.
_LINES: dict[uuid.UUID, dict[str, _Line]] = {}


async def serve(socket: WebSocket, user_id: uuid.UUID, key: str) -> None:
    """Hold one browser's line until it drops: "look" each time work waits for it.

    The extension says it is awake every 20 seconds; that is all it sends.
    """
    line = _Line()
    lines = _LINES.setdefault(user_id, {})
    lines[key] = line

    async def tell() -> None:
        while True:
            await line.look.wait()
            line.look.clear()
            await socket.send_json({"type": "look"})

    async def listen() -> None:
        while True:
            await socket.receive_text()

    tasks = [asyncio.create_task(tell()), asyncio.create_task(listen())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # The same browser may have opened a new line meanwhile: only this one goes.
        if lines.get(key) is line:
            del lines[key]
            if not lines:
                _LINES.pop(user_id, None)
        with contextlib.suppress(RuntimeError, WebSocketDisconnect):
            await socket.close()


def online(user_id: uuid.UUID) -> set[str]:
    """The keys of the user's browsers on the line now."""
    return set(_LINES.get(user_id, {}))


def wake(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Once this session commits, every browser of the user's looks at once."""
    _after_commit(session, lambda: _look(user_id))


def reported(session: AsyncSession, user_id: uuid.UUID, key: str) -> None:
    """Once this browser's report is committed, a "Check now" waiting on it has it."""
    _after_commit(session, lambda: _heard(user_id, key))


async def check(user_id: uuid.UUID) -> None:
    """Every browser of the user's on the line looks now: back once each has reported, or after a few seconds."""
    lines = list(_LINES.get(user_id, {}).values())
    for line in lines:
        line.heard.clear()
        line.look.set()
    if lines:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(asyncio.gather(*(line.heard.wait() for line in lines)), CHECK_WAIT)


def _look(user_id: uuid.UUID) -> None:
    for line in _LINES.get(user_id, {}).values():
        line.look.set()


def _heard(user_id: uuid.UUID, key: str) -> None:
    if line := _LINES.get(user_id, {}).get(key):
        line.heard.set()


# Run after the commit, never before: a browser told to look must find the work there.
_AFTER = "live.after_commit"


def _after_commit(session: AsyncSession, do: Callable[[], None]) -> None:
    session.info.setdefault(_AFTER, []).append(do)


@event.listens_for(Session, "after_commit")
def _committed(session: Session) -> None:
    for do in session.info.pop(_AFTER, ()):
        do()


@event.listens_for(Session, "after_rollback")
def _rolled_back(session: Session) -> None:
    session.info.pop(_AFTER, None)
