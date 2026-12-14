"""Reading and working an application form in the embedded browser."""

from __future__ import annotations

import asyncio
import contextlib
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from playwright.async_api import Error as PlaywrightError
from playwright.async_api import Frame, Locator, Page

from app.remote.orchestration.form_pipeline import _normalise, snap
from app.schemas.extension import AutofillAnswer, FormFieldIn, FormFrame, FormOption

HUMAN_CHECK_FRAME = re.compile(
    r"recaptcha/(api2|enterprise)/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs\.com|funcaptcha",
    re.I,
)
HUMAN_CHECK_PAGE = re.compile(r"just a moment|attention required|verify (that )?you are (a )?human|security check", re.I)
APPLY = re.compile(r"^\s*apply( now| for this (job|role|position))?\s*$", re.I)
SUBMIT = re.compile(
    r"^\s*(submit|submit (your |my )?application|submit & apply|send (my )?application|complete application|apply|apply now)\s*$",
    re.I,
)
NEXT = re.compile(r"^\s*(next|continue|next step|save (and|&) continue|review|review application)\s*$", re.I)
Outcome = Literal["sent", "check", "problems", "moved", "unknown"]


@lru_cache(maxsize=1)
def _engine() -> str:
    return (Path(__file__).parent / "page-engine.js").read_text()


@dataclass
class Upload:
    name: str
    mime: str
    data: bytes


@dataclass
class Form:
    frames: list[FormFrame] = field(default_factory=list)
    # The page's frame behind each frame key.
    where: dict[str, Frame] = field(default_factory=dict)

    @property
    def fields(self) -> list[FormFieldIn]:
        return [f for frame in self.frames for f in frame.fields]

    def frame_of(self, field_id: str) -> Frame:
        return self.where[field_id.split(":")[0]]

    @property
    def shape(self) -> tuple[str, ...]:
        return tuple(sorted(f"{f.label}~{f.type}" for f in self.fields))


async def _in(frame: Frame, call: str, arg: Any = None) -> Any:
    """Run one of the page engine's functions in a frame, loading it first if needed."""
    if not await frame.evaluate("() => Boolean(window.__phoenix)"):
        await frame.evaluate(_engine())
    return await frame.evaluate(f"(arg) => window.__phoenix.{call}(arg)", arg)


async def _open_frames(page: Page) -> list[Frame]:
    frames = []
    for frame in page.frames:
        if HUMAN_CHECK_FRAME.search(frame.url):
            continue
        if frame is page.main_frame:
            frames.append(frame)
            continue
        with contextlib.suppress(PlaywrightError):
            if frame.url.startswith("http") and await (await frame.frame_element()).is_visible():
                frames.append(frame)
    return frames


async def read_form(page: Page) -> Form:
    """The form on the page, with the real options of every dropdown."""
    form = Form()
    for i, frame in enumerate(await _open_frames(page)):
        key = f"f{i}"
        with contextlib.suppress(PlaywrightError):
            scan = await _in(frame, "scanFrame", key)
            fields = [FormFieldIn.model_validate(f) for f in scan["fields"]]
            if not fields:
                continue
            for f in fields:
                if f.options_unknown:
                    f.options = [FormOption(label=x) for x in await _peek(frame, f.id)]
                    f.options_unknown = not f.options
            form.frames.append(FormFrame(frame_key=key, url=frame.url, fields=fields))
            form.where[key] = frame
    return form


async def settle(page: Page) -> None:
    with contextlib.suppress(PlaywrightError):
        await page.wait_for_load_state("networkidle", timeout=8_000)


async def press_apply(page: Page) -> bool:
    """From a posting to its form, where the form is behind an Apply button."""
    return await _press(page, APPLY)


async def press_on(page: Page) -> Literal["submit", "next", ""]:
    """Press the form's way forward: Submit if it is there, else Next."""
    if await _press(page, SUBMIT):
        return "submit"
    return "next" if await _press(page, NEXT) else ""


async def can_submit(page: Page) -> bool:
    return await _find(page, SUBMIT) is not None


async def _find(page: Page, name: re.Pattern[str]):
    for frame in await _open_frames(page):
        for role in ("button", "link"):
            found = frame.get_by_role(role, name=name)
            for i in range(min(await found.count(), 4) - 1, -1, -1):
                # The last match: a form's own button is below the header's "Apply".
                with contextlib.suppress(PlaywrightError):
                    if await found.nth(i).is_visible() and await found.nth(i).is_enabled():
                        return found.nth(i)
        fallback = frame.locator("input[type=submit]:visible")
        with contextlib.suppress(PlaywrightError):
            if await fallback.count() and name.search(await fallback.last.get_attribute("value") or ""):
                return fallback.last
    return None


async def _press(page: Page, name: re.Pattern[str]) -> bool:
    button = await _find(page, name)
    if button is None:
        return False
    try:
        await button.click()
    except PlaywrightError:
        return False
    return True


