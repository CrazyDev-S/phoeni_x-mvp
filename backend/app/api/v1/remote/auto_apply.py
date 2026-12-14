"""Auto apply: its switch, where it looks, its queue, and the live view of its browser."""

from __future__ import annotations

import asyncio
import contextlib
import uuid

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect, status
from fastapi.responses import Response as FastAPIResponse
from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import insert

from app.core.deps import CurrentUser, Session, user_for_token
from app.core.timezone import utc_now
from app.db.session import SessionLocal
from app.models.auto_apply import ApplyCompany, ApplyJob, AutoApply, BoardPosting, JobBoard
from app.models.enums import ApplyStatus
from app.models.profile import AutofillProfile
from app.models.resume import BaseResume, TailoredResume
from app.remote.resume.parser import parse as parse_resume
from app.remote.autoapply import boards, queue, runner, services
from app.remote.autoapply.browser import LIVE, _chromium
from app.remote.autoapply.sources import SourceError, posting_at, resolve
from app.schemas.auto_apply import (
    ApplyAnswersIn,
    ApplyCompanyOut,
    ApplyJobOut,
    ApplyResumeOut,
    AutoApplyOut,
    AutoApplyPatch,
    CodeIn,
    CompanyLinksIn,
    JobPage,
    JobPagesIn,
    JobSiteOut,
    LinkProblem,
    LinksOut,
    ResumePickIn,
)

router = APIRouter(prefix="/auto-apply", tags=["auto-apply"])

SHOWN_JOBS = 300
# What needs a look comes first: what is running, then what waits on the user.
ORDER = case(
    {ApplyStatus.RUNNING: 0, ApplyStatus.WAITING: 1, ApplyStatus.QUEUED: 2}, value=ApplyJob.status, else_=3
)


async def _mine(session: Session, user: CurrentUser) -> AutoApply:
    await session.execute(insert(AutoApply).values(user_id=user.id).on_conflict_do_nothing())
    auto = await session.get(AutoApply, user.id)
    if auto.base_resume_id is None:
        # The newest one, until they choose another.
        newest = services.usable_resumes(user.id).order_by(BaseResume.created_at.desc()).limit(1)
        auto.base_resume_id = await session.scalar(newest.with_only_columns(BaseResume.id))
    return auto


async def _job(session: Session, user: CurrentUser, job_id: uuid.UUID) -> ApplyJob:
    job = await session.scalar(select(ApplyJob).where(ApplyJob.id == job_id, ApplyJob.user_id == user.id))
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Job not found")
    return job


@router.get("", response_model=AutoApplyOut)
async def overview(user: CurrentUser, session: Session) -> AutoApplyOut:
    auto = await _mine(session, user)
    jobs = await session.scalars(
        select(ApplyJob).where(ApplyJob.user_id == user.id)
        .order_by(ORDER, func.coalesce(ApplyJob.finished_at, ApplyJob.published_at).desc()).limit(SHOWN_JOBS)
    )
    counts = await session.execute(
        select(ApplyJob.status, func.count()).where(ApplyJob.user_id == user.id).group_by(ApplyJob.status)
    )
    companies = await session.execute(
        select(ApplyCompany, JobBoard)
        .join(JobBoard, (JobBoard.ats == ApplyCompany.ats) & (JobBoard.token == ApplyCompany.token))
        .where(ApplyCompany.user_id == user.id).order_by(JobBoard.token)
    )
    sizes = await boards.site_sizes(session)
    resumes = await session.scalars(services.usable_resumes(user.id).order_by(BaseResume.created_at.desc()))
    return AutoApplyOut(
        is_on=auto.is_on,
        auto_resume=auto.auto_resume,
        base_resume_id=auto.base_resume_id,
        proxy_url=auto.proxy_url,
        sites=auto.sites,
        titles=auto.titles,
        places=auto.places,
        daily_limit=auto.daily_limit,
        sent_today=await services.sent_today(session, user.id),
        counts={s.value: n for s, n in counts},
        resumes=[ApplyResumeOut(id=r.id, display_name=r.display_name) for r in resumes],
        job_sites=[JobSiteOut(id=site, **sizes.get(site, {})) for site in boards.SITES],
        companies=[
            ApplyCompanyOut(id=c.id, name=b.name or b.token.replace("-", " ").title(), link=c.link, ats=c.ats, problem=b.problem)
            for c, b in companies
        ],
        jobs=[
            ApplyJobOut.model_validate(j).model_copy(update={
                "live": j.id in LIVE,
                "has_pending_code": bool(j.pending_code),
            })
            for j in jobs
        ],
    )


