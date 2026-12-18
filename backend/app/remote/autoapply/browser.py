"""The embedded browser: one Chromium for the server, a private session per job.

A job's page can be watched from the portal while it runs (Chromium's own
screencast, as JPEG frames) and, when a job waits for a person, driven from
there. It is an ordinary automated Chromium and says so: nothing here hides
what it is from a site, and a site's human check is left to the human.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit

from playwright.async_api import (
    Browser,
    BrowserContext,
    CDPSession,
    Page,
    Playwright,
    Route,
    async_playwright,
)
from playwright.async_api import Error as PlaywrightError

from app.core.net import refused
from app.core.timezone import utc_now

log = logging.getLogger("autoapply")
VIEWPORT = {"width": 1280, "height": 800}
MOUSE_BUTTONS = {"left", "right", "middle"}

_playwright: Playwright | None = None
_browser: Browser | None = None
_lock = asyncio.Lock()
# Every page open now, by the job it is for.
LIVE: dict[uuid.UUID, LivePage] = {}


@dataclass(frozen=True)
class LastPage:
    """The whole page a job's browser was left on, as a JPEG: how its run ended."""

    url: str
    at: datetime
    image: bytes


# By job, oldest first. Kept in memory: after a restart a job shows its posting again.
LAST: dict[uuid.UUID, LastPage] = {}
KEPT_LAST = 60


class LivePage:
    """One job's page, and whoever is watching it."""

    def __init__(self, job_id: uuid.UUID, context: BrowserContext, page: Page) -> None:
        self.job_id = job_id
        self.context = context
        self.page = page
        # True while the job waits for a person: only then do viewers drive it.
        self.hands_over = False
        self._viewers: set[asyncio.Queue[bytes | None]] = set()
        self._cast: CDPSession | None = None

    async def watch(self) -> asyncio.Queue[bytes | None]:
        """A queue of JPEG frames, ending with None. Pass it to ``unwatch``."""
        queue: asyncio.Queue[bytes | None] = asyncio.Queue(maxsize=2)
        self._viewers.add(queue)
        with contextlib.suppress(PlaywrightError):
            queue.put_nowait(await self.page.screenshot(type="jpeg", quality=60))
        if self._cast is None:
            self._cast = await self.context.new_cdp_session(self.page)
            self._cast.on("Page.screencastFrame", lambda e: asyncio.ensure_future(self._frame(e)))
            await self._cast.send(
                "Page.startScreencast",
                {"format": "jpeg", "quality": 60, "maxWidth": VIEWPORT["width"], "maxHeight": VIEWPORT["height"]},
            )
        return queue

    async def unwatch(self, queue: asyncio.Queue[bytes | None]) -> None:
        self._viewers.discard(queue)
        if not self._viewers and self._cast is not None:
            cast, self._cast = self._cast, None
            with contextlib.suppress(PlaywrightError):
                await cast.detach()

    async def _frame(self, event: dict[str, Any]) -> None:
        image = base64.b64decode(event["data"])
        for queue in list(self._viewers):
            if queue.full():
                # A slow viewer gets the newest picture, not a backlog.
                queue.get_nowait()
            queue.put_nowait(image)
        if self._cast is not None:
            with contextlib.suppress(PlaywrightError):
                await self._cast.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})

    async def drive(self, event: dict[str, Any]) -> None:
        """A viewer's mouse or keyboard, while the job is theirs to drive."""
        if not self.hands_over:
            return
        with contextlib.suppress(PlaywrightError, KeyError, TypeError, ValueError):
            kind = event["type"]
            if kind in ("move", "down", "up"):
                await self.page.mouse.move(float(event["x"]), float(event["y"]))
                button = event.get("button", "left")
                if kind != "move" and button in MOUSE_BUTTONS:
                    await getattr(self.page.mouse, kind)(button=button)
            elif kind == "wheel":
                await self.page.mouse.wheel(0, float(event["dy"]))
            elif kind == "text":
                await self.page.keyboard.insert_text(str(event["text"])[:2000])
            elif kind == "key":
                await self.page.keyboard.press(str(event["key"])[:30])

    async def close(self, *, keep: bool = True) -> None:
        """Close the page. With ``keep``, a picture of where it was left stays to look back on."""
        shot = None
        if keep:
            with contextlib.suppress(PlaywrightError):
                image = await self.page.screenshot(type="jpeg", quality=70, full_page=True, timeout=5_000)
                shot = LastPage(self.page.url, utc_now(), image)
        # Together, so a viewer goes from the live page straight to its picture.
        LIVE.pop(self.job_id, None)
        if shot:
            LAST.pop(self.job_id, None)
            while len(LAST) >= KEPT_LAST:
                del LAST[next(iter(LAST))]
            LAST[self.job_id] = shot
        for queue in list(self._viewers):
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(None)
        with contextlib.suppress(PlaywrightError):
            await self.context.close()


