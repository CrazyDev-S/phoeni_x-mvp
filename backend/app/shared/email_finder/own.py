"""Our own email finder: a person's name and their company's domain, no service, no credits.

1. A real address of this very person, published on a page the client finder
   read (or found earlier by anyone), is theirs: verified.
2. Otherwise their name is written the way the company writes addresses.
   Companies build them by one of a few patterns (``jane.doe@``, ``jane@``,
   ``jdoe@``), and the domain's known addresses, each with its owner's name,
   show which (``names``). When two or more agree on one pattern, the address
   it makes is likely: labelled so, never called verified, since nothing has
   checked the mailbox (the server's port 25 stays closed, so no mail server
   is asked).

A domain that takes no email (no MX record) gets no address at all. Every
address found, by us or by a contact service, is kept with its owner's name on
the domain's record, so the team's pattern knowledge grows with use.
"""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

import dns.asyncresolver
import dns.exception
import dns.resolver
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.contact import EmailDomain
from app.shared.email_finder import names
from app.shared.email_finder.base import PERSONAL_DOMAINS

EXAMPLES_KEPT = 50


@dataclass(frozen=True, slots=True)
class Own:
    # {"address", "kind", "status", "service", "found_at"}, or None.
    email: dict | None
    # Why there's none, in a sentence; empty when there is.
    note: str = ""


async def find(session: AsyncSession, name: str, domain: str) -> Own:
    person = names.parse(name)
    domain = _domain(domain)
    if person is None or not domain or domain in PERSONAL_DOMAINS:
        return Own(None)
    takes_mail = await _takes_mail(domain)
    if takes_mail is False:
        return Own(None, f"{domain} takes no email.")

    record = await _record(session, domain)
    for example in record.examples:
        if names.same_person(example.get("name") or "", name):
            return Own(_found(example["address"], "verified", _where(example.get("source") or "")))

    best, agreeing = names.pattern(record.examples)
    if best and agreeing >= names.AGREEING:
        return Own(_found(person.address(best, domain), "likely", f"Pattern of {agreeing}"))
    if takes_mail is None:
        return Own(None, f"{domain}'s DNS didn't answer. Try again in a minute.")
    if agreeing == 1:
        return Own(None, f"Only one known address at {domain} shows its pattern.")
    return Own(None, f"No known address at {domain} shows its pattern yet.")


async def learn(session: AsyncSession, examples: list[dict]) -> None:
    """Keep real addresses with their owners' names ({"name", "address", "source"}) on their domains."""
    by_domain: dict[str, list[dict]] = {}
    for example in examples:
        domain = example["address"].rpartition("@")[2].lower()
        if domain and domain not in PERSONAL_DOMAINS and names.parse(example.get("name") or ""):
            by_domain.setdefault(domain, []).append(example)
    for domain, found in by_domain.items():
        record = await _record(session, domain)
        for example in found:
            address = example["address"].lower()
            if any(known.get("address") == address for known in record.examples):
                continue
            kept = {
                "name": example["name"],
                "address": address,
                "source": example.get("source") or "",
                "found_at": utc_now().isoformat(),
            }
            record.examples = [*record.examples, kept][-EXAMPLES_KEPT:]
            record.updated_at = utc_now()


async def _takes_mail(domain: str) -> bool | None:
    """Whether the domain has a mail server; None when DNS didn't answer."""
    try:
        answer = await dns.asyncresolver.resolve(domain, "MX", lifetime=5.0)
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
        return False
    except dns.exception.DNSException:
        return None
    # A "null MX" (RFC 7505), a lone ".", says the domain takes no mail.
    return any(str(record.exchange).rstrip(".") for record in answer)  # type: ignore[attr-defined]


async def _record(session: AsyncSession, domain: str) -> EmailDomain:
    await session.execute(insert(EmailDomain).values(domain=domain).on_conflict_do_nothing())
    record = await session.scalar(
        select(EmailDomain).where(EmailDomain.domain == domain).with_for_update()
    )
    assert record is not None
    return record


def _found(address: str, status: str, service: str) -> dict:
    return {
        "address": address.lower(),
        "kind": "work",
        "status": status,
        "service": service,
        "found_at": utc_now().isoformat(),
    }


def _domain(value: str) -> str:
    value = value.strip().lower()
    host = urlsplit(value if "://" in value else f"https://{value}").hostname or ""
    return host.removeprefix("www.") if "." in host else ""


def _where(source: str) -> str:
    """Who vouches for a known address: the page it was published on, or the service that verified it."""
    if source.startswith(("http://", "https://")):
        host = (urlsplit(source).hostname or "").removeprefix("www.")
        return f"Published on {host}" if host else "Found earlier"
    return source or "Found earlier"
