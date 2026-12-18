"""Prospeo's person enrichment: a verified work email from a LinkedIn URL.

https://prospeo.io/api-docs/enrich-person - errors come back as HTTP 400 with an
``error_code``. A credit is spent only when an email is found, and re-asking
for the same person within 90 days is free.
"""

from __future__ import annotations

import httpx

from app.shared.email_finder.base import (
    BadKey,
    Email,
    OutOfCredits,
    Service,
    Unavailable,
    email,
    refusal,
)

URL = "https://api.prospeo.io/enrich-person"


async def find(http: httpx.AsyncClient, key: str, url: str) -> list[Email]:
    response = await http.post(
        URL,
        json={"only_verified_email": True, "data": {"linkedin_url": url}},
        headers={"X-KEY": key},
    )
    if response.status_code == 429:
        raise Unavailable("rate limited")
    try:
        body = response.json()
    except ValueError:
        raise Unavailable(refusal(response)) from None

    if body.get("error"):
        code = body.get("error_code")
        if code == "NO_MATCH":
            return []
        if code == "INSUFFICIENT_CREDITS":
            raise OutOfCredits(code)
        if code == "INVALID_API_KEY":
            raise BadKey("Prospeo says the key is invalid.")
        raise Unavailable(str(code or refusal(response)))

    found = (body.get("person") or {}).get("email") or {}
    if found.get("status") != "VERIFIED" or found.get("revealed") is False:
        return []
    item = email(found.get("email"))
    return [item] if item else []


SERVICE = Service(
    name="prospeo",
    label="Prospeo",
    finds="Verified work emails",
    key_url="https://app.prospeo.io/api",
    find=find,
)
