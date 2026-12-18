"""A company's website: found from the address's domain, and read once as a head start for research."""

from __future__ import annotations

import re
from dataclasses import dataclass
from html import unescape
from urllib.parse import unquote, urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup

from app.core.net import refused

TIMEOUT = httpx.Timeout(10.0, connect=6.0)
HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; PhoeniX company lookup)",
    "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
}
MAX_REDIRECTS = 5
MAX_HTML = 1_500_000
TEXT_KEPT = 3_000
MAX_LINKS = 300

# Not inside a word, and not a fediverse handle ("@paul@toot.cafe").
EMAIL = re.compile(r"(?<![\w.+@-])[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}", re.I)
# Files named like an address: "logo@2x.png".
NOT_MAIL = (".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".avif", ".css", ".js")
# schema.org's "sameAs": one address or a list of them.
SAME_AS = re.compile(r'"sameAs"\s*:\s*(\[[^\]]*\]|"[^"]*")')
# Cloudflare hides a site's addresses from bots behind a XOR-coded hex string.
CLOUDFLARE = re.compile(r'data-cfemail="([0-9a-f]+)"|/cdn-cgi/l/email-protection#([0-9a-f]+)', re.I)


@dataclass
class Page:
    url: str
    title: str
    description: str
    text: str
    # Every link on the page, footer included, and the accounts it declares its own
    # (schema.org "sameAs", its X card handle): where a site lists its social profiles.
    links: list[str]
    # Every address on the whole page, the ones Cloudflare hides included.
    emails: list[str]


def emails_in(text: str) -> list[str]:
    """The addresses in a page or text, lowercased, in order, Cloudflare's hidden ones decoded."""
    found = [m.lower() for m in EMAIL.findall(unescape(unquote(text)))]
    for coded in CLOUDFLARE.findall(text):
        found.append(_cloudflare(coded[0] or coded[1]))
    return [e for e in dict.fromkeys(found) if EMAIL.fullmatch(e) and not e.endswith(NOT_MAIL)]


def _cloudflare(code: str) -> str:
    try:
        key = int(code[:2], 16)
        return "".join(chr(int(code[i : i + 2], 16) ^ key) for i in range(2, len(code), 2)).lower()
    except ValueError:
        return ""


def candidates(website: str, domain: str) -> list[str]:
    """Where the company's site may be, most likely first."""
    if website:
        return [website]
    if not domain:
        return []
    bare = domain.removeprefix("www.")
    # mail.acme.com and eu.acme.com send mail for acme.com.
    parent = ".".join(bare.split(".")[-2:]) if bare.count(".") >= 2 and len(bare.split(".")[-2]) > 3 else ""
    hosts = [bare, f"www.{bare}"] + ([parent, f"www.{parent}"] if parent and parent != bare else [])
    return [f"https://{h}" for h in hosts]


async def homepage(website: str, domain: str) -> Page | None:
    """The first of the candidates that answers with a page."""
    async with httpx.AsyncClient(timeout=TIMEOUT, headers=HEADERS, follow_redirects=False) as client:
        for url in candidates(website, domain):
            page = await _open(client, url)
            if page is not None:
                return page
    return None


async def read_page(url: str) -> Page | None:
    """One page, or None when it does not answer with HTML."""
    async with httpx.AsyncClient(timeout=TIMEOUT, headers=HEADERS, follow_redirects=False) as client:
        return await _open(client, url)


async def read_html(url: str) -> str | None:
    """One page's whole HTML, footer and scripts included, or None when it does not answer with HTML."""
    async with httpx.AsyncClient(timeout=TIMEOUT, headers=HEADERS, follow_redirects=False) as client:
        found = await _fetch(client, url)
        return found[1] if found else None


async def _open(client: httpx.AsyncClient, url: str) -> Page | None:
    found = await _fetch(client, url)
    return _read(*found) if found else None


async def _fetch(client: httpx.AsyncClient, url: str) -> tuple[str, str] | None:
    """(the address it ended at, its HTML), redirects followed only to addresses that may be opened."""
    target = url
    try:
        for _ in range(MAX_REDIRECTS + 1):
            if await refused(target):
                return None
            response = await client.get(target)
            if response.is_redirect and response.headers.get("location"):
                target = urljoin(target, response.headers["location"])
                continue
            if response.status_code >= 400 or "html" not in response.headers.get("content-type", "html"):
                return None
            return str(response.url), response.text[:MAX_HTML]
    except httpx.HTTPError:
        return None
    return None


def _declared(soup: BeautifulSoup) -> list[str]:
    """The accounts a site declares its own: schema.org "sameAs", and the X handle its link cards name."""
    found: list[str] = []
    for script in soup.find_all("script", type="application/ld+json"):
        # Read as text, not JSON: sites often ship structured data that doesn't parse.
        for same in SAME_AS.findall((script.string or "").replace("\\/", "/")):
            found += re.findall(r'"(https?://[^"\s]+)"', same)
    for name in ("twitter:site", "twitter:creator"):
        tag = soup.find("meta", attrs={"name": name})
        handle = (tag.get("content") or "").strip().lstrip("@") if tag else ""
        if re.fullmatch(r"\w{1,15}", handle):
            found.append(f"https://x.com/{handle}")
    return found


def _read(url: str, html: str) -> Page:
    soup = BeautifulSoup(html, "html.parser")
    title = soup.title.get_text(" ", strip=True) if soup.title else ""
    meta = soup.find("meta", attrs={"name": re.compile("^description$", re.I)}) or soup.find(
        "meta", attrs={"property": "og:description"}
    )
    description = (meta.get("content") or "").strip() if meta else ""
    anchors = [urljoin(url, a["href"]) for a in soup.find_all("a", href=True)]
    links = list(dict.fromkeys(_declared(soup) + anchors))[:MAX_LINKS]
    for tag in soup(["script", "style", "noscript", "svg", "nav", "footer"]):
        tag.decompose()
    text = re.sub(r"\s+", " ", soup.get_text(" ", strip=True))
    parts = urlsplit(url)
    return Page(
        url=f"{parts.scheme}://{parts.netloc}",
        title=title[:200],
        description=description[:500],
        text=text[:TEXT_KEPT],
        links=links,
        emails=emails_in(html),
    )
