"""The addresses found for Upwork postings' clients, for the user to pick and email.

A posting's client lookup (``freelancing.client_finder``) names its people and
the company, with every channel a page showed. The email finder adds what it
found for each person (``linkedin_contacts``). Both are the team's, on the
shared posting; what this user already sent to an address, and their newest
email draft for the posting, are their own.
"""

from __future__ import annotations

import re
import uuid
from urllib.parse import urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.freelancing.client_finder import linkedin_of
from app.models.enums import ProposalKind
from app.models.freelancing import FreelanceJob, Proposal
from app.models.mail import OutboxEmail
from app.schemas.mail import Draft, LastSent, Recipient, UpworkClient
from app.shared.email_finder.chain import known_emails

ADDRESS = re.compile(r"^[^@\s]+@[^@\s]+\.[a-z]{2,}$", re.IGNORECASE)
MOST = 300


async def clients(session: AsyncSession, user_id: uuid.UUID) -> list[UpworkClient]:
    """Every live posting whose client has an address, newest find first."""
    jobs = list(
        await session.scalars(
            select(FreelanceJob)
            .where(FreelanceJob.client_identity.is_not(None), FreelanceJob.deleted_at.is_(None))
            .order_by(FreelanceJob.client_identity["found_at"].astext.desc().nulls_last())
            .limit(MOST)
        )
    )
    out = [c for c in await _build(session, jobs) if c.recipients]
    await _add_mine(session, user_id, out)
    return out


async def client(session: AsyncSession, user_id: uuid.UUID, job_id: uuid.UUID) -> UpworkClient | None:
    """One live posting's client, addresses found or not: the user can type the address."""
    job = await session.get(FreelanceJob, job_id)
    if job is None or job.deleted_at is not None:
        return None
    [out] = await _build(session, [job])
    await _add_mine(session, user_id, [out])
    return out


async def _build(session: AsyncSession, jobs: list[FreelanceJob]) -> list[UpworkClient]:
    identities = [job.client_identity or {} for job in jobs]
    people = [contact for identity in identities for contact in identity.get("contacts", [])]
    found = await known_emails(session, [url for contact in people if (url := linkedin_of(contact))])
    return [
        UpworkClient(
            job_id=job.id,
            upwork_id=job.upwork_id,
            title=job.title,
            company=identity.get("company", ""),
            person=identity.get("person", ""),
            found_at=identity.get("found_at"),
            recipients=_recipients(identity, found),
        )
        for job, identity in zip(jobs, identities, strict=True)
    ]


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


async def _add_mine(session: AsyncSession, user_id: uuid.UUID, clients: list[UpworkClient]) -> None:
    """What this user last did with each address, and their newest email draft per posting."""
    addresses = {r.address for c in clients for r in c.recipients}
    if addresses:
        last: dict[str, LastSent] = {}
        rows = await session.execute(
            select(OutboxEmail.to_email, OutboxEmail.status, OutboxEmail.sent_at, OutboxEmail.created_at)
            .where(OutboxEmail.user_id == user_id, OutboxEmail.to_email.in_(addresses))
            .order_by(OutboxEmail.created_at.desc())
        )
        for to, status, sent_at, created_at in rows.all():
            last.setdefault(to.lower(), LastSent(status=status, at=sent_at or created_at))
        for c in clients:
            for r in c.recipients:
                r.last = last.get(r.address)

    job_ids = [c.job_id for c in clients]
    if job_ids:
        drafts = await session.execute(
            select(Proposal.job_id, Proposal.id, Proposal.subject, Proposal.cover_letter_markdown)
            .where(
                Proposal.user_id == user_id,
                Proposal.kind == ProposalKind.EMAIL,
                Proposal.job_id.in_(job_ids),
                Proposal.cover_letter_markdown != "",
            )
            .order_by(Proposal.job_id, Proposal.updated_at.desc())
            .distinct(Proposal.job_id)
        )
        newest = {job_id: Draft(proposal_id=pid, subject=subject, body=body) for job_id, pid, subject, body in drafts}
        for c in clients:
            c.draft = newest.get(c.job_id)


def _host(url: str) -> str:
    try:
        return (urlparse(url).hostname or "").removeprefix("www.")
    except ValueError:
        return ""
