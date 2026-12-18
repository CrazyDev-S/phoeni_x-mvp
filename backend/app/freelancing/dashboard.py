"""The Freelancing overview: what clients post, what the user bids, what AI costs, day by day.

Every number is read from records the rest of the app keeps; nothing is stored
here. A day is a day on the user's own clock (``UserSettings.display_timezone``).

- Postings are the shared list, on the day the client posted them (the day they
  were first captured when Upwork's date was not seen), under the category Upwork
  lists them in or, before anyone opened the posting's own page, the one the IT
  screen judged (``freelancing.screen``).
- A bid is a proposal that went out, submitted on Upwork or sent as an email
  (``Proposal.submitted_at``), or a posting the user marked submitted on the
  tracker with no proposal written here. A reply is the client's first answer,
  kept on the posting's track (``FreelanceJobTrack.client_replied_at``): an email
  reply to an email bid, a first Upwork message to a proposal.
- AI use is every model call made for the user (``LLMCall``), by the task it served.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import Date, Text, and_, cast, func, literal, select, text, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import DEFAULT_TZ_NAME, app_today, local_to_utc
from app.freelancing.services.tracking import CLOSED_STAGES
from app.models.enums import ProposalKind
from app.models.freelancing import FreelanceJob, FreelanceJobScreen, FreelanceJobTrack, Proposal
from app.models.generation import Generation, LLMCall
from app.models.user import UserSettings
from app.schemas.dashboard import (
    AIStats,
    AITask,
    BidStats,
    Dashboard,
    PostingStats,
    Series,
    SkillCount,
    WaitingBid,
)

TOP_SKILLS = 20
WAITING_SHOWN = 20

# Upwork's categories in a fixed order, so each keeps its colour whatever the
# counts. The rest are rare for IT work and are shown together.
CATEGORIES = (
    ("web", "Web, Mobile & Software Dev"),
    ("data", "Data Science & Analytics"),
    ("it", "IT & Networking"),
    ("design", "Design & Creative"),
    ("engineering", "Engineering & Architecture"),
    ("marketing", "Sales & Marketing"),
    ("consulting", "Accounting & Consulting"),
    ("admin", "Admin Support"),
)
CATEGORY_KEY = {label: key for key, label in CATEGORIES}
OTHER_CATEGORIES = ("other", "Other categories")
NOT_CATEGORISED = ("none", "Not categorised yet")

# The tasks AI does, in a fixed order for the same reason. A call belongs to the
# feature its generation ran for; a call outside a generation, to its purpose.
TASKS = (
    ("proposals", "Proposals & emails"),
    ("client_finder", "Client finder"),
    ("portfolio", "Portfolio finder"),
    ("screening", "Job screening"),
    ("resumes", "Resumes"),
    ("auto_apply", "Auto apply"),
    ("profile", "Profile writer"),
    ("outreach", "Outreach"),
)
OTHER_TASK = ("other", "Other")
TASK_BY_KIND = {
    "proposal": "proposals",
    "client_identity": "client_finder",
    "client_email": "client_finder",
    "portfolio": "portfolio",
    "profile": "profile",
    "outreach": "outreach",
    "form_answer": "auto_apply",
    **dict.fromkeys(
        ("resume_story", "resume_job", "tailor_job", "tailor_instruction", "resume_repair",
         "resume_import", "resume_prep", "jd_parse"),
        "resumes",
    ),
}
TASK_BY_PURPOSE = {
    "proposal_write": "proposals",
    "answer_regen": "proposals",
    "client_find": "client_finder",
    "client_leaders": "client_finder",
    "client_email": "client_finder",
    "portfolio_find": "portfolio",
    "job_screen": "screening",
    "form_answer": "auto_apply",
    "form_look": "auto_apply",
    "profile_write": "profile",
    "profile_import": "profile",
    "outreach_email": "outreach",
    "outreach_research": "outreach",
    **dict.fromkeys(
        ("draft", "scenario", "flags", "analysis", "analyze", "criteria", "company_research",
         "discover_education", "discover_employers", "prep", "light_tailor"),
        "resumes",
    ),
}

# Grouping by position: the zone is a bound parameter, and Postgres will not
# match two binds of one expression in SELECT and GROUP BY.
BY_FIRST_TWO = (text("1"), text("2"))


async def dashboard(session: AsyncSession, user_id: uuid.UUID, days: int) -> Dashboard:
    settings = await session.get(UserSettings, user_id)
    tz = _zone_name(settings.display_timezone if settings else DEFAULT_TZ_NAME)
    first = app_today(tz) - timedelta(days=days - 1)
    span = [first + timedelta(days=i) for i in range(days)]
    start = local_to_utc(first, time.min, tz)
    return Dashboard(
        days=span,
        timezone=tz,
        postings=await _postings(session, tz, start, span),
        bids=await _bids(session, user_id, tz, start, span),
        ai=await _ai(session, user_id, tz, start, span),
    )


# --- postings and skills ------------------------------------------------------------


async def _postings(session: AsyncSession, tz: str, start: datetime, span: list[date]) -> PostingStats:
    posted = func.coalesce(FreelanceJob.published_at, FreelanceJob.created_at)
    category = func.coalesce(FreelanceJob.category, FreelanceJobScreen.category)

    def listed(*columns):
        return (
            select(*columns)
            .select_from(FreelanceJob)
            .outerjoin(FreelanceJobScreen, FreelanceJobScreen.upwork_id == FreelanceJob.upwork_id)
            .where(FreelanceJob.deleted_at.is_(None), posted >= start)
        )

    daily: dict[str, dict[date, float]] = defaultdict(dict)
    for day, name, count in await session.execute(
        listed(_day(posted, tz), category, func.count()).group_by(*BY_FIRST_TWO)
    ):
        bucket = daily[_category_key(name)]
        bucket[day] = bucket.get(day, 0) + count
    order = (*CATEGORIES, OTHER_CATEGORIES, NOT_CATEGORISED)
    series = [_series(key, label, daily[key], span) for key, label in order if daily.get(key)]

    pairs = listed(category.label("category"), func.unnest(FreelanceJob.skills).label("skill")).subquery()
    tally: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    names: dict[str, str] = {}  # one spelling per skill, "React" for "react" too
    for name, skill, count in await session.execute(
        select(pairs.c.category, pairs.c.skill, func.count())
        .group_by(pairs.c.category, pairs.c.skill)
        .order_by(func.count().desc())
    ):
        skill = (skill or "").strip()
        if not skill:
            continue
        names.setdefault(skill.lower(), skill)
        tally[_category_key(name)][skill.lower()] += count

    overall: dict[str, int] = defaultdict(int)
    for counts in tally.values():
        for skill, count in counts.items():
            overall[skill] += count
    return PostingStats(
        total=int(sum(sum(s.values) for s in series)),
        series=series,
        skills=_top(overall, names),
        skills_by_category={key: _top(counts, names) for key, counts in tally.items()},
    )


def _category_key(name: str | None) -> str:
    if not name:
        return NOT_CATEGORISED[0]
    return CATEGORY_KEY.get(name, OTHER_CATEGORIES[0])


def _top(counts: dict[str, int], names: dict[str, str]) -> list[SkillCount]:
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:TOP_SKILLS]
    return [SkillCount(name=names[skill], count=count) for skill, count in ranked]


# --- bids and replies ---------------------------------------------------------------


async def _bids(
    session: AsyncSession, user_id: uuid.UUID, tz: str, start: datetime, span: list[date]
) -> BidStats:
    Track = FreelanceJobTrack
    sent_proposal = (
        select(Proposal.id)
        .where(Proposal.user_id == Track.user_id, Proposal.job_id == Track.job_id, Proposal.submitted_at.is_not(None))
        .exists()
    )
    bids = union_all(
        select(Proposal.job_id, cast(Proposal.kind, Text).label("kind"), Proposal.submitted_at.label("at"))
        .where(Proposal.user_id == user_id, Proposal.submitted_at >= start),
        # Marked submitted on the tracker, written outside the app: a bid on Upwork.
        select(Track.job_id, literal(ProposalKind.PROPOSAL.value, Text).label("kind"), Track.submitted_at.label("at"))
        .where(Track.user_id == user_id, Track.submitted_at >= start, ~sent_proposal),
    ).cte("bids")

    sent: dict[str, dict[date, float]] = defaultdict(dict)
    for day, kind, count in await session.execute(
        select(_day(bids.c.at, tz), bids.c.kind, func.count()).group_by(*BY_FIRST_TWO)
    ):
        sent[kind][day] = count

    # Counted per posting: an email and a proposal to the same client are one bid
    # waiting on one reply.
    bid_on, replied = (
        await session.execute(
            select(
                func.count(bids.c.job_id.distinct()),
                func.count(bids.c.job_id.distinct()).filter(Track.client_replied_at.is_not(None)),
            )
            .select_from(bids)
            .outerjoin(Track, and_(Track.user_id == user_id, Track.job_id == bids.c.job_id))
        )
    ).one()

    replies: dict[str, dict[date, float]] = defaultdict(dict)
    for day, kind, count in await session.execute(
        select(_day(Track.client_replied_at, tz), cast(Proposal.kind, Text), func.count())
        .select_from(Track)
        .outerjoin(Proposal, Proposal.id == Track.proposal_id)
        .where(Track.user_id == user_id, Track.client_replied_at >= start)
        .group_by(*BY_FIRST_TWO)
    ):
        bucket = replies[kind or ProposalKind.PROPOSAL.value]
        bucket[day] = bucket.get(day, 0) + count

    # The same bids the counts are made of, one row per posting (its latest bid),
    # on the track a reply is recorded on.
    latest = select(bids.c.job_id, func.max(bids.c.at).label("at")).group_by(bids.c.job_id).subquery()
    waiting_rows = (
        await session.execute(
            select(
                Track.id, Track.job_id, FreelanceJob.title, Proposal.kind, latest.c.at,
                func.count().over().label("total"),
            )
            .select_from(latest)
            .join(Track, and_(Track.user_id == user_id, Track.job_id == latest.c.job_id))
            .join(FreelanceJob, FreelanceJob.id == Track.job_id)
            .outerjoin(Proposal, Proposal.id == Track.proposal_id)
            .where(Track.client_replied_at.is_(None), Track.stage.not_in(CLOSED_STAGES))
            .order_by(latest.c.at.desc())
            .limit(WAITING_SHOWN)
        )
    ).all()

    email, proposal = ProposalKind.EMAIL.value, ProposalKind.PROPOSAL.value
    return BidStats(
        email=int(sum(sent[email].values())),
        proposal=int(sum(sent[proposal].values())),
        postings=bid_on,
        replied=replied,
        series=[
            _series("email", "Email bids", sent[email], span),
            _series("proposal", "Proposals", sent[proposal], span),
            _series("email_replies", "Email replies", replies[email], span),
            _series("messages", "First messages", replies[proposal], span),
        ],
        waiting=[
            WaitingBid(track_id=r.id, job_id=r.job_id, title=r.title, kind=r.kind or ProposalKind.PROPOSAL,
                       submitted_at=r.at)
            for r in waiting_rows
        ],
        waiting_total=waiting_rows[0].total if waiting_rows else 0,
    )


# --- AI use ---------------------------------------------------------------------------


async def _ai(session: AsyncSession, user_id: uuid.UUID, tz: str, start: datetime, span: list[date]) -> AIStats:
    tokens = (
        LLMCall.input_tokens + LLMCall.output_tokens + LLMCall.cache_read_tokens
        + LLMCall.cache_write_5m_tokens + LLMCall.cache_write_1h_tokens
    )
    cost: dict[str, dict[date, float]] = defaultdict(lambda: defaultdict(float))
    calls: dict[str, dict[date, float]] = defaultdict(lambda: defaultdict(float))
    token_total: dict[str, int] = defaultdict(int)
    for day, kind, purpose, count, micros, used in await session.execute(
        select(
            _day(LLMCall.created_at, tz), cast(Generation.kind, Text), LLMCall.purpose,
            func.count(), func.sum(LLMCall.cost_usd_micros), func.sum(tokens),
        )
        .select_from(LLMCall)
        .outerjoin(Generation, Generation.id == LLMCall.generation_id)
        .where(LLMCall.user_id == user_id, LLMCall.created_at >= start)
        .group_by(text("1"), text("2"), text("3"))
    ):
        task = TASK_BY_KIND.get(kind) or TASK_BY_PURPOSE.get(purpose) or OTHER_TASK[0]
        cost[task][day] += float(micros or 0) / 1_000_000
        calls[task][day] += count
        token_total[task] += int(used or 0)

    order = [(key, label) for key, label in (*TASKS, OTHER_TASK) if calls.get(key)]
    tasks = sorted(
        (
            AITask(key=key, label=label, calls=int(sum(calls[key].values())),
                   cost_usd=round(sum(cost[key].values()), 4), tokens=token_total[key])
            for key, label in order
        ),
        key=lambda t: (-t.cost_usd, -t.calls),
    )
    return AIStats(
        calls=sum(t.calls for t in tasks),
        cost_usd=round(sum(t.cost_usd for t in tasks), 4),
        tokens=sum(t.tokens for t in tasks),
        tasks=tasks,
        cost=[_series(key, label, cost[key], span, digits=4) for key, label in order],
        calls_daily=[_series(key, label, calls[key], span) for key, label in order],
    )


# --- shared -------------------------------------------------------------------------


def _day(column, tz: str):
    """The instant as a date on the user's clock."""
    return cast(func.timezone(tz, column), Date)


def _series(key: str, label: str, by_day: dict[date, float], span: list[date], digits: int = 0) -> Series:
    return Series(key=key, label=label, values=[round(by_day.get(day, 0), digits) for day in span])


def _zone_name(name: str | None) -> str:
    try:
        ZoneInfo(name or "")
    except (ZoneInfoNotFoundError, ValueError):
        return DEFAULT_TZ_NAME
    return name or DEFAULT_TZ_NAME
