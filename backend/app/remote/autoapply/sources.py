"""What the companies' own job boards list, read from their public feeds.

Greenhouse, Lever and Ashby each publish every company's postings as JSON. A
link is resolved to the board behind it; from then on only the feed is read.
"""

from __future__ import annotations

import asyncio
import html
import re
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from urllib.parse import quote, unquote, urljoin

import httpx

from app.core.net import refused

MAX_AGE = timedelta(days=7)
TIMEOUT = httpx.Timeout(25.0, connect=8.0)
MAX_PAGE_BYTES = 3_000_000

BOARDS = (
    ("greenhouse", re.compile(r"greenhouse\.io/embed/job_(?:board|app)(?:/js)?\?(?:[^\"'\s]*?&(?:amp;)?)?for=([\w-]+)", re.I)),
    ("greenhouse", re.compile(r"boards-api\.greenhouse\.io/v1/boards/([\w-]+)", re.I)),
    ("greenhouse", re.compile(r"(?:job-)?boards\.greenhouse\.io/(?!embed\b)([\w-]+)", re.I)),
    ("lever", re.compile(r"(?:jobs|api)\.lever\.co/(?:v0/postings/)?([\w.-]+)", re.I)),
    ("ashby", re.compile(r"(?:jobs\.ashbyhq\.com|api\.ashbyhq\.com/posting-api/job-board)/([\w.%-]+)", re.I)),
)
TAG = re.compile(r"<[^>]+>")
REMOTE = re.compile(r"\bremote\b|\banywhere\b|\bwork from home\b|\bdistributed\b", re.I)
NOT_REMOTE = re.compile(r"\bhybrid\b|\bon-?site\b|\bnot remote\b|\bno remote\b", re.I)


class SourceError(Exception):
    """The link or board cannot be read, in words for the user."""


class BoardGone(SourceError):
    """The company no longer has this board."""


@dataclass(frozen=True)
class Board:
    ats: str
    token: str


@dataclass(frozen=True)
class Posting:
    # The site's own id for it, part of every link to it.
    id: str
    url: str
    apply_url: str
    title: str
    company: str
    location: str
    description: str
    published_at: datetime
    remote: bool


def boards_in(text: str) -> list[Board]:
    """The boards a text names, most named first. A page can link to others'; its own leads."""
    named = Counter(_board(ats, token) for ats, pattern in BOARDS for token in pattern.findall(text))
    return [board for board, _ in named.most_common()]


def _board(ats: str, token: str) -> Board:
    token = unquote(token).strip(".")
    # Lever alone tells upper case from lower.
    return Board(ats, token if ats == "lever" else token.lower())


async def resolve(link: str) -> Board:
    """The job board behind a company link: named in the link, or in its page."""
    link = link.strip()
    if "://" not in link:
        link = f"https://{link}"
    if found := boards_in(link) or boards_in(await _page(link)):
        return found[0]
    raise SourceError("No Greenhouse, Lever or Ashby job board found on this page")


async def _page(url: str) -> str:
    async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False) as client:
        for _ in range(5):
            if problem := await refused(url):
                raise SourceError(f"This link cannot be opened: {problem}")
            try:
                async with client.stream("GET", url) as response:
                    if response.is_redirect and response.headers.get("location"):
                        url = urljoin(url, response.headers["location"])
                        # A careers page is often only a redirect to the board.
                        if boards_in(url):
                            return url
                        continue
                    if response.status_code >= 400:
                        raise SourceError(f"The site answered {response.status_code}")
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > MAX_PAGE_BYTES:
                            break
                    return html.unescape(body.decode(response.encoding or "utf-8", errors="replace"))
            except httpx.HTTPError as exc:
                raise SourceError("The site could not be reached") from exc
    raise SourceError("Too many redirects")


async def postings(board: Board) -> list[Posting]:
    """Everything the board lists. Greenhouse's come without descriptions; see ``detailed``."""
    url, read = {
        "greenhouse": (f"https://boards-api.greenhouse.io/v1/boards/{quote(board.token)}/jobs", _greenhouse),
        "lever": (f"https://api.lever.co/v0/postings/{quote(board.token)}?mode=json", _lever),
        "ashby": (f"https://api.ashbyhq.com/posting-api/job-board/{quote(board.token)}", _ashby),
    }[board.ats]
    response = await _get(url)
    # Some boards run to megabytes, which would hold up everyone else's requests.
    return await asyncio.to_thread(lambda: read(board, response.json()))


async def detailed(board: Board, posting: Posting) -> Posting:
    if posting.description or board.ats != "greenhouse":
        return posting
    url = f"https://boards-api.greenhouse.io/v1/boards/{quote(board.token)}/jobs/{posting.id}"
    content = (await _get(url)).json().get("content") or ""
    return replace(posting, description=_text(html.unescape(content)))


