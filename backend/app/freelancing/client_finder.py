"""Who a posting's client is, and every way to reach them.

Upwork hides its clients. When the freelancer asks, the extension reads all
the posting's page holds - its text with the hidden parts, every link, and
Upwork's own store for the posting, which carries what the page never shows -
and ``evidence`` turns that into one document. The worker then opens the links
that lead off Upwork and asks the search model to name the client and collect
every way to reach them: LinkedIn, email, WhatsApp, phone, Telegram, Discord,
a booking link, their socials and site. When it names the company but no
person, a second, focused search finds who runs it - its founder, CEO, CTO,
president, chairman or owner - and every way to reach them: the first search
has a dozen jobs, and that one is too important to leave to its last searches.

The search model reads results, never whole pages, and a site lists its
WhatsApp, phone and socials in its footer and contact page. So each website
the answer gives (and a search result showed) is read here, and the ways to
reach its owner are taken from its links, as they are, no model in between.

A model can write a link, handle or number it never saw. Every channel is
checked against what the search results, the page and the pages read showed;
one none of them showed is kept as ``seen: false``, a lead to check, never a
find (``shared.channels``).

Like the related portfolio it runs on the worker (the extension reaches the
API through a service worker that cannot hold a minute-long request), and the
answer is kept on the shared posting for everyone.
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlsplit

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
from app.shared.channels import TYPES, Channel, Shown, harvest, host, phones_in, reported
from app.shared.email_finder import own
from app.shared.email_finder.base import PERSONAL_DOMAINS
from app.shared.linkedin import LINKEDIN

log = logging.getLogger(__name__)

VERSION = "client-v3"
SEARCHES = 16
# The focused search for who runs a company the answer names without a person.
LEADER_SEARCHES = 8
LEADERS_KEPT = 3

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
# The answer's websites read for ways to reach their owners: how many, the pages
# each gets besides the one opened first, and how long they get together.
SITES = 3
SITE_PAGES = 2
SITE_TIMEOUT_S = 25.0
# A site's pages that list ways to reach it.
CONTACT_PAGE = re.compile(r"/(?:contact|about|team|connect|reach|support|impressum|kontakt)", re.I)
# Unconfirmed channels' sources opened to look the channel up, and how long they get together.
SOURCES = 10
SOURCE_TIMEOUT_S = 15.0
# They answer a bot with a login wall, so nothing can be looked up on them.
WALLED = ("linkedin.com", "x.com", "twitter.com", "instagram.com", "facebook.com", "tiktok.com")
# The same kind of channel on one contact, at most: a footer can link a theme's own accounts.
PER_TYPE = 3

PROBLEMS = {
    "NO_PROVIDER_KEY": "Add an AI provider key in Settings to find the client.",
    "BAD_CREDENTIAL": "Your AI provider refused the key in Settings. Check it there, then try again.",
    "RATE_LIMITED": "Your AI provider is rate limiting. Try again in a minute.",
}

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
You find out who posted an Upwork job, and every way to reach them, for the
freelancer who wants to contact them. Upwork hides its clients' names. The
message holds everything the freelancer's browser could read on the posting's
page: its text (hidden parts included), its links, Upwork's own data for the
posting, and the pages those links lead to.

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
3. Find the person who posted the job.
4. When you can name the company but not the person who posted, find the
   company's top people instead: its founder, CEO, CTO, president, chairman,
   managing director or owner, the most senior decision maker first. Do it
   even when the company itself is only a lead: the confidence says how sure
   the company is, and the people who run it are its own, never strangers.
5. For each of them, and for the company itself, collect every way to reach
   them that the evidence or your searches show: LinkedIn, email, WhatsApp,
   phone, Telegram, Discord, a booking link (Calendly, Cal.com), X,
   Instagram, Facebook, GitHub, YouTube, TikTok, Skype, and their own
   website. Spend a few searches on it: the person's name with the company
   and "X", "GitHub" or "Telegram"; the company with "contact" or
   "WhatsApp". The pages the links lead to list the ways to reach them each
   one shows. Give every website you find: each is read for the WhatsApp,
   phone and socials its footer and contact page list.
6. Note any email address at the company's own domain you see with its
   owner's name, whoever they are (a team page, a press release, a GitHub
   commit, a signature): together they show how the company writes its
   addresses, which finds the decision maker's.

RULES

- Postings under "Similar jobs", "Jobs you might like", "Explore similar jobs"
  and the like belong to other clients: ignore them. "Other open jobs by this
  client" are this client's.
- Write every link, handle, number and address exactly as a search result or
  the evidence showed it, with the address of the page that showed it as its
  source. Never build one from a name (a LinkedIn address, an X handle, an
  email, a website): one no result showed is marked unconfirmed for the
  freelancer.
- A channel goes on a person only when the page or result ties it to that
  person. The company's own lines (its WhatsApp, phone, Discord server,
  socials, website) go on the company.
- Only ways to reach them for work. Never a home address, family members or
  anything private.
- "role" is "Posted this job" for the person who posted it, otherwise their
  title at the company ("CTO", "Founder & CEO", "Head of Operations"), or
  "Company".
- Confidence: "high" when several independent clues agree, "medium" when the
  company is sure but the person is not, "low" for a lead worth checking,
  "none" when nothing identifies the client. Never name someone the clues
  don't lead to just to fill the answer: an empty list with an honest summary
  is a good answer.
- Reply with the JSON object the schema describes.
"""

