from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import ApplyStatus

Site = Literal["greenhouse", "lever", "ashby"]


class ApplyQuestion(BaseModel):
    label: str
    type: str = "text"
    options: list[str] = Field(default_factory=list)


class LastPageOut(BaseModel):
    """Where a job's browser was left when its run ended."""

    url: str
    at: datetime


class ApplyJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    company_name: str
    location: str
    url: str
    description_text: str
    published_at: datetime
    status: ApplyStatus
    step: str
    problem: str
    questions: list[ApplyQuestion]
    submitted_at: datetime | None
    chosen_base_resume_id: uuid.UUID | None
    tailored_resume_id: uuid.UUID | None
    application_id: uuid.UUID | None
    cost_usd_micros: int
    # Its page is open now, to be watched or driven.
    live: bool = False
    # True when a pending_code has been set but not yet consumed.
    has_pending_code: bool = False
    # The page its browser was left on, once it has run; its picture is the job's screenshot.
    last_page: LastPageOut | None = None


class ApplyCompanyOut(BaseModel):
    id: uuid.UUID
    name: str
    link: str
    ats: str
    problem: str


class JobSiteOut(BaseModel):
    """A job site, and what its companies have posted this week."""

    id: Site
    companies: int = 0
    read: int = 0
    jobs: int = 0


class ApplyResumeOut(BaseModel):
    id: uuid.UUID
    display_name: str


class AutoApplyOut(BaseModel):
    is_on: bool
    auto_resume: bool
    base_resume_id: uuid.UUID | None
    proxy_url: str | None
    sites: list[Site]
    titles: list[str]
    places: list[str]
    daily_limit: int
    sent_today: int
    counts: dict[str, int]
    resumes: list[ApplyResumeOut]
    job_sites: list[JobSiteOut]
    companies: list[ApplyCompanyOut]
    jobs: list[ApplyJobOut]


class AutoApplyPatch(BaseModel):
    is_on: bool | None = None
    auto_resume: bool | None = None
    base_resume_id: uuid.UUID | None = None
    proxy_url: str | None = None
    sites: list[Site] | None = None
    titles: list[str] | None = Field(default=None, max_length=30)
    places: list[str] | None = Field(default=None, max_length=30)
    daily_limit: int | None = Field(default=None, ge=1, le=200)


class CompanyLinksIn(BaseModel):
    links: list[str] = Field(min_length=1, max_length=100)


class JobPage(BaseModel):
    """A page the user has open, and the job board links on it."""

    url: str = Field(max_length=4000)
    links: list[str] = Field(default_factory=list, max_length=200)


class JobPagesIn(BaseModel):
    pages: list[JobPage] = Field(min_length=1, max_length=50)


class LinkProblem(BaseModel):
    link: str
    problem: str


class LinksOut(BaseModel):
    added: int
    problems: list[LinkProblem]


class ApplyAnswersIn(BaseModel):
    answers: dict[str, str]


class ResumePickIn(BaseModel):
    base_resume_id: uuid.UUID


class CodeIn(BaseModel):
    code: str = Field(min_length=1, max_length=200)
