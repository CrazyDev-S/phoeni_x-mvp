"""The Freelancing overview: postings, skills, bids and AI use, day by day."""

from __future__ import annotations

import uuid
from datetime import date, datetime

from pydantic import BaseModel

from app.models.enums import ProposalKind


class Series(BaseModel):
    """One coloured series of a daily chart: a value for each day of ``Dashboard.days``."""

    key: str
    label: str
    values: list[float]


class SkillCount(BaseModel):
    name: str
    count: int


class PostingStats(BaseModel):
    total: int
    # One per category with a posting in the range, in a fixed order, then the
    # rare categories together and the postings no one has categorised yet.
    series: list[Series]
    skills: list[SkillCount]
    # The same top skills within each series, by its key.
    skills_by_category: dict[str, list[SkillCount]]


class WaitingBid(BaseModel):
    """A bid the client has not answered yet, as the user sent it."""

    track_id: uuid.UUID
    job_id: uuid.UUID
    title: str
    kind: ProposalKind
    submitted_at: datetime


class BidStats(BaseModel):
    email: int
    proposal: int
    # Postings bid on in the range, and how many of their clients have replied
    # (whenever the reply came).
    postings: int
    replied: int
    # Email bids and proposals sent, then email replies and Upwork first messages received.
    series: list[Series]
    waiting: list[WaitingBid]
    waiting_total: int


class AITask(BaseModel):
    key: str
    label: str
    calls: int
    cost_usd: float
    tokens: int


class AIStats(BaseModel):
    calls: int
    cost_usd: float
    tokens: int
    # Most spent first.
    tasks: list[AITask]
    cost: list[Series]
    calls_daily: list[Series]


class Dashboard(BaseModel):
    # The range, oldest first, as days in the user's own zone.
    days: list[date]
    timezone: str
    postings: PostingStats
    bids: BidStats
    ai: AIStats