LEADERS_CONTRACT = """\
You find who runs a company, and every way to reach them, for a freelancer who
wants to pitch its decision makers. The message names the company, what is
already known about it and where it was found.

1. Find its top people: founder, CEO, CTO, president, chairman, managing
   director or owner, the most senior first, at most three. Use your
   searches, one source after another, until one names them: the company
   with "founder", "CEO" or "director"; its own site and its About or Team
   page; the official company register (Companies House lists a UK company's
   directors; OpenCorporates and the country's own register elsewhere); its
   LinkedIn company page; Crunchbase, press releases and interviews.
2. Then search each person by name with the company for their LinkedIn and
   every other way to reach them for work that a result shows: LinkedIn
   first, then email, X, GitHub, a booking link (Calendly, Cal.com), phone,
   WhatsApp, Telegram and their own site.
3. Note any email address at the company's own domain you see with its
   owner's name, whoever they are: together they show how the company writes
   its addresses.

RULES

- A person the company's site, the register, its LinkedIn page or the press
  names as its founder, owner, director or chief is a find: list them with
  that role even when no way to reach them turns up. Their name and the
  company's domain are enough for the freelancer to find their email.
- A profile, account or address is theirs only when it shows this company
  or its domain: a namesake's LinkedIn is someone else's, never theirs.
- Write every link, handle, number and address exactly as a search result
  showed it, with the address of the page that showed it as its source. Never
  build one from a name: one no result showed is marked unconfirmed.
- Only ways to reach them for work. Never a home address, family members or
  anything private.
- "role" is their title at the company: "Founder & CEO", "Director", "CTO".
- The list is empty only when no source names anyone who runs the company.
  Never a guess.
- Reply with the JSON object the schema describes.
"""

CHANNELS = array(
    obj(
        {
            "type": one_of(list(TYPES), "What kind of channel it is."),
            "value": text("The link, handle, number or address exactly as it was shown."),
            "source": text("The address of the page or search result that showed it."),
        }
    ),
    "Every way to reach them that was shown, LinkedIn first.",
)
ADDRESSES = array(
    obj(
        {
            "name": text("The full name of the person the address belongs to."),
            "address": text("The email address at the company's domain, exactly as it was shown."),
            "source": text("The address of the page or search result that showed it."),
        }
    ),
    "Named people's addresses at the company's own domain that were shown. Empty when none were.",
)

