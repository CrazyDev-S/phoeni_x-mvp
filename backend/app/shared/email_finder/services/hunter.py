"""Hunter's email finder: a work email from a LinkedIn profile.

https://hunter.io/api-documentation/v2#email-finder - ``linkedin_handle`` takes
the whole profile URL. No email found, no credit charged. Its 429 means the
account's usage limit; 403 is the per-second rate limit. Only an address its
verifier calls ``valid`` is kept, never ``accept_all`` or ``unknown``.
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

URL = "https://api.hunter.io/v2/email-finder"


async def find(http: httpx.AsyncClient, key: str, url: str) -> list[Email]:
    response = await http.get(URL, params={"linkedin_handle": url}, headers={"X-API-KEY": key})
    if response.status_code == 401:
        raise BadKey(refusal(response))
    if response.status_code == 429:
        raise OutOfCredits(refusal(response))
    if response.status_code in (404, 451):
        # Unknown profile, or the person asked Hunter not to share their data.
        return []
    if response.status_code >= 400:
        raise Unavailable(refusal(response))

    data = response.json().get("data") or {}
    if (data.get("verification") or {}).get("status") != "valid":
        return []
    item = email(data.get("email"))
    return [item] if item else []


SERVICE = Service(
    name="hunter",
    label="Hunter",
    finds="Verified work emails",
    key_url="https://hunter.io/api-keys",
    find=find,
)
