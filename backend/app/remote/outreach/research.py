"""What one company does, makes, builds with and is hiring for, found on the web.

A web search job, so it runs on the provider's low-cost ``search`` tier. The
answer is kept on the company and reused by every contact there for a month.
Lists come back as one item per line: array-heavy output schemas are what
older models' grammar limit trips on, and lines cost nothing to split.
"""

from __future__ import annotations

import re
from urllib.parse import urlsplit

from app.core.timezone import utc_now
from app.freelancing.profile_import import _json_object as json_object
from app.llm.provider import LLMError, LLMProviderPort, LLMRequest, LLMResponse, SystemBlock
from app.llm.schemas import obj, shape, text
from app.llm.search import web_search_tools
from app.remote.outreach.site import Page

SEARCHES = 6
VERSION = "outreach-research-v1"

SYSTEM = """\
You research one company for a job seeker who is about to write to it. Their
email will show they understand what the company is building, so be specific,
current and correct.

Find, with web_search:
- what the company is called and its main website
- its industry, and its core focus: what it mainly does, for whom
- its flagship product, and its other products or services
- the technologies it builds with: languages, frameworks, cloud, data and AI
  tools. Job posts, the engineering blog, GitHub and StackShare say this best.
- the jobs it has open now, from its careers page or job board (Greenhouse,
  Lever, Ashby, Workable, LinkedIn), each with its link
- its key projects: launches, products in progress, major initiatives or news
  from the last two years, each with when

Rules:
- State only what a page you saw supports. Leave a field empty rather than
  guess; an empty field is fine, a wrong one sends a wrong email.
- Search for the company itself, by its domain when the name is ambiguous.
  Two companies with one name are a common trap: check the domain matches.
- Plain facts, no praise. Never use em dashes.
- Reply with the JSON object the schema describes and nothing else.
"""

LINES = "One per line."
ANSWER = obj(
    {
        "name": text("The company's name as it presents itself."),
        "website": text("Its main website, a full https address."),
        "industry": text("The industry, in a few words."),
        "core_focus": text("What it mainly does and for whom, in one or two sentences."),
        "flagship": text("The flagship product as 'Name: what it does'. Empty if none stands out."),
        "products": text(f"Other products or services as 'Name: what it does'. {LINES}"),
        "technologies": text(f"Technologies it builds with, most central first. {LINES}"),
        "openings": text(f"Jobs open now as 'Title | link'. {LINES} Empty if none were found."),
        "projects": text(f"Key projects, launches or news as 'When: what'. {LINES}"),
        "careers_url": text("Its careers page or job board, a full https address."),
        "sources": text(f"Addresses of the pages these facts came from. {LINES}"),
    }
)


async def research(
    provider: LLMProviderPort,
    *,
    name: str,
    domain: str,
    page: Page | None,
) -> tuple[dict, LLMResponse]:
    """The company as the web describes it, and the call it took."""
    response = await provider.complete(
        LLMRequest(
            purpose="outreach_research",
            system=[SystemBlock(SYSTEM)],
            messages=[{"role": "user", "content": _brief(name, domain, page)}],
            output_schema=ANSWER,
            tools=web_search_tools(provider, max_uses=SEARCHES),
            max_output_tokens=12_000,
            effort="medium",
            timeout_s=240.0,
        )
    )
    if response.stop_reason == "max_tokens":
        raise LLMError("OUTPUT_TOO_LONG", "The research ran past the length limit. Try again.")
    raw = _answer(response)
    if raw is None:
        raise LLMError("UNREADABLE_REPLY", "The research came back unreadable. Try again.")
    found = shape(ANSWER, raw)
    record = {
        "name": found["name"].strip() or name,
        "website": _https(found["website"]) or (page.url if page else ""),
        "industry": found["industry"].strip(),
        "core_focus": found["core_focus"].strip(),
        "flagship": _named(found["flagship"])[:1],
        "products": _named(found["products"])[:8],
        "technologies": _lines(found["technologies"])[:24],
        "openings": _openings(found["openings"])[:12],
        "projects": _lines(found["projects"])[:8],
        "careers_url": _https(found["careers_url"]),
        "sources": [u for u in (_https(s) for s in _lines(found["sources"])) if u][:12],
        "researched_at": utc_now().isoformat(),
        "version": VERSION,
    }
    if not (record["core_focus"] or record["flagship"] or record["products"]):
        raise LLMError("NOTHING_FOUND", "Nothing reliable was found about this company. Add its website and try again.")
    return record, response


def brief(company: dict) -> str:
    """The research as a posting-like text: what the resume is fitted to."""
    lines = [f"Company: {company.get('name', '')}"]
    for label, key in (("Industry", "industry"), ("Focus", "core_focus")):
        if company.get(key):
            lines.append(f"{label}: {company[key]}")
    products = company.get("flagship", []) + company.get("products", [])
    if products:
        lines.append("Products: " + "; ".join(f"{p['name']} ({p['what']})" if p["what"] else p["name"] for p in products))
    if company.get("technologies"):
        lines.append("Technology stack: " + ", ".join(company["technologies"]))
    if company.get("openings"):
        lines.append("Open roles: " + "; ".join(o["title"] for o in company["openings"]))
    if company.get("projects"):
        lines.append("Current projects: " + "; ".join(company["projects"]))
    return "\n".join(lines)


def _brief(name: str, domain: str, page: Page | None) -> str:
    lines = ["Research this company."]
    if name:
        lines.append(f"Name on the list: {name}")
    if domain:
        lines.append(f"Email domain: {domain}")
    if page:
        lines += [
            f"Website: {page.url}",
            f"Home page title: {page.title}",
            f"Home page description: {page.description}",
            "Home page text (start):",
            page.text,
        ]
    elif not domain:
        lines.append("Its website is unknown: find it first.")
    return "\n".join(lines)


def _answer(response: LLMResponse) -> dict | None:
    if isinstance(response.parsed, dict):
        return response.parsed
    # Searching leaves text between the tool calls; the answer follows the last one.
    tail: list[str] = []
    for block in response.raw_content:
        if getattr(block, "type", "") == "text":
            tail.append(block.text)
        else:
            tail = []
    return json_object("".join(tail)) or json_object(response.text)


def _lines(value: str) -> list[str]:
    out: list[str] = []
    for line in value.splitlines():
        line = re.sub(r"^\s*(?:[-*•]|\d+[.)])\s*", "", line).replace("—", ", ").strip()
        if line and line not in out:
            out.append(line)
    return out


def _named(value: str) -> list[dict]:
    named = []
    for line in _lines(value):
        title, _, what = line.partition(":")
        named.append({"name": title.strip()[:120], "what": what.strip()[:300]})
    return named


def _openings(value: str) -> list[dict]:
    openings = []
    for line in _lines(value):
        title, _, link = line.partition("|")
        openings.append({"title": title.strip()[:160], "url": _https(link)})
    return openings


def _https(value: str) -> str:
    value = value.strip().strip("<>()[]")
    if value and "://" not in value and "." in value and " " not in value:
        value = f"https://{value}"
    parts = urlsplit(value)
    return value if parts.scheme in ("http", "https") and parts.hostname else ""
