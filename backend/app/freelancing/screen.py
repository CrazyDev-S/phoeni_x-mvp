"""Is a posting an IT role? The low-cost model judges each posting once, as it is captured.

Only IT roles enter the shared list: ``services.jobs.register`` screens every
capture before it writes a row, so a posting judged otherwise never gets one.
What is kept of it is the verdict (``FreelanceJobScreen``), so the next capture
of it is turned away without asking the model again.

A verdict is made from what the capture shows. A search tile shows a title,
skills and the start of the description; the posting's own page shows all of
it and the category the client listed it under. So a tile's verdict is judged
once more when the posting's own page is first seen, and that one stands.

When the model cannot be asked (no key, a provider outage) the postings go in
unjudged and are judged on their next capture: a hiccup never loses an IT job.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.freelancing.capture import normalize, stored_view
from app.llm import schemas as s
from app.llm.factory import get_provider
from app.llm.provider import LLMRequest, SystemBlock
from app.models.enums import LLMProvider
from app.models.freelancing import FreelanceJobScreen
from app.models.generation import LLMCall
from app.schemas.freelancing import CapturedJob

log = logging.getLogger(__name__)

PURPOSE = "job_screen"
# The start of a description says what the work is; the rest is detail.
DESCRIPTION_CHARS = 700

UPWORK_CATEGORIES = [
    "Web, Mobile & Software Dev",
    "IT & Networking",
    "Data Science & Analytics",
    "Engineering & Architecture",
    "Design & Creative",
    "Sales & Marketing",
    "Writing",
    "Translation",
    "Admin Support",
    "Customer Service",
    "Accounting & Consulting",
    "Legal",
]

CONTRACT = """You screen Upwork job postings for an IT consultant who only wants IT roles.

An IT role is work on software, systems or data: building, fixing, integrating, testing, securing, running, designing or advising on them. It includes:
- web, mobile, desktop and game development, WordPress, Shopify and no-code builds, APIs, scripts and automations (Zapier, Make, n8n, AI agents), CRM and marketing-tool integrations;
- UI/UX design of an app, site or software product;
- AI and machine learning, AI training and evaluation, data engineering, analytics and BI dashboards;
- cloud, DevOps, networks, IT support, cybersecurity, email and DNS setup;
- ERP and CRM implementation (SAP, Salesforce, Odoo, Dynamics, HubSpot);
- technical consulting and advice: expert calls, fractional CTO, AI or software strategy, architecture reviews, technical product or project management.
The client may have listed it under any category; judge the work, not the label.

Not an IT role: marketing, SEO, running ads, social media, sales, lead generation and cold calling, writing and copywriting, translation, visual design that is not for software (logos, branding, illustration, video, 3D, print), admin and virtual assistance, data entry, customer service, accounting and finance, legal, HR and recruiting, and physical engineering (CAD, mechanical, electrical, architecture). These stay out even for a tech company and even when a software tool is named (a CRM to keep updated, a spreadsheet to tidy, ads to run in Meta).

A posting judged not an IT role is thrown away for good, while one judged IT only costs a glance. So when a posting is unclear or mixed, it is an IT role.

