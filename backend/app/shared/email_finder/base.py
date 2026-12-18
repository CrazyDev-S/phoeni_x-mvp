"""What every contact service answers, the same shape whichever one it is."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal

import httpx

Kind = Literal["work", "personal"]

# Mailboxes people sign up for themselves: an address there is personal, whatever a service calls it.
PERSONAL_DOMAINS = frozenset(
    {
        "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com",
        "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com",
        "gmx.de", "mail.com", "yandex.com", "yandex.ru", "zoho.com", "hey.com", "fastmail.com",
    }
)  # fmt: skip


@dataclass(frozen=True, slots=True)
class Email:
    address: str
    kind: Kind


class OutOfCredits(Exception):
    """The account's free credits are spent for now."""


class BadKey(Exception):
    """The service refused the key, or its plan doesn't include the API."""


class Unavailable(Exception):
    """Down, slow or rate limiting: skip it this time, ask again next time."""


Find = Callable[[httpx.AsyncClient, str, str], Awaitable[list[Email]]]


@dataclass(frozen=True, slots=True)
class Service:
    name: str
    label: str
    # What its answers hold, for Settings.
    finds: str
    # Where a user makes a free account and copies the key.
    key_url: str
    # (http, key, canonical LinkedIn profile URL) -> verified emails, or one of the errors above.
    find: Find


def email(address: object, kind: Kind = "work") -> Email | None:
    """A usable address, its kind corrected by its domain; None for blanks and placeholders."""
    if not isinstance(address, str):
        return None
    value = address.strip().lower()
    local, _, domain = value.partition("@")
    # Apollo writes "email_not_unlocked@domain.com" for an address it hasn't revealed.
    if not local or "." not in domain or " " in value or local.startswith("email_not_unlocked"):
        return None
    return Email(value, "personal" if domain in PERSONAL_DOMAINS else kind)


def refusal(response: httpx.Response) -> str:
    """The service's own words for an error, short."""
    try:
        body = response.json()
    except ValueError:
        return response.text[:200].strip()
    if isinstance(body, dict):
        for name in ("message", "error_message", "error", "detail", "details"):
            value = body.get(name)
            if isinstance(value, str) and value:
                return value[:200]
        errors = body.get("errors")
        if isinstance(errors, list) and errors and isinstance(errors[0], dict):
            return str(errors[0].get("details") or errors[0].get("id") or "")[:200]
        details = body.get("error_details")
        if isinstance(details, dict) and details.get("message"):
            return str(details["message"])[:200]
    return f"HTTP {response.status_code}"