@router.patch("", response_model=AutoApplyOut)
async def change(body: AutoApplyPatch, user: CurrentUser, session: Session) -> AutoApplyOut:
    auto = await _mine(session, user)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if "base_resume_id" in changes and await session.scalar(
        services.usable_resumes(user.id).where(BaseResume.id == changes["base_resume_id"])
    ) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That resume is not available")
    for name in {"sites", "titles", "places"} & changes.keys():
        changes[name] = list(dict.fromkeys(x.strip() for x in changes[name] if x.strip()))
    for name, value in changes.items():
        setattr(auto, name, value)
    if auto.sites and not auto.titles:
        # A whole site without them is every job there is: nurses, lawyers, sales.
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Say which job titles to look for first")
    await session.flush()
    if {"sites", "titles", "places"} & changes.keys():
        await queue.fill(session, auto)
    # Visible to the runner before it is told to stop, or it starts another.
    await session.commit()
    if changes.get("is_on") is False:
        await runner.stop_user(user.id)
    return await overview(user, session)


async def _each(work, items: list) -> list:
    """The result for each item, or the SourceError that stopped it. A few at a time."""
    few = asyncio.Semaphore(6)

    async def one(item):
        async with few:
            try:
                return await work(item)
            except SourceError as exc:
                return exc

    return await asyncio.gather(*map(one, items))


@router.post("/companies", response_model=LinksOut)
async def add_companies(body: CompanyLinksIn, user: CurrentUser, session: Session) -> LinksOut:
    auto = await _mine(session, user)
    links = list(dict.fromkeys(x.strip() for x in body.links if x.strip()))
    added, problems = 0, []
    for link, board in zip(links, await _each(resolve, links), strict=True):
        if isinstance(board, SourceError):
            problems.append(LinkProblem(link=link, problem=str(board)))
            continue
        await boards.add(session, [board])
        company_id = await session.scalar(
            insert(ApplyCompany).values(user_id=user.id, link=link, ats=board.ats, token=board.token)
            .on_conflict_do_nothing().returning(ApplyCompany.id)
        )
        if company_id is not None:
            added += 1
            # Read next: its user is waiting to see what it has.
            (await session.get(JobBoard, (board.ats, board.token))).due_at = utc_now()
    await queue.fill(session, auto)
    return LinksOut(added=added, problems=problems)


