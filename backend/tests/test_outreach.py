"""Outreach: an uploaded list read into contacts, and the message that goes out."""

from __future__ import annotations

import io

import pytest
from openpyxl import Workbook

from app.models.enums import OutreachStatus
from app.models.outreach import Mailbox, OutreachContact
from app.remote.outreach import loop, sheet
from app.remote.outreach.prepare import company_key


def _xlsx(rows: list[list[object]]) -> bytes:
    book = Workbook()
    for row in rows:
        book.active.append(row)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def test_a_messy_sheet_reads_into_contacts():
    data = _xlsx(
        [
            ["Leads, December"],
            ["Full Name", "Company Name", "Contact Email", "Company Website", "LinkedIn URL", "Role"],
            ["Maria Lopez", "Ledgerly", "Maria.Lopez@Ledgerly.io", "ledgerly.io", "linkedin.com/in/m", "CTO"],
            [None, "Acme", "careers@acme.com; jane.doe@acme.com", None, None, None],
            ["Bob", None, "bob.smith@gmail.com", None, None, None],
            ["Dup", None, "maria.lopez@ledgerly.io", None, None, None],
            ["Broken", None, "not-an-address@", None, None, None],
        ]
    )
    found = sheet.read("leads.xlsx", data)

    assert [c.email for c in found.contacts] == [
        "maria.lopez@ledgerly.io",
        "careers@acme.com",
        "jane.doe@acme.com",
        "bob.smith@gmail.com",
    ]
    maria, careers, jane, bob = found.contacts
    assert (maria.first_name, maria.company_name, maria.job_title) == ("Maria", "Ledgerly", "CTO")
    # The profile link is not the company's site.
    assert maria.website == "https://ledgerly.io"
    assert careers.is_role_address and careers.first_name == "" and careers.company_name == "Acme"
    assert jane.first_name == "Jane" and jane.domain == "acme.com"
    # A personal address says nothing about where the person works.
    assert bob.domain == "" and bob.first_name == "Bob"
    assert found.duplicates == 1


def test_csv_without_a_header_and_old_excel_refused():
    found = sheet.read("list.csv", b"someone@stripe.com\nhello@linear.app\n")
    assert [c.domain for c in found.contacts] == ["stripe.com", "linear.app"]
    assert found.contacts[1].is_role_address

    with pytest.raises(sheet.SheetError, match=r"\.xlsx"):
        sheet.read("list.xls", b"\xd0\xcf\x11\xe0")


def test_company_key_follows_domain_then_site_then_name():
    assert company_key(OutreachContact(domain="acme.com", website="", company_name="")) == "acme.com"
    assert company_key(OutreachContact(domain="", website="https://www.acme.com", company_name="")) == "acme.com"
    assert company_key(OutreachContact(domain="", website="", company_name=" Acme  Inc ")) == "name:acme inc"
    assert company_key(OutreachContact(domain="", website="", company_name="")) == ""


def test_a_mailbox_that_cannot_send_holds_its_email_and_never_burns_it():
    mailbox = Mailbox(email="me@example.com", problem="")
    contact = OutreachContact(status=OutreachStatus.SENDING, send_attempts=1)
    loop.delivered(contact, mailbox, "mailbox", "Sign in to Gmail as me@example.com in this browser.")
    assert contact.status is OutreachStatus.QUEUED and contact.send_attempts == 0
    assert mailbox.problem.startswith("Sign in to Gmail")

    contact.status, contact.send_attempts = OutreachStatus.SENDING, 1
    loop.delivered(contact, mailbox, "sent", "")
    assert contact.status is OutreachStatus.SENT and contact.sent_from == "me@example.com"
    assert mailbox.problem == ""
