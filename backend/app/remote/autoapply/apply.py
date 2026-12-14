"""Applying to one posting, from its link to the site's thank-you page."""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from dataclasses import dataclass, field
from typing import Any

from playwright.async_api import Error as PlaywrightError
from sqlalchemy import select, update

from app.core.timezone import utc_now
from app.db.session import SessionLocal
from app.llm.factory import get_provider
from app.llm.provider import LLMError
from app.models.auto_apply import ApplyJob, AutoApply
from app.models.enums import ApplyStatus, ResumeMode, ResumeSource, ResumeStatus
from app.models.profile import AutofillProfile
from app.models.resume import BaseResume
from app.remote.autoapply import hands, look, services
from app.remote.autoapply.browser import LIVE, LivePage, open_page
from app.remote.export.docx_renderer import render_docx
from app.remote.export.pdf import PdfFailed, PdfUnavailable, docx_to_pdf
from app.remote.export.profiles import ExportOptions
from app.remote.orchestration.form_pipeline import (
    RESUME_UPLOAD,
    FormContext,
    accepts_docx,
    answer_form,
)
from app.remote.orchestration.resume_facts import build_facts, flat_facts
from app.remote.orchestration.resume_pipeline import GenerationResult, PipelineInput, ResumePipeline
from app.remote.resume.parser import parse
from app.remote.services.candidate_profile import candidate_input, default_profile, generation_mode
from app.schemas.extension import AutofillAnswer, AutofillRequest, FormFieldIn, ScrapedJob

log = logging.getLogger("autoapply")
MAX_FORM_PAGES = 6
MAX_SUBMITS = 3
PERSON_WAIT_S = 30 * 60
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PROVE_HUMAN = "The site wants to know you are human. Pass its check in the browser and the rest is automatic."
# A site that turned the application away as automated. It decides that; it is
# not worked around.
TURNED_AWAY = re.compile(r"\bspam\b|suspicious|automated|\bbot\b|too many (requests|attempts)|unusual activity", re.I)
# Nothing will work until the user fixes these, so the run stops instead of
# failing its way through the whole queue.
ACCOUNT_ERRORS = {"NO_PROVIDER_KEY", "BAD_CREDENTIAL"}


RESUME_NEEDED = "Pick a resume for this job"


class NeedsPerson(Exception):
    def __init__(
        self, problem: str, questions: list[dict[str, Any]] | None = None, step: str = ""
    ) -> None:
        self.problem, self.questions, self.step = problem, questions or [], step
        super().__init__(problem)


class Skipped(Exception):
    """Nothing to apply to, and nothing for the user to do."""


async def note(job_id: uuid.UUID, **values: Any) -> None:
    async with SessionLocal() as session:
        await session.execute(update(ApplyJob).where(ApplyJob.id == job_id).values(**values))
        await session.commit()


async def apply_to(job_id: uuid.UUID, waiting: set[uuid.UUID]) -> None:
    """Apply, and record how it ended. ``waiting`` holds the jobs waiting on a person."""
    run = Run(job_id, waiting)
    try:
        await run.go()
    except asyncio.CancelledError:
        await run.end(ApplyStatus.QUEUED, "")
        raise
    except NeedsPerson as exc:
        await note(job_id, status=ApplyStatus.WAITING, step=exc.step, problem=exc.problem, questions=exc.questions)
    except Skipped as exc:
        await run.end(ApplyStatus.SKIPPED, str(exc))
    except LLMError as exc:
        await run.end(ApplyStatus.FAILED, exc.message)
        if exc.code in ACCOUNT_ERRORS:
            await run.switch_off()
    except PlaywrightError as exc:
        log.warning("auto apply %s: %s", job_id, exc)
        await run.end(ApplyStatus.FAILED, "The page stopped responding")
    except Exception:
        log.exception("auto apply %s failed", job_id)
        await run.end(ApplyStatus.FAILED, "Something went wrong on our side")
    finally:
        waiting.discard(job_id)
        if live := LIVE.get(job_id):
            await live.close()
        await run.settle_up()


