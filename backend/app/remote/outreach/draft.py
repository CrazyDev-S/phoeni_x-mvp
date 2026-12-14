"""The email to one contact, written from the company research and the fitted resume.

The method is ``prompts/outreach_email_v1.md`` (salutation, understanding of
their projects, matching skills and past work, availability), the user's to
tune. Writing runs on the user's heavy model. The sign-off is added here, from
the resume's own header, so it is the same on every email and never invented.
"""

from __future__ import annotations

import re
from pathlib import Path

from app.freelancing.profile_import import _json_object as json_object
from app.llm.provider import LLMError, LLMProviderPort, LLMRequest, LLMResponse, SystemBlock
from app.llm.schemas import obj, shape, text
from app.remote.resume.document import Resume
from app.remote.resume.renderer import render_plain_text

PROMPT = Path(__file__).resolve().parents[3] / "prompts" / "outreach_email_v1.md"
VERSION = "outreach-email-v1"

DELIVERY = """\

---

## How the answer comes back

Reply with the JSON object the schema describes: "subject", then "body". The
body runs from the salutation to the end of the availability paragraph, with
a blank line between paragraphs, and no sign-off or name after it.
"""

ANSWER = obj(
    {
        "subject": text("The subject line."),
        "body": text("The email from the salutation to the last paragraph; paragraphs separated by a blank line."),
    }
)


async def write(
    provider: LLMProviderPort,
    *,
    contact: dict,
    company: dict,
    resume: Resume,
    angle: str,
) -> tuple[str, str, LLMResponse]:
    """Subject, body (signed) and the call it took."""
    response = await provider.complete(
        LLMRequest(
            purpose="outreach_email",
            system=[SystemBlock(PROMPT.read_text(encoding="utf-8") + DELIVERY, cache="5m")],
            messages=[{"role": "user", "content": _brief(contact, company, resume, angle)}],
            output_schema=ANSWER,
            max_output_tokens=8_000,
            effort="low",
            timeout_s=180.0,
        )
    )
    raw = response.parsed if isinstance(response.parsed, dict) else json_object(response.text)
    answer = shape(ANSWER, raw)
    subject, body = _clean(answer["subject"]).replace("\n", " "), _clean(answer["body"])
    if not subject or len(body) < 200:
        raise LLMError("UNREADABLE_REPLY", "The email came back empty. Try again.")
    return subject[:200], f"{body}\n\n{signature(resume)}", response


def signature(resume: Resume) -> str:
    header = resume.header
    reach = [header.phone or ""] + [link.url or link.label for link in header.links[:1]]
    lines = ["Best regards,", header.name]
    if extra := " · ".join(x for x in reach if x):
        lines.append(extra)
    return "\n".join(lines)


def _brief(contact: dict, company: dict, resume: Resume, angle: str) -> str:
    who = [
        f"First name: {contact['first_name'] or '(none given)'}",
        f"Shared inbox: {'yes' if contact['is_role_address'] else 'no'}",
    ]
    if contact.get("job_title"):
        who.append(f"Their role: {contact['job_title']}")
    research = [
        f"Name: {company.get('name', '')}",
        f"Website: {company.get('website', '')}",
        f"Industry: {company.get('industry', '')}",
        f"Core focus: {company.get('core_focus', '')}",
    ]
    for label, items in (("Flagship", company.get("flagship", [])), ("Products", company.get("products", []))):
        research += [f"{label}: {p['name']}: {p['what']}" for p in items]
    if company.get("technologies"):
        research.append("Technologies: " + ", ".join(company["technologies"]))
    research += [f"Key project: {p}" for p in company.get("projects", [])]
    research += [f"Open role: {o['title']}" for o in company.get("openings", [])] or ["Open roles: none found"]
    parts = [
        "=== THE CONTACT ===", *who, "",
        "=== THE COMPANY (research) ===", *research, "",
        "=== THE SENDER'S RESUME ===", render_plain_text(resume).strip(),
    ]
    if angle.strip():
        parts += ["", "=== THE SENDER'S STEER ===", angle.strip()]
    return "\n".join(parts)


def _clean(value: str) -> str:
    value = value.replace("**", "").replace("—", ", ").replace(" ,", ",")
    value = re.sub(r",[ \t]*,", ",", value)
    value = re.sub(r"[ \t]{2,}", " ", value)
    value = re.sub(r"\n{3,}", "\n\n", value)
    return value.strip()
