"""A person's name as the addresses a company would give them, and a company's own pattern.

Companies build work addresses from names by one of a few patterns:
``jane.doe@``, ``jane@``, ``jdoe@``, ``janedoe@``. ``candidates`` writes a name
every way, most common first. ``pattern`` reads the real addresses known at a
domain, each with its owner's name, and finds the one pattern they share, so
a pattern two or more real addresses agree on makes a likely address (never a
verified one).
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

# Most common first: across company sizes, first.last and first lead, then flast.
PATTERNS = (
    "{first}.{last}", "{first}", "{f}{last}", "{first}{last}", "{f}.{last}", "{first}_{last}",
    "{first}{l}", "{last}", "{first}-{last}", "{last}.{first}", "{last}{f}", "{f}{l}",
)  # fmt: skip
# Real addresses at a domain that must agree on a pattern before it makes a likely address.
AGREEING = 2

TITLES = frozenset({"dr", "mr", "mrs", "ms", "miss", "prof", "sir", "eng", "ing"})
SUFFIXES = frozenset(
    {"jr", "sr", "ii", "iii", "iv", "phd", "mba", "md", "cpa", "pmp", "esq", "msc", "bsc"}
)
# Letters NFKD leaves alone.
LETTERS = str.maketrans(
    {"ß": "ss", "ø": "o", "æ": "ae", "œ": "oe", "ł": "l", "đ": "d", "ð": "d", "þ": "th"}
)


@dataclass(frozen=True, slots=True)
class Name:
    first: str
    last: str

    def address(self, pattern: str, domain: str) -> str:
        local = pattern.format(first=self.first, last=self.last, f=self.first[:1], l=self.last[:1])
        return f"{local}@{domain}"


def parse(full: str) -> Name | None:
    """First and last name as an address writes them; None for a name in another script or a single word."""
    words = [_plain(word) for word in re.split(r"[\s,]+", full.strip())]
    words = [w for w in words if w and w not in TITLES and w not in SUFFIXES]
    if len(words) < 2:
        return None
    # "van der Berg" is one last name: everything after the first word, joined.
    return Name(words[0], "".join(words[1:]))


def candidates(name: Name, domain: str, first: str | None = None) -> list[str]:
    """Every address the name can have at the domain, the domain's own pattern first, then the common ones."""
    order = [first] if first else []
    order += [p for p in PATTERNS if p != first]
    return list(dict.fromkeys(name.address(p, domain) for p in order))


def pattern(examples: list[dict]) -> tuple[str | None, int]:
    """The pattern the known addresses share, and how many agree on it; (None, 0) when none can be told.

    Each example is {"name", "address"}. An address two patterns explain alike
    ("jane@" is both {first} and, for "Jane Jones", nothing else) votes for each.
    """
    votes: dict[str, int] = {}
    for example in examples:
        name = parse(example.get("name") or "")
        local = (example.get("address") or "").partition("@")[0].lower()
        if name is None or not local:
            continue
        for p in {p for p in PATTERNS if name.address(p, "x").partition("@")[0] == local}:
            votes[p] = votes.get(p, 0) + 1
    if not votes:
        return None, 0
    best = max(votes.values())
    tied = [p for p in PATTERNS if votes.get(p) == best]
    # Two patterns tied (every example a one-word local part, say): the more common one, but not yet agreed.
    return tied[0], best if len(tied) == 1 else 0


def same_person(a: str, b: str) -> bool:
    one, two = parse(a), parse(b)
    return one is not None and one == two


def _plain(word: str) -> str:
    """A name word as a mailbox writes it: no accents, no apostrophes or dots, lowercase; hyphens kept out."""
    flat = unicodedata.normalize("NFKD", word.lower().translate(LETTERS))
    flat = "".join(c for c in flat if not unicodedata.combining(c))
    return re.sub(r"[^a-z]", "", flat)