For each posting give its id exactly as written, the Upwork category the work belongs in (the one it is listed under when that fits the work), and whether it is an IT role."""

ANSWER = s.obj(
    {
        "postings": s.array(
            s.obj(
                {
                    "id": s.text("The posting's id, exactly as given."),
                    "category": s.one_of(UPWORK_CATEGORIES),
                    "it_role": s.boolean(),
                }
            ),
            "One entry for every posting, in the order given.",
        )
    }
)


@dataclass(frozen=True)
class Verdict:
    it_role: bool
    category: str | None


async def screen(
    session: AsyncSession, user_id: uuid.UUID, captures: dict[str, dict[str, CapturedJob]], now: datetime
) -> tuple[dict[str, Verdict], set[str]]:
    """Each posting's verdict, and which of them were judged just now.

    ``captures`` is this batch, by posting key and view. A posting with no
    verdict yet, or only a tile's when its own page is here, is judged now.
    """
    stored = {
        row.upwork_id: row
        for row in await session.scalars(
            select(FreelanceJobScreen).where(FreelanceJobScreen.upwork_id.in_(list(captures)))
        )
    }
    due = {
        key: (_posting(views, now), _from_page(views))
        for key, views in captures.items()
        if key not in stored or (not stored[key].from_page and _from_page(views))
    }
    fresh = await _judge(session, user_id, {key: posting for key, (posting, _) in due.items()})
    if fresh:
        insert = pg_insert(FreelanceJobScreen).values(
            [
                {"upwork_id": key, "it_role": v.it_role, "category": v.category,
                 "from_page": due[key][1], "judged_at": now}
                for key, v in fresh.items()
            ]
        )
        await session.execute(
            insert.on_conflict_do_update(
                index_elements=["upwork_id"],
                set_={c: insert.excluded[c] for c in ("it_role", "category", "from_page", "judged_at")},
            )
        )
    verdicts = {key: Verdict(row.it_role, row.category) for key, row in stored.items()} | fresh
    return verdicts, set(fresh)


async def verdict(session: AsyncSession, upwork_id: str) -> Verdict | None:
    row = await session.get(FreelanceJobScreen, upwork_id)
    return Verdict(row.it_role, row.category) if row else None


def not_it_detail(category: str | None) -> dict:
    """The error detail for a posting kept out of the list, as the extension and app read it."""
    where = f" It is {category} work." if category else ""
    return {
        "code": "NOT_IT_ROLE",
        "message": f"Not an IT role.{where} PhoeniX keeps it out of the job list.",
        "category": category,
    }


def _from_page(views: dict[str, CapturedJob]) -> bool:
    return "detail" in views or "store" in views


def _posting(views: dict[str, CapturedJob], now: datetime) -> dict:
    """What the model reads of a posting: the columns its views give."""
    columns = normalize({view: stored_view(capture.model_dump(), now) for view, capture in views.items()})
    return {
        "title": columns.get("title") or "",
        "category": columns.get("category"),
        "skills": columns.get("skills") or [],
        "description": (columns.get("description") or "")[:DESCRIPTION_CHARS],
    }


async def _judge(session: AsyncSession, user_id: uuid.UUID, postings: dict[str, dict]) -> dict[str, Verdict]:
    """The model's verdicts; an empty answer when it cannot be asked.

    Screening must never stop a capture, so any failure leaves the postings
    unjudged rather than raising: they go in and are judged next time.
    """
    if not postings:
        return {}
    try:
        provider = await get_provider(session, user_id, "search")  # the low-cost model: Haiku 5.5
        response = await provider.complete(_request(postings))
    except Exception as exc:  # any failure: see the docstring
        log.warning("Job screening skipped for %d postings: %s", len(postings), exc)
        return {}
    session.add(
        LLMCall(
            user_id=user_id, provider=LLMProvider(provider.name), model=response.model, purpose=PURPOSE,
            stop_reason=response.stop_reason, latency_ms=response.latency_ms,
            cost_usd_micros=response.cost_usd_micros, **response.usage.as_dict(),
        )
    )
    verdicts: dict[str, Verdict] = {}
    for item in (response.parsed or {}).get("postings") or []:
        # Read strictly: a verdict the answer garbled stays unjudged, never "not IT".
        key = item.get("id") if isinstance(item, dict) else None
        if key in postings and isinstance(item.get("it_role"), bool):
            category = item.get("category")
            verdicts[key] = Verdict(item["it_role"], category if category in UPWORK_CATEGORIES else None)
    return verdicts


def _request(postings: dict[str, dict]) -> LLMRequest:
    blocks = []
    for key, p in postings.items():
        lines = [f'<posting id="{key}">', f"Title: {p['title']}"]
        if p["category"]:
            lines.append(f"Listed under: {p['category']}")
        if p["skills"]:
            lines.append(f"Skills: {', '.join(p['skills'])}")
        if p["description"]:
            lines.append(f"Description: {p['description']}")
        lines.append("</posting>")
        blocks.append("\n".join(lines))
    return LLMRequest(
        purpose=PURPOSE,
        system=[SystemBlock(CONTRACT)],
        messages=[{"role": "user", "content": "\n\n".join(blocks)}],
        output_schema=ANSWER,
        # Room for a long answer: only the tokens written are paid for.
        max_output_tokens=1_000 + 100 * len(postings),
        effort="low",
        thinking=False,
        show_thinking=False,
        timeout_s=60.0,
        temperature=0,
    )
