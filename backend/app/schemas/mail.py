from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from app.models.enums import OutboxStatus

Provider = Literal["gmail", "outlook", "office"]


# --- mailboxes --------------------------------------------------------------------


class MailboxIn(BaseModel):
    # The sender's name: what an email going from this mailbox is signed with.
    name: str = Field(min_length=1, max_length=120)
    provider: Provider
    email: EmailStr
    daily_limit: int = Field(default=40, ge=1, le=500)


class MailboxPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    daily_limit: int | None = Field(default=None, ge=1, le=500)


# How a webmail account stands in a browser's tab, as the extension reads it: able to write
# a new message (ready), a tab the browser rested to save memory (asleep), signed out, or a
# page PhoeniX can't read (changed).
AccountState = Literal["ready", "asleep", "signed-out", "changed"]

# How a registered mailbox stands: its best tab in any browser; "no-tab" when no browser has
# it open, "offline" when no browser with the extension has said anything lately.
SeenState = Literal["ready", "asleep", "signed-out", "changed", "no-tab", "offline"]


class MailboxSeen(BaseModel):
    state: SeenState
    detail: str
    # The browser it was read in ("Chrome on Windows"); empty when it is open in none.
    where: str
    at: datetime


class MailboxTest(BaseModel):
    # asked: waiting for a browser that has the mailbox open; sending: that browser is on it.
    state: Literal["asked", "sending", "done"]
    at: datetime
    where: str = ""
    sent: bool = False
    problem: str = ""


class MailboxOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    provider: Provider
    email: str
    daily_limit: int
    # When a test email last went from it.
    verified_at: datetime | None
    # Why it is held: the extension could not send from it. Its emails wait while set.
    problem: str
    last_sent_at: datetime | None
    sent_today: int = 0
    # Its best tab in any of the user's browsers; None until a browser with the extension has said.
    seen: MailboxSeen | None = None
    test: MailboxTest | None = None


class MailboxTested(BaseModel):
    # What the extension saw sending the mailbox a test email to itself, as an outbox email reports.
    outcome: Literal["sent", "mailbox", "waiting", "temporary", "failed"]
    problem: str = Field(default="", max_length=500)


# --- each browser's webmail accounts, and the tests it takes --------------------------


class BrowserIn(BaseModel):
    # The extension's own id for its browser, kept in that browser.
    key: str = Field(min_length=8, max_length=64)
    label: str = Field(default="", max_length=80)


class AccountIn(BaseModel):
    """A webmail account open in a tab of the browser, as the extension read the page."""

    provider: Provider
    # The account the tab is signed in to; None when its page doesn't say (Outlook may not).
    email: str | None = Field(default=None, max_length=320)
    # The account's own name, as its page shows it: the sender's name to start from.
    name: str = Field(default="", max_length=120)
    state: AccountState
    detail: str = Field(default="", max_length=500)

    @field_validator("email")
    @classmethod
    def _address(cls, value: str | None) -> str | None:
        value = (value or "").strip().lower()
        return value if "@" in value else None


class SyncIn(BaseModel):
    browser: BrowserIn
    accounts: list[AccountIn] = Field(default_factory=list, max_length=50)


class MailboxRef(BaseModel):
    id: uuid.UUID
    provider: Provider
    email: str


class SyncOut(BaseModel):
    # Tests this browser takes now: each mailbox is open and ready here.
    tests: list[MailboxRef]
    # An email waits on a mailbox that is ready here.
    send: bool
    # Minutes until this browser checks again on its own; 0: only when asked.
    every_minutes: int


# How often each browser checks which accounts are open: 1, 10 or 30 minutes, or 0 for never
# on its own (only Check now, a webmail tab opening, or an email to send).
CheckEvery = Literal[0, 1, 10, 30]


class Schedule(BaseModel):
    every_minutes: CheckEvery


class OpenAccount(BaseModel):
    """A webmail account open in one of the user's browsers and not registered yet."""

    provider: Provider
    # None when its page doesn't say which account it is: the user types it to register.
    email: str | None
    name: str
    state: AccountState
    detail: str
    # The browser it is open in: "Chrome on Windows".
    where: str
    at: datetime


# --- the outbox, as the extension sends it ------------------------------------------


class OpenTabIn(BaseModel):
    provider: Provider
    # The account the tab is signed in to, when its page says; None for any.
    email: str | None = Field(default=None, max_length=320)


class NextIn(BaseModel):
    # The webmail tabs open in the browser: only their mailboxes send.
    tabs: list[OpenTabIn] = Field(default_factory=list, max_length=30)


class OutboxItem(BaseModel):
    id: uuid.UUID
    mailbox_id: uuid.UUID
    provider: Provider
    from_email: str
    to: str
    subject: str
    body: str
    # A file goes with it (Outreach's fitted resume): fetch it from /outbox/{id}/attachment.
    attachment: bool


class OutboxNext(BaseModel):
    # The email to send now, already marked sending; None when nothing is due.
    item: OutboxItem | None = None
    # Seconds until the next one is due, when more wait on a mailbox's gap.
    wait_seconds: int | None = None


class DeliveryIn(BaseModel):
    # sent; mailbox: the mailbox can't send (signed out, the page changed), so it is held
    # and the email waits; waiting: its tab closed, so it waits for the tab; temporary:
    # try again later; failed: this email can't go.
    outcome: Literal["sent", "mailbox", "waiting", "temporary", "failed"]
    problem: str = Field(default="", max_length=500)


# --- an email as the feature it came from shows it -----------------------------------


class SentEmail(BaseModel):
    """One email of a proposal, as the proposal shows how its sending went."""

    id: uuid.UUID
    to_email: str
    to_name: str
    status: OutboxStatus
    problem: str
    mailbox_id: uuid.UUID | None
    # The mailbox it goes from, or went from.
    from_email: str
    created_at: datetime
    send_after: datetime | None
    sent_at: datetime | None


class RetryIn(BaseModel):
    # Send it from another mailbox; None keeps the one it had.
    mailbox_id: uuid.UUID | None = None


# --- sending an email to an Upwork posting's client -------------------------------------


class LastSent(BaseModel):
    status: OutboxStatus
    at: datetime


class Recipient(BaseModel):
    """An address found for a posting's client, offered on the To line."""

    address: str
    # The person's name, or the company's for a company address.
    name: str
    role: str
    # verified / likely: the email finder's; seen: a page showed it; unconfirmed: nothing showed it.
    status: Literal["verified", "likely", "seen", "unconfirmed"]
    # Who found it: "Apollo", "Pattern of 3", "Seen on acme.com".
    source: str
    # This user's newest email to the address, from any posting or list.
    last: LastSent | None = None


class RecipientIn(BaseModel):
    address: EmailStr
    name: str = Field(default="", max_length=160)


class SendIn(BaseModel):
    """Send an email proposal as it is stored: its subject and body, saved first."""

    proposal_id: uuid.UUID
    mailbox_id: uuid.UUID
    # Each address gets its own email.
    recipients: list[RecipientIn] = Field(min_length=1, max_length=25)


class SendOut(BaseModel):
    queued: list[SentEmail]
    # Addresses left out because an email to them is already waiting.
    skipped: list[str]
