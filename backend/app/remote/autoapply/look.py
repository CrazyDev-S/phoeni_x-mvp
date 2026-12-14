"""Finishing a form by looking at it.

The scan reads a form's text, and some of it is not there to read: Yes/No drawn
as two plain buttons, a label inside a picture, an error beside a field with no
markup tying the two. For those the model is shown the page itself, with a
numbered list of what can be pressed, and says what to do.

The rules on what may be answered are the text path's, and are enforced here,
not only asked for: a sensitive question takes the user's stored answer or goes
to the user, and Submit is never the model's to press.
"""

from __future__ import annotations

import base64
import contextlib
from typing import Any

from playwright.async_api import Error as PlaywrightError
from playwright.async_api import Frame, Page

from app.llm.provider import LLMProviderPort, LLMRequest, SystemBlock
from app.remote.autoapply import hands
from app.remote.orchestration.form_pipeline import (
    SENSITIVE_PATTERNS,
    FormContext,
    _json_object,
    _normalise,
    _stored_key,
)

TILE_HEIGHT = 1000
MAX_TILES = 5
SYSTEM = """You finish a job application form on behalf of one candidate. It is mostly
filled in. You are given screenshots of the page from top to bottom, the problems
found on it, a numbered list of its controls, and the candidate's details.

Rules:
- Act only on what is unanswered or wrong. Leave correct answers alone.
- Answer ONLY from the candidate's details. Never invent anything. If they do not
  hold what a required question needs, put the question in "ask".
- Questions about work authorization, sponsorship, demographics, criminal history
  or pay are answered ONLY from a stored answer: put its key in "stored_key".
- Never press Submit, Apply, Next or Continue, and never touch a captcha or any
  other check that the applicant is human.

Reply with JSON only:
{"actions": [{"control": 12, "do": "click" | "type" | "choose", "value": "...", "stored_key": "..."}],
 "ask": [{"question": "...", "options": ["..."]}]}"""


async def finish(
    provider: LLMProviderPort, page: Page, context: FormContext, found: list[str]
) -> list[dict[str, Any]]:
    """Fix what the form still needs. Returns the questions only the user can answer."""
    controls = await hands.elements(page)
    content: list[dict[str, Any]] = [
        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": tile}}
        for tile in await _tiles(page)
    ]
    content.append({"type": "text", "text": _brief(controls, context, found)})
    response = await provider.complete(
        LLMRequest(
            purpose="form_look",
            system=[SystemBlock(SYSTEM)],
            messages=[{"role": "user", "content": content}],
            max_output_tokens=4_000,
            effort="low",
            thinking=False,
            timeout_s=90.0,
        )
    )
    reply = _json_object(response.text) or {}
    ask = [
        {"label": str(q["question"])[:300], "type": "select" if q.get("options") else "text",
         "options": [str(o) for o in q.get("options") or []][:40]}
        for q in reply.get("ask") or [] if isinstance(q, dict) and q.get("question")
    ]
    for action in (reply.get("actions") or [])[:25]:
        if not isinstance(action, dict):
            continue
        try:
            frame, control = controls[int(action["control"])]
        except (KeyError, IndexError, TypeError, ValueError):
            continue
        value = allowed(action, control, context)
        if value is None:
            if not any(q["label"] == control["question"] for q in ask):
                ask.append({"label": control["question"][:300], "type": "text", "options": []})
            continue
        await _do(frame, control, str(action.get("do")), value)
    return ask


def allowed(action: dict[str, Any], control: dict[str, Any], context: FormContext) -> str | None:
    """The value to use, or None when the question is the user's alone to answer."""
    asked = f"{control['question']} {control['text']}"
    value = str(action.get("value") or "")
    if not SENSITIVE_PATTERNS.search(asked):
        return value
    key = _stored_key(action.get("stored_key"), context.autofill_fields)
    if key is None:
        return None
    stored = str(context.autofill_fields[key]).strip()
    if action.get("do") != "click":
        return stored
    # Pressing an option gives that option as the answer, so it must be the stored one.
    return stored if _normalise(control["text"]) == _normalise(stored) else None


async def _do(frame: Frame, control: dict[str, Any], what: str, value: str) -> None:
    if hands.SUBMIT.match(control["text"]) or hands.NEXT.match(control["text"]):
        return
    target = frame.locator(f'[data-ra-el="{control["n"]}"]').first
    with contextlib.suppress(PlaywrightError):
        if what == "click":
            await target.click(timeout=5_000)
        elif what == "type":
            await target.fill(value, timeout=5_000)
        elif what == "choose" and control["kind"] == "select":
            await target.select_option(label=value, timeout=5_000)
        elif what == "choose":
            await hands.choose(frame, target, value)


async def _tiles(page: Page) -> list[str]:
    """The page from top to bottom, in pieces small enough to stay legible."""
    height = await page.evaluate("() => document.documentElement.scrollHeight")
    width = hands.page_width(page)
    tiles = []
    for top in range(0, min(height, TILE_HEIGHT * MAX_TILES), TILE_HEIGHT):
        shot = await page.screenshot(
            type="jpeg", quality=70, full_page=True,
            clip={"x": 0, "y": top, "width": width, "height": min(TILE_HEIGHT, height - top)},
        )
        tiles.append(base64.b64encode(shot).decode())
    return tiles


def _brief(controls: list[tuple[Frame, dict[str, Any]]], context: FormContext, found: list[str]) -> str:
    lines = ["=== PROBLEMS ===", *(f"- {p}" for p in found), "", "=== CANDIDATE RESUME ===", context.resume_text[:12_000], ""]
    lines += ["=== STORED ANSWERS ===", *(f"- {k}: {v}" for k, v in context.autofill_fields.items()), "", "=== CONTROLS ==="]
    for i, (_, c) in enumerate(controls):
        state = " ".join(x for x in (f"value={c['value']!r}" if c["value"] else "", f"pressed={c['pressed']}" if c["pressed"] else "", "INVALID" if c["invalid"] else "") if x)
        lines.append(f"{i}: {c['kind']} \"{c['text']}\" {state} | in: {c['question'][:140]}")
    return "\n".join(lines)
