"""A company's website: found from the address's domain, and read once as a head start for research."""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit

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


@dataclass
class Page:
    url: str
    title: str
    description: str
    text: str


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


async def _open(client: httpx.AsyncClient, url: str) -> Page | None:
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
            return _read(str(response.url), response.text[:MAX_HTML])
    except httpx.HTTPError:
        return None
    return None


def _read(url: str, html: str) -> Page:
    soup = BeautifulSoup(html, "html.parser")
    title = soup.title.get_text(" ", strip=True) if soup.title else ""
    meta = soup.find("meta", attrs={"name": re.compile("^description$", re.I)}) or soup.find(
        "meta", attrs={"property": "og:description"}
    )
    description = (meta.get("content") or "").strip() if meta else ""
    for tag in soup(["script", "style", "noscript", "svg", "nav", "footer"]):
        tag.decompose()
    text = re.sub(r"\s+", " ", soup.get_text(" ", strip=True))
    parts = urlsplit(url)
    return Page(
        url=f"{parts.scheme}://{parts.netloc}",
        title=title[:200],
        description=description[:500],
        text=text[:TEXT_KEPT],
    )
