"""Auto apply, end to end: a real browser, a form served from this machine, a scripted model."""

from __future__ import annotations

import functools
import json
import threading
import uuid
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from sqlalchemy import func, select

from app.core.timezone import utc_now
from app.db.session import SessionLocal
from app.llm.provider import LLMResponse
from app.models.application import JobApplication
from app.models.auto_apply import ApplyCompany, ApplyJob, AutoApply, BoardPosting, JobBoard
from app.models.enums import ApplyStatus, ResumeMode, ResumeSource
from app.models.profile import AutofillProfile
from app.models.resume import BaseResume, TailoredResume
from app.models.user import User
from app.remote.autoapply import apply, boards, browser, queue, sources
from app.remote.autoapply.look import allowed
from app.remote.autoapply.tailor import apply_edits
from app.remote.orchestration.form_pipeline import FormContext
from app.remote.resume.parser import parse

# The work-from-home question is two plain buttons, as Ashby draws Yes and No:
# the scan cannot see it, so only looking at the page can answer it.
FORM = """<!doctype html><title>Engineer at Acme</title><h1>Engineer</h1>
<form id=f novalidate>
 <label for=n>Full name</label><input id=n name=name required><br>
 <label for=e>Email</label><input id=e name=email type=email required><br>
 <label for=resume>Attach</label><input id=resume type=file><br>
 <label for=a>Are you authorized to work in the US?</label>
 <select id=a name=auth required><option value="">Select</option><option>Yes</option><option>No</option></select>
 <div class=field><p>Can you work from home?</p><button type=button onclick="wfh='Yes'">Yes</button>
 <button type=button onclick="wfh='No'">No</button></div><div id=err role=alert></div>
 <button type=submit>Submit application</button></form>
<script>var wfh='';f.onsubmit=async e=>{e.preventDefault();
 if(!wfh){err.textContent='Can you work from home? is required';return}
 const file=resume.files[0];
 await fetch('/sent',{method:'POST',body:JSON.stringify({name:n.value,email:e.target.email.value,auth:a.value,wfh,
  file:file&&file.name,size:file&&file.size})});
 document.body.innerHTML='<h1>Thank you for applying</h1>'}</script>"""


class ScriptedModel:
    name, model = "anthropic", "scripted"

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.saw_images = False

    async def complete(self, req) -> LLMResponse:
        self.asked.append(req.purpose)
        content = req.messages[0]["content"]
        reply: dict = {}
        if req.purpose == "form_answer":
            reply = {
                line[2:].split(":")[0]: {"answer": "Yes", "stored_key": "US authorization"}
                for line in content.splitlines() if "authorized to work" in line and line.startswith("- f")
            }
        elif req.purpose == "form_look":
            self.saw_images = any(part["type"] == "image" for part in content)
            yes = next(line for line in content[-1]["text"].splitlines() if 'button "Yes"' in line)
            reply = {"actions": [{"control": int(yes.split(":")[0]), "do": "click"}]}
        return LLMResponse(text=json.dumps(reply), model=self.model, cost_usd_micros=1000)


@pytest.fixture
def site():
    received: list[dict] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(FORM.encode())

        def do_POST(self):
            received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", received
    server.shutdown()


async def _queued(url: str, markdown: str, stored: dict, source=ResumeSource.UPLOAD) -> uuid.UUID:
    async with SessionLocal() as s:
        user = User(email=f"{uuid.uuid4().hex}@example.com", password_hash="x", display_name="A")
        s.add(user)
        await s.flush()
        base = BaseResume(user_id=user.id, display_name="Mine", target_title="Engineer", source=source,
                          mode=ResumeMode.GROUNDED, content_markdown=markdown)
        s.add_all([base, AutofillProfile(user_id=user.id, fields=stored)])
        await s.flush()
        job = ApplyJob(user_id=user.id, url=f"{url}/job", apply_url=f"{url}/apply",
                       title="Engineer", company_name="Acme", description_text="Build backend services in Python.",
                       published_at=utc_now(), status=ApplyStatus.RUNNING)
        s.add_all([job, AutoApply(user_id=user.id, is_on=True, base_resume_id=base.id)])
        await s.commit()
        return job.id


async def _job(job_id: uuid.UUID) -> ApplyJob:
    async with SessionLocal() as s:
        return await s.get(ApplyJob, job_id)


