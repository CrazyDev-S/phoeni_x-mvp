"""Bytemine's email finder: a work email from a LinkedIn URL.

https://www.bytemine.ai/developers/reference/email-finder.html - its status is
found, guessed, not_found, skipped or no_mx. Only a ``found`` address the mail
server accepted (``smtp_result: valid``) is kept: "guessed" is a guess, and a
catch-all server accepts any address. A miss is free.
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

URL = "https://bvjmtgaxijpyasjtaqiv.supabase.co/functions/v1/email-finder"


async def find(http: httpx.AsyncClient, key: str, url: str) -> list[Email]:
    response = await http.post(
        URL, json={"linkedin_url": url}, headers={"x-amz-security-token": key}
    )
    if response.status_code == 429:
        raise Unavailable("rate limited")
    if response.status_code >= 400:
        why = refusal(response)
        if response.status_code == 402 or "credit" in why.lower():
            raise OutOfCredits(why)
        if response.status_code in (401, 403):
            raise BadKey(why)
        if response.status_code == 404:
            return []
        raise Unavailable(why)

    body = response.json()
    answer = body.get("data") if isinstance(body.get("data"), dict) else body
    if answer.get("status") != "found" or answer.get("smtp_result") != "valid":
        return []
    item = email(answer.get("email"))
    return [item] if item else []


SERVICE = Service(
    name="bytemine",
    label="Bytemine",
    finds="Verified work emails",
    key_url="https://www.bytemine.ai/developers",
    find=find,
)
