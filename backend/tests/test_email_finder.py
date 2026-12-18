"""The email finder's chain spends free credits as sparingly as it can, and keeps only verified emails."""

from __future__ import annotations

import uuid

import httpx

from app.db.session import SessionLocal
from app.models.contact import EmailServiceKey
from app.models.user import User
from app.shared.email_finder import chain, own
from app.shared.email_finder.base import Email, OutOfCredits, Service
from app.shared.email_finder.services import bytemine, hunter

PROFILE = "https://uk.linkedin.com/in/Jane-Doe-1234/?trk=public"


def _services(answers: dict[str, object], calls: list[str]) -> dict[str, Service]:
    def service(name: str) -> Service:
        async def find(http, key, url):
            calls.append(name)
            assert url == "https://www.linkedin.com/in/jane-doe-1234"
            answer = answers[name]
            if isinstance(answer, Exception):
                raise answer
            return answer

        return Service(name=name, label=name.title(), finds="", key_url="", find=find)

    return {name: service(name) for name in answers}


async def _user_with_keys(session, *services: str) -> User:
    user = User(email=f"finder-{uuid.uuid4().hex[:8]}@example.com", password_hash="x")
    session.add(user)
    await session.flush()
    for name in services:
        session.add(
            EmailServiceKey(
                user_id=user.id,
                service=name,
                **chain.seal_key(f"key-{name}-1234", user_id=user.id, service=name),
            )
        )
    await session.flush()
    return user


async def test_the_chain_stops_at_the_first_hit_and_the_team_never_pays_twice(monkeypatch) -> None:
    calls: list[str] = []
    found = [Email("jane@acme.io", "work")]
    monkeypatch.setattr(
        chain,
        "SERVICES",
        _services(
            {"apollo": [], "prospeo": OutOfCredits(), "bytemine": found, "hunter": found}, calls
        ),
    )

    async with SessionLocal() as session:
        user = await _user_with_keys(session, "apollo", "prospeo", "bytemine", "hunter")
        result = await chain.find_emails(session, user.id, PROFILE)
        assert calls == ["apollo", "prospeo", "bytemine"]  # Hunter never asked
        assert [(e["address"], e["service"]) for e in result.emails] == [
            ("jane@acme.io", "Bytemine")
        ]

        # A teammate asking for the same person gets the record, and no service is asked.
        teammate = await _user_with_keys(session, "hunter")
        again = await chain.find_emails(session, teammate.id, PROFILE)
        assert again.emails == result.emails and calls == ["apollo", "prospeo", "bytemine"]
        await session.rollback()


async def test_a_miss_is_remembered_and_a_spent_key_is_left_alone(monkeypatch) -> None:
    calls: list[str] = []
    url = f"https://www.linkedin.com/in/nobody-{uuid.uuid4().hex[:6]}"
    monkeypatch.setattr(
        chain, "SERVICES", {name: _service_for(name, url, calls) for name in ("apollo", "hunter")}
    )

    async with SessionLocal() as session:
        user = await _user_with_keys(session, "apollo", "hunter")
        first = await chain.find_emails(session, user.id, url)
        assert first.emails == [] and calls == ["apollo", "hunter"]
        assert first.note == "No verified email at Apollo. Hunter is out of free credits for now."

        second = await chain.find_emails(session, user.id, url)
        assert calls == ["apollo", "hunter"]  # neither asked again
        assert second.note == first.note
        await session.rollback()


def _service_for(name: str, url: str, calls: list[str]) -> Service:
    async def find(http, key, asked):
        calls.append(name)
        assert asked == url and key == f"key-{name}-1234"
        if name == "hunter":
            raise OutOfCredits()
        return []

    return Service(name=name, label=name.title(), finds="", key_url="", find=find)


async def test_guessed_and_catch_all_addresses_are_dropped() -> None:
    def answering(body: dict) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.MockTransport(lambda _: httpx.Response(200, json=body))
        )

    async with answering(
        {"data": {"email": "j@acme.io", "verification": {"status": "accept_all"}}}
    ) as http:
        assert await hunter.find(http, "k", PROFILE) == []
    async with answering(
        {"data": {"email": "j@acme.io", "verification": {"status": "valid"}}}
    ) as http:
        assert await hunter.find(http, "k", PROFILE) == [Email("j@acme.io", "work")]
    async with answering(
        {"status": "guessed", "email": "j@acme.io", "smtp_result": "valid"}
    ) as http:
        assert await bytemine.find(http, "k", PROFILE) == []
    async with answering(
        {"status": "found", "email": "Jane@Gmail.com", "smtp_result": "valid"}
    ) as http:
        assert await bytemine.find(http, "k", PROFILE) == [Email("jane@gmail.com", "personal")]


async def test_our_own_finder_calls_only_a_shared_pattern_likely_and_a_published_address_verified(
    monkeypatch,
) -> None:
    domain = f"acme-{uuid.uuid4().hex[:6]}.com"

    async def takes_mail(_domain):
        return True

    monkeypatch.setattr(own, "_takes_mail", takes_mail)

    async with SessionLocal() as session:
        # One known address can't tell a pattern.
        await own.learn(session, [{"name": "Bob Stone", "address": f"bob.stone@{domain}", "source": "x"}])
        assert (await own.find(session, "Jane Doe", domain)).email is None

        # Two that agree make a likely address, never a verified one.
        await own.learn(session, [{"name": "Ann Lee", "address": f"ann.lee@{domain}", "source": "x"}])
        likely = (await own.find(session, "Jane Doe", domain)).email
        assert likely and (likely["address"], likely["status"]) == (f"jane.doe@{domain}", "likely")

        # Her own address, published on a page, beats the pattern and is verified.
        page = f"https://{domain}/team"
        await own.learn(session, [{"name": "Jane Doe", "address": f"jane@{domain}", "source": page}])
        found = (await own.find(session, "Jane Doe", domain)).email
        assert found and (found["address"], found["status"], found["service"]) == (
            f"jane@{domain}",
            "verified",
            f"Published on {domain}",
        )
        await session.rollback()