@pytest.fixture
async def model(monkeypatch):
    scripted = ScriptedModel()

    async def provider(session, user_id, tier):
        return scripted

    monkeypatch.setattr(apply, "get_provider", provider)
    monkeypatch.setattr(apply, "open_page", functools.partial(browser.open_page, allow_private=True))
    yield scripted
    await browser.shut_down()


async def test_a_form_is_filled_looked_at_and_sent_once(site, model, aran_markdown) -> None:
    url, received = site
    job_id = await _queued(url, aran_markdown, {"US authorization": "Yes"})
    await apply.apply_to(job_id, set())

    job = await _job(job_id)
    assert (job.status, job.problem) == (ApplyStatus.APPLIED, "")
    (sent,) = received
    header = parse(aran_markdown).header
    assert sent["name"] == header.name and sent["email"] == header.email
    assert sent["auth"] == "Yes" and sent["wfh"] == "Yes"
    assert sent["file"].endswith("Resume.docx") and sent["size"] > 5_000
    assert model.saw_images and job.cost_usd_micros == 1000 * len(model.asked)
    async with SessionLocal() as s:
        application = await s.get(JobApplication, job.application_id)
        assert application.tailored_resume_id == job.tailored_resume_id
        assert (await s.get(TailoredResume, job.tailored_resume_id)).job_source == "auto_apply"


async def test_what_only_the_user_can_answer_goes_to_the_user(site, model, aran_markdown) -> None:
    url, received = site
    job_id = await _queued(url, aran_markdown, {})
    await apply.apply_to(job_id, set())
    job = await _job(job_id)
    assert job.status is ApplyStatus.WAITING and received == []
    assert job.questions[0]["label"] == "Are you authorized to work in the US?"
    assert job.questions[0]["options"] == ["Select", "Yes", "No"]

    # Answered once, it is answered for good, without asking the model.
    async with SessionLocal() as s:
        (await s.get(AutofillProfile, job.user_id)).fields = {job.questions[0]["label"]: "No"}
        (await s.get(ApplyJob, job_id)).status = ApplyStatus.RUNNING
        await s.commit()
    model.asked.clear()
    await apply.apply_to(job_id, set())
    assert (await _job(job_id)).status is ApplyStatus.APPLIED and received[0]["auth"] == "No"
    assert "form_answer" not in model.asked


async def test_a_generated_resume_is_never_sent(site, model, aran_markdown) -> None:
    url, received = site
    job_id = await _queued(url, aran_markdown, {}, source=ResumeSource.GENERATED_JOB)
    await apply.apply_to(job_id, set())
    assert (await _job(job_id)).status is ApplyStatus.SKIPPED and received == [] and model.asked == []


def test_tailoring_cannot_add_a_claim(aran_markdown) -> None:
    resume = parse(aran_markdown)
    role = resume.experience[0].titles[0]
    edited = apply_edits(resume, {
        "summary": "Engineer with 97 years of experience.",
        "skills": [["COBOL", resume.skills[0].items[-1]]],
        "bullets": [{"at": "0.0.0", "text": "Saved $999 million."}, {"at": "9.9.9", "text": "x"}, "junk"],
    })
    assert edited.summary == resume.summary and edited.experience[0].titles[0].bullets == role.bullets
    assert edited.skills[0].items[0] == resume.skills[0].items[-1]
    assert sorted(edited.skills[0].items) == sorted(resume.skills[0].items)


def test_looking_gives_a_sensitive_question_only_its_stored_answer() -> None:
    control = {"question": "Will you require visa sponsorship? Yes No", "text": "No"}
    context = FormContext(autofill_fields={"Sponsorship": "Yes"})
    assert allowed({"do": "click", "value": "No"}, control, context) is None
    assert allowed({"do": "click", "stored_key": "Sponsorship"}, control, context) is None
    assert allowed({"do": "click", "stored_key": "Sponsorship"}, {**control, "text": "Yes"}, context) == "Yes"


def _posting(n: int, title: str, location: str = "Remote", *, days: int = 1, remote: bool = True) -> sources.Posting:
    return sources.Posting(
        id=f"job-{n}", url=f"https://jobs.lever.co/acme/job-{n}", apply_url=f"https://jobs.lever.co/acme/job-{n}/apply",
        title=title, company="Acme", location=location, description="Build things.",
        published_at=datetime.now(UTC) - timedelta(days=days), remote=remote,
    )


