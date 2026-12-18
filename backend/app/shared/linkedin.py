"""LinkedIn addresses, written one way.

A profile turns up as ``linkedin.com/in/Jane-Doe/``, ``uk.linkedin.com/in/jane-doe?trk=..``
or percent-encoded. Each is reduced to one canonical address, so the client
finder can check a model's address against what search showed, and the email
finder keeps one record per person, whichever way the address came.
"""

from __future__ import annotations

import re
from urllib.parse import quote, unquote

LINKEDIN = re.compile(
    r"(?:https?://)?(?:[\w-]+\.)?linkedin\.com/(in|company)/([^/?#\s\"'<>()\[\]]+)", re.I
)


def profile(value: str) -> tuple[str, str] | None:
    """("person" | "company", the canonical address) for a LinkedIn profile or company page."""
    match = LINKEDIN.search(value or "")
    if match is None:
        return None
    section, slug = match.group(1).lower(), unquote(match.group(2)).strip().lower()
    if not slug or slug == "upwork":
        return None
    return (
        "person" if section == "in" else "company"
    ), f"https://www.linkedin.com/{section}/{quote(slug, safe='-_.~')}"


def profiles_in(text: str) -> set[str]:
    """Every LinkedIn address written anywhere in the text, canonical."""
    return {found[1] for match in LINKEDIN.finditer(text) if (found := profile(match.group(0)))}