def recent_remote(found: Iterable[Posting]) -> list[Posting]:
    since = datetime.now(UTC) - MAX_AGE
    return [p for p in found if p.remote and p.published_at >= since]


async def posting_at(url: str, links: list[str]) -> tuple[Board, Posting]:
    """The one posting a page is about, from its address and the board links on it.

    The page itself is not fetched: the user has it open, often signed in, and
    the extension hands over what it links to.
    """
    for board in boards_in(" ".join([url, *links]))[:3]:
        try:
            listed = await postings(board)
        except BoardGone:
            continue
        here = [p for p in listed if p.id in url] or [p for p in listed if any(p.id in x for x in links)]
        if len(here) == 1:
            return board, await detailed(board, here[0])
        if here:
            raise SourceError("This page lists several jobs. Open one of them and send that")
    raise SourceError("No Greenhouse, Lever or Ashby job found here. Open the employer's own application page")


async def _get(url: str) -> httpx.Response:
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            response = await client.get(url)
    except httpx.HTTPError as exc:
        raise SourceError("The job board could not be reached") from exc
    if response.status_code == 404:
        raise BoardGone("This job board no longer exists")
    if response.status_code >= 400:
        raise SourceError(f"The job board answered {response.status_code}")
    return response


def _where(*parts: str | None) -> str:
    return "; ".join(dict.fromkeys(p.strip() for p in parts if p and p.strip()))


def _is_remote(*where: str) -> bool:
    text = " ".join(where)
    return bool(REMOTE.search(text)) and not NOT_REMOTE.search(text)


def _greenhouse(board: Board, data: dict) -> list[Posting]:
    found = []
    for job in data.get("jobs", []):
        location = (job.get("location") or {}).get("name") or ""
        published = job.get("first_published") or job.get("updated_at")
        if not published:
            continue
        found.append(
            Posting(
                id=str(job["id"]),
                url=job["absolute_url"],
                # The form itself, wherever the company hosts the posting.
                apply_url=f"https://boards.greenhouse.io/embed/job_app?for={board.token}&token={job['id']}",
                title=job["title"].strip(),
                company=job.get("company_name") or board.token,
                location=location,
                description="",
                published_at=datetime.fromisoformat(published),
                remote=_is_remote(location, job["title"]),
            )
        )
    return found


def _lever(board: Board, data: list) -> list[Posting]:
    found = []
    for job in data:
        categories = job.get("categories") or {}
        location = categories.get("location") or ""
        kind = (job.get("workplaceType") or "unspecified").lower()
        sections = [job.get("descriptionPlain") or ""]
        sections += [f"{s.get('text', '')}\n{_text(s.get('content', ''))}" for s in job.get("lists") or []]
        sections.append(job.get("additionalPlain") or "")
        found.append(
            Posting(
                id=job["id"],
                url=job["hostedUrl"],
                apply_url=job.get("applyUrl") or f"{job['hostedUrl']}/apply",
                title=job["text"].strip(),
                company=board.token.replace("-", " ").title(),
                location=_where(location, *(categories.get("allLocations") or []), job.get("country")),
                description="\n\n".join(s.strip() for s in sections if s.strip()),
                published_at=datetime.fromtimestamp(job["createdAt"] / 1000, UTC),
                remote=kind == "remote" or (kind == "unspecified" and _is_remote(location, job["text"])),
            )
        )
    return found


def _ashby(board: Board, data: dict) -> list[Posting]:
    found = []
    for job in data.get("jobs", []):
        kind = (job.get("workplaceType") or "").lower()
        if not job.get("isListed", True) or not job.get("publishedAt"):
            continue
        others = [x.get("location") for x in job.get("secondaryLocations") or []]
        country = ((job.get("address") or {}).get("postalAddress") or {}).get("addressCountry")
        found.append(
            Posting(
                id=job["id"],
                url=job["jobUrl"],
                apply_url=job.get("applyUrl") or f"{job['jobUrl']}/application",
                title=job["title"].strip(),
                company=board.token.replace("-", " ").title(),
                location=_where(job.get("location"), *others, country),
                description=job.get("descriptionPlain") or _text(job.get("descriptionHtml") or ""),
                published_at=datetime.fromisoformat(job["publishedAt"]),
                remote=kind == "remote" if kind else bool(job.get("isRemote")),
            )
        )
    return found


def _text(markup: str) -> str:
    lines = (" ".join(x.split()) for x in html.unescape(TAG.sub("\n", markup)).splitlines())
    return "\n".join(x for x in lines if x)