async def open_page(job_id: uuid.UUID, *, allow_private: bool = False, proxy_url: str | None = None) -> LivePage:
    """A fresh session for one job: no cookies from any other job or user.

    ``allow_private`` is for tests, whose forms are served from this machine.
    ``proxy_url`` routes the browser through the user's own machine so the ATS
    sees their real IP instead of the server's EC2 address.
    """
    proxy = {"server": proxy_url} if proxy_url else None
    context = await (await _chromium()).new_context(
        viewport=VIEWPORT, locale="en-US", accept_downloads=False,
        **({"proxy": proxy} if proxy else {}),
    )
    context.set_default_timeout(15_000)
    if not allow_private:
        await context.route("**/*", _guard())
    page = await context.new_page()
    # A posting that opens a window of its own would take the form out of view.
    context.on("page", lambda other: asyncio.ensure_future(_dismiss(other)))
    live = LivePage(job_id, context, page)
    LIVE[job_id] = live
    return live


# The last few pictures taken, by address.
_pictures: dict[str, bytes] = {}
KEPT_PICTURES = 30
_camera = asyncio.Semaphore(2)


async def picture(url: str) -> bytes:
    """The whole page at an address, as a JPEG."""
    async with _camera:
        if url in _pictures:
            return _pictures[url]
        context = await (await _chromium()).new_context(viewport=VIEWPORT, locale="en-US", accept_downloads=False)
        try:
            await context.route("**/*", _guard())
            page = await context.new_page()
            await page.goto(url, wait_until="domcontentloaded", timeout=20_000)
            with contextlib.suppress(PlaywrightError):
                await page.wait_for_load_state("networkidle", timeout=4_000)
            image = await page.screenshot(type="jpeg", quality=80, full_page=True)
        finally:
            with contextlib.suppress(PlaywrightError):
                await context.close()
        while len(_pictures) >= KEPT_PICTURES:
            del _pictures[next(iter(_pictures))]
        _pictures[url] = image
        return image


async def _dismiss(page: Page) -> None:
    with contextlib.suppress(PlaywrightError):
        await page.close()


def _guard():
    """Keeps pages off the server's own network: its database, its API, its metadata."""
    verdicts: dict[str, bool] = {}

    async def guard(route: Route) -> None:
        url = route.request.url
        parts = urlsplit(url)
        allowed = parts.scheme in ("data", "blob")
        if parts.scheme in ("http", "https"):
            if parts.netloc not in verdicts:
                verdicts[parts.netloc] = not await refused(url)
            allowed = verdicts[parts.netloc]
        with contextlib.suppress(PlaywrightError):
            await (route.continue_() if allowed else route.abort())

    return guard


async def _chromium() -> Browser:
    global _playwright, _browser
    async with _lock:
        if _browser is None or not _browser.is_connected():
            if _playwright is None:
                _playwright = await async_playwright().start()
            _browser = await _playwright.chromium.launch()
        return _browser


async def shut_down() -> None:
    global _playwright, _browser
    for live in list(LIVE.values()):
        await live.close(keep=False)
    if _browser is not None:
        with contextlib.suppress(PlaywrightError):
            await _browser.close()
        _browser = None
    if _playwright is not None:
        await _playwright.stop()
        _playwright = None
