"""Who a posting's client is, and their LinkedIn.

Upwork hides its clients. When the freelancer asks, the extension reads all
the posting's page holds - its text with the hidden parts, every link, and
Upwork's own store for the posting, which carries what the page never shows -
and ``evidence`` turns that into one document. The worker then opens the links
that lead off Upwork (a client's own site usually links its LinkedIn) and asks
the search model to name the client and find them on LinkedIn. When only the
company can be named, it finds the company's top people instead: its CTO, CFO,
CEO or founder, whoever runs it.

A model can write a LinkedIn address it never saw. Every one is checked
against what the search results, the page and its linked pages showed; one
none of them showed is kept as ``seen: false``, a lead to check, never a find.

Like the related portfolio it runs on the worker (the extension reaches the
API through a service worker that cannot hold a minute-long request), and the
answer is kept on the shared posting for everyone.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from typing import Any
from urllib.parse import quote, unquote, urlsplit

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.freelancing.portfolio import _answer as searched_answer
from app.llm.factory import get_provider
from app.llm.provider import LLMError, LLMProviderPort, LLMRequest, LLMResponse, SystemBlock
from app.llm.schemas import array, obj, one_of, shape, strings, text
from app.llm.search import web_search_tools
from app.models.enums import GenerationKind, GenerationStatus, LLMProvider
from app.models.freelancing import FreelanceJob
from app.models.generation import Generation
from app.models.user import UserSettings
from app.remote.outreach import site
from app.services.generation import emit, emit_now, enqueue, record_calls

VERSION = "client-v1"
SEARCHES = 12

# The evidence, by section, in characters.
TEXT_KEPT = 50_000
STORE_KEPT = 30_000
LINKS_KEPT = 150
VALUE_KEPT = 1_500
LIST_KEPT = 40
# Links off Upwork opened before the search, and how long they get together.
FOLLOWED = 8
FOLLOW_TIMEOUT_S = 25.0
LINKED_TEXT_KEPT = 800

PROBLEMS = {
    "NO_PROVIDER_KEY": "Add an AI provider key in Settings to find the client.",
    "BAD_CREDENTIAL": "Your AI provider refused the key in Settings. Check it there, then try again.",
    "RATE_LIMITED": "Your AI provider is rate limiting. Try again in a minute.",
}

LINKEDIN = re.compile(r"(?:https?://)?(?:[\w-]+\.)?linkedin\.com/(in|company)/([^/?#\s\"'<>()\[\]]+)", re.I)
# A web address written into the text, linked or not. Only common endings, so "Node.js" is no site.
ADDRESS = re.compile(
    r"\b(?:https?://)?(?:www\.)?(?:[a-z0-9-]+\.)+(?:com|io|co|ai|app|dev|net|org|us|uk|ca|au|de|fr|nl|in|me|xyz|tech)"
    r"(?:/[^\s\"'<>()\[\]]*)?",
    re.I,
)
# Store values that only identify records: ids, ciphertexts, uuids.
RECORD_ID = re.compile(r"^~?[0-9a-f]{16,}$|^\d{9,}$|^[0-9a-f-]{36}$", re.I)
ID_KEY = re.compile(r"^(?:id|uid|rid|cipher|ciphertext|cipherText)$|[a-z](?:Id|Uid|ID)$")
CONFIDENCE = ("high", "medium", "low", "none")

CONTRACT = """\
You find out who posted an Upwork job, and their LinkedIn, for the freelancer
who wants to reach them. Upwork hides its clients' names. The message holds
everything the freelancer's browser could read on the posting's page: its
text (hidden parts included), its links, Upwork's own data for the posting,
and the pages those links lead to.

HOW TO WORK

1. Read the evidence for anything that names or narrows down the client: a
   person's or company's name, a website, product, app or brand, an email
   domain, a signature, a distinctive phrase, the city, country and timezone,
   industry and company size, the member-since date, spend and hires, the
   client's other open jobs, and what freelancers wrote in the client's past
   reviews (they often thank the client by first name, or name the company or
   product). Upwork's data can hold a company name the page never shows.
2. Search the web with those clues. Combine them: a product name with the
   city, a distinctive phrase from the description in quotes, the company name
   with "LinkedIn", a first name with the company. Check every candidate
   against the evidence (location, industry, size, timing) before you trust it.
