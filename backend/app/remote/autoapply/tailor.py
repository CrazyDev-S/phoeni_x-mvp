"""A resume fitted to a posting in one small call.

The full tailoring pipeline costs a third of a dollar a job. Here the model
returns only edits - the summary, the order of the skills, a few bullets - and
they are laid over the person's own resume. Employers, titles, dates and
education are never in the model's hands, so they cannot change, and an edit
that brings in a figure or a skill the resume does not have is dropped.
"""

from __future__ import annotations

import json
import re

from pydantic import ValidationError

from app.llm.provider import LLMProviderPort, LLMRequest, SystemBlock
from app.remote.orchestration.form_pipeline import _json_object
from app.remote.resume.document import Resume

SYSTEM = """You fit a candidate's resume to one job posting by editing it lightly.

You may:
- rewrite the summary so it leads with what this posting asks for
- reorder the skills, most relevant first
- reword up to six experience bullets so relevant work reads clearly, using the
  posting's own terms where they truthfully describe the same work

Everything must already be true in the resume. Never add a skill, tool, number,
employer, responsibility or result it does not state. Never use em dashes.

Reply with JSON only:
{"summary": "...",
 "skills": [["first item of category 0", "..."], ["items of category 1"]],
 "bullets": [{"at": "0.0.2", "text": "..."}]}
"skills" holds one list per category, in the same category order, using the
exact item names. "at" is the address shown before a bullet."""

NUMBER = re.compile(r"\d+(?:[.,]\d+)*")
MAX_REWORDED = 6


async def fit(provider: LLMProviderPort, resume: Resume, title: str, company: str, posting: str) -> Resume:
    """The resume fitted to the posting, or as it was when the reply is unusable."""
    response = await provider.complete(
        LLMRequest(
            purpose="light_tailor",
            system=[SystemBlock(SYSTEM)],
            messages=[{"role": "user", "content": _brief(resume, title, company, posting)}],
            max_output_tokens=4_000,
            effort="low",
            thinking=False,
            timeout_s=90.0,
        )
    )
    edits = _json_object(response.text)
    return apply_edits(resume, edits) if edits else resume


def _brief(resume: Resume, title: str, company: str, posting: str) -> str:
    lines = [f"=== POSTING: {title} at {company} ===", posting[:8_000], "", "=== RESUME ===", "SUMMARY:", resume.summary, ""]
    lines += [f"SKILLS {i} ({c.label}): {json.dumps(c.items, ensure_ascii=False)}" for i, c in enumerate(resume.skills)]
    for e, job in enumerate(resume.experience):
        for t, role in enumerate(job.titles):
            lines += ["", f"{role.title}, {job.company} ({role.dates})"]
            lines += [f"[{e}.{t}.{b}] {text}" for b, text in enumerate(role.bullets)]
    return "\n".join(lines)


def apply_edits(resume: Resume, edits: dict) -> Resume:
    """The edits that only restate what the resume already says."""
    data = resume.model_dump()
    known = set(NUMBER.findall(json.dumps(data, ensure_ascii=False, default=str)))

    summary = edits.get("summary")
    if isinstance(summary, str) and summary.strip() and set(NUMBER.findall(summary)) <= known:
        data["summary"] = summary.strip()[:1400]

    orders = edits.get("skills")
    for category, order in zip(data["skills"], orders if isinstance(orders, list) else [], strict=False):
        if isinstance(order, list):
            wanted = [x for x in dict.fromkeys(map(str, order)) if x in category["items"]]
            category["items"] = wanted + [x for x in category["items"] if x not in wanted]

    bullets = edits.get("bullets")
    for edit in (bullets if isinstance(bullets, list) else [])[:MAX_REWORDED]:
        try:
            e, t, b = (int(x) for x in str(edit["at"]).split("."))
            old = data["experience"][e]["titles"][t]["bullets"][b]
            new = str(edit["text"]).strip()
        except (KeyError, IndexError, TypeError, ValueError):
            continue
        # Its own figures only: a number moved in from another job is a new claim.
        if new and len(new) <= 400 and set(NUMBER.findall(new)) <= set(NUMBER.findall(old)):
            data["experience"][e]["titles"][t]["bullets"][b] = new

    try:
        return Resume.model_validate(data)
    except ValidationError:
        return resume
