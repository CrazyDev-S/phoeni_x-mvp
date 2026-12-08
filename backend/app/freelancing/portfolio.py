"""Related portfolio: live products that fit a posting, found on the web.

The method is the user's prompt, kept verbatim in ``prompts/portfolio_finder_v1.md``,
with the posting where it says ``[Job Posting description]``. ``CONTRACT`` only
says how the answer comes back here. A model cannot promise "real and
accessible" on its own, least of all for small sites, so it names spares past
the prompt's fifteen and the server opens every link, keeping the first fifteen
that load.

The search takes a minute or two, so it runs on the worker as a ``Generation``
(``start``), never inside a request: the extension's card on Upwork reaches the
API through a service worker that cannot hold a request that long. The answer
is kept on the posting, which is shared: one teammate's search shows for
everyone while it runs and once it lands, a second click joins the one running,
and finding again replaces the list.
"""

from __future__ import annotations

import asyncio
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.freelancing.profile_import import _json_object as json_object
from app.freelancing.proposals.research import _refused as refused
from app.llm.factory import get_provider
from app.llm.provider import LLMError, LLMProviderPort, LLMRequest, LLMResponse, SystemBlock
from app.llm.schemas import array, obj, one_of, shape, text
from app.models.enums import GenerationKind, GenerationStatus, LLMProvider
from app.models.freelancing import FreelanceJob
from app.models.generation import Generation
from app.models.user import UserSettings
from app.services.generation import emit, emit_now, enqueue, record_calls

PROMPT = Path(__file__).resolve().parents[2] / "prompts" / "portfolio_finder_v1.md"
SLOT = "[Job Posting description]"
# v2: the contract says what a match is - the work, not the client's business.
VERSION = "portfolio-v2"

WANTED = 15
# Named past the fifteen, to stand in for links that turn out to be down.
SPARES = 7
SEARCHES = 10

CONTRACT = f"""\
HOW THIS RUNS HERE

The message is the freelancer's own request: follow it as written. Only the
delivery differs, and what "match" means is spelled out below.

WHAT MATCHES

"The type of development job" is what the freelancer will build or make, not
the client's business. The posting mostly describes the client; look past
that to the work. A product matches when someone opening its link sees the
same kind of thing this job delivers: a site with an animated 3D mascot for a
3D mascot job, a booking flow for a booking job, a store for a store build.

- The client's industry only ranks products that already match. A business
  like the client's without the thing this job builds is no example of it:
  a competitor's ordinary site shows nothing of a 3D character, an animation,
  a speed or design overhaul, or a feature.
- When the job is the whole product (a site or app built or rebuilt), a
  product like the client's, done well, is the match.
- Search for the work itself (the feature, style or technology together with
  the kind of product), never only for businesses like the client's.
  Showcases, galleries and case studies are good places to find it; link the
  product, never the gallery, the agency or the case study.

THE REPLY

- Reply with the JSON object the schema describes. "match" comes first: what
  a matching product visibly has, in a few words a visitor would use
  ("websites with an animated 3D mascot"). Every link must show it.
- "kind" is "mobile" or "web", decided by rule 1.
- "links" holds {WANTED + SPARES} products, best match first. The app opens every
  link and shows the first {WANTED} that load; the {SPARES} after them stand in for
  any that are down. Never two links to the same product.
- "url" is the full https address of the product itself, or its App Store or
  Google Play listing for a mobile app. "name" is the product's name as the
  product shows it. Nothing else.
- When the web_search tool is available, find the products with it and take
  every URL from a result you saw. Never build a URL from a name or guess a
  store id: a link that does not load is dropped.
"""

ANSWER = obj(
    {
        "match": text("What a matching product visibly has: the work this job delivers, in a few words."),
        "kind": one_of(["mobile", "web"], "Mobile app or website, by rule 1."),
        "links": array(
            obj(
                {
                    "url": text("The full https address."),
                    "name": text("The product's name."),
                }
            ),
            f"{WANTED + SPARES} products, best match first.",
        ),
    }
)

