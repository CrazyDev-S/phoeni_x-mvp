"""Which webmail accounts are open in the user's browsers, how each registered mailbox
stands there, and the test email that waits for one.

Every browser with the PhoeniX extension signed in reads its Gmail and Outlook tabs
and says which accounts are open there (``report``): on the user's schedule (every
1, 10 or 30 minutes, or never on its own), and whenever it is asked or a webmail
tab opens. Nothing is checked against a list: the server matches what is open to
what is registered. A mailbox stands as its best tab in any browser
(``standing``); an account open and not registered is offered to register
(``unregistered``). A browser that missed two checks (closed, the computer
asleep) counts for nothing; with no schedule, a browser's last word stands.

A test is asked for from any browser or the desktop app (``ask_test``), only when
a browser on its live line (``shared.mail.live``) has the mailbox ready. That
browser is told at once, takes it (``take_test``), sends it from its own tab and
says how it went (``tested``), all within seconds.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.mail import Mailbox, MailBrowser
from app.models.user import UserSettings
from app.schemas.mail import AccountIn, BrowserIn, MailboxSeen, OpenAccount

# Minutes between checks when the user hasn't chosen.
EVERY = 10
# A browser silent this long is forgotten.
FORGET = timedelta(days=7)
# How long a test waits for a browser to take it: the browser is told at once.
TEST_PICKUP = timedelta(seconds=30)
# A test taken and not reported by then: the browser stopped in the middle.
TEST_SEND = timedelta(minutes=5)

# The better tab wins: one able to send beats one that can't.
RANK = {"ready": 3, "asleep": 2, "signed-out": 1, "changed": 0}
APP = {"gmail": "Gmail", "outlook": "Outlook.com", "office": "Outlook"}

# One account open in one browser.
Open = tuple[MailBrowser, dict]


async def report(
    session: AsyncSession, user_id: uuid.UUID, browser: BrowserIn, accounts: list[AccountIn], now: datetime
) -> MailBrowser:
    """One browser's word on the accounts open in it, kept in place of its last."""
    values = {
        "label": browser.label.strip() or "a browser",
        "accounts": [a.model_dump(mode="json") for a in accounts],
        "seen_at": now,
    }
    await session.execute(
        insert(MailBrowser)
        .values(user_id=user_id, key=browser.key, **values)
        .on_conflict_do_update(index_elements=["user_id", "key"], set_=values)
    )
    await session.execute(delete(MailBrowser).where(MailBrowser.user_id == user_id, MailBrowser.seen_at < now - FORGET))
    return await session.scalar(
        select(MailBrowser)
        .where(MailBrowser.user_id == user_id, MailBrowser.key == browser.key)
        .execution_options(populate_existing=True)
    )


@dataclass(frozen=True)
class Browsers:
    """What each of the user's browsers last said it has open, and how often they check."""

    rows: Sequence[MailBrowser]
    # Minutes between checks; 0: none on their own.
    every: int

    def fresh(self, now: datetime) -> list[MailBrowser]:
        """The browsers still checking: none missed two checks. With no schedule, all of them."""
        if not self.every:
            return list(self.rows)
        return [row for row in self.rows if row.seen_at >= now - timedelta(minutes=2 * self.every)]