3. Find the LinkedIn profile of the person who posted the job.
4. When you can name the company but not the person who posted, find the
   company's top people instead: its CTO, CFO, CEO or founder, or whoever
   runs it. Give each one's LinkedIn profile and title, the most senior or
   most technical decision maker first, then the company's LinkedIn page.

RULES

- Postings under "Similar jobs", "Jobs you might like", "Explore similar jobs"
  and the like belong to other clients: ignore them. "Other open jobs by this
  client" are this client's.
- Every LinkedIn address must be one you saw in a search result or in the
  evidence. Never build one from a name: an address no result showed is
  marked unconfirmed for the freelancer.
- "role" is "Posted this job" for the person who posted it, otherwise their
  title at the company ("CTO", "Founder & CEO", "Head of Operations"), or
  "Company page".
- Confidence: "high" when several independent clues agree, "medium" when the
  company is sure but the person is not, "low" for a lead worth checking,
  "none" when nothing identifies the client. Never name a stranger to fill the
  answer: an empty list with an honest summary is a good answer.
- Reply with the JSON object the schema describes.
"""

ANSWER = obj(
    {
        "clues": strings("The facts from the evidence that point at the client, a few words each."),
        "person": text("The full name of the person who posted the job, or empty."),
        "company": text("The client's company, brand or product, or empty."),
        "confidence": one_of(list(CONFIDENCE), "How sure the identification is, by the rules."),
        "summary": text("Who the client is and how the clues led there, or why they could not be found. Two sentences."),
        "linkedin": array(
            obj(
                {
                    "url": text("The LinkedIn address exactly as a search result or the evidence showed it."),
                    "name": text("The person's or company's name as LinkedIn shows it."),
                    "role": text('"Posted this job", their title at the company, or "Company page".'),
                    "why": text("How this profile is tied to the client, in one sentence."),
                }
            ),
            "Who posted first, or the company's top people; the company page last. Empty when none was found.",
        ),
    }
)


# --- the evidence, from the page -------------------------------------------------------


def evidence(job: FreelanceJob, page: dict, state: dict | None) -> tuple[str, list[str]]:
    """The page as the search model reads it, and the links off Upwork worth opening first."""
    outside = [(link["url"], link.get("text") or "") for link in page.get("links") or [] if _outside(link["url"])]
    written = [m.group(0) for m in ADDRESS.finditer(page.get("text") or "") if _outside(m.group(0))]
    mailto = " ".join(u for u, _ in outside if u.startswith("mailto:"))
    emails = [e for e in site.emails_in((page.get("text") or "") + " " + mailto) if "upwork" not in e]

    facts = [f"{key}: {value}" for key, value in (job.client or {}).items()]
    sections = [
        "THE POSTING\n" + "\n".join([f"Title: {job.title}", f"Address: {page.get('url') or job.url}", *facts]),
        "THE PAGE'S TEXT, HIDDEN PARTS INCLUDED\n" + (page.get("text") or "")[:TEXT_KEPT],
    ]
    listed = list(dict.fromkeys(f"- {label.strip()} -> {url}" if label.strip() else f"- {url}" for url, label in outside))
    if listed:
        sections.append("LINKS ON THE PAGE THAT LEAVE UPWORK\n" + "\n".join(listed[:LINKS_KEPT]))
    if emails:
        sections.append("EMAIL ADDRESSES ON THE PAGE\n" + "\n".join(f"- {e}" for e in emails))
    if state:
        sections.append("UPWORK'S OWN DATA FOR THE POSTING (what its app holds, shown or not)\n" + _facts(state))

    # One visit per page: "www." or not is the same site.
    follow: dict[str, str] = {}
    linked = [u for u, _ in outside if u.lower().startswith(("http://", "https://"))]
    for address in linked + [w if "://" in w else f"https://{w}" for w in written]:
        parts = urlsplit(address)
        if parts.hostname and not LINKEDIN.search(address):
            follow.setdefault(parts.hostname.lower().removeprefix("www.") + parts.path.rstrip("/"), address)
    return "\n\n".join(sections), list(follow.values())[:FOLLOWED]


def _outside(url: str) -> bool:
    lowered = url.lower()
    return "upwork" not in lowered and not lowered.startswith(("javascript:", "#", "about:", "data:", "blob:"))


def _facts(state: dict) -> str:
    """Upwork's store as "path: value" lines: every word it holds, none of its record ids.

    The client first: the posting's own text is already on the page.
    """
    lines: list[str] = []
    seen: set[str] = set()

    def walk(node: Any, path: str) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                if not ID_KEY.search(str(key)):
                    walk(value, f"{path}.{key}" if path else str(key))
        elif isinstance(node, list):
            for item in node[:LIST_KEPT]:
                walk(item, f"{path}[]")
        elif isinstance(node, str):
            value = " ".join(node.split())
            if value and value not in seen and not RECORD_ID.match(value):
                seen.add(value)
                lines.append(f"{path}: {value[:VALUE_KEPT]}")
        elif isinstance(node, (int, float)) and not isinstance(node, bool) and node:
            lines.append(f"{path}: {node}")

    for key in sorted(state, key=lambda k: (k != "buyer", k in ("job", "sands"))):
        walk(state[key], key)
    out = "\n".join(lines)
    return out[:STORE_KEPT]


# --- the lookup, queued and run --------------------------------------------------------


async def start(
    session: AsyncSession, user_id: uuid.UUID, job: FreelanceJob, page: dict, state: dict | None
) -> Generation:
    """Queue a lookup from this page. The caller holds the posting's row lock and found none running."""
    document, follow = evidence(job, page, state)
    return await enqueue(
        session,
        user_id=user_id,
        kind=GenerationKind.CLIENT_IDENTITY,
        payload={"job_id": str(job.id), "evidence": document, "follow": follow},
    )


