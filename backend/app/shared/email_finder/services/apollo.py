"""Apollo's people match: work and personal emails from a LinkedIn URL.

https://docs.apollo.io/reference/people-enrichment - the inputs go in the query
string. A match that finds nothing costs no credit. Personal emails cost
credits too, and Apollo never reveals them for people in GDPR regions.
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

URL = "https://api.apollo.io/api/v1/people/match"


async def find(http: httpx.AsyncClient, key: str, url: str) -> list[Email]:
    response = await http.post(
        URL,
        params={"linkedin_url": url, "reveal_personal_emails": "true"},
        headers={"x-api-key": key, "Cache-Control": "no-cache"},
    )
    if response.status_code == 429:
        raise Unavailable("rate limited")
    if response.status_code >= 400:
        why = refusal(response)
        if "credit" in why.lower():
            raise OutOfCredits(why)
        if response.status_code in (401, 403):
            # 403 is also a free plan without this endpoint: the user's to fix, so it shows in Settings.
            raise BadKey(why)
        raise Unavailable(why)

    person = response.json().get("person") or {}
    found: list[Email | None] = []
    if person.get("email_status") == "verified":
        found.append(email(person.get("email")))
    for item in (person.get("contact") or {}).get("contact_emails") or []:
        if isinstance(item, dict) and item.get("email_status") == "verified":
            found.append(email(item.get("email")))
    # Revealed from Apollo's records, not built from a pattern.
    found += [email(address, "personal") for address in person.get("personal_emails") or []]
    return [item for item in found if item]


SERVICE = Service(
    name="apollo",
    label="Apollo",
    finds="Work and personal emails",
    key_url="https://docs.apollo.io/docs/create-api-key",
    find=find,
)