async def test_the_queue_follows_the_boards_and_what_the_user_asked_for(monkeypatch) -> None:
    listed = [
        _posting(1, "Backend Engineer", "Remote - United States"), _posting(2, "Backend Engineer", "Remote, Canada; US"),
        _posting(3, "Data Engineer"), _posting(4, "Platform Engineer", "Remote, Australia"),
        _posting(5, "Account Executive", "US"), _posting(6, "Old Engineer", days=9),
        _posting(7, "Office Engineer", "US", remote=False),
    ]

    async def postings(board):
        return listed

    monkeypatch.setattr(boards, "postings", postings)

    async def queued(**changes) -> list[str]:
        async with SessionLocal() as s:
            auto = await s.get(AutoApply, user_id)
            for name, value in changes.items():
                setattr(auto, name, value)
            row = await s.get(JobBoard, ("lever", "acme"))
            await boards.read(s, row)
            await queue.fill(s, auto)
            await s.commit()
            assert row.problem == "" and row.due_at > utc_now() + timedelta(minutes=50)
            mine = select(ApplyJob.title).where(ApplyJob.user_id == user_id, ApplyJob.status == ApplyStatus.QUEUED)
            return sorted(await s.scalars(mine))

    async with SessionLocal() as s:
        user = User(email=f"{uuid.uuid4().hex}@example.com", password_hash="x", display_name="A")
        s.add_all([user, JobBoard(ats="lever", token="acme")])
        await s.flush()
        s.add(AutoApply(user_id=user.id, titles=["engineer"]))
        user_id = user.id
        await s.commit()

    assert await queued() == []
    # One application for one job, however many countries it is posted in.
    assert await queued(sites=["lever"]) == ["Backend Engineer", "Data Engineer", "Platform Engineer"]
    assert await queued(places=["US"]) == ["Backend Engineer", "Data Engineer"]
    # A closed posting leaves the queue; one the user chose themselves does not.
    async with SessionLocal() as s:
        (await s.scalar(select(ApplyJob).where(ApplyJob.user_id == user_id, ApplyJob.title == "Data Engineer"))).picked = True
        await s.commit()
    listed.clear()
    assert await queued() == ["Data Engineer"]
    # A company the user named counts with every site off.
    listed.append(_posting(8, "Staff Engineer"))
    async with SessionLocal() as s:
        s.add(ApplyCompany(user_id=user_id, link="x", ats="lever", token="acme"))
        await s.commit()
    assert await queued(sites=[]) == ["Data Engineer", "Staff Engineer"]
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(BoardPosting)) == 1


async def test_a_page_the_user_has_open_gives_its_one_job(monkeypatch) -> None:
    async def postings(board):
        return [_posting(1, "Engineer"), _posting(2, "Designer")] if board.token == "acme" else []

    monkeypatch.setattr(sources, "postings", postings)
    one, two = "https://jobs.lever.co/acme/job-1", "https://jobs.lever.co/acme/job-2"
    for url, links in ((f"{one}/apply?ref=x", [two]), ("https://jobsite.example/view/9", [one, one])):
        assert (await sources.posting_at(url, links))[1].title == "Engineer"
    for url, links in (("https://jobsite.example/search", [one, two]), ("https://jobsite.example/view/9", [])):
        with pytest.raises(sources.SourceError):
            await sources.posting_at(url, links)


def test_a_board_is_found_and_read_for_remote_jobs() -> None:
    def named(text):
        return next(iter(sources.boards_in(text)), None)

    assert named("https://jobs.lever.co/acme/123") == sources.Board("lever", "acme")
    assert named('src="https://boards.greenhouse.io/embed/job_board/js?for=acme"') == sources.Board("greenhouse", "acme")
    assert named("https://example.com/careers") is None
    now = int((datetime.now(UTC) - timedelta(days=1)).timestamp() * 1000)
    job = {"id": "1", "text": "Engineer", "hostedUrl": "https://jobs.lever.co/acme/1", "createdAt": now, "workplaceType": "hybrid",
           "categories": {"location": "Remote"}}
    board = sources.Board("lever", "acme")
    read = [job, {**job, "workplaceType": "remote"}]
    assert [p.remote for p in sources._lever(board, read)] == [False, True]