async def every(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Minutes between the user's browsers' checks; 0: none on their own."""
    settings = await session.get(UserSettings, user_id)
    return settings.mail_check_minutes if settings else EVERY


async def set_every(session: AsyncSession, user_id: uuid.UUID, minutes: int) -> None:
    settings = await session.get(UserSettings, user_id)
    if settings is None:
        settings = UserSettings(user_id=user_id)
        session.add(settings)
    settings.mail_check_minutes = minutes


async def browsers(session: AsyncSession, user_id: uuid.UUID) -> Browsers:
    """Every browser of the user's that has said what it has open, fresh or not."""
    rows = (await session.scalars(select(MailBrowser).where(MailBrowser.user_id == user_id))).all()
    return Browsers(rows=rows, every=await every(session, user_id))


def _serves(account: dict, box: Mailbox) -> bool:
    """A tab of the mailbox's webmail, signed in to it, or one whose page doesn't say which account."""
    email = account.get("email")
    return account["provider"] == box.provider and (email is None or email == box.email.lower())


def _best(found: Iterable[Open]) -> Open | None:
    """Its own account before a tab that doesn't say; then the tab most able to send; then the newest."""
    return max(
        found,
        key=lambda o: (o[1].get("email") is not None, RANK[o[1]["state"]], o[0].seen_at),
        default=None,
    )


def standing(box: Mailbox, browsers: Browsers, now: datetime) -> MailboxSeen | None:
    """How the mailbox stands now: its best tab in any browser, or why none has it."""
    if not browsers.rows:
        return None
    app = APP[box.provider]
    fresh = browsers.fresh(now)
    if not fresh:
        last = max(browsers.rows, key=lambda row: row.seen_at)
        return MailboxSeen(
            state="offline",
            detail=f"No browser with the PhoeniX extension has checked lately. Open {app} as {box.email} in one.",
            where=last.label,
            at=last.seen_at,
        )
    best = _best((row, a) for row in fresh for a in row.accounts if _serves(a, box))
    if best is None:
        return MailboxSeen(
            state="no-tab",
            detail=f"{app} isn't open as {box.email} in any browser with the PhoeniX extension.",
            where="",
            at=max(row.seen_at for row in fresh),
        )
    row, account = best
    detail = account.get("detail", "")
    if account.get("email") is None and account["state"] == "ready":
        detail = f"{app} is open and signed in. Its page doesn't say which account, so check it is {box.email}."
    return MailboxSeen(state=account["state"], detail=detail, where=row.label, at=row.seen_at)


def ready_in(box: Mailbox, row: MailBrowser) -> bool:
    """Whether this browser can send from the mailbox now."""
    return any(_serves(a, box) and a["state"] == "ready" for a in row.accounts)


def unregistered(boxes: Sequence[Mailbox], browsers: Browsers, now: datetime) -> list[OpenAccount]:
    """The accounts open in the user's browsers that aren't registered, each at its best tab.

    A tab whose page doesn't say its account stands for the registered mailbox of its
    webmail, when there is one; otherwise it is offered too, for the user to name.
    """
    registered = {(b.provider, b.email.lower()) for b in boxes}
    providers = {b.provider for b in boxes}
    best: dict[tuple[str, str | None], Open] = {}
    for row in browsers.fresh(now):
        for account in row.accounts:
            provider, email = account["provider"], account.get("email")
            if (provider, email) in registered or (email is None and provider in providers):
                continue
            had = best.get((provider, email))
            if had is None or (RANK[account["state"]], row.seen_at) > (RANK[had[1]["state"]], had[0].seen_at):
                best[(provider, email)] = (row, account)
    return sorted(
        (
            OpenAccount(
                provider=a["provider"],
                email=a.get("email"),
                name=a.get("name", ""),
                state=a["state"],
                detail=a.get("detail", ""),
                where=row.label,
                at=row.seen_at,
            )
            for row, a in best.values()
        ),
        key=lambda o: (o.email is None, o.email or "", o.provider),
    )


def ask_test(
    box: Mailbox, seen: MailboxSeen | None, browsers: Browsers, online: set[str], now: datetime
) -> str | None:
    """A test, to be sent now by a browser on the line that has the mailbox open; why it can't be, otherwise."""
    if box.test and box.test.get("state") in ("asked", "sending"):
        return None
    if seen is None:
        return (
            f"No browser with the PhoeniX extension has said anything yet. "
            f"Open {APP[box.provider]} as {box.email} in one."
        )
    if seen.state != "ready":
        return seen.detail or f"{APP[box.provider]} isn't open as {box.email} in any browser."
    if not any(row.key in online and ready_in(box, row) for row in browsers.fresh(now)):
        return f"{seen.where} isn't online right now. Open it, with the PhoeniX extension signed in, and test again."
    box.test = {"state": "asked", "at": now.isoformat(), "where": seen.where}
    return None


def take_test(box: Mailbox, browser: BrowserIn, now: datetime) -> bool:
    """Whether this browser, which has the mailbox ready, sends its waiting test now."""
    if not box.test or box.test.get("state") != "asked":
        return False
    box.test = {"state": "sending", "at": now.isoformat(), "where": browser.label.strip() or "a browser"}
    return True


def tested(box: Mailbox, outcome: str, problem: str, now: datetime) -> None:
    """How the test went, as an outbox email reports: a pass lifts a hold, a broken page holds it."""
    sent = outcome == "sent"
    where = (box.test or {}).get("where", "")
    box.test = {"state": "done", "at": now.isoformat(), "where": where, "sent": sent, "problem": problem}
    if sent:
        box.verified_at, box.problem = now, ""
    elif outcome != "waiting":
        # "waiting": its tab closed meanwhile. Not the mailbox's fault, so nothing is held.
        box.problem = problem or "The test email didn't go."


async def settle(session: AsyncSession) -> None:
    """End the tests no browser took at once, or took and never reported on."""
    now = utc_now()
    boxes = await session.scalars(select(Mailbox).where(Mailbox.test["state"].astext.in_(("asked", "sending"))))
    for box in boxes:
        state, at = box.test["state"], datetime.fromisoformat(box.test["at"])
        if state == "asked" and at < now - TEST_PICKUP:
            where = box.test.get("where") or "The browser that has it"
            problem = (
                f"{where} didn't take the test: its {APP[box.provider]} tab closed, or the browser went offline. "
                f"Open {APP[box.provider]} as {box.email} there and test again."
            )
        elif state == "sending" and at < now - TEST_SEND:
            problem = f"The browser stopped before it said whether the test went. Look in {box.email}'s Sent folder."
        else:
            continue
        box.test = {**box.test, "state": "done", "at": now.isoformat(), "sent": False, "problem": problem}
