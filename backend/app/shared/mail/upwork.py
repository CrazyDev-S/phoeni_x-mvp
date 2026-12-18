"""The addresses found for an Upwork posting's client, offered on an email's To line.

A posting's client lookup (``freelancing.client_finder``) names its people and
the company, with every channel a page showed. The email finder adds what it
found for each person (``linkedin_contacts``). Both are the team's, on the
shared posting; what this user already sent to an address is their own.
"""

from __future__ import annotations

import re
import uuid
from urllib.parse import urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.freelancing.client_finder import linkedin_of
from app.models.freelancing import FreelanceJob
from app.models.mail import OutboxEmail
from app.schemas.mail import LastSent, Recipient
from app.shared.email_finder.chain import known_emails

ADDRESS = re.compile(r"^[^@\s]+@[^@\s]+\.[a-z]{2,}$", re.IGNORECASE)


async def recipients(session: AsyncSession, user_id: uuid.UUID, job_id: uuid.UUID) -> list[Recipient] | None:
    """Every address found for the posting's client, with this user's last email to each; None for no posting."""
    job = await session.get(FreelanceJob, job_id)
    if job is None or job.deleted_at is not None:
        return None
    identity = job.client_identity or {}
    people = identity.get("contacts", [])
    found = await known_emails(session, [url for contact in people if (url := linkedin_of(contact))])
    out = _recipients(identity, found)
    if out:
        last: dict[str, LastSent] = {}
        rows = await session.execute(
            select(OutboxEmail.to_email, OutboxEmail.status, OutboxEmail.sent_at, OutboxEmail.created_at)
            .where(OutboxEmail.user_id == user_id, OutboxEmail.to_email.in_([r.address for r in out]))
            .order_by(OutboxEmail.created_at.desc())
        )
        for to, status, sent_at, created_at in rows.all():
            last.setdefault(to.lower(), LastSent(status=status, at=sent_at or created_at))
        for r in out:
            r.last = last.get(r.address)
    return out


def _recipients(identity: dict, found: dict[str, list[dict]]) -> list[Recipient]:
    """Each address once: the email finder's (with its status) before what a page showed."""
    seen: dict[str, Recipient] = {}
    for contact in identity.get("contacts", []):
        person = contact.get("kind") == "person"
        name = contact.get("name") or ("" if person else identity.get("company", ""))
        role = contact.get("role") or ("Person" if person else "Company")
        for email in found.get(linkedin_of(contact) or "", []):
            address = email["address"].strip().lower()
            if ADDRESS.match(address) and address not in seen:
                seen[address] = Recipient(
                    address=address, name=name, role=role, status=email.get("status", "verified"),
                    source=email.get("service", ""),
                )
        for channel in contact.get("channels", []):
            address = channel.get("value", "").strip().lower().removeprefix("mailto:")
            if channel.get("type") != "email" or not ADDRESS.match(address) or address in seen:
                continue
            where = _host(channel.get("source", ""))
            seen[address] = Recipient(
                address=address, name=name, role=role,
                status="seen" if channel.get("seen") else "unconfirmed",
                source=(f"Seen on {where}" if where else "Seen on the web") if channel.get("seen") else "Not confirmed",
            )
    return list(seen.values())


def _host(url: str) -> str:
    try:
        return (urlparse(url).hostname or "").removeprefix("www.")
    except ValueError:
        return ""