async def fill(form: Form, answers: list[AutofillAnswer], resume: Upload | None) -> list[str]:
    """Fill the form top to bottom. Returns the labels of what would not take."""
    stuck = []
    for a in answers:
        frame = form.frame_of(a.id)
        try:
            if a.type == "file":
                ok = resume is not None and await _attach(frame, a.id, resume)
            elif a.type == "combobox":
                ok = await choose(frame, _at(frame, a.id), a.answer)
            else:
                step = {"id": a.id, "type": a.type, "answer": a.answer, "checked": a.checked, "label": a.label}
                (result,) = await _in(frame, "fillAll", [step])
                ok = result["status"] == "filled"
        except PlaywrightError:
            ok = False
        if not ok:
            stuck.append(a.label or a.id)
    return stuck


def _at(frame: Frame, field_id: str):
    return frame.locator(f'[data-ra-fid="{field_id}"]').first


async def _attach(frame: Frame, field_id: str, resume: Upload) -> bool:
    await _at(frame, field_id).set_input_files(
        {"name": resume.name, "mimeType": resume.mime, "buffer": resume.data}
    )
    # Upload widgets send the file at once; Submit waits for that to finish.
    await asyncio.sleep(2.5)
    return True


async def _options(frame: Frame, wait_s: float) -> list:
    """The dropdown options on show, once there are any."""
    found = frame.locator("[role=option]:visible")
    for _ in range(max(1, int(wait_s / 0.25))):
        if await found.count():
            break
        await asyncio.sleep(0.25)
    return [found.nth(i) for i in range(min(await found.count(), 250))]


async def _peek(frame: Frame, field_id: str) -> list[str]:
    """A closed dropdown's options, opened just to read them."""
    try:
        box = _at(frame, field_id)
        await box.click(timeout=3_000)
        texts = [(await o.inner_text()).strip() for o in await _options(frame, 1.0)]
        await box.press("Escape")
        return [t for t in texts if t]
    except PlaywrightError:
        return []


def page_width(page: Page) -> int:
    return (page.viewport_size or {"width": 1280})["width"]


async def choose(frame: Frame, box: Locator, answer: str) -> bool:
    """Pick an option the way a person does: open, type, click the match."""
    await box.click()
    if await box.evaluate("e => e.matches('input,textarea')"):
        await box.fill("")
        # A place search finds "Berlin", not "Berlin, Germany".
        await box.press_sequentially(answer.split(",")[0][:40], delay=15)
    options = await _options(frame, 3.0)
    texts = [(await o.inner_text()).strip() for o in options]
    matched, _ = snap(answer, texts) if texts else (None, False)
    if matched is None:
        wanted = _normalise(answer)
        matched = next((t for t in texts if wanted and _normalise(t).startswith(wanted)), None)
    if matched is None:
        await box.press("Escape")
        return False
    await options[texts.index(matched)].click()
    return True


async def human_check(page: Page) -> bool:
    """Whether the site is asking for a person: a visible check, not yet passed."""
    with contextlib.suppress(PlaywrightError):
        if HUMAN_CHECK_PAGE.search(await page.title()):
            return True
    showing = False
    for frame in page.frames:
        if not HUMAN_CHECK_FRAME.search(frame.url) or "size=invisible" in frame.url:
            continue
        with contextlib.suppress(PlaywrightError):
            element = await frame.frame_element()
            box = await element.bounding_box()
            if box and box["width"] > 60 and box["height"] > 40 and box["y"] > -50 and await element.is_visible():
                # A puzzle on screen is a check whatever was passed before it.
                if "bframe" in frame.url or "challenge" in frame.url:
                    return True
                showing = True
    return showing and not await _any(page, "checkPassed")


async def sent(page: Page) -> bool:
    return await _any(page, "sent")


async def _any(page: Page, call: str) -> bool:
    for frame in await _open_frames(page):
        with contextlib.suppress(PlaywrightError):
            if await _in(frame, call):
                return True
    return False


async def problems(page: Page) -> list[str]:
    found: list[str] = []
    for frame in await _open_frames(page):
        with contextlib.suppress(PlaywrightError):
            found += await _in(frame, "problems")
    return list(dict.fromkeys(found))


async def outcome(
    page: Page, before: tuple[str, ...], known: set[str], *, wait_s: float = 25
) -> Outcome:
    """What pressing the button did. ``known`` problems were there before it."""
    loop = asyncio.get_running_loop()
    started = loop.time()
    while loop.time() - started < wait_s:
        await asyncio.sleep(0.7)
        if await sent(page):
            return "sent"
        if await human_check(page):
            return "check"
        if loop.time() - started < 2.5:
            continue
        if set(await problems(page)) - known:
            return "problems"
        with contextlib.suppress(PlaywrightError):
            now = await _shape(page)
            if now and now != before:
                return "moved"
    return "unknown"


async def _shape(page: Page) -> tuple[str, ...]:
    """The form's fields, without opening its dropdowns."""
    labels: list[str] = []
    for i, frame in enumerate(await _open_frames(page)):
        with contextlib.suppress(PlaywrightError):
            labels += [f"{f['label']}~{f['type']}" for f in (await _in(frame, "scanFrame", f"f{i}"))["fields"]]
    return tuple(sorted(labels))


async def elements(page: Page) -> list[tuple[Frame, dict[str, Any]]]:
    """Everything on the page that can be pressed or typed in, human checks left out."""
    found = []
    for frame in await _open_frames(page):
        with contextlib.suppress(PlaywrightError):
            found += [(frame, e) for e in await _in(frame, "elements")]
    return found
