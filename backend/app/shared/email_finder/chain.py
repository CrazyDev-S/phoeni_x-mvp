"""A person's email: our own finder first, then the user's contact services in turn.

Our own finder (``own``) needs only the person's name and their company's
domain and spends nothing. Only when it can't verify an address are the
user's free keys asked, and a verified address from a service beats a likely
one of ours. Free credits are the scarce thing, so every step spends as few as it can:
- a person anyone on the team already looked up is answered from the record;
- the record is locked while it's looked up, so a teammate clicking the same
  person waits for this answer instead of paying for a second one;
- the chain stops at the first verified address;
- a service that found nothing for a person isn't asked about them again for
  90 days, and one out of credits is left alone for a day.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import seal, unseal
from app.core.timezone import utc_now
from app.models.contact import EmailServiceKey, LinkedInContact
from app.shared.email_finder import own
from app.shared.email_finder.base import BadKey, OutOfCredits, Unavailable
from app.shared.email_finder.services import SERVICES
from app.shared.linkedin import profile

MISS_KEPT = timedelta(days=90)
OUT_FOR = timedelta(days=1)
TIMEOUT = httpx.Timeout(12.0, connect=5.0)
# The AAD label that keeps these keys apart from AI provider keys.
LABEL = "email-finder"


class NoKeys(Exception):
    """No key at any contact service, and no name and domain for our own finder."""


class NotAPerson(Exception):
    """The address isn't a LinkedIn person's profile, and there's no name and domain to go by."""


@dataclass(frozen=True, slots=True)
class Result:
    emails: list[dict]
    # Why there are no emails, in a sentence or two; empty when there are.
    note: str


def seal_key(key: str, *, user_id: uuid.UUID, service: str) -> dict:
    sealed = seal(key, user_id=str(user_id), provider=service, label=LABEL)
    return {
        "key_ciphertext": sealed.ciphertext,
        "key_nonce": sealed.nonce,
        "encryption_key_version": sealed.encryption_key_version,
        "key_last4": sealed.last4,
    }


async def find_emails(
    session: AsyncSession, user_id: uuid.UUID, linkedin_url: str | None, name: str = "", domain: str = ""
) -> Result:
    url = None
    if linkedin_url:
        found = profile(linkedin_url)
        if found is None or found[0] != "person":
            raise NotAPerson
        url = found[1]
    ours = bool(name.strip() and domain.strip())
    keys = {
        key.service: key
        for key in await session.scalars(
            select(EmailServiceKey).where(EmailServiceKey.user_id == user_id)
        )
    }
    if not ours and not keys.keys() & SERVICES.keys():
        raise NoKeys
    if url is None and not ours:
        raise NotAPerson

    contact = None
    if url is not None:
        await session.execute(insert(LinkedInContact).values(url=url).on_conflict_do_nothing())
        contact = await session.scalar(
            select(LinkedInContact)
            .where(LinkedInContact.url == url)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        assert contact is not None
        # A verified address is final; a likely one is looked at again, since the domain may have learned more.
        if _verified(contact.emails):
            return Result(contact.emails, "")

    now = utc_now()
    mine = await own.find(session, name, domain) if ours else own.Own(None)
    emails = [mine.email] if mine.email else []
    notes = [mine.note] if mine.note else []
    if not _verified(emails) and contact is not None:
        if keys.keys() & SERVICES.keys():
            found, note = await _services(contact, keys, user_id, now)
            if found:
                emails = found
                if ours:
                    await own.learn(
                        session,
                        [{"name": name, "address": e["address"], "source": e["service"]} for e in found],
                    )
            elif note:
                notes.append(note)
        elif not emails:
            notes.append("Add a free key in Settings → Email finder to ask contact services too.")

    if contact is not None:
        contact.emails = emails
        if emails:
            contact.found_by_id = user_id
        contact.updated_at = now
    await session.flush()
    return Result(emails, "" if emails else " ".join(notes))


async def _services(
    contact: LinkedInContact, keys: dict[str, EmailServiceKey], user_id: uuid.UUID, now: datetime
) -> tuple[list[dict], str]:
    """Each service with a key, in turn, until one has a verified address; or why none had."""
    missed = dict(contact.missed)
    nothing: list[str] = []  # asked now or lately, and had no verified email
    out: list[str] = []
    refused: list[str] = []
    silent: list[str] = []
    emails: list[dict] = []
    async with httpx.AsyncClient(timeout=TIMEOUT) as http:
        for name, service in SERVICES.items():
            key = keys.get(name)
            if key is None:
                continue
            if key.last_error:
                refused.append(service.label)
                continue
            if key.out_until and key.out_until > now:
                out.append(service.label)
                continue
            if (when := missed.get(name)) and now - datetime.fromisoformat(when) < MISS_KEPT:
                nothing.append(service.label)
                continue
            secret = unseal(
                key.key_ciphertext, key.key_nonce, user_id=str(user_id), provider=name, label=LABEL
            )
            try:
                found = await service.find(http, secret, contact.url)
            except OutOfCredits:
                key.out_until = now + OUT_FOR
                out.append(service.label)
                continue
            except BadKey as exc:
                key.last_error = str(exc) or f"{service.label} refused the key."
                refused.append(service.label)
                continue
            except (Unavailable, httpx.HTTPError, ValueError):
                silent.append(service.label)
                continue
            if found:
                unique = {item.address: item for item in found}.values()
                emails = [
                    {
                        "address": item.address,
                        "kind": item.kind,
                        "status": "verified",
                        "service": service.label,
                        "found_at": now.isoformat(),
                    }
                    for item in unique
                ]
                break
            missed[name] = now.isoformat()
            nothing.append(service.label)
    contact.missed = missed
    return emails, "" if emails else _note(nothing, out, refused, silent)


def _verified(emails: list[dict]) -> bool:
    # Records from before "likely" existed hold only verified addresses.
    return any(e.get("status", "verified") == "verified" for e in emails)


async def known_emails(session: AsyncSession, urls: list[str]) -> dict[str, list[dict]]:
    """The emails already found for these canonical profile addresses, by address."""
    if not urls:
        return {}
    rows = await session.execute(
        select(LinkedInContact.url, LinkedInContact.emails).where(LinkedInContact.url.in_(urls))
    )
    return {url: emails for url, emails in rows.all() if emails}


def _note(nothing: list[str], out: list[str], refused: list[str], silent: list[str]) -> str:
    parts = []
    if nothing:
        parts.append(f"No verified email at {_join(nothing)}.")
    if out:
        parts.append(f"{_join(out)} {_is(out)} out of free credits for now.")
    if refused:
        parts.append(f"{_join(refused)} refused the key: check Settings → Email finder.")
    if silent:
        parts.append(f"{_join(silent)} didn't answer. Try again in a minute.")
    return " ".join(parts)


def _join(labels: list[str]) -> str:
    return labels[0] if len(labels) == 1 else ", ".join(labels[:-1]) + " and " + labels[-1]


def _is(labels: list[str]) -> str:
    return "is" if len(labels) == 1 else "are"