@router.delete("/companies/{company_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_company(company_id: uuid.UUID, user: CurrentUser, session: Session) -> None:
    company = await session.scalar(
        select(ApplyCompany).where(ApplyCompany.id == company_id, ApplyCompany.user_id == user.id)
    )
    if company is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Company not found")
    theirs = select(BoardPosting.url).where(BoardPosting.ats == company.ats, BoardPosting.token == company.token)
    running = await session.scalars(
        select(ApplyJob.id).where(
            ApplyJob.user_id == user.id, ApplyJob.status == ApplyStatus.RUNNING,
            ApplyJob.picked.is_(False), ApplyJob.url.in_(theirs),
        )
    )
    await session.delete(company)
    await session.commit()
    auto = await _mine(session, user)
    if company.ats not in auto.sites:
        for job_id in running.all():
            await runner.stop_job(job_id)
    await queue.fill(session, auto)


@router.post("/jobs", response_model=LinksOut)
async def pick_jobs(body: JobPagesIn, user: CurrentUser, session: Session) -> LinksOut:
    """Queue the jobs on pages the user has open, from whichever site led there."""
    await _mine(session, user)

    async def find(page: JobPage):
        return await posting_at(page.url, page.links)

    added, problems = 0, []
    for page, found in zip(body.pages, await _each(find, body.pages), strict=True):
        try:
            if isinstance(found, SourceError):
                raise found
            board, posting = found
            await boards.add(session, [board])
            await queue.pick(session, user.id, posting)
            added += 1
        except SourceError as exc:
            problems.append(LinkProblem(link=page.url, problem=str(exc)))
    return LinksOut(added=added, problems=problems)


@router.post("/jobs/{job_id}/answers", status_code=status.HTTP_204_NO_CONTENT)
async def answer(job_id: uuid.UUID, body: ApplyAnswersIn, user: CurrentUser, session: Session) -> None:
    """Keep the user's answers for every form from now on, and try this one again."""
    job = await _job(session, user, job_id)
    given = {k.strip(): v.strip() for k, v in body.answers.items() if k.strip() and v.strip()}
    await session.execute(insert(AutofillProfile).values(user_id=user.id, fields={}).on_conflict_do_nothing())
    profile = await session.get(AutofillProfile, user.id)
    profile.fields = {**(profile.fields or {}), **given}
    _requeue(job)


@router.get("/jobs/{job_id}/hints")
async def question_hints(job_id: uuid.UUID, user: CurrentUser, session: Session) -> dict:
    """Pre-fill suggestions for the job's pending questions from the tailored resume."""
    job = await _job(session, user, job_id)
    if not job.questions:
        return {"hints": {}}

    # Load the resume content (tailored preferred, then base)
    resume = None
    if job.tailored_resume_id:
        tailored = await session.get(TailoredResume, job.tailored_resume_id)
        if tailored and tailored.content_markdown:
            with contextlib.suppress(Exception):
                resume = parse_resume(tailored.content_markdown)

    hints: dict[str, str] = {}
    for q in job.questions:
        label = q.get("label", "")
        options: list[str] = [o for o in (q.get("options") or []) if o]
        label_lc = label.lower()
        suggested = _hint_for(label_lc, options, resume)
        if suggested:
            hints[label] = suggested

    return {"hints": hints}


_HEAR_KEYWORDS = ["linkedin", "job board", "indeed", "online", "internet", "website", "glassdoor"]
_MONTHS = ["January", "February", "March", "April", "May", "June",
           "July", "August", "September", "October", "November", "December"]


def _hint_for(label_lc: str, options: list[str], resume) -> str | None:
    """Pick the best option for a question label given the user's resume."""
    edu = resume.education[0] if resume and resume.education else None

    if any(k in label_lc for k in ("school", "university", "institution", "college")):
        if edu:
            return _fuzzy_pick(str(edu.institution), options) or (str(edu.institution) if not options else None)

    if "end date year" in label_lc or ("year" in label_lc and "end" in label_lc):
        if edu and edu.year:
            return _fuzzy_pick(str(edu.year), options) or str(edu.year)

    if "end date month" in label_lc or ("month" in label_lc and "end" in label_lc):
        # Resume only stores year, not month — default to May (common graduation)
        return _fuzzy_pick("May", options)

    if any(k in label_lc for k in ("how did you hear", "where did you hear", "referral", "source")):
        return _fuzzy_pick_any(_HEAR_KEYWORDS, options)

    return None


def _fuzzy_pick(value: str, options: list[str]) -> str | None:
    """Find the option that best matches value (case-insensitive substring)."""
    if not options:
        return None
    val_lc = value.lower()
    # Exact match first
    for o in options:
        if o.lower() == val_lc:
            return o
    # Substring match
    for o in options:
        if val_lc in o.lower() or o.lower() in val_lc:
            return o
    return None


def _fuzzy_pick_any(candidates: list[str], options: list[str]) -> str | None:
    """Pick the first option whose text matches any of the candidate strings."""
    if not options:
        return None
    for candidate in candidates:
        result = _fuzzy_pick(candidate, options)
        if result:
            return result
    return None


@router.post("/jobs/{job_id}/code", status_code=status.HTTP_204_NO_CONTENT)
async def submit_code(job_id: uuid.UUID, body: CodeIn, user: CurrentUser, session: Session) -> None:
    """Store an email verification code and re-queue the job to inject it into the form."""
    job = await _job(session, user, job_id)
    job.pending_code = body.code.strip()
    _requeue(job)


@router.post("/jobs/{job_id}/resume", status_code=status.HTTP_204_NO_CONTENT)
async def pick_resume(job_id: uuid.UUID, body: ResumePickIn, user: CurrentUser, session: Session) -> None:
    """Set the resume for a job waiting at the Resume step, then requeue it."""
    job = await _job(session, user, job_id)
    base = await session.scalar(services.usable_resumes(user.id).where(BaseResume.id == body.base_resume_id))
    if base is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That resume is not available")
    job.chosen_base_resume_id = base.id
    _requeue(job)


@router.post("/jobs/{job_id}/retry", status_code=status.HTTP_204_NO_CONTENT)
async def retry(job_id: uuid.UUID, user: CurrentUser, session: Session) -> None:
    _requeue(await _job(session, user, job_id))


@router.post("/jobs/retry-failed", status_code=status.HTTP_204_NO_CONTENT)
async def retry_all_failed(user: CurrentUser, session: Session) -> None:
    """Re-queue every failed job for this user at once."""
    rows = await session.scalars(
        select(ApplyJob).where(ApplyJob.user_id == user.id, ApplyJob.status == ApplyStatus.FAILED)
    )
    for job in rows:
        queue.again(job)


def _requeue(job: ApplyJob) -> None:
    if job.status in (ApplyStatus.RUNNING, ApplyStatus.APPLIED) or job.id in LIVE:
        raise HTTPException(status.HTTP_409_CONFLICT, "This job is already running or sent")
    queue.again(job)


_screenshot_cache: dict[uuid.UUID, bytes] = {}


@router.get("/jobs/{job_id}/screenshot")
async def job_screenshot(job_id: uuid.UUID, user: CurrentUser, session: Session) -> FastAPIResponse:
    """Real-browser screenshot of the job posting — served from Playwright so X-Frame-Options never applies."""
    job = await _job(session, user, job_id)
    if job_id not in _screenshot_cache:
        try:
            browser = await _chromium()
            ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, locale="en-US")
            try:
                page = await ctx.new_page()
                ctx.set_default_timeout(15_000)
                await page.goto(job.url, wait_until="domcontentloaded", timeout=15_000)
                await asyncio.sleep(1.5)
                _screenshot_cache[job_id] = await page.screenshot(type="jpeg", quality=80, full_page=True)
            finally:
                await ctx.close()
        except Exception as exc:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, f"Screenshot failed: {exc}") from exc
    return FastAPIResponse(
        content=_screenshot_cache[job_id],
        media_type="image/jpeg",
        headers={"Cache-Control": "max-age=300"},
    )