CHECK_TIMEOUT = httpx.Timeout(8.0, connect=5.0)
CHECK_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; PhoeniX link check)",
    "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
}
# A bot wall or a rate limit still means the site is there.
STANDING = {401, 403, 429, 503}
MAX_REDIRECTS = 5

LIVE = (GenerationStatus.QUEUED, GenerationStatus.RUNNING)
# What a failed search tells whoever ran it, where the provider's words would not help.
PROBLEMS = {
    "NO_PROVIDER_KEY": "Add an AI provider key in Settings to find a related portfolio.",
    "BAD_CREDENTIAL": "Your AI provider refused the key in Settings. Check it there, then try again.",
    "RATE_LIMITED": "Your AI provider is rate limiting. Try again in a minute.",
}


def posting(job: FreelanceJob) -> str:
    """The posting as the client wrote it: title, description, skills."""
    parts = [job.title, job.description or ""]
    if job.skills:
        parts.append("Skills: " + ", ".join(job.skills))
    return "\n\n".join(p.strip() for p in parts if p and p.strip())


# --- the search, queued and run ----------------------------------------------------


async def newest(session: AsyncSession, job_id: uuid.UUID) -> Generation | None:
    """The posting's latest search, whoever started it."""
    return await session.scalar(
        select(Generation)
        .where(Generation.input["job_id"].astext == str(job_id), Generation.kind == GenerationKind.PORTFOLIO)
        .order_by(Generation.created_at.desc())
        .limit(1)
    )


async def start(session: AsyncSession, user_id: uuid.UUID, job: FreelanceJob) -> Generation:
    """Queue a search for the posting. The caller holds its row lock and found none running."""
    return await enqueue(session, user_id=user_id, kind=GenerationKind.PORTFOLIO, payload={"job_id": str(job.id)})


def problem(search: Generation) -> str:
    return PROBLEMS.get(search.error_code or "") or search.error_detail or "The search failed. Try again."


async def run_portfolio_generation(session: AsyncSession, generation: Generation) -> None:
    """The worker step: ask the model, open every link, keep the list on the posting."""
    job = await session.get(FreelanceJob, uuid.UUID(generation.input["job_id"]))
    if job is None:
        raise LLMError("JOB_NOT_FOUND", "This posting is no longer in the shared list.")
    provider = await get_provider(session, generation.user_id, "heavy")
    settings = await session.get(UserSettings, generation.user_id)
    generation.provider = settings.default_provider if settings else LLMProvider.ANTHROPIC
    generation.model = getattr(provider, "model", None)
    generation.prompt_version = VERSION
    await emit_now(generation.id, "phase", {"phase": "searching", "label": "Searching the web", "percent": 10})

    response = await provider.complete(_request(provider, job))
    await record_calls(
        session,
        generation,
        [
            {
                "purpose": "portfolio_find",
                "model": response.model,
                "latency_ms": response.latency_ms,
                "stop_reason": response.stop_reason,
                "cost_usd_micros": response.cost_usd_micros,
                **response.usage.as_dict(),
            }
        ],
    )
    await emit_now(generation.id, "phase", {"phase": "checking", "label": "Opening each link", "percent": 80})
    job.portfolio = {**await live(response), "found_by_id": str(generation.user_id)}

    generation.result_kind = "job_portfolio"
    generation.result_id = job.id
    generation.status = GenerationStatus.SUCCEEDED
    generation.progress_percent = 100
    generation.finished_at = utc_now()
    await session.flush()
    await emit(session, generation.id, "complete", {"result_kind": "job_portfolio", "result_id": str(job.id)})


def _request(provider: LLMProviderPort, job: FreelanceJob) -> LLMRequest:
    return LLMRequest(
        purpose="portfolio_find",
        system=[SystemBlock(CONTRACT)],
        messages=[{"role": "user", "content": PROMPT.read_text(encoding="utf-8").replace(SLOT, posting(job))}],
        output_schema=ANSWER,
        tools=_search(provider),
        max_output_tokens=16_000,
        effort="medium",
        timeout_s=300.0,
    )


