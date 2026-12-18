"""Email: the outbox's reports from the extension, and the addresses found for a posting's client."""

from __future__ import annotations

from app.models.enums import OutboxStatus
from app.models.mail import Mailbox, OutboxEmail
from app.shared.mail import outbox
from app.shared.mail.upwork import _recipients


def test_a_mailbox_that_cannot_send_holds_its_email_and_never_burns_it():
    mailbox = Mailbox(provider="gmail", email="me@example.com", problem="")
    email = OutboxEmail(status=OutboxStatus.SENDING, send_attempts=1)
    outbox.delivered(email, mailbox, "mailbox", "Sign in to Gmail as me@example.com in this browser.")
    assert email.status is OutboxStatus.QUEUED and email.send_attempts == 0
    assert mailbox.problem.startswith("Sign in to Gmail")

    # Its tab closed in the meantime: the email waits for the tab, and the mailbox isn't held.
    mailbox.problem, email.status, email.send_attempts = "", OutboxStatus.SENDING, 1
    outbox.delivered(email, mailbox, "waiting", "")
    assert email.status is OutboxStatus.QUEUED and email.send_attempts == 0 and mailbox.problem == ""

    email.status, email.send_attempts = OutboxStatus.SENDING, 1
    outbox.delivered(email, mailbox, "sent", "")
    assert email.status is OutboxStatus.SENT and email.sent_from == "me@example.com"


def test_only_a_mailbox_open_in_the_browser_is_served():
    box = Mailbox(provider="gmail", email="Me@Example.com")
    assert outbox.OpenTab("gmail", "me@example.com").serves(box)
    assert not outbox.OpenTab("gmail", "other@example.com").serves(box)
    # Outlook's page doesn't say which account: any of its tabs serves.
    assert outbox.OpenTab("outlook").serves(Mailbox(provider="outlook", email="me@outlook.com"))
    assert not outbox.OpenTab("outlook").serves(box)


def test_a_clients_addresses_come_once_each_finder_first():
    url = "https://www.linkedin.com/in/jane"
    identity = {
        "company": "Acme",
        "contacts": [
            {
                "kind": "person", "name": "Jane Doe", "role": "Founder",
                "channels": [
                    {"type": "linkedin", "value": "jane", "url": url, "source": "", "seen": True},
                    {"type": "email", "value": "Jane@Acme.com", "url": "", "source": "https://acme.com/team", "seen": True},
                ],
            },
            {
                "kind": "company", "name": "", "role": "",
                "channels": [
                    {"type": "email", "value": "hello@acme.com", "url": "", "source": "", "seen": False},
                    {"type": "email", "value": "not an address", "url": "", "source": "", "seen": True},
                ],
            },
        ],
    }
    found = {url: [{"address": "jane@acme.com", "status": "verified", "service": "Apollo"}]}
    jane, hello = _recipients(identity, found)
    assert (jane.address, jane.status, jane.source, jane.role) == ("jane@acme.com", "verified", "Apollo", "Founder")
    assert (hello.name, hello.role, hello.status) == ("Acme", "Company", "unconfirmed")
