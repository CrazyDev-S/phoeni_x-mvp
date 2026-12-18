"""Ways to reach someone: a link, handle or number, written one way.

People publish themselves all over: a WhatsApp button in a site's footer, a
Discord invite, a Calendly link, an X handle in a bio, a number on the contact
page. ``from_link`` reads one of a page's links as a channel, ``reported``
writes what a model says it saw the same way, and ``Shown`` holds everything
the search really showed, so a channel nothing showed is marked unconfirmed,
never passed off as found.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from urllib.parse import parse_qs, unquote, urlsplit

from app.remote.outreach.site import emails_in
from app.shared.linkedin import profile

# Most direct first: the order a contact's channels are shown in.
TYPES = (
    "linkedin", "email", "whatsapp", "telegram", "phone", "discord", "booking", "x", "instagram",
    "facebook", "github", "youtube", "tiktok", "skype", "website", "other",
)  # fmt: skip

# Booking pages: a link to one puts a call straight in their calendar.
BOOKING = (
    "calendly.com", "cal.com", "savvycal.com", "tidycal.com", "zcal.co", "meetings.hubspot.com",
    "koalendar.com", "youcanbook.me", "calendar.app.google",
)  # fmt: skip
# A site's own pages on these networks, not an account: share buttons, logins, posts, policies.
NOT_ACCOUNT = frozenset(
    {
        "share", "sharer", "sharer.php", "intent", "dialog", "plugins", "home", "search", "hashtag", "explore",
        "i", "p", "reel", "reels", "watch", "embed", "login", "signup", "accounts", "settings", "privacy",
        "terms", "policies", "help", "about", "legal", "tr", "features", "topics", "marketplace", "sponsors",
        "pricing", "enterprise", "collections", "apps", "notifications", "events", "groups", "pages", "tos",
    }
)  # fmt: skip
HANDLE = re.compile(r"@?([A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,48}[A-Za-z0-9_])?)")
HANDLE_URL = {
    "x": "https://x.com/{}",
    "instagram": "https://www.instagram.com/{}",
    "telegram": "https://t.me/{}",
    "tiktok": "https://www.tiktok.com/@{}",
    "github": "https://github.com/{}",
    "skype": "skype:{}?chat",
}
AT = frozenset({"x", "instagram", "telegram", "tiktok"})
# A number as people write one: digits with spaces, dots, dashes or brackets.
PHONE = re.compile(r"\+?\(?\d[\d\s().-]{5,20}\d")
# Written with its country code, so it can only be a phone number.
INTERNATIONAL = re.compile(r"\+\d[\d\s().-]{6,18}\d")
LINK = re.compile(
    r"(?:https?://|mailto:|tel:|skype:|whatsapp://)[^\s\"'<>]+"
    r"|\b(?:wa\.me|t\.me|discord\.gg|x\.com|twitter\.com|instagram\.com|github\.com|tiktok\.com|calendly\.com|cal\.com)/[^\s\"'<>]+",
    re.I,
)
# A domain written anywhere, linked or not; never an email's.
DOMAIN = re.compile(r"(?<![\w@.-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?![\w-])")
BARE_SITE = re.compile(r"^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:/\S*)?$", re.I)


@dataclass(frozen=True, slots=True)
class Channel:
    type: str
    # What the card shows: "@acme", "+1 555 010 2030", "calendly.com/jane".
    value: str
    # What a click opens: https://, mailto:, tel:, skype:; empty for a bare handle.
    url: str
    # What two ways of writing the same channel share: "x:acme", "whatsapp:15550102030".
    key: str

    def stored(self, *, source: str, seen: bool) -> dict:
        return {
            "type": self.type,
            "value": self.value,
            "url": self.url,
            "source": source,
            "seen": seen,
        }


def from_link(link: str) -> Channel | None:
    """The channel a link opens, or None for a link that reaches no one (a post, a share button)."""
    link = link.strip().rstrip(".,;)")
    lowered = link.lower()
    if lowered.startswith("mailto:"):
        return _email(unquote(link[7:].split("?")[0]))
    if lowered.startswith("tel:"):
        return _phone("phone", unquote(link[4:]))
    if lowered.startswith("skype:"):
        return _handle("skype", link[6:].split("?")[0])
    if lowered.startswith("whatsapp://"):
        return _phone("whatsapp", _query(link, "phone"))
    parts = urlsplit(link if "://" in link else f"https://{link}")
    site = (
        (parts.hostname or "")
        .lower()
        .removeprefix("www.")
        .removeprefix("m.")
        .removeprefix("mobile.")
    )
    path = unquote(parts.path).rstrip("/")
    segments = [s for s in path.split("/") if s]
    first = segments[0] if segments else ""

    if site.endswith("linkedin.com"):
        found = profile(link)
        return (
            Channel(
                "linkedin", found[1].split("linkedin.com/", 1)[1], found[1], f"linkedin:{found[1]}"
            )
            if found
            else None
        )
    if site == "wa.me":
        if first == "message" and len(segments) > 1:  # a WhatsApp Business short link
            return Channel(
                "whatsapp", f"wa.me{path}", f"https://wa.me{path}", f"whatsapp:{path.lower()}"
            )
        return _phone("whatsapp", first)
    if site in ("api.whatsapp.com", "web.whatsapp.com"):
        return _phone("whatsapp", _query(link, "phone"))
    if site == "chat.whatsapp.com" and first:
        return Channel(
            "whatsapp",
            "WhatsApp group",
            f"https://chat.whatsapp.com/{first}",
            f"whatsapp:group/{first}",
        )
    if site in ("t.me", "telegram.me"):
        if first.startswith("+") or first == "joinchat":  # a group's invite
            return Channel(
                "telegram", f"t.me{path}", f"https://t.me{path}", f"telegram:{path.lower()}"
            )
        return None if first in ("share", "s") else _handle("telegram", first)
    if site in ("discord.gg", "discord.com", "discordapp.com"):
        code = (
            first
            if site == "discord.gg"
            else (segments[1] if first == "invite" and len(segments) > 1 else "")
        )
        if code:
            return Channel(
                "discord",
                f"discord.gg/{code}",
                f"https://discord.gg/{code}",
                f"discord:{code.lower()}",
            )
        if first == "users" and len(segments) > 1:
            return Channel(
                "discord",
                "Discord profile",
                f"https://discord.com/users/{segments[1]}",
                f"discord:user/{segments[1]}",
            )
        return None
    if site in ("x.com", "twitter.com"):
        return _account("x", first)
    if site == "instagram.com":
        return _account("instagram", first)
    if site == "tiktok.com":
        return _handle("tiktok", first[1:]) if first.startswith("@") else None
    if site == "github.com":
        return _account("github", segments[1] if first == "orgs" and len(segments) > 1 else first)
    if site in ("facebook.com", "fb.com", "fb.me"):
        if first == "profile.php" and (person := _query(link, "id")):
            url = f"https://www.facebook.com/profile.php?id={person}"
            return Channel("facebook", "Facebook profile", url, f"facebook:{person}")
        if not first or first.lower() in NOT_ACCOUNT:
            return None
        return Channel(
            "facebook", first, f"https://www.facebook.com/{first}", f"facebook:{first.lower()}"
        )
    if site == "youtube.com" and first:
        name = (
            first
            if first.startswith("@")
            else (
                f"{first}/{segments[1]}"
                if first in ("c", "channel", "user") and len(segments) > 1
                else ""
            )
        )
        return (
            Channel("youtube", name, f"https://www.youtube.com/{name}", f"youtube:{name.lower()}")
            if name
            else None
        )
    if (
        site in BOOKING
        or site.endswith(".youcanbook.me")
        or (site == "calendar.google.com" and "appointments" in path)
        or (site == "outlook.office365.com" and "/book/" in path)
    ) and (site != "cal.com" or first):
        return _site("booking", link)
    return None


def reported(kind: str, value: str) -> Channel | None:
    """What a model says it saw, as a channel: a link is read as its link says, whatever type it was given."""
    value = value.strip()
    if not value:
        return None
    if (
        "://" in value
        or value.lower().startswith(("mailto:", "tel:", "skype:", "whatsapp:"))
        or ("/" in value and BARE_SITE.match(value))
    ):
        if found := from_link(value):
            return found
        return _site(kind, value) if kind in ("website", "booking", "other") else None
    if kind == "email":
        return _email(value)
    if kind in ("phone", "whatsapp"):
        return _phone(kind, value)
    if kind in HANDLE_URL or kind == "discord":
        return _handle(kind, value)
    if kind == "website" and BARE_SITE.match(value):
        return _site(kind, value)
    if kind == "other":
        return Channel("other", value[:80], "", f"other:{value.lower()}")
    return None


def harvest(links: Iterable[str]) -> list[Channel]:
    """The channels among a page's links, each once, in the page's order."""
    found: dict[str, Channel] = {}
    for link in links:
        if (channel := from_link(link)) and channel.key not in found:
            found[channel.key] = channel
    return list(found.values())


def phones_in(text: str) -> list[Channel]:
    """Numbers written with their country code ("+44 20 7946 0958"): only a phone looks like that."""
    found = [_phone("phone", m.group(0)) for m in INTERNATIONAL.finditer(text)]
    return list({c.key: c for c in found if c}.values())


class Shown:
    """Everything the page, its linked pages and the search really showed, to check a channel against."""

    def __init__(self, text: str) -> None:
        links = [m.group(0) for m in LINK.finditer(text)]
        self.keys = {c.key for c in map(from_link, links) if c}
        self.hosts = {name.removeprefix("www.") for name in DOMAIN.findall(text.lower())}
        self.phones = {
            d for m in PHONE.finditer(text) if 7 <= len(d := re.sub(r"\D", "", m.group(0))) <= 15
        }
        self.emails = set(emails_in(text))
        self.text = text.lower()

    def __contains__(self, channel: Channel) -> bool:
        if channel.key in self.keys:
            return True
        _, _, rest = channel.key.partition(":")
        if channel.type == "email":
            return channel.value in self.emails
        if channel.type in ("phone", "whatsapp"):
            return rest.isdigit() and any(_same_number(rest, seen) for seen in self.phones)
        if channel.type in ("website", "booking"):
            return host(channel.url) in self.hosts
        if channel.type in HANDLE_URL or channel.type == "discord":
            # Only as a handle: "@acme". The bare word could be the company's name.
            return re.search(rf"@{re.escape(rest)}(?![\w.-])", self.text) is not None
        return channel.value.lower() in self.text


# --- one channel, written one way -------------------------------------------------------


def _email(raw: str) -> Channel | None:
    found = emails_in(raw)
    return Channel("email", found[0], f"mailto:{found[0]}", f"email:{found[0]}") if found else None


def _phone(kind: str, raw: str) -> Channel | None:
    raw = raw.strip()
    digits = re.sub(r"\D", "", raw)
    if not 7 <= len(digits) <= 15:
        return None
    if kind == "whatsapp":
        # WhatsApp's own links carry the full international number.
        return Channel("whatsapp", f"+{digits}", f"https://wa.me/{digits}", f"whatsapp:{digits}")
    plus = "+" if raw.startswith("+") else ""
    shown = raw if re.fullmatch(r"\+?[\d\s().-]+", raw) else plus + digits
    return Channel("phone", shown, f"tel:{plus}{digits}", f"phone:{digits}")


def _handle(kind: str, raw: str) -> Channel | None:
    match = HANDLE.fullmatch(raw.strip())
    if match is None:
        return None
    name = match.group(1)
    url = HANDLE_URL[kind].format(name) if kind in HANDLE_URL else ""
    return Channel(kind, f"@{name}" if kind in AT else name, url, f"{kind}:{name.lower()}")


def _account(kind: str, name: str) -> Channel | None:
    return None if not name or name.lower() in NOT_ACCOUNT else _handle(kind, name)


def _site(kind: str, value: str) -> Channel | None:
    parts = urlsplit(value if "://" in value else f"https://{value}")
    host = (parts.hostname or "").lower()
    if "." not in host or parts.scheme not in ("http", "https"):
        return None
    bare = host.removeprefix("www.")
    path = parts.path.rstrip("/")
    return Channel(kind, bare + path, f"https://{host}{path}", f"{kind}:{bare}{path.lower()}")


def host(link: str) -> str:
    """A link's host, "www." dropped."""
    return (
        (urlsplit(link if "://" in link else f"https://{link}").hostname or "")
        .lower()
        .removeprefix("www.")
    )


def _query(link: str, name: str) -> str:
    return (parse_qs(urlsplit(link).query).get(name) or [""])[0]


def _same_number(a: str, b: str) -> bool:
    """One number written with and without its country code ("15550102030", "5550102030")."""
    short, long = sorted((a, b), key=len)
    return len(short) >= 7 and long.endswith(short)