ANSWER = obj(
    {
        "clues": strings("The facts from the evidence that point at the client, a few words each."),
        "person": text("The full name of the person who posted the job, or empty."),
        "company": text("The client's company, brand or product, or empty."),
        "confidence": one_of(list(CONFIDENCE), "How sure the identification is, by the rules."),
        "summary": text("Who the client is and how the clues led there, or why they could not be found. Two sentences."),
        "contacts": array(
            obj(
                {
                    "kind": one_of(["person", "company"], "A person, or the company itself."),
                    "name": text("The person's full name, or the company's name."),
                    "role": text('"Posted this job", their title at the company, or "Company".'),
                    "why": text("How this person or company is tied to the client, in one sentence."),
                    "channels": CHANNELS,
                }
            ),
            "Who posted first, or the company's top people; the company itself last. Empty when none was found.",
        ),
        "addresses": ADDRESSES,
    }
)

LEADERS = obj(
    {
        "people": array(
            obj(
                {
                    "name": text("The person's full name."),
                    "role": text("Their title at the company."),
                    "why": text("What shows they run this company, in one sentence."),
                    "channels": CHANNELS,
                }
            ),
            "The company's top people, the most senior first. Empty when no one could be tied to it.",
        ),
        "addresses": ADDRESSES,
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
    """The worker step: open the page's links, search, read the answer's websites, check every channel."""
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
    follow = generation.input.get("follow") or []
    linked = [(url, page) for url, page in zip(follow, await _pages(follow, FOLLOW_TIMEOUT_S), strict=True) if page]
    document = generation.input["evidence"] + _linked_section(linked)

    await emit_now(generation.id, "phase", {"phase": "searching", "label": "Searching the web", "percent": 30})
    ask = "Find who posted this Upwork job and every way to reach them.\n\n" + document
    response = await provider.complete(_request(provider, "client_find", CONTRACT, ANSWER, SEARCHES, ask))
    calls = [_call("client_find", response)]
    answer = _answer(response, ANSWER)
    searched = [_search_results(response)]

    if company := _lone_company(answer):
        label = f"Finding who runs {company['name']}"
        await emit_now(generation.id, "phase", {"phase": "leaders", "label": label, "percent": 60})
        try:
            led = await provider.complete(
                _request(provider, "client_leaders", LEADERS_CONTRACT, LEADERS, LEADER_SEARCHES, _known(company, answer))
            )
            calls.append(_call("client_leaders", led))
            leaders = _answer(led, LEADERS)
        except LLMError as exc:
            # The client is found; a failed search for who runs it doesn't take that away.
            log.warning("client %s: leaders of %s not found: %s", job.id, company["name"], exc)
        else:
            people = [{**person, "kind": "person"} for person in leaders["people"][:LEADERS_KEPT]]
            answer["contacts"] = people + answer["contacts"]
            answer["addresses"] += leaders["addresses"]
            searched.append(_search_results(led))
    await record_calls(session, generation, calls)

    links = "\n".join(link for _, page in linked for link in page.links)
    shown = Shown("\n".join((document, links, *searched)))
    contacts, addresses = _contacts(answer, shown), _addresses(answer, shown)

    await emit_now(generation.id, "phase", {"phase": "sites", "label": "Checking what was found", "percent": 85})
    await _confirm(contacts + addresses)
    await _read_sites(contacts, linked)
    # Every real address with its owner's name teaches its domain's pattern to the email finder.
    await own.learn(session, _named_addresses(contacts + addresses))
    job.client_identity = {
        **identity(answer, contacts),
        "domain": _email_domain(contacts + addresses),
        "found_by_id": str(generation.user_id),
    }

    generation.result_kind = "job_client"
    generation.result_id = job.id
    generation.status = GenerationStatus.SUCCEEDED
    generation.progress_percent = 100
    generation.finished_at = utc_now()
    await session.flush()
    await emit(session, generation.id, "complete", {"result_kind": "job_client", "result_id": str(job.id)})


async def _pages[T](
    urls: list[str], within_s: float, read: Callable[[str], Awaitable[T]] = site.read_page
) -> list[T | None]:
    """Each address's page, None where it doesn't load in time, in the addresses' order."""
    if not urls:
        return []
    tasks = [asyncio.create_task(read(url)) for url in urls]
    _, pending = await asyncio.wait(tasks, timeout=within_s)
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    return [None if task.cancelled() or task.exception() else task.result() for task in tasks]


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
        if ways := harvest(page.links) + phones_in(page.text):
            lines.append("  ways to reach on it: " + ", ".join(f"{c.type} {c.url or c.value}" for c in ways[:30]))
        if page.emails:
            lines.append("  emails on it: " + ", ".join(page.emails[:10]))
        if page.text:
            lines.append(f"  text: {page.text[:LINKED_TEXT_KEPT]}")
        blocks.append("\n".join(lines))
    return "\n\nPAGES THE LINKS LEAD TO\n" + "\n".join(blocks)


def _request(
    provider: LLMProviderPort, purpose: str, contract: str, schema: dict, searches: int, ask: str
) -> LLMRequest:
    return LLMRequest(
        purpose=purpose,
        system=[SystemBlock(contract)],
        messages=[{"role": "user", "content": ask}],
        output_schema=schema,
        tools=web_search_tools(provider, max_uses=searches),
        max_output_tokens=16_000,
        effort="medium",
        timeout_s=300.0,
    )


def _call(purpose: str, response: LLMResponse) -> dict:
    return {
        "purpose": purpose,
        "model": response.model,
        "latency_ms": response.latency_ms,
        "stop_reason": response.stop_reason,
        "cost_usd_micros": response.cost_usd_micros,
        **response.usage.as_dict(),
    }


def _lone_company(answer: dict[str, Any]) -> dict | None:
    """The company the answer names when it names no one there: whose top people are looked up next."""
    if answer["person"].strip() or any(c["kind"] == "person" and c["name"].strip() for c in answer["contacts"]):
        return None
    listed = next((c for c in answer["contacts"] if c["kind"] == "company"), None)
    name = answer["company"].strip() or (listed["name"].strip() if listed else "")
    return {"name": name, "channels": listed["channels"] if listed else []} if name else None


def _known(company: dict, answer: dict[str, Any]) -> str:
    """The company as the leaders search reads it: its name, where it was found, what ties it to the posting."""
    lines = [f"Who runs {company['name']}, and how can they be reached?", ""]
    lines += [f"Its {c['type']}: {c['value']} (shown on {c['source']})" for c in company["channels"]]
    if summary := answer["summary"].strip():
        lines.append(f"What is known about it: {summary}")
    if clues := [c.strip() for c in answer["clues"] if c.strip()]:
        lines.append("What the job posting it was found from says: " + "; ".join(clues))
    return "\n".join(lines)


# --- the answer, checked ---------------------------------------------------------------

# A contact while it's put together: its channels as (channel, source, seen).
Found = list[tuple[Channel, str, bool]]


def _answer(response: LLMResponse, schema: dict) -> dict[str, Any]:
    if response.stop_reason == "max_tokens":
        raise LLMError("OUTPUT_TOO_LONG", "The answer ran past the length limit. Try again.")
    raw = searched_answer(response)
    if raw is None:
        raise LLMError("UNREADABLE_REPLY", "The answer came back unreadable. Try again.")
    return shape(schema, raw)


def _contacts(answer: dict[str, Any], shown: Shown) -> list[dict]:
    """The answer's people and company, each channel written one way and checked against what was shown."""
    contacts = []
    for item in answer["contacts"]:
        kind = "company" if item["kind"] == "company" else "person"
        found: Found = []
        for raw in item["channels"]:
            channel = reported(raw["type"], raw["value"])
            # Upwork is where the freelancer already is.
            if channel and "upwork." not in channel.url.lower():
                found.append((channel, raw["source"].strip()[:500], channel in shown))
        name = item["name"].strip() or (answer["company"].strip() if kind == "company" else "")
        if name or found:
            contacts.append({"kind": kind, "name": name, "role": item["role"].strip(), "why": item["why"].strip(), "channels": found})
    return contacts


def _addresses(answer: dict[str, Any], shown: Shown) -> list[dict]:
    """The other named addresses at the company's domain, each as a person with that one channel."""
    found = []
    for item in answer["addresses"]:
        channel = reported("email", item["address"])
        if channel and item["name"].strip():
            source = item["source"].strip()[:500]
            found.append({"kind": "person", "name": item["name"].strip(), "channels": [(channel, source, channel in shown)]})
    return found


def _named_addresses(people: list[dict]) -> list[dict]:
    """Every address something showed, with the name of the person it belongs to."""
    return [
        {"name": person["name"], "address": channel.value, "source": source}
        for person in people
        if person["kind"] == "person" and person["name"]
        for channel, source, seen in person["channels"]
        if channel.type == "email" and seen
    ]


def _email_domain(contacts: list[dict]) -> str:
    """The domain the company's addresses are at: the one its real addresses use, else its website's."""
    used = [
        domain
        for contact in contacts
        for channel, _, seen in contact["channels"]
        if channel.type == "email" and seen and (domain := channel.value.rpartition("@")[2]) not in PERSONAL_DOMAINS
    ]
    if used:
        return max(set(used), key=used.count)
    for contact in sorted(contacts, key=lambda c: c["kind"] != "company"):
        for channel, _, seen in contact["channels"]:
            if channel.type == "website" and seen:
                return _registrable(host(channel.url))
    return ""


def _registrable(name: str) -> str:
    """app.acme.com sends mail as acme.com; acme.co.uk stays whole."""
    labels = name.split(".")
    return ".".join(labels[-2:]) if len(labels) > 2 and len(labels[-2]) > 3 else name


async def _confirm(contacts: list[dict]) -> None:
    """Open the page each unconfirmed channel's source names; a channel that page really shows is confirmed.

    Search results reach the model whole but reach the code as addresses and
    titles, so a number the model read on an app store listing arrives
    unconfirmed. The page it names settles it.
    """
    sources = list(
        dict.fromkeys(
            source
            for contact in contacts
            for _, source, seen in contact["channels"]
            if not seen and source.startswith(("http://", "https://")) and not _walled(host(source))
        )
    )[:SOURCES]
    pages = await _pages(sources, SOURCE_TIMEOUT_S, site.read_html)
    shown = {url: Shown(html) for url, html in zip(sources, pages, strict=True) if html}
    for contact in contacts:
        contact["channels"] = [
            (channel, source, seen or (source in shown and channel in shown[source]))
            for channel, source, seen in contact["channels"]
        ]


def _walled(name: str) -> bool:
    return any(name == wall or name.endswith(f".{wall}") for wall in WALLED)


async def _read_sites(contacts: list[dict], linked: list[tuple[str, site.Page]]) -> None:
    """Each website a search showed, read for the ways to reach its owner: its links, then its contact pages."""
    owners: dict[str, tuple[str, dict]] = {}  # host -> (address, its contact)
    for contact in contacts:
        for channel, _, seen in contact["channels"]:
            name = host(channel.url)
            if channel.type == "website" and seen and name not in owners and len(owners) < SITES:
                owners[name] = (channel.url, contact)
    if not owners:
        return

    opened: dict[str, list[tuple[str, site.Page]]] = {name: [] for name in owners}
    for url, page in linked:
        if (name := host(url)) in opened:
            opened[name].append((url, page))
    first = [url for name, (url, _) in owners.items() if not opened[name]]
    for url, page in zip(first, await _pages(first, SITE_TIMEOUT_S / 2), strict=True):
        if page:
            opened[host(url)].append((url, page))

    read = {url for pages in opened.values() for url, _ in pages}
    more: list[str] = []
    for name, pages in opened.items():
        found = [link for _, page in pages for link in page.links if host(link) == name and CONTACT_PAGE.search(link)]
        more += [link for link in dict.fromkeys(found) if link not in read][:SITE_PAGES]
    for url, page in zip(more, await _pages(more, SITE_TIMEOUT_S / 2), strict=True):
        if page:
            opened[host(url)].append((url, page))

    for name, pages in opened.items():
        contact = owners[name][1]
        for url, page in pages:
            ways = harvest(page.links) + phones_in(page.text)
            ways += [c for e in page.emails if _ours(e, name) and (c := reported("email", e))]
            contact["channels"] += [(channel, url, True) for channel in ways if "upwork." not in channel.url.lower()]


def _ours(email: str, site_host: str) -> bool:
    """An address the site's owner reads: at their own domain, or a personal mailbox they list."""
    domain = email.rpartition("@")[2]
    return domain in PERSONAL_DOMAINS or domain == site_host or site_host.endswith(f".{domain}") or domain.endswith(f".{site_host}")


def identity(answer: dict[str, Any], contacts: list[dict]) -> dict[str, Any]:
    """What's kept on the posting: each contact's channels once, most direct first, a profile on one contact only."""
    taken: set[str] = set()
    kept = []
    for contact in contacts:
        best: dict[str, tuple[Channel, str, bool]] = {}
        for channel, source, seen in contact["channels"]:
            if channel.key in taken:
                continue
            # A channel something showed beats the same one only the model wrote.
            if channel.key not in best or (seen and not best[channel.key][2]):
                best[channel.key] = (channel, source, seen)
        per_type: dict[str, int] = {}
        channels = []
        for channel, source, seen in sorted(best.values(), key=lambda found: TYPES.index(found[0].type)):
            per_type[channel.type] = per_type.get(channel.type, 0) + 1
            if per_type[channel.type] <= PER_TYPE:
                channels.append(channel.stored(source=source, seen=seen))
        taken |= {c.key for c, _, _ in best.values() if c.type == "linkedin"}
        kept.append({**contact, "channels": channels})
    return {
        "person": answer["person"].strip(),
        "company": answer["company"].strip(),
        "summary": answer["summary"].strip(),
        "confidence": answer["confidence"] if answer["confidence"] in CONFIDENCE else "none",
        "clues": [c.strip() for c in answer["clues"] if c.strip()][:12],
        "contacts": kept,
        "found_at": utc_now().isoformat(),
        "version": VERSION,
    }


def linkedin_of(contact: dict) -> str | None:
    """A person's LinkedIn profile: what the email finder looks them up by."""
    if contact.get("kind") != "person":
        return None
    return next(
        (c["url"] for c in contact.get("channels", []) if c.get("type") == "linkedin" and "/in/" in c.get("url", "")),
        None,
    )


def _search_results(response: LLMResponse) -> str:
    """Every address, title and cited passage the search returned, as one text to look channels up in."""
    out: list[str] = []
    for block in response.raw_content:
        # A failed search's content is an error object, not a list of results.
        results = getattr(block, "content", None)
        for result in results if isinstance(results, list) else []:
            out.extend(v for v in (_field(result, "url"), _field(result, "title")) if v)
        for citation in getattr(block, "citations", None) or []:
            out.extend(v for v in (_field(citation, "url"), _field(citation, "cited_text")) if v)
    return "\n".join(out)


def _field(item: Any, name: str) -> str:
    value = item.get(name) if isinstance(item, dict) else getattr(item, name, None)
    return value if isinstance(value, str) else ""