def problem(lookup: Generation) -> str:
    return PROBLEMS.get(lookup.error_code or "") or lookup.error_detail or "The lookup failed. Try again."


async def run_client_generation(session: AsyncSession, generation: Generation) -> None:
    """The worker step: open the page's links, search, check every LinkedIn address, keep the answer."""
    job = await session.get(FreelanceJob, uuid.UUID(generation.input["job_id"]))
    if job is None:
        raise LLMError("JOB_NOT_FOUND", "This posting is no longer in the shared list.")
    # A web search job: the provider's low-cost search model.
    provider = await get_provider(session, generation.user_id, "search")
    settings = await session.get(UserSettings, generation.user_id)
    generation.provider = settings.default_provider if settings else LLMProvider.ANTHROPIC
    generation.model = getattr(provider, "model", None)
    generation.prompt_version = VERSION

    await emit_now(generation.id, "phase", {"phase": "reading", "label": "Opening the page's links", "percent": 10})
    linked = await _linked(generation.input.get("follow") or [])
    document = generation.input["evidence"] + _linked_section(linked)

    await emit_now(generation.id, "phase", {"phase": "searching", "label": "Searching the web", "percent": 30})
    response = await provider.complete(_request(provider, document))
    await record_calls(
        session,
        generation,
        [
            {
                "purpose": "client_find",
                "model": response.model,
                "latency_ms": response.latency_ms,
                "stop_reason": response.stop_reason,
                "cost_usd_micros": response.cost_usd_micros,
                **response.usage.as_dict(),
            }
        ],
    )
    shown = document + "\n" + "\n".join(link for _, page in linked for link in page.links)
    job.client_identity = {**identity(response, shown), "found_by_id": str(generation.user_id)}

    generation.result_kind = "job_client"
    generation.result_id = job.id
    generation.status = GenerationStatus.SUCCEEDED
    generation.progress_percent = 100
    generation.finished_at = utc_now()
    await session.flush()
    await emit(session, generation.id, "complete", {"result_kind": "job_client", "result_id": str(job.id)})


async def _linked(urls: list[str]) -> list[tuple[str, site.Page]]:
    """The pages the links lead to that load in time, in the page's order."""
    if not urls:
        return []
    tasks = [asyncio.create_task(site.read_page(url)) for url in urls]
    done, pending = await asyncio.wait(tasks, timeout=FOLLOW_TIMEOUT_S)
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    return [
        (url, task.result())
        for url, task in zip(urls, tasks, strict=True)
        if task in done and task.exception() is None and task.result() is not None
    ]