@dataclass
class Run:
    job_id: uuid.UUID
    waiting: set[uuid.UUID]
    provider: services.Metered | None = None
    job: ApplyJob = field(init=False)
    context: FormContext = field(init=False)
    docx: bytes = b""
    _proxy_url: str | None = field(init=False, default=None)

    async def go(self) -> None:
        await self._prepare()
        await note(self.job_id, step="Opening the form")
        live = await open_page(self.job_id, proxy_url=self._proxy_url)
        await live.page.goto(self.job.apply_url, wait_until="domcontentloaded", timeout=45_000)
        await hands.settle(live.page)
        await self.work(live)

    async def work(self, live: LivePage) -> None:
        """From an open page to a submitted application."""
        page, opened = live.page, False
        for _ in range(MAX_FORM_PAGES):
            form = await hands.read_form(page)
            if len(form.fields) < 2:
                if await hands.human_check(page):
                    await self._person(live)
                elif not opened and await hands.press_apply(page):
                    opened = True
                else:
                    raise Skipped("The posting has no application form; it may have closed")
                await hands.settle(page)
                continue

            await note(self.job_id, step="Answering the questions")
            answers, missing = await self._answers(form)
            if missing:
                raise NeedsPerson(_count(missing), missing)
            await note(self.job_id, step="Filling the form")
            stuck = await hands.fill(form, answers, await self._upload(form))
            unread = [f.name or f.type for f in form.fields if not f.label]
            if stuck or unread:
                await self._look(live, [f"Would not take its answer: {x}" for x in stuck]
                                 + [f"Has no readable label: {x}" for x in unread])
            if await self._send(live, form):
                async with SessionLocal() as session:
                    job = await session.get(ApplyJob, self.job_id)
                    await services.record_application(session, job)
                    await session.commit()
                return
            await hands.settle(page)
        raise NeedsPerson("The form has more pages than expected")

    # -- the steps ---------------------------------------------------------

    async def _prepare(self) -> None:
        await note(self.job_id, step="Generating your resume")
        async with SessionLocal() as session:
            self.job = job = await session.get(ApplyJob, self.job_id)
            if await services.already_applied(session, job):
                raise Skipped("You already applied to this job")
            auto = await session.get(AutoApply, job.user_id)

            # When auto_resume is off and no per-job choice has been made: pause.
            if not auto.auto_resume and job.chosen_base_resume_id is None:
                raise NeedsPerson(RESUME_NEEDED, step=RESUME_NEEDED)

            # Pick the base: job's choice, then global default, then most recent
            q = services.usable_resumes(job.user_id)
            base_id = job.chosen_base_resume_id or auto.base_resume_id
            if base_id:
                q = q.where(BaseResume.id == base_id)
            base = await session.scalar(q.order_by(BaseResume.created_at.desc()).limit(1))
            autofill = await session.get(AutofillProfile, job.user_id)
            profile = dict((autofill.fields if autofill else None) or {})
            notes = autofill.extra_notes_markdown if autofill else None
            candidate = await default_profile(session, job.user_id)
            self.provider = services.Metered(await get_provider(session, job.user_id, "fast"), job.user_id)
            self._proxy_url = auto.proxy_url
            tailored = await services.tailored_already(session, job, base) if base else None

        if tailored is None:
            gen_result, used_base = await _generate_resume(
                self.provider, self.job_id, job, base, candidate
            )
            async with SessionLocal() as session:
                if used_base is not base:
                    # Freshly built base (no prior resume) — persist it first
                    session.add(used_base)
                    await session.flush()
                tailored = await services.save_tailored_pipeline(session, job, used_base, gen_result)
                await session.commit()

        resume = parse(tailored.content_markdown)
        await note(self.job_id, tailored_resume_id=tailored.id)
        self.docx = render_docx(resume, ExportOptions())

        facts, from_profile = build_facts(resume, profile)
        flat = flat_facts(facts)
        # Inject any email verification code the user pasted so the form filler
        # can enter it into the confirmation field without asking.
        if job.pending_code:
            code = job.pending_code
            flat = {**flat, "security code": code, "verification code": code, "confirmation code": code, "code": code}
        self.context = FormContext(
            resume_text=tailored.content_text,
            resume_name=tailored.display_name,
            facts=flat,
            profile_facts=frozenset(from_profile),
            autofill_fields=profile,
            notes=notes,
        )

    async def _answers(self, form: hands.Form) -> tuple[list[AutofillAnswer], list[dict[str, Any]]]:
        """The form's answers, and the required questions only the user can answer."""
        async def model():
            return self.provider

        job = ScrapedJob(
            url=self.job.url, title=self.job.title, company=self.job.company_name,
            location=self.job.location, description_text=self.job.description_text,
        )
        reply = await answer_form(model, AutofillRequest(job=job, frames=form.frames), context=self.context)
        if not reply.complete:
            raise LLMError("NO_ANSWERS", reply.unanswered[0].reason if reply.unanswered else "The model did not answer")
        fields = {f.id: f for f in form.fields}
        answers, missing = list(reply.answers), []
        for u in reply.unanswered:
            f = fields[u.id]
            if f.type == "file" and _wants_resume(f):
                # Uploads that take only PDF, or whose label is only "Attach".
                answers.append(AutofillAnswer(id=f.id, type="file", label=f.label, answer="resume"))
            elif f.required and f.type != "file" and not f.group:
                missing.append(_question(f.label or f.name, f.type, [o.label for o in f.options]))
        # A question answered by ticking one of several boxes needs one ticked.
        ticked = {fields[a.id].group for a in answers if a.checked}
        groups: dict[str, list[FormFieldIn]] = {}
        for f in form.fields:
            if f.type == "checkbox" and f.group and f.required and f.group not in ticked:
                groups.setdefault(f.group, []).append(f)
        missing += [_question(g[0].help or g[0].name, "select", [f.label for f in g]) for g in groups.values()]
        order = {f.id: i for i, f in enumerate(form.fields)}
        return sorted(answers, key=lambda a: order[a.id]), missing

    async def _upload(self, form: hands.Form) -> hands.Upload:
        stem = re.sub(r"[^\w\- ]", "", self.context.facts.get("full_name", "")).strip() or "Resume"
        files = [f for f in form.fields if f.type == "file" and _wants_resume(f)]
        if any(not accepts_docx(f.accept) for f in files):
            try:
                return hands.Upload(f"{stem} Resume.pdf", "application/pdf", await docx_to_pdf(self.docx))
            except (PdfFailed, PdfUnavailable) as exc:
                raise NeedsPerson("This form only takes a PDF resume, and the PDF could not be made") from exc
        return hands.Upload(f"{stem} Resume.docx", DOCX_MIME, self.docx)

    async def _look(self, live: LivePage, found: list[str]) -> None:
        await note(self.job_id, step="Checking the page by eye")
        if questions := await look.finish(self.provider, live.page, self.context, found):
            raise NeedsPerson(_count(questions), questions)

    async def _send(self, live: LivePage, form: hands.Form) -> bool:
        """Press on. True once the site confirms it; False on a further page of the form."""
        page, known = live.page, set(await hands.problems(live.page))
        for _ in range(MAX_SUBMITS):
            if await hands.human_check(page):
                await self._person(live)
            if await hands.sent(page):
                # The person went ahead and pressed Submit themselves.
                await note(self.job_id, submitted_at=utc_now())
                return True
            if await hands.can_submit(page):
                await note(self.job_id, step="Submitting", submitted_at=utc_now())
            pressed = await hands.press_on(page)
            if not pressed:
                await note(self.job_id, submitted_at=None)
                raise NeedsPerson("No Submit button was found on the form")
            result = await hands.outcome(page, form.shape, known)
            if result == "check":
                await self._person(live)
                result = await hands.outcome(page, form.shape, known)
            if result == "sent":
                return True
            if result == "moved" and pressed == "next":
                return False
            found = await hands.problems(page)
            if result != "problems":
                raise NeedsPerson(services.CHECK_YOUR_EMAIL if pressed == "submit" else "The form did not move on")
            # The form refused it, so nothing was sent.
            await note(self.job_id, submitted_at=None)
            if refusal := next((p for p in found if TURNED_AWAY.search(p)), None):
                raise NeedsPerson(f"The site turned the application away: {refusal}")
            await self._look(live, found)
            known = set()
        raise NeedsPerson("The form still reports: " + "; ".join((await hands.problems(page))[:3]))

    async def _person(self, live: LivePage) -> None:
        """Hand the browser to the user until they have passed the site's check."""
        self.waiting.add(self.job_id)
        live.hands_over = True
        await note(self.job_id, status=ApplyStatus.WAITING, step="", problem=PROVE_HUMAN)
        clear = 0
        try:
            for _ in range(PERSON_WAIT_S // 2):
                await asyncio.sleep(2)
                # Twice running: a check blinks out for a moment between its own pages.
                clear = clear + 1 if await hands.sent(live.page) or not await hands.human_check(live.page) else 0
                if clear == 2:
                    break
            else:
                raise NeedsPerson("The site's human check was not passed in time. Try again when you are here.")
        finally:
            live.hands_over = False
            self.waiting.discard(self.job_id)
        await note(self.job_id, status=ApplyStatus.RUNNING, step="Carrying on", problem="")

    # -- endings -----------------------------------------------------------

    async def end(self, status: ApplyStatus, problem: str) -> None:
        async with SessionLocal() as session:
            job = await session.scalar(select(ApplyJob).where(ApplyJob.id == self.job_id).with_for_update())
            if job is None or job.status is ApplyStatus.APPLIED:
                return
            job.step = ""
            # Submit was pressed: whatever went wrong since, it may have been sent.
            job.status = ApplyStatus.WAITING if job.submitted_at else status
            job.problem = services.CHECK_YOUR_EMAIL if job.submitted_at else problem
            # Code consumed: clear it so a retry doesn't re-inject a stale value.
            job.pending_code = None
            await session.commit()

    async def switch_off(self) -> None:
        async with SessionLocal() as session:
            owner = select(ApplyJob.user_id).where(ApplyJob.id == self.job_id).scalar_subquery()
            await session.execute(update(AutoApply).where(AutoApply.user_id == owner).values(is_on=False))
            await session.commit()

    async def settle_up(self) -> None:
        if self.provider is None or not self.provider.calls:
            return
        async with SessionLocal() as session:
            session.add_all(self.provider.calls)
            await session.execute(
                update(ApplyJob).where(ApplyJob.id == self.job_id)
                .values(cost_usd_micros=ApplyJob.cost_usd_micros + self.provider.cost_usd_micros)
            )
            await session.commit()


async def _generate_resume(
    provider: services.Metered,
    job_id: uuid.UUID,
    job: "ApplyJob",
    base: "BaseResume | None",
    candidate: Any,
) -> tuple[GenerationResult, "BaseResume"]:
    """Tailor an existing resume to this job, or generate one from scratch."""
    mode = generation_mode(candidate)
    spec = PipelineInput(
        target_title=job.title,
        mode=mode,
        job_description=job.description_text,
        research_dossiers=False,
        **candidate_input(candidate),
    )
    pipeline = ResumePipeline(provider, research_dossiers=False)

    async def _on_event(event: Any) -> None:
        if event.type == "phase":
            await note(job_id, step=event.data.get("label", "Generating your resume"))

    pipeline.on_event = _on_event
    result: GenerationResult | None = None

    if base is not None:
        # Tailor the existing resume — full keyword-aware rewrite
        async for event in pipeline.tailor(
            base_resume_md=base.content_markdown,
            job_description=job.description_text,
            company=job.company_name,
            spec=spec,
        ):
            if event.type == "done":
                result = event.data["result"]
        return result, base

    # No resume at all — generate one from the profile + job description
    async for event in pipeline.generate(spec):
        if event.type == "done":
            result = event.data["result"]

    new_base = BaseResume(
        user_id=job.user_id,
        display_name=f"Auto — {job.title}"[:200],
        target_title=job.title,
        source=ResumeSource.GENERATED_JOB,
        mode=ResumeMode(mode),
        content_markdown=result.content_markdown,
        content_text=result.content_text,
        status=ResumeStatus.FINAL,
    )
    return result, new_base


def _wants_resume(f: FormFieldIn) -> bool:
    described = f"{f.label} {f.name} {f.id}"
    if re.search(r"cover|letter|transcript|portfolio|sample|auto-?fill|\bparse", described, re.I):
        return False
    return f.required or bool(RESUME_UPLOAD.search(described))


def _question(label: str, kind: str, options: list[str]) -> dict[str, Any]:
    return {"label": label, "type": kind, "options": options[:260]}


def _count(questions: list[dict[str, Any]]) -> str:
    n = len(questions)
    return f"{n} question{'s' if n > 1 else ''} only you can answer"
