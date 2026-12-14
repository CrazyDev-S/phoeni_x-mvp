"""Rebuild ``boards.txt``, the companies auto apply knows from the start.

    python -m app.remote.autoapply.directory CC-MAIN-2026-47

Two public sources name which companies have a board: Common Crawl's index of
the web (the crawl id is an argument; the newest is at index.commoncrawl.org),
read by byte range, and Hacker News hiring threads, which also have Lever's,
whose site is not in the crawl. Companies already in the file stay in it.
"""

from __future__ import annotations

import html
import re
import sys
import time
import zlib

import httpx

from app.remote.autoapply.boards import DIRECTORY
from app.remote.autoapply.sources import Board, boards_in

CRAWLED = ("io,greenhouse,boards)/", "io,greenhouse,job-boards)/", "com,ashbyhq,jobs)/")
HIRING = ("greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com")
# Parts of a board site's address that are not a company.
NOT_COMPANIES = {"embed", "robots.txt", "favicon.ico", "v1", "api", "_next", "static", "assets", "users", "meeting", "b"}
URL = re.compile(r'"url": "([^"]+)"')
client = httpx.Client(timeout=60)


def crawled(crawl: str) -> set[Board]:
    base = f"https://data.commoncrawl.org/cc-index/collections/{crawl}/indexes/"

    def part(name: str, start: int, length: int) -> bytes:
        for attempt in range(8):
            try:
                response = client.get(base + name, headers={"Range": f"bytes={start}-{start + length - 1}"})
                if response.status_code == 206:
                    return response.content
            except httpx.HTTPError:
                pass
            time.sleep(4 * (attempt + 1))
        raise SystemExit(f"Common Crawl would not serve {name}")

    # cluster.idx is sorted: one line for every 3,000 addresses, saying which
    # block of which file holds them.
    size = int(client.head(base + "cluster.idx").headers["content-length"])
    found: set[Board] = set()
    for prefix in CRAWLED:
        low, high = 0, size
        while high - low > 4000:
            middle = (low + high) // 2
            key = part("cluster.idx", middle, 4000).split(b"\n")[1].split(b" ")[0].decode()
            low, high = (middle, high) if key < prefix else (low, middle)
        lines = part("cluster.idx", max(0, low - 4000), 400_000).decode(errors="replace").split("\n")[1:-1]
        keys = [line.split(" ", 1)[0] for line in lines]
        for i, line in enumerate(lines):
            # A block starts at its key, so the one before the first match may hold some too.
            if not (keys[i].startswith(prefix) or (i + 1 < len(keys) and keys[i + 1].startswith(prefix))):
                continue
            _, name, start, length, *_ = line.split("\t")
            block = zlib.decompress(part(name, int(start), int(length)), 31).decode(errors="replace")
            found.update(b for url in URL.findall(block) for b in boards_in(url))
            time.sleep(0.5)
    return found


def hiring() -> set[Board]:
    found: set[Board] = set()
    for site in HIRING:
        before = int(time.time())
        for _ in range(3):
            hits = client.get(
                "https://hn.algolia.com/api/v1/search_by_date",
                params={"query": f'"{site}"', "tags": "comment", "hitsPerPage": 1000,
                        "numericFilters": f"created_at_i<{before}"},
            ).raise_for_status().json()["hits"]
            for hit in hits:
                found.update(boards_in(html.unescape(hit.get("comment_text") or "")))
            if not hits:
                break
            before = hits[-1]["created_at_i"]
            time.sleep(1)
    return found


def main() -> None:
    known = {Board(*line.split()) for line in DIRECTORY.read_text().splitlines()} if DIRECTORY.exists() else set()
    found = {
        b for b in known | hiring() | crawled(sys.argv[1])
        if re.fullmatch(r"[\w.-]{2,}", b.token) and b.token not in NOT_COMPANIES
    }
    DIRECTORY.write_text("".join(f"{b.ats} {b.token}\n" for b in sorted(found, key=lambda b: (b.ats, b.token))))
    print(f"{len(found)} boards, {len(found - known)} of them new")


if __name__ == "__main__":
    main()