def _linked_section(linked: list[tuple[str, site.Page]]) -> str:
    if not linked:
        return ""
    blocks = []
    for url, page in linked:
        lines = [f"- {url}"]
        if page.title:
            lines.append(f"  title: {page.title}")
        if page.description:
            lines.append(f"  description: {page.description}")
        if profiles := sorted(_linkedin_in(" ".join(page.links))):
            lines.append("  LinkedIn links on it: " + ", ".join(profiles))
        if page.emails:
            lines.append("  emails on it: " + ", ".join(page.emails[:10]))
        if page.text:
            lines.append(f"  text: {page.text[:LINKED_TEXT_KEPT]}")
        blocks.append("\n".join(lines))
    return "\n\nPAGES THE LINKS LEAD TO\n" + "\n".join(blocks)


def _request(provider: LLMProviderPort, document: str) -> LLMRequest:
    return LLMRequest(
        purpose="client_find",
        system=[SystemBlock(CONTRACT)],
        messages=[{"role": "user", "content": "Find who posted this Upwork job and their LinkedIn.\n\n" + document}],
        output_schema=ANSWER,
        tools=web_search_tools(provider, max_uses=SEARCHES),
        max_output_tokens=16_000,
        effort="medium",
        timeout_s=300.0,
    )


# --- the answer, checked ---------------------------------------------------------------


def identity(response: LLMResponse, shown: str) -> dict[str, Any]:
    """The answer, with every LinkedIn address normalized and checked against what was shown."""
    if response.stop_reason == "max_tokens":
        raise LLMError("OUTPUT_TOO_LONG", "The answer ran past the length limit. Try again.")
    raw = searched_answer(response)
    if raw is None:
        raise LLMError("UNREADABLE_REPLY", "The answer came back unreadable. Try again.")
    answer = shape(ANSWER, raw)
    seen = _linkedin_in(shown + "\n" + _search_results(response))

    profiles: dict[str, dict] = {}
    for item in answer["linkedin"]:
        found = _profile(item["url"])
        if found is None or found[1] in profiles:
            continue
        kind, url = found
        profiles[url] = {
            "url": url,
            "kind": kind,
            "name": item["name"].strip(),
            "role": item["role"].strip() or ("Company page" if kind == "company" else ""),
            "why": item["why"].strip(),
            "seen": url in seen,
        }
    return {
        "person": answer["person"].strip(),
        "company": answer["company"].strip(),
        "summary": answer["summary"].strip(),
        "confidence": answer["confidence"] if answer["confidence"] in CONFIDENCE else "none",
        "clues": [c.strip() for c in answer["clues"] if c.strip()][:12],
        "linkedin": list(profiles.values()),
        "found_at": utc_now().isoformat(),
        "version": VERSION,
    }


def _profile(value: str) -> tuple[str, str] | None:
    """("person" | "company", the canonical address) for a LinkedIn profile or company page."""
    match = LINKEDIN.search(value or "")
    if match is None:
        return None
    section, slug = match.group(1).lower(), unquote(match.group(2)).strip().lower()
    if not slug or slug == "upwork":
        return None
    return ("person" if section == "in" else "company"), f"https://www.linkedin.com/{section}/{quote(slug, safe='-_.~')}"


def _linkedin_in(text: str) -> set[str]:
    return {found[1] for match in LINKEDIN.finditer(text) if (found := _profile(match.group(0)))}


def _search_results(response: LLMResponse) -> str:
    """Every address and cited passage the search returned, as one text to look addresses up in."""
    out: list[str] = []
    for block in response.raw_content:
        # A failed search's content is an error object, not a list of results.
        results = getattr(block, "content", None)
        for result in results if isinstance(results, list) else []:
            if url := _field(result, "url"):
                out.append(url)
        for citation in getattr(block, "citations", None) or []:
            out.extend(v for v in (_field(citation, "url"), _field(citation, "cited_text")) if v)
    return "\n".join(out)


def _field(item: Any, name: str) -> str:
    value = item.get(name) if isinstance(item, dict) else getattr(item, name, None)
    return value if isinstance(value, str) else ""