@router.post("/jobs/{job_id}/skip", status_code=status.HTTP_204_NO_CONTENT)
async def skip(job_id: uuid.UUID, user: CurrentUser, session: Session) -> None:
    await _job(session, user, job_id)
    await runner.stop_job(job_id)
    job = await session.get(ApplyJob, job_id, populate_existing=True)
    if job.status is not ApplyStatus.APPLIED:
        job.status, job.step, job.problem, job.questions = ApplyStatus.SKIPPED, "", "", []


@router.post("/jobs/{job_id}/sent", status_code=status.HTTP_204_NO_CONTENT)
async def confirm_sent(job_id: uuid.UUID, user: CurrentUser, session: Session) -> None:
    """The user found the confirmation the browser did not see."""
    job = await _job(session, user, job_id)
    if job.status is ApplyStatus.WAITING:
        await services.record_application(session, job)


@router.websocket("/jobs/{job_id}/live")
async def live_view(socket: WebSocket, job_id: uuid.UUID) -> None:
    """The job's page as JPEG frames; mouse and keyboard back, while it waits for the user.

    The first message is the access token: a WebSocket cannot carry the header
    from a browser, and a token in the URL ends up in logs.
    """
    await socket.accept()
    try:
        hello = await asyncio.wait_for(socket.receive_json(), timeout=10)
        async with SessionLocal() as session:
            user = await user_for_token(str(hello.get("token", "")), session)
            await _job(session, user, job_id)
    except (HTTPException, TimeoutError, ValueError, AttributeError, KeyError):
        await socket.close(code=4401)
        return
    except WebSocketDisconnect:
        return
    live = LIVE.get(job_id)
    if live is None:
        await socket.close(code=4404)
        return

    frames = await live.watch()

    async def show() -> None:
        while (frame := await frames.get()) is not None:
            await socket.send_bytes(frame)

    async def listen() -> None:
        while True:
            event = await socket.receive_json()
            if isinstance(event, dict):
                await live.drive(event)

    tasks = [asyncio.create_task(show()), asyncio.create_task(listen())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await live.unwatch(frames)
        with contextlib.suppress(RuntimeError, WebSocketDisconnect):
            await socket.close()