async def live(response: LLMResponse) -> dict[str, Any]:
    """Up to fifteen products from the answer that load, best first."""
    if response.stop_reason == "max_tokens":
        raise LLMError("OUTPUT_TOO_LONG", "The list ran past the length limit. Try again.")
    raw = _answer(response)
    if raw is None:
        raise LLMError("UNREADABLE_REPLY", "The list came back unreadable. Try again.")
    answer = shape(ANSWER, raw)
    candidates = _distinct(answer["links"])

    async with httpx.AsyncClient(
        timeout=CHECK_TIMEOUT, headers=CHECK_HEADERS, follow_redirects=False
    ) as client:
        links = await _live_links(client, candidates)
    if not links:
        raise LLMError("NO_LIVE_LINKS", "None of the links found would load. Try again.")
    return {
        "match": answer["match"].strip(),
        "kind": answer["kind"] or "web",
        "links": links,
        "found_at": utc_now().isoformat(),
        "version": VERSION,
    }


async def _live_links(client: httpx.AsyncClient, candidates: list[dict]) -> list[dict]:
    """Keep the first fifteen live links without waiting on checks past that point."""
    checks = [
        asyncio.create_task(_indexed_load(index, client, candidate["url"]))
        for index, candidate in enumerate(candidates)
    ]
    results: list[bool | None] = [None] * len(candidates)
    links: list[dict] = []
    prefix = 0
    try:
        for check in asyncio.as_completed(checks):
            index, loaded = await check
            results[index] = loaded
            while prefix < len(results) and results[prefix] is not None and len(links) < WANTED:
                if results[prefix]:
                    links.append(candidates[prefix])
                prefix += 1
            if len(links) == WANTED:
                break
    finally:
        for check in checks:
            if not check.done():
                check.cancel()
        await asyncio.gather(*checks, return_exceptions=True)
    return links


async def _indexed_load(index: int, client: httpx.AsyncClient, url: str) -> tuple[int, bool]:
    return index, await _loads(client, url)


def _search(provider: LLMProviderPort) -> list[dict]:
    """The web search tool, where the model has it; called directly, so each URL lands in the turn."""
    caps = getattr(provider, "caps", {})
    if not caps.get("server_web_search"):
        return []
    return [
        {
            "type": caps.get("web_search_tool_type", "web_search_20260209"),
            "name": "web_search",
            "max_uses": SEARCHES,
            "allowed_callers": ["direct"],
        }
    ]


def _answer(response: LLMResponse) -> dict | None:
    if isinstance(response.parsed, dict):
        return response.parsed
    # Searching leaves text between the tool calls; the answer is what follows the last one.
    tail: list[str] = []
    for block in response.raw_content:
        if getattr(block, "type", "") == "text":
            tail.append(block.text)
        else:
            tail = []
    return json_object("".join(tail)) or json_object(response.text)


def _distinct(links: list[dict]) -> list[dict]:
    seen: set[str] = set()
    out: list[dict] = []
    for link in links:
        url = link["url"].strip()
        if url and "://" not in url:
            url = f"https://{url}"
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            continue
        key = parts.hostname.lower().removeprefix("www.") + parts.path.rstrip("/") + parts.query
        if key in seen:
            continue
        seen.add(key)
        out.append({"url": url, "name": link["name"].strip() or parts.hostname.removeprefix("www.")})
    return out


async def _loads(client: httpx.AsyncClient, url: str) -> bool:
    """Whether the link answers with a page (or a bot wall), following its redirects."""
    target = url
    try:
        for _ in range(MAX_REDIRECTS + 1):
            if await refused(target):
                return False
            async with client.stream("GET", target) as response:
                if response.is_redirect and response.headers.get("location"):
                    target = urljoin(target, response.headers["location"])
                    continue
                return response.status_code < 400 or response.status_code in STANDING
    except httpx.HTTPError:
        return False
    return False
